import { routes, streamEvent } from '@accomplice/contract';
import {
  builtinDefinition,
  builtinKeys,
  groupId,
  groupingBasis,
  viewGroupsChanged,
  viewOwner,
} from '@accomplice/views';
import { createAttentionLive } from './attention-live.js';
import { LiveProviders } from './live/providers.js';
import { renderBatch } from './live/replay.js';
import { liveCatalog } from './view-reads.js';
import Sqlite from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { sql } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import * as conversations from '@accomplice/conversations';
import {
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  browseInputPage,
  browseInputRevision,
  readLogHead,
} from '@accomplice/store';
import { BrowseProofBasis } from './browse-proof-basis.js';
import { prepareConversationRead } from './view-rest.js';
import { RestBody } from './live/rest-body.js';
import { encodeMarker } from './live/marker.js';
import type { ReadDatabase } from '@accomplice/store';

const viewer = 'UFIXTURE';
const address = 'a'.repeat(43);
const unrelated = 'z'.repeat(43);
const proof = (materialRef: string) =>
  JSON.stringify([
    [
      {
        materialRef,
        observedVersion: 1,
        accessEpoch: 0,
      },
    ],
  ]);
const material = (ref: string) => `('${ref}',1,1)`;
const itemId = 'r-' + address;
const summaryRef = 'property:conversation:' + itemId + ':summary';
const supportLoss = `DELETE FROM supporting_material WHERE property_ref='${summaryRef}' AND material_ref='source-message:m'`;
const bodySentinel = 'Synthetic first body';
const summarySentinel = 'Synthetic supported summary';

function payload(db: ReadDatabase, basis?: BrowseProofBasis, preview?: string) {
  const body = new RestBody();
  const { databaseId, head } = readLogHead(db);
  const read = prepareConversationRead(
    () => db,
    body,
    'local-all',
    encodeMarker(databaseId, head),
    false,
    preview,
    undefined,
    undefined,
    undefined,
    basis,
  );
  while (!read.steps.next().done) {
    /* fresh payload authorization */
  }
  const assembly = body.assemble();
  for (;;) {
    const next = assembly.next();
    if (next.done)
      return (
        preview
          ? routes.getItemPreview.responses[200].schema
          : routes.getViewSnapshot.responses[200].schema
      ).parse(JSON.parse(next.value.toString()));
  }
}

function fixture() {
  const path = mkdtempSync(join(tmpdir(), 'accomplice-browse-keys-'));
  const filename = join(path, 'test.sqlite');
  const owner = new ApplicationDatabase(filename);
  owner.migrate();
  registerSourceChanges(owner);
  owner.transaction((tx) => {
    writeSlackConnection(
      tx,
      's',
      {
        workspaceId: 'TFIXTURE',
        workspaceName: 'Fixture',
        workspaceDomain: 'fixture',
        appId: 'AFIXTURE',
        grantedScopes: [],
        slackUserId: viewer,
        slackUserDisplayName: null,
      },
      1,
      false,
    );
    writeSourceHealth(tx, 's', initialHealth(1), 1);
    tx.db.run(
      sql.raw(`
      INSERT INTO source_place_access(source_id,place,viewer,visible,source_version)
      VALUES ('s','C','UFIXTURE',1,'{}')
    `),
    );
    tx.db.run(
      sql.raw(`
      INSERT INTO source_places(id,source_id,identifier,source_version,material_version,type,name)
      VALUES ('p','s','C','{}',1,'channel','Fixture')
    `),
    );
    tx.db.run(
      sql.raw(`
      INSERT INTO source_messages(id,source_id,identifier,source_version,material_version,place_id,
        timestamp,source_time_ms,text,mentions,links,reactions,attachment_names,deleted)
      VALUES ('m','s','native','{}',1,'C','1.000001',1,'Invented','[]','[]','[]','[]',0)
    `),
    );
    tx.db.run(
      sql.raw(`
      INSERT INTO source_accounts(id,source_id,identifier,source_version,material_version,kind)
      VALUES ('a','s','UACCOUNT','{}',1,'person')
    `),
    );
    tx.db.run(
      sql.raw(`
      INSERT INTO source_evidence(id,source_id,subject_source_id,subject_identifier,subject_kind,
        fact_key,visibility,source_version,assertion,current)
      VALUES ('e','s','s','C','work-item','group',
        '{"viewer":"UFIXTURE","place":{"identifier":"C","sourceId":"s"}}','{}',
        '{"state":"asserted","value":{"kind":"grouping"}}',1)
    `),
    );
    tx.db.run(
      sql.raw(`
      INSERT INTO material_state(material_ref,current_version,accessible) VALUES
        ${[
          'source-message:m',
          'source-place:p',
          'source-evidence:e',
          'source-account:a',
          'participant-account-access:a',
          'participant-view:a',
          'parent',
        ]
          .map(material)
          .join(',')}
    `),
    );
  });
  const raw = new Sqlite(filename);
  return {
    owner,
    raw,
    path,
    close() {
      raw.close();
      owner.close();
      rmSync(path, { recursive: true, force: true });
    },
  };
}

