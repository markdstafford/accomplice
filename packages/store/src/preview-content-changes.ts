import { sql } from 'drizzle-orm';
import type { ApplicationDatabase } from './database.js';
import {
  finishEmojiProof,
  previewEmojiChange,
  trackEmojiProof,
} from './preview-emoji-changes.js';
import type { ChangeRow } from './change-log.js';

export const previewContentChange = 'preview-content-invalidated';
export const previewWordingChange = 'preview-wording-invalidated';
export const previewItemPurge = 'preview-item-purge';

// TEMP triggers and tables never write the keys to the database or the log.
// SQLite rolls this bookkeeping back with the originating write.
const labelKey = 'property:source-account:*:personalReferenceLabel';
const definitions = [
  ['sources', 'id status'],
  ['slack_connections', 'source_id slack_user_id workspace_id'],
  ['source_health', 'source_id access_issue'],
  ['source_accounts', 'id source_id identifier name'],
  ['source_account_access', 'account_id viewer visible'],
  ['source_places', 'id source_id identifier name type removed reference_only'],
  ['source_place_access', 'source_id place viewer visible'],
  ['participant_binding_access', 'source_id visible'],
  ['source_emoji', 'id shortcode source_id workspace_id place_identifier'],
  [
    'property_values_personal',
    'item_kind item_id property_name state value_json value_version user_set_at',
    (row: string) =>
      `${row}.item_kind = 'source-account' AND ${row}.property_name = 'personalReferenceLabel'`,
  ],
  [
    'property_provenance',
    'scope property_ref slot value_version support_count',
    (row: string) =>
      `${row}.scope = 'personal' AND ${row}.slot = 'base' AND ${row}.property_ref GLOB '${labelKey}'`,
  ],
  [
    'supporting_material',
    'scope property_ref slot value_version material_ref role observed_version access_epoch',
    (row: string) =>
      `${row}.scope = 'personal' AND ${row}.slot = 'base' AND ${row}.property_ref GLOB '${labelKey}'`,
  ],
  [
    'material_state',
    'material_ref source_id visibility_ref accessible deleted',
    (row: string) => `${row}.material_ref GLOB '${labelKey}' OR EXISTS (
      SELECT 1 FROM supporting_material AS edge
      WHERE edge.material_ref = ${row}.material_ref AND edge.property_ref GLOB '${labelKey}'
    ) OR EXISTS (
      SELECT 1 FROM material_state AS child
      CROSS JOIN supporting_material AS edge ON child.material_ref = edge.material_ref
      WHERE child.visibility_ref = ${row}.material_ref AND edge.property_ref GLOB '${labelKey}'
    )`,
  ],
  ['source_message_bodies', 'message_id markdown'],
] as const;

// Keep in sync with 0042_preview_reference_fence.sql. Missing windows are
// unbounded (Properties' gateOpen). A renewal is quiet only if it extends a
// continuous window, checking both clocks at the incoming validation point.
const hasWindow = (row: 'OLD' | 'NEW') =>
  `(${row}.valid_from_ms IS NOT NULL AND ${row}.monotonic_from_ms IS NOT NULL
    AND ${row}.valid_until_ms IS NOT NULL)`;
const gateHasEffect = (row: 'OLD' | 'NEW') =>
  `(${row}.held <> 0 OR ${hasWindow(row)})`;
const wallNow = "round(unixepoch('subsec') * 1000)";
const gateChanges = {
  INSERT: gateHasEffect('NEW'),
  DELETE: gateHasEffect('OLD'),
  UPDATE: `
    OLD.held IS NOT NEW.held
    OR (OLD.source_id IS NOT NEW.source_id AND (${gateHasEffect('OLD')} OR ${gateHasEffect('NEW')}))
    OR (NEW.held = 0 AND (
      ${hasWindow('OLD')} IS NOT ${hasWindow('NEW')}
      OR (${hasWindow('OLD')} AND ${hasWindow('NEW')}
        AND (OLD.valid_from_ms IS NOT NEW.valid_from_ms
          OR OLD.monotonic_from_ms IS NOT NEW.monotonic_from_ms
          OR OLD.valid_until_ms IS NOT NEW.valid_until_ms)
        AND (NEW.valid_from_ms NOT BETWEEN OLD.valid_from_ms AND OLD.valid_until_ms
          OR NEW.monotonic_from_ms - OLD.monotonic_from_ms
            NOT BETWEEN 0 AND OLD.valid_until_ms - OLD.valid_from_ms
          OR abs((NEW.valid_from_ms - OLD.valid_from_ms)
            - (NEW.monotonic_from_ms - OLD.monotonic_from_ms)) > 1000
          OR NEW.valid_until_ms < OLD.valid_until_ms
          OR NEW.monotonic_from_ms + (NEW.valid_until_ms - NEW.valid_from_ms)
            < OLD.monotonic_from_ms + (OLD.valid_until_ms - OLD.valid_from_ms)
          OR (${wallNow} BETWEEN NEW.valid_from_ms AND NEW.valid_until_ms
            AND ${wallNow} > OLD.valid_until_ms)
        )
      )
    ))`,
} as const;

