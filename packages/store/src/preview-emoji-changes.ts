import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from './database.js';

export const previewEmojiChange = 'preview-emoji-invalidated';
const readable = (
  row: string,
) => `(NOT ${row}.removed AND NOT ${row}.reference_only
  AND EXISTS (
    SELECT 1 FROM slack_connections AS bound
    JOIN source_place_access AS access ON access.source_id = bound.source_id
      AND access.viewer = bound.slack_user_id AND access.place = ${row}.identifier AND access.visible
    WHERE bound.source_id = ${row}.source_id
  ))`;
const dm = (
  row: string,
) => `(${row}.type = 'dm' AND ${row}.externally_shared IS NOT 1
  AND ${readable(row)}
  AND EXISTS (
    SELECT 1 FROM slack_connections AS bound
    JOIN source_accounts AS viewer ON viewer.source_id = bound.source_id
      AND viewer.identifier = bound.slack_user_id AND viewer.home_workspace = bound.workspace_id
    JOIN source_accounts AS peer ON peer.source_id = bound.source_id
      AND peer.identifier = ${row}.dm_peer AND peer.home_workspace = bound.workspace_id
    WHERE bound.source_id = ${row}.source_id
  ))`;
const home = (row: string) => `EXISTS (
  SELECT 1 FROM slack_connections AS bound
  WHERE bound.source_id = ${row}.source_id AND bound.workspace_id = ${row}.home_workspace
)`;
const provedAccount = (row: 'OLD' | 'account') => `EXISTS (
  SELECT 1 FROM slack_connections AS bound
  LEFT JOIN source_accounts AS viewer ON viewer.source_id = bound.source_id
    AND viewer.identifier = bound.slack_user_id
  WHERE bound.source_id = ${row}.source_id AND bound.workspace_id = ${row}.home_workspace
    AND (${row}.identifier = bound.slack_user_id OR viewer.home_workspace = bound.workspace_id)
)`;
const grant = (row: string) =>
  `'emoji:read' IN (SELECT value FROM json_each(${row}.granted_scopes))`;

export function trackEmojiProof({ db }: DatabaseTransaction) {
  db.run(sql`CREATE TEMP TABLE preview_emoji_lost (
    kind TEXT NOT NULL, source_id TEXT NOT NULL, identifier TEXT NOT NULL,
    PRIMARY KEY (kind, source_id, identifier)
  ) WITHOUT ROWID`);
  const mark = (kind: string, identifier = 'OLD.identifier') =>
    `INSERT OR IGNORE INTO preview_emoji_lost VALUES ('${kind}', OLD.source_id, ${identifier});`;
  const enabled = `EXISTS (SELECT 1 FROM slack_emoji_refresh
    WHERE source_id = OLD.source_id AND granted AND usable_list)`;
  const tag = (
    name: string,
    table: string,
    op: string,
    predicate: string,
    effect: string,
  ) =>
    db.run(
      sql.raw(`CREATE TEMP TRIGGER preview_emoji_${name} AFTER ${op} ON main.${table}
      WHEN ${predicate} BEGIN ${effect} END`),
    );
  tag(
    'place_workspace_loss',
    'source_places',
    'UPDATE OF externally_shared',
    `OLD.externally_shared = 0 AND NEW.externally_shared IS NOT 0
      AND ${enabled} AND ${readable('OLD')}`,
    mark('workspace'),
  );
  tag(
    'place_dm_loss',
    'source_places',
    'UPDATE OF externally_shared, type, dm_peer',
    `(OLD.type IS NOT NEW.type OR OLD.dm_peer IS NOT NEW.dm_peer
      OR (OLD.externally_shared IS NOT 1 AND NEW.externally_shared IS 1))
      AND ${enabled} AND ${dm('OLD')} AND NOT ${dm('NEW')}`,
    mark('dm'),
  );
  tag(
    'home_loss',
    'source_accounts',
    'UPDATE OF home_workspace',
    `OLD.home_workspace IS NOT NEW.home_workspace AND ${enabled}
      AND ${provedAccount('OLD')} AND NOT ${home('NEW')}`,
    mark('home'),
  );
  // Account deletion, place removal, binding and ordinary access losses
  // already take the existing hard body/reference withdrawal path.
  tag(
    'grant_loss',
    'slack_connections',
    'UPDATE OF granted_scopes',
    `OLD.granted_scopes IS NOT NEW.granted_scopes AND ${grant('OLD')} AND NOT ${grant('NEW')}`,
    mark('grant', "''"),
  );

  const wake =
    'UPDATE slack_emoji_refresh SET reconcile=1 WHERE source_id=NEW.source_id AND granted AND NOT reconcile;';
  tag(
    'place_gain',
    'source_places',
    'UPDATE OF externally_shared, type, dm_peer',
    `NEW.type = 'dm' AND NEW.externally_shared IS NOT 1
      AND (OLD.type IS NOT NEW.type OR OLD.dm_peer IS NOT NEW.dm_peer OR OLD.externally_shared = 1)`,
    wake,
  );
  tag(
    'home_gain',
    'source_accounts',
    'UPDATE OF home_workspace',
    `OLD.home_workspace IS NOT NEW.home_workspace AND ${home('NEW')}`,
    wake,
  );
  tag('new_home', 'source_accounts', 'INSERT', home('NEW'), wake);
  tag(
    'new_dm',
    'source_places',
    'INSERT',
    "NEW.type = 'dm' AND NEW.dm_peer IS NOT NULL AND NEW.externally_shared IS NOT 1",
    wake,
  );
  tag('new_access', 'source_place_access', 'INSERT', 'NEW.visible', wake);
  tag(
    'access_gain',
    'source_place_access',
    'UPDATE OF visible',
    'NEW.visible AND NOT OLD.visible',
    wake,
  );
}

export function finishEmojiProof({ db }: DatabaseTransaction) {
  if (!db.get(sql`SELECT 1 FROM temp.preview_emoji_lost LIMIT 1`)) return false;
  // An intermediate observation that restores proof before commit did not
  // withdraw it. Revisit only the exact facts changed by this transaction.
  const lost = db.get(
    sql.raw(`
    SELECT 1 FROM temp.preview_emoji_lost AS loss
    WHERE CASE loss.kind
      WHEN 'workspace' THEN NOT EXISTS (
        SELECT 1 FROM source_places AS place
        WHERE place.source_id = loss.source_id AND place.identifier = loss.identifier
          AND place.externally_shared = 0 AND ${readable('place')}
      )
      WHEN 'dm' THEN NOT EXISTS (
        SELECT 1 FROM source_places AS place
        WHERE place.source_id = loss.source_id AND place.identifier = loss.identifier AND ${dm('place')}
      )
      WHEN 'home' THEN NOT EXISTS (
        SELECT 1 FROM source_accounts AS account
        WHERE account.source_id = loss.source_id AND account.identifier = loss.identifier AND ${provedAccount('account')}
      )
      WHEN 'grant' THEN NOT EXISTS (
        SELECT 1 FROM slack_connections AS bound
        WHERE bound.source_id = loss.source_id AND ${grant('bound')}
      )
    END LIMIT 1
  `),
  );
  db.run(sql`DELETE FROM temp.preview_emoji_lost`);
  if (lost)
    db.run(
      sql`UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1`,
    );
  return !!lost;
}