test('P1–P12 and G1–G5: reused placement agrees with current proof and fresh payload authorization', () => {
  const f = fixture();
  try {
    const save = f.raw.prepare('INSERT INTO views VALUES (?,?,?,?)');
    for (const key of builtinKeys) {
      const { id, ...definition } = builtinDefinition(viewOwner, key);
      save.run(
        id,
        viewOwner,
        key,
        JSON.stringify(
          key === 'all'
            ? {
                ...definition,
                rowProperties: ['summary'],
                pinnedPreviewProperties: ['summary'],
              }
            : definition,
        ),
      );
    }
    f.raw.exec(`
      INSERT INTO view_projection_state VALUES ('local-all',1,0,0);
      INSERT INTO source_messages(id,source_id,identifier,source_version,material_version,place_id,
        timestamp,source_time_ms,text,mentions,links,reactions,attachment_names,deleted)
      VALUES ('backup','s','native-2','{}',1,'C','2.000001',2,'Backup','[]','[]','[]','[]',0);
      INSERT INTO source_message_bodies VALUES ('m','${bodySentinel}','{}'), ('backup','Synthetic backup body','{}');
      INSERT INTO property_values_shared(item_kind,item_id,property_name,state,value_json,value_version)
      VALUES ('conversation','${itemId}','summary','set','"${summarySentinel}"',1);
      INSERT INTO property_provenance VALUES ('shared','${summaryRef}',1,'base','model',
        '{"task":"conversation-properties","provider":"fixture","model":"fixture","profileId":"fixture","profileRevision":1}',0,2);
      INSERT INTO material_state(material_ref,current_version,accessible,content_version)
      VALUES ('${summaryRef}',1,1,1), ('conversation-row:${itemId}',1,1,NULL);
      INSERT INTO supporting_material VALUES
        ('shared','${summaryRef}',1,'base','conversation-row:${itemId}','direct',1,NULL,0),
        ('shared','${summaryRef}',1,'base','source-message:m','direct',1,NULL,0);
    `);
    const copy = join(f.path, 'basis.sqlite');
    f.raw.prepare('VACUUM INTO ?').run(copy);
    const compact = new Sqlite(copy);
    compact.pragma('journal_mode = DELETE');
    const original = compact.serialize();
    compact.close();
    const scenarios: [string, string, string, boolean, 'fence'?][] = [
      [
        'P1/P8 grant denial',
        'source-message:m',
        'UPDATE source_place_access SET visible=0',
        false,
      ],
      [
        'P1 grant deleted',
        'source-place:p',
        'DELETE FROM source_place_access',
        false,
      ],
      [
        'P2/P3 place evidence removed',
        'source-place:p',
        'UPDATE source_places SET removed=1',
        false,
      ],
      [
        'P3 place type unknown',
        'source-place:p',
        "UPDATE source_places SET type='unknown'",
        false,
      ],
      [
        'P4 accepted deletion with a permission reconciliation fence',
        'source-message:m',
        "UPDATE source_messages SET deleted=1 WHERE id='m'",
        true,
        'fence',
      ],
      [
        'P5 message disappeared',
        'source-message:m',
        "DELETE FROM source_messages WHERE id='m'",
        false,
      ],
      [
        'P5 wrong source',
        'source-message:m',
        "UPDATE source_messages SET source_id='other' WHERE id='m'",
        false,
      ],
      [
        'P5 denied destination',
        'source-message:m',
        "UPDATE source_messages SET place_id='D' WHERE id='m'",
        false,
      ],
      [
        'P6 quiet material denial',
        'source-message:m',
        "UPDATE material_state SET accessible=0 WHERE material_ref='source-message:m'",
        false,
      ],
      [
        'P6 missing parent',
        'source-message:m',
        "UPDATE material_state SET visibility_ref='missing' WHERE material_ref='source-message:m'",
        false,
      ],
      [
        'P7 source unbound',
        'participant-view:a',
        "UPDATE slack_connections SET slack_user_id='UOTHER'; UPDATE conversation_projected_rows SET viewer='UOTHER'",
        true,
        'fence',
      ],
      [
        'P9 evidence removed',
        'source-evidence:e',
        'DELETE FROM source_evidence',
        false,
      ],
      [
        'P9 wrong viewer',
        'source-evidence:e',
        "UPDATE source_evidence SET visibility=json_set(visibility,'$.viewer','UOTHER')",
        false,
      ],
      [
        'P9 denied evidence scope',
        'source-evidence:e',
        "UPDATE source_evidence SET visibility=json_set(visibility,'$.place.identifier','D')",
        false,
      ],
      [
        'P10 account removed',
        'source-account:a',
        'DELETE FROM source_accounts',
        false,
      ],
      [
        'P10 absent bound grant becomes denial',
        'participant-account-access:a',
        "INSERT INTO source_account_access (account_id,viewer,visible,source_version) VALUES ('a','UFIXTURE',0,'{}')",
        false,
      ],
      [
        'P10 absent local grant becomes denial',
        'source-account:a',
        "INSERT INTO source_account_access (account_id,viewer,visible,source_version) VALUES ('a','local',0,'{}')",
        false,
      ],
      [
        'P10 permit epoch changes while visible',
        'participant-account-access:a',
        "UPDATE material_state SET access_epoch=1 WHERE material_ref='participant-account-access:a'",
        false,
      ],
      [
        'P11 observed property support withdrawal with a live fence',
        'source-message:m',
        supportLoss,
        true,
        'fence',
      ],
      [
        'P12 malformed candidate',
        'source-message:m',
        "UPDATE conversation_projected_rows SET explanations='{}'",
        false,
      ],
      [
        'P12 empty bundle',
        'source-message:m',
        "UPDATE conversation_projected_rows SET explanations='[[]]'",
        false,
      ],
      [
        'P12 oversized proof',
        'source-message:m',
        "UPDATE conversation_projected_rows SET explanations=json_array(printf('%070000d',1))",
        false,
      ],
      [
        'G1 message-only visibility survives metadata loss',
        'source-message:m',
        'UPDATE source_places SET removed=1',
        true,
      ],
      [
        'G2 visible tombstone',
        'source-message:m',
        "UPDATE source_messages SET deleted=1 WHERE id='m'",
        true,
      ],
      [
        'G3 missing original',
        'source-message:m',
        "UPDATE source_messages SET original_missing=1 WHERE id='m'",
        true,
      ],
      [
        'G5 silent field support-edge loss leaves placement but not the unsupported field',
        'source-message:m',
        supportLoss,
        true,
      ],
      [
        'G4 old readable grouping fact',
        'source-evidence:e',
        'UPDATE source_evidence SET current=0',
        true,
      ],
      [
        'Readable edit',
        'source-message:m',
        "UPDATE source_messages SET material_version=2,text='Another invented message'; UPDATE material_state SET current_version=2 WHERE material_ref='source-message:m'",
        true,
      ],
      [
        'Retained grant on private place',
        'source-place:p',
        "UPDATE source_places SET type='private-channel'",
        true,
      ],
    ];
    for (const [name, ref, change, authorized, fence] of scenarios) {
      const raw = new Sqlite(original);
      raw.pragma('foreign_keys = OFF');
      const db = drizzle(raw);
      try {
        raw
          .prepare(
            'INSERT INTO conversation_projected_rows(viewer,address,born,explanations) VALUES (?,?,1,?)',
          )
          .run(viewer, address, proof(ref));
        raw.exec(`
          INSERT INTO conversation_projected_members VALUES
            ('${viewer}','m','${address}',0,NULL),
            ('${viewer}','backup','${address}',1,NULL);
          INSERT INTO view_membership VALUES ('local-all','conversation','${itemId}',0,1);
        `);
        const basis = new BrowseProofBasis();
        const provider = createAttentionLive();
        const check = () => {};
        basis.require(db, 'directory', check, false);
        provider.read(db, check).visibility.provePlacements!();
        const { databaseId, head } = readLogHead(db);
        if (name.startsWith('G5'))
          expect(JSON.stringify(payload(db, basis)), name).toContain(
            summarySentinel,
          );
        expect(() => raw.exec(change), name).not.toThrow();
        expect(readLogHead(db).head, name).toBe(head);
        const binding = conversations.currentConversationBinding(db)!;
        const oracle = () =>
          conversations.assertBrowsePlacements(db, binding, () => {});
        const cached = () => basis.require(db, 'placement', () => {}, false);
        if (authorized) {
          expect(oracle, name).not.toThrow();
          expect(cached, name).not.toThrow();
        } else {
          expect(oracle, name).toThrow(conversations.UnprovedBrowseProjection);
          expect(cached, name).toThrow(conversations.UnprovedBrowseProjection);
        }
        if (fence) {
          // The writer fixtures exercise the origins of these committed
          // fences. A successful cached proof must not admit bytes past one.
          raw
            .prepare('INSERT INTO change_log VALUES (?,1,?,?,?,?,0,0,?)')
            .run(
              head + 1,
              'views.fenced',
              'conversation',
              viewOwner,
              '["local-all"]',
              '{}',
            );
          raw.prepare('UPDATE meta SET change_log_head=?').run(head + 1);
          const rendered = renderBatch(
            db,
            new LiveProviders([{ ...provider, ready: () => true }]),
            new Set(['local-all']),
            { databaseId, position: head },
            true,
            100,
            check,
            true,
          );
          expect(rendered.reason, name).toBe('not-replayable');
          expect(rendered.frames, name).toBe(1);
        } else if (authorized) {
          const snapshot = payload(db, basis);
          expect(snapshot, name).toEqual(payload(db));
          if ('items' in snapshot)
            expect(
              provider.read(db, check).view('local-all').snapshot(),
              name,
            ).toEqual(snapshot.items);
          if (name.startsWith('G')) {
            const preview = JSON.stringify(payload(db, undefined, itemId));
            if (name.startsWith('G2') || name.startsWith('G3')) {
              expect(preview, name).not.toContain(bodySentinel);
              expect(JSON.stringify(snapshot), name).not.toContain(
                bodySentinel,
              );
            } else {
              expect(preview, name).toContain(bodySentinel);
            }
            if (name.startsWith('G5')) {
              expect(preview, name).not.toContain(summarySentinel);
              expect(JSON.stringify(snapshot), name).not.toContain(
                summarySentinel,
              );
            }
          }
        } else {
          expect(
            () => provider.read(db, check).view('local-all').snapshot(),
            name,
          ).toThrow(conversations.UnprovedBrowseProjection);
        }
      } finally {
        raw.close();
      }
    }
  } finally {
    f.close();
  }
});