export function trackPreviewContentChanges(
  database: ApplicationDatabase,
  builtInViews: readonly string[],
  itemCoverage: (change: Omit<ChangeRow, 'committedAt'>) => readonly string[],
  directNamePublication = false,
) {
  database.changeLog.registerKind(previewContentChange, {});
  database.changeLog.registerKind(previewEmojiChange, {});
  if (directNamePublication)
    database.changeLog.registerKind(previewWordingChange, {});
  database.changeLog.registerKind(previewItemPurge, { coveredAt: 'id' });
  database.transaction((tx) => {
    const { db } = tx;
    trackEmojiProof(tx);
    db.run(
      sql`CREATE TEMP TABLE preview_content_changed (
        message_id TEXT PRIMARY KEY NOT NULL, former_item TEXT, hard INTEGER NOT NULL
      ) WITHOUT ROWID`,
    );
    db.run(sql`CREATE TEMP TABLE preview_content_added (
      message_id TEXT PRIMARY KEY NOT NULL
    ) WITHOUT ROWID`);
    db.run(
      sql`CREATE TEMP TABLE preview_content_covered (item_id TEXT PRIMARY KEY NOT NULL) WITHOUT ROWID`,
    );
    // A new pair on a pre-existing source row can repair missing content; it
    // is not proof of an additive message. Remember actual source inserts.
    const mark = (key: string, hard: string) => `
      INSERT INTO preview_content_changed VALUES (${key}, CASE WHEN ${hard} THEN (
        SELECT 'r-' || member.address FROM slack_connections AS binding
        JOIN conversation_projected_members AS member ON member.viewer = binding.slack_user_id
        WHERE member.message_id = ${key}
        LIMIT 1
      ) END, ${hard}) ON CONFLICT DO UPDATE SET
        former_item = coalesce(preview_content_changed.former_item, excluded.former_item),
        hard = max(preview_content_changed.hard, excluded.hard);`;
    db.run(sql`CREATE TEMP TRIGGER preview_content_message_insert
      AFTER INSERT ON main.source_messages WHEN NEW.deleted = 0 AND NOT EXISTS (
        SELECT 1 FROM slack_connections AS binding
        JOIN conversation_projected_members AS member ON member.viewer = binding.slack_user_id
        WHERE member.message_id = NEW.id
      )
      BEGIN INSERT INTO preview_content_added VALUES (NEW.id) ON CONFLICT DO NOTHING; END`);
    db.run(
      sql.raw(`CREATE TEMP TRIGGER preview_content_message_edit
      AFTER UPDATE ON main.source_messages
      WHEN OLD.edited IS NOT NEW.edited OR OLD.deleted IS NOT NEW.deleted
        OR OLD.original_missing IS NOT NEW.original_missing
      BEGIN ${mark('NEW.id', '1')} END`),
    );
    db.run(
      sql.raw(`CREATE TEMP TRIGGER preview_content_message_delete
      BEFORE DELETE ON main.source_messages
      BEGIN ${mark('OLD.id', '1')} END`),
    );
    for (const [table, originalColumns, relevant] of definitions) {
      const columns =
        directNamePublication &&
        (table === 'source_accounts' || table === 'source_places')
          ? originalColumns
              .split(' ')
              .filter((column) => column !== 'name')
              .join(' ')
          : originalColumns;
      for (const operation of ['INSERT', 'DELETE', 'UPDATE'] as const) {
        const rows =
          operation === 'INSERT'
            ? ['NEW']
            : operation === 'DELETE'
              ? ['OLD']
              : ['OLD', 'NEW'];
        const when: string[] = [];
        if (operation === 'UPDATE')
          when.push(
            columns
              .split(' ')
              .map((col) => `OLD.${col} IS NOT NEW.${col}`)
              .join(' OR '),
          );
        if (operation === 'UPDATE' && table === 'property_provenance')
          when[0] += ' OR (OLD.details IS NULL) IS NOT (NEW.details IS NULL)';
        if (operation === 'UPDATE' && table === 'material_state')
          when[0] += ` OR (OLD.current_version IS NULL) IS NOT (NEW.current_version IS NULL)
            OR (NEW.material_ref GLOB '${labelKey}' AND OLD.current_version IS NOT NEW.current_version)`;
        if (relevant)
          when.push(rows.map((row) => '(' + relevant(row) + ')').join(' OR '));
        db.run(
          sql.raw(`
          CREATE TEMP TRIGGER preview_content_${table}_${operation.toLowerCase()}
          AFTER ${operation} ON main.${table}
          ${when.length ? 'WHEN (' + when.join(') AND (') + ')' : ''}
          BEGIN
            ${
              table === 'source_message_bodies'
                ? rows
                    .map((row) =>
                      mark(
                        row + '.message_id',
                        operation === 'INSERT'
                          ? 'NOT EXISTS (SELECT 1 FROM preview_content_added WHERE message_id = NEW.message_id)'
                          : '1',
                      ),
                    )
                    .join('\n')
                : "INSERT INTO preview_content_changed VALUES ('', NULL, 1) ON CONFLICT DO NOTHING;"
            }
          END;`),
        );
      }
    }
    for (const operation of ['INSERT', 'DELETE', 'UPDATE'] as const)
      db.run(
        sql.raw(`
        CREATE TEMP TRIGGER preview_content_material_source_gate_${operation.toLowerCase()}
        AFTER ${operation} ON main.material_source_gate
        WHEN ${gateChanges[operation]}
        BEGIN
          INSERT INTO preview_content_changed VALUES ('', NULL, 1) ON CONFLICT DO NOTHING;
        END;`),
      );
  });
  database.finalizeChanges((tx, entries) => {
    const db = tx.db;
    if (db.get(sql`SELECT 1 FROM temp.preview_content_added LIMIT 1`))
      db.run(sql`DELETE FROM temp.preview_content_added`);
    const emojiLost = finishEmojiProof(tx);
    let notify = !!db.get(
      sql`SELECT 1 FROM temp.preview_content_changed WHERE message_id = ''`,
    );
    if (
      !notify &&
      db.get(sql`SELECT 1 FROM temp.preview_content_changed LIMIT 1`)
    ) {
      const coverage = new Map<string, number>();
      for (const change of entries)
        for (const itemId of itemCoverage(change))
          coverage.set(itemId, change.position);
      for (const itemId of coverage.keys())
        db.run(
          sql`INSERT INTO temp.preview_content_covered VALUES (${itemId})`,
        );
      notify = !!db.get(sql`
        SELECT 1 FROM temp.preview_content_changed AS changed
        WHERE (changed.former_item IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM temp.preview_content_covered WHERE item_id = changed.former_item
        )) OR EXISTS (
          SELECT 1 FROM slack_connections AS binding
          JOIN conversation_projected_members AS member ON member.viewer = binding.slack_user_id
          WHERE member.message_id = changed.message_id
            AND NOT EXISTS (
              SELECT 1 FROM temp.preview_content_covered WHERE item_id = 'r-' || member.address
            )
        )
        LIMIT 1
      `);
      db.run(sql`DELETE FROM temp.preview_content_covered`);
      if (!notify)
        for (const { itemId } of db.all<{ itemId: string }>(sql`
          SELECT former_item AS itemId FROM temp.preview_content_changed
          WHERE former_item IS NOT NULL
          UNION
          SELECT 'r-' || member.address AS itemId
          FROM temp.preview_content_changed AS changed
          CROSS JOIN slack_connections AS binding
          JOIN conversation_projected_members AS member ON member.viewer = binding.slack_user_id
            AND member.message_id = changed.message_id
          WHERE changed.hard OR EXISTS (
            SELECT 1 FROM conversation_projected_members AS tail
            WHERE tail.viewer = member.viewer AND tail.address = member.address
              AND tail.ordinal > member.ordinal
              AND NOT EXISTS (
                SELECT 1 FROM temp.preview_content_changed AS fresh
                WHERE fresh.message_id = tail.message_id AND NOT fresh.hard AND fresh.former_item IS NULL
              )
          )
        `)) {
          tx.recordChange({
            kind: previewItemPurge,
            subjectId: itemId,
            subjectKind: 'preview-content',
            viewHints: [...builtInViews],
            data: { coveredAt: 'p-' + coverage.get(itemId)! },
          });
        }
    }
    db.run(sql`DELETE FROM temp.preview_content_changed`);
    if (notify && !entries.some((entry) => entry.kind === previewContentChange))
      tx.recordChange({
        kind: previewContentChange,
        subjectId: 'preview-content',
        subjectKind: 'preview-content',
        viewHints: [...builtInViews],
        data: {},
      });
    if (
      emojiLost &&
      !notify &&
      !entries.some((entry) => entry.kind === previewContentChange)
    )
      tx.recordChange({
        kind: previewEmojiChange,
        subjectId: 'preview-content',
        subjectKind: 'preview-content',
        viewHints: [...builtInViews],
        data: {},
      });
  });
}