test('cross-connection keys roll back, follow parents, and force a full proof on a gap', () => {
  const f = fixture();
  const write = f.raw.prepare(
    'INSERT INTO conversation_projected_rows(viewer,address,born,explanations) VALUES (?,?,1,?)',
  );
  try {
    write.run(viewer, address, proof('source-message:m'));
    write.run(viewer, unrelated, '[]');
    f.raw.exec(
      "UPDATE material_state SET visibility_ref='parent' WHERE material_ref='source-message:m'",
    );
    const basis = new BrowseProofBasis();
    const check = () =>
      f.owner.readCommitted((db) =>
        basis.require(db, 'placement', () => {}, false),
      );
    check();
    const readRevision = () => f.owner.readCommitted(browseInputRevision)!;
    const before = readRevision();
    f.raw.exec(
      "BEGIN; UPDATE material_state SET accessible=0 WHERE material_ref='parent'; ROLLBACK",
    );
    expect(readRevision()).toBe(before);
    check();

    const changed = vi.spyOn(conversations, 'proveBrowsePlacement');
    try {
      f.raw.exec(
        "UPDATE material_state SET current_version=2 WHERE material_ref='participant-view:a'",
      );
      check();
      expect(changed).not.toHaveBeenCalled();
      f.raw.exec(
        "UPDATE material_state SET accessible=0 WHERE material_ref='parent'",
      );
      expect(check).toThrow(conversations.UnprovedBrowseProjection);
      expect(changed.mock.calls.map((call) => call[2])).toEqual([address]);
      f.raw.exec(
        "UPDATE material_state SET accessible=1 WHERE material_ref='parent'",
      );
      check();
      const start = readRevision();
      f.raw.exec(`
        WITH RECURSIVE seq(n) AS (
          VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<8193
        )
        INSERT INTO material_state(material_ref,current_version,accessible)
        SELECT 'synthetic:' || n, 1, 1 FROM seq;
      `);
      expect(readRevision() - start).toBe(8193n);
      expect(
        f.owner.readCommitted((db) =>
          browseInputPage(db, start, readRevisionUnsafe(db)),
        ),
      ).toBeUndefined();
      expect(
        f.raw.prepare('SELECT count(*) AS n FROM browse_input_changes').get(),
      ).toEqual({ n: 8192 });
      changed.mockClear();
      check();
      expect(changed.mock.calls.map((call) => call[2])).toEqual([address]);
    } finally {
      changed.mockRestore();
    }
  } finally {
    f.close();
  }
});
function readRevisionUnsafe(db: Parameters<typeof browseInputRevision>[0]) {
  return browseInputRevision(db)!;
}

test('placement checks and writer keys do not grow with unrelated members or joins', () => {
  const f = fixture();
  const check = () => {};
  try {
    const copy = join(f.path, 'scale.sqlite');
    f.raw.prepare('VACUUM INTO ?').run(copy);
    const compact = new Sqlite(copy);
    compact.pragma('journal_mode = DELETE');
    const original = compact.serialize();
    compact.close();
    for (const [total, joined] of [
      [1000, 100],
      [1000, 1000],
      [5000, 1000],
    ] as const) {
      const raw = new Sqlite(original);
      try {
        const db = drizzle(raw);
        raw.exec(`
          CREATE TEMP TABLE seed(n INTEGER, address TEXT, message TEXT);
          WITH RECURSIVE nums(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM nums WHERE n < ${total})
          INSERT INTO seed SELECT n, printf('%043d',n), 'message-' || n FROM nums;
          BEGIN;
          INSERT INTO source_messages(id,source_id,identifier,source_version,material_version,place_id,
            timestamp,source_time_ms,text,mentions,links,reactions,attachment_names,deleted)
          SELECT message,'s',message,'{}',1,'C','1.000001',1,NULL,'[]','[]','[]','[]',0 FROM seed;
          INSERT INTO conversation_projected_rows(viewer,address,born,explanations)
          SELECT 'UFIXTURE',address,1,CASE WHEN n <= ${joined}
            THEN '${proof('participant-view:a')}' ELSE '[]' END FROM seed;
          INSERT INTO conversation_projected_members(viewer,address,message_id,ordinal)
          SELECT 'UFIXTURE',address,message,0 FROM seed;
          INSERT INTO views VALUES ('local-all','local','all','{}');
          INSERT INTO view_membership(view_id,item_kind,item_id,ordinal,unread)
          SELECT 'local-all','conversation','r-' || address,n,1 FROM seed;
          COMMIT;
        `);
        const basis = new BrowseProofBasis();
        basis.require(db, 'directory', check, false);
        const first = '1'.padStart(43, '0');
        const checked = vi.spyOn(conversations, 'proveBrowsePlacement');
        const counts = () => basis.count(db, 'local-all', check, () => false);
        try {
          const opened = browseInputRevision(db)!;
          raw
            .prepare('UPDATE view_membership SET unread=0 WHERE item_id=?')
            .run('r-' + first);
          basis.require(db, 'directory', check, true);
          expect(counts()).toEqual({ total, unread: total - 1 });
          expect(checked).not.toHaveBeenCalled();
          expect(browseInputRevision(db)! - opened).toBe(1n);
          const result = browseInputRevision(db)!;
          raw
            .prepare(
              'UPDATE conversation_projected_rows SET explanations=? WHERE address=?',
            )
            .run(proof('source-message:m'), first);
          basis.require(db, 'directory', check, true);
          expect(checked.mock.calls.map((call) => call[2])).toEqual([first]);
          expect(browseInputRevision(db)! - result).toBe(1n);
          expect(counts()).toEqual({ total, unread: total - 1 });
          if (total === 5000) largeGroups(raw, first);
        } finally {
          checked.mockRestore();
        }
      } finally {
        raw.close();
      }
    }
  } finally {
    f.close();
  }
});

test('a known oversized burst carries completed proof forward and only restarts touched work', () => {
  const f = fixture();
  try {
    const addresses = Array.from({ length: 80 }, (_, i) =>
      String(i + 1).padStart(43, '0'),
    );
    const insert = f.raw.prepare(
      'INSERT INTO conversation_projected_rows(viewer,address,born,explanations) VALUES (?,?,1,?)',
    );
    const rewrite = f.raw.prepare(
      'UPDATE conversation_projected_rows SET explanations=? WHERE address=?',
    );
    const basis = new BrowseProofBasis();
    f.raw.transaction(() => {
      for (const id of addresses)
        insert.run(viewer, id, proof('participant-view:a'));
    })();
    const step = (allowScan = true) =>
      f.owner.readCommitted((db) =>
        basis.step(db, 'placement', () => {}, allowScan),
      );
    while (!step()) {
      /* drive bounded proof */
    }
    const checked = vi.spyOn(conversations, 'proveBrowsePlacement');
    try {
      f.raw.transaction(() => {
        for (const id of addresses) rewrite.run(proof('source-message:m'), id);
      })();
      expect(step(false)).toBe(false);
      const first = checked.mock.calls[0]![2];
      const done = checked.mock.calls.length;
      expect(done).toBeGreaterThan(0);
      f.raw.transaction(() => {
        rewrite.run(proof('source-place:p'), first);
        rewrite.run(proof('source-account:a'), addresses.at(-1));
      })();
      expect(step()).toBe(false);
      expect(checked.mock.calls.length).toBeGreaterThan(done);
      f.raw.transaction(() => {
        rewrite.run(proof('participant-view:a'), first);
      })();
      while (!step()) {
        /* drive bounded proof */
      }
      const proved = checked.mock.calls.map((call) => call[2]);
      expect(proved.filter((id) => id !== first)).toHaveLength(
        addresses.length - 1,
      );
      expect(proved.filter((id) => id === first)).toHaveLength(2);
    } finally {
      checked.mockRestore();
    }
  } finally {
    f.close();
  }
});

function largeGroups(raw: Sqlite.Database, first: string) {
  const db = drizzle(raw);
  const view = 'local-all';
  const property = 'importance';
  const pending = groupId(property, ['pending']);
  const empty = groupId(property, ['empty']);
  const basis = groupingBasis(liveCatalog.get(property)!, Date.now(), 'UTC');
  raw.prepare('UPDATE views SET definition_json=? WHERE id=?').run(
    JSON.stringify({
      ...builtinDefinition(viewOwner, 'all'),
      group: property,
    }),
    view,
  );
  raw.prepare('INSERT INTO view_groups VALUES (?,?,0)').run(view, pending);
  raw.prepare('INSERT INTO view_groups VALUES (?,?,1)').run(view, empty);
  raw
    .prepare(
      `
    INSERT INTO view_group_membership(view_id,group_id,item_kind,item_id,ordinal)
    SELECT view_id, CASE WHEN ordinal<=2500 THEN ? ELSE ? END, item_kind,item_id,ordinal
    FROM view_membership WHERE view_id=?
  `,
    )
    .run(pending, empty, view);
  const provider = createAttentionLive();
  const providers = new LiveProviders([{ ...provider, ready: () => true }]);
  // Cold proof is built before the patch, just as for an active stream.
  while (!providers.continueProof(db, 'directory', () => {})) {
    /* warm the proof */
  }
  for (const overlap of [false, true]) {
    if (overlap) {
      raw
        .prepare(
          'DELETE FROM view_group_membership WHERE view_id=? AND group_id=?',
        )
        .run(view, empty);
      raw
        .prepare(
          `
      INSERT INTO view_group_membership(view_id, group_id, item_kind, item_id, ordinal)
      SELECT view_id, ?, item_kind, item_id, ordinal FROM view_membership
      WHERE view_id=? AND ordinal > 1000 AND ordinal<=3500
    `,
        )
        .run(empty, view);
    }
    const { databaseId, head } = readLogHead(db);
    const replacements = [pending, empty];
    const data = {
      view,
      replacements,
      affectedRefs: ['r-' + first],
      headings: [],
      removed: [],
      proof: 'scoped',
      property,
      basis,
    };
    raw
      .prepare('INSERT INTO change_log VALUES (?,1,?,?,?,?,0,0,?)')
      .run(
        head + 1,
        viewGroupsChanged,
        'conversation',
        view,
        JSON.stringify([view]),
        JSON.stringify(data),
      );
    raw.prepare('UPDATE meta SET change_log_head=?').run(head + 1);
    const before = process.threadCpuUsage();
    const result = renderBatch(
      db,
      providers,
      new Set([view]),
      {
        databaseId,
        position: head,
      },
      false,
      1000,
      () => {},
      true,
    );
    const { user, system } = process.threadCpuUsage(before);
    expect(result.reason).toBeUndefined();
    const events = result.data
      .trim()
      .split('\n\n')
      .map((frame) => streamEvent.parse(JSON.parse(frame.slice(6))));
    const groups = events.find((event) => event.type === 'view-groups');
    expect(groups?.order).toEqual(replacements);
    expect(groups?.replacements.map(({ count }) => count)).toEqual([
      2500, 2500,
    ]);
    const ids = Array.from(
      { length: 5000 },
      (_, i) => 'r-' + String(i + 1).padStart(43, '0'),
    );
    expect(
      groups?.replacements.flatMap(({ items }) => items.map(({ id }) => id)),
    ).toEqual(
      overlap ? [...ids.slice(0, 2500), ...ids.slice(1000, 3500)] : ids,
    );
    expect(events.at(-1)?.type).toBe('caught-up');
    console.info('Browse synthetic 5000-ID replacement', {
      overlap,
      groupMs: result.groupMs,
      cpuMs: (user + system) / 1000,
    });
  }
}
