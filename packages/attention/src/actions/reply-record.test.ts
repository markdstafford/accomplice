import type { AttentionMatch } from '@accomplice/contract';
import {
  Conversations,
  currentConversationBinding,
  registerConversationTuning,
  rowItemId,
} from '@accomplice/conversations';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
  type MessageVersion,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import { eq, sql } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { AttentionActions } from './commands.js';
import { lastOpenedAt } from './last-opened.js';
import { attentionActionReadable, readAttentionHistory } from './record.js';
import {
  attentionActions as actions,
  attentionActionMembers as members,
  type Snapshot,
} from './schema.js';
import * as scopes from './scopes.js';

const viewer = 'U1';
const sourceId = 'test-source';
const identity = (identifier: string) => ({ sourceId, identifier });
const now = () => 1_000_000;
const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) close();
});

const supportRef = 'fixture:judgment-only';
function fixture(path = ':memory:', through?: number) {
  const db = new ApplicationDatabase(path, now);
  cleanup.push(() => db.close());
  db.migrate(undefined, through);
  registerSourceChanges(db);
  db.changeLog.registerKind('fixture.reply', {});
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs);
  properties.registerItemKind(
    'participant',
    ({ itemId }) => 'participant:' + itemId,
  );
  const records = new CommonRecords(db, properties, jobs);
  const namespaces = new NamespaceRegistry();
  registerConversationTuning(namespaces);
  const formation = new Conversations(
    db,
    jobs,
    records,
    properties,
    new ConfigurationStore(db, namespaces),
    () => undefined,
    now,
    undefined,
    {
      priority: () => 0,
      modelConfigured: () => false,
      generate: async () => {
        throw new Error('Unexpected model');
      },
    },
  );
  formation.initialize();
  properties.seal();
  if (!db.read(currentConversationBinding))
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'W1',
          workspaceName: 'Synthetic',
          workspaceDomain: 'synthetic',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'A1',
          grantedScopes: [],
        },
        now(),
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(now()), now());
      properties.materialAccessGained(tx, [supportRef]);
      properties.materialChanged(tx, supportRef, 1);
    });
  function access(place: string, visible: boolean, sequence: number) {
    db.transaction((tx) =>
      records.access(
        tx,
        {
          place: identity(place),
          viewer,
          visible,
          sourceVersion: { kind: 'snapshot', sequence },
        },
        now(),
      ),
    );
  }
  function channel(place: string) {
    access(place, true, 1);
    db.transaction((tx) =>
      records.place(
        tx,
        {
          ...identity(place),
          type: 'channel',
          name: place,
          link: null,
          sourceVersion: { kind: 'snapshot', sequence: 1 },
        },
        now(),
        viewer,
      ),
    );
  }
  let extraSupport = false;
  const project = vi.fn(
    (
      tx: DatabaseTransaction,
      binding: NonNullable<ReturnType<typeof currentConversationBinding>>,
      scope: scopes.Scope,
    ): Snapshot => {
      const match: AttentionMatch = {
        ruleId: 'test-item-rule',
        name: 'Test item rule',
        scope: 'item',
        askId: null,
        effect: { importanceRaise: 'high' },
        status: 'applied',
        outcomes: { importanceRaise: 'applied' },
        evidence: scope.ids.map((id) => ({ kind: 'message', id })),
      };
      // Include a growing ask-scoped match list as well as an item match whose
      // citations grow with the discussion. The two why lanes may share a rule.
      const asks: AttentionMatch[] = scope.ids.map((id) => ({
        ruleId: 'test-ask-rule',
        name: 'Test ask rule',
        scope: 'ask',
        askId: id,
        effect: { attentionRaise: 'input' },
        status: 'capped',
        outcomes: { attentionRaise: 'capped' },
        evidence: [
          { kind: 'ask', id },
          { kind: 'message', id },
        ],
      }));
      return {
        itemId: scope.itemId,
        members: scope.ids,
        support: extraSupport
          ? [
              ...scope.support,
              properties.captureLastKnownMaterial(tx, supportRef),
            ]
          : scope.support,
        detail: {
          itemId: scope.itemId,
          lastOpenedAt:
            through === undefined
              ? lastOpenedAt(tx.db, binding, scope.ids)
              : null,
          state: 'set',
          attention: 'watch',
          importance: 'high',
          scopeVersion: scopes.scopeVersion(tx.db, binding, scope),
          suppressed: false,
          breakthrough: null,
          partsMarkedEarlier: null,
          checking: false,
          activeChoice: null,
          headline: 'Test item rule',
          topAsk: null,
          why: {
            matches: [match, ...asks],
            importanceMatches: [match],
            choice: null,
            corrections: null,
            checking: false,
            model: [],
          },
        },
      };
    },
  );
  const changed = (tx: DatabaseTransaction, itemId: string) =>
    tx.recordChange({
      kind: 'fixture.reply',
      subjectKind: 'conversation',
      subjectId: itemId,
      data: {},
    });
  const writer = new AttentionActions(db, properties, {
    now,
    prepare: () => true,
    observed: () => undefined,
    changed,
    project,
  });
  function post(
    tx: DatabaseTransaction,
    place: string,
    second: number,
    own = false,
    accept = true,
    version: MessageVersion = { kind: 'original', observation: 1 },
  ) {
    const timestamp = second + '.000000';
    const { id } = records.message(
      tx,
      {
        ...identity(place + '/' + timestamp),
        place: identity(place),
        timestamp,
        sourceTime: second * 1000,
        parent: null,
        link: null,
        sourceVersion: version,
        author: identity(own ? viewer : 'U2'),
        markup: {
          text: version.kind === 'edited' ? 'edited' : 'synthetic',
          mentions: [],
          links: [],
          references: [],
        },
      },
      now(),
      viewer,
    );
    if (own && accept) writer.acceptMessage(tx, id);
    return id;
  }
  const item = (id: string) => rowItemId(formation.addressOf(id, viewer)!);
  const owner = (id: string) =>
    db.read(
      (db) =>
        db.get<{ id: string }>(
          sql`SELECT conversation_id AS id FROM conversation_membership WHERE message_id = ${id}`,
        )!.id,
    );
  const proof = (id: string) =>
    db.transaction((tx) => [
      [properties.captureMaterial(tx, 'source-message:' + id)],
    ]);
  const read = (reader: ReadDatabase, ids: readonly string[]) =>
    lastOpenedAt(reader, currentConversationBinding(reader)!, ids);
  const opened = (...ids: string[]) => db.read((reader) => read(reader, ids));
  return {
    db,
    formation,
    properties,
    writer,
    channel,
    access,
    project,
    post,
    item,
    owner,
    proof,
    read,
    opened,
    changed,
    withExtraSupport: () => {
      extraSupport = true;
    },
    send: (...args: Tail<Parameters<typeof post>>) =>
      db.transaction((tx) => post(tx, ...args)),
    history: (itemId: string) =>
      db.read((reader) => readAttentionHistory(reader, itemId)),
  };
}
type Tail<T extends unknown[]> = T extends [unknown, ...infer R] ? R : never;

test('compact replies agree with full replies through growth, reshaping, delayed recording, permissions and restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attention-replies-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'db');
  const old = fixture(path, 44);
  old.channel('A');
  const first = old.send('A', 100, true, false);
  const initial = old.item(first);
  const legacyId = 'reply:' + first;
  const legacy = old.db.transaction((tx) => {
    const binding = currentConversationBinding(tx.db)!;
    const scope = scopes.captureScope(tx, old.properties, binding, initial)!;
    const sequence = old.changed(tx, initial);
    const snapshot = old.project(tx, binding, scope);
    snapshot.detail.lastOpenedAt = 100_000;
    const json = JSON.stringify([snapshot]);
    tx.db.run(sql`INSERT INTO attention_actions
      (viewer_id, action_id, source_binding, item_id, kind, method, occurred_at, recorded_at, sequence, snapshots, source_message_id)
      VALUES (${viewer}, ${legacyId}, ${sourceId}, ${initial}, 'reply', 'source', 100000, ${now()}, ${sequence}, ${json}, ${first})`);
    tx.db
      .insert(members)
      .values({
        viewerId: viewer,
        sourceId,
        itemId: initial,
        actionId: legacyId,
        messageId: first,
      })
      .run();
    return json;
  });
  old.db.close();
  let f = fixture(path);
  const oracle = new Map<string, Snapshot>();
  const items = new Set([initial]);
  let prefix = f.opened(first);
  function record(ids: string[]) {
    const snapshot = f.project.mock.results.at(-1)!.value!;
    const rows = f.db
      .read((db) => db.select().from(actions).all())
      .filter(
        ({ sourceMessage }) => sourceMessage && ids.includes(sourceMessage),
      )
      .sort((a, b) => a.sequence - b.sequence);
    expect(rows).toHaveLength(ids.length);
    for (const row of rows) {
      prefix = Math.max(prefix ?? row.occurredAt, row.occurredAt);
      oracle.set(row.actionId, {
        ...snapshot,
        detail: { ...snapshot.detail, lastOpenedAt: prefix },
      });
    }
    items.add(snapshot.itemId);
  }
  function compare(...cohorts: string[][]) {
    const results = (db: ReadDatabase) => ({
      opened: cohorts.map((ids) => f.read(db, ids)),
      history: [...items].map((item) => readAttentionHistory(db, item)),
      readable: [...oracle.keys(), legacyId].map((id) =>
        attentionActionReadable(db, id),
      ),
    });
    const compact = f.db.read(results);
    // Materialize the old writer's representation from the independent
    // projection, not from decoded compact records, for the same live state.
    const rollback = new Error('roll back the full-reply oracle');
    let full: ReturnType<typeof results> | undefined;
    try {
      f.db.transaction((tx) => {
        for (const [actionId, snapshot] of oracle) {
          tx.db
            .update(actions)
            .set({ replyScopeSequence: null, snapshots: [snapshot] })
            .where(eq(actions.actionId, actionId))
            .run();
          for (const messageId of snapshot.members)
            tx.db
              .insert(members)
              .values({
                viewerId: viewer,
                sourceId,
                itemId: snapshot.itemId,
                actionId,
                messageId,
              })
              .run();
        }
        full = results(tx.db);
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    }
    expect(compact).toEqual(full);
    return compact;
  }
  expect(compare([first]).opened).toEqual([100_000]);
  const earlier = f.send('A', 90);
  const later = f.send('A', 110);
  expect(compare([first, earlier, later], [earlier], [later]).opened).toEqual([
    100_000,
    null,
    null,
  ]);
  const reply = f.send('A', 105, true);
  record([reply]);
  const newcomer = f.send('A', 120);
  expect(compare([earlier], [later], [newcomer]).opened).toEqual([
    105_000,
    105_000,
    null,
  ]);
  f.formation.split(f.owner(first), [later, newcomer], f.proof(first));
  expect(f.item(first)).not.toBe(f.item(later));
  expect(
    compare([first, earlier], [later, newcomer], [newcomer]).opened,
  ).toEqual([105_000, 105_000, null]);
  // Record against the surviving address after it loses members: this closes
  // their spans without losing the earlier reply on the split-off part.
  f.withExtraSupport();
  const delayed = f.send('A', 95, true, false);
  f.db.transaction((tx) => f.writer.acceptMessage(tx, delayed));
  record([delayed]);
  expect(compare([first, delayed], [later], [newcomer]).opened).toEqual([
    105_000,
    105_000,
    null,
  ]);
  f.db.transaction((tx) => f.properties.materialAccessLost(tx, [supportRef]));
  const delayedHistory = f
    .history(f.item(delayed))
    .find((a) => a.actionId === 'reply:' + delayed);
  expect(delayedHistory?.parts[0]).toEqual({
    itemId: null,
    members: oracle.get('reply:' + delayed)!.members,
    detail: null,
  });
  compare([delayed]);
  f.db.transaction((tx) => f.properties.materialAccessGained(tx, [supportRef]));
  compare([delayed]);
  expect(
    f.db.read((db) => attentionActionReadable(db, 'reply:' + delayed)),
  ).toBe(false); // the original support epoch is no longer valid

  f.channel('B');
  const other = f.send('B', 102);
  const left = f.owner(first);
  const right = f.owner(other);
  f.formation.merge([left, right], [{ left, right, bundles: f.proof(first) }]);
  expect(f.item(first)).toBe(f.item(other));
  expect(compare([first, other], [other]).opened).toEqual([105_000, null]);
  prefix = f.opened(first, other, earlier, delayed, reply);
  const merged = f.send('A', 106, true);
  record([merged]);
  const mergedItem = f.item(merged);
  expect(compare([other]).opened).toEqual([106_000]);
  f.access('B', false, 2);
  const hidden = compare([merged]);
  expect(JSON.stringify(hidden.history)).not.toContain(other);
  expect(
    f.history(mergedItem).find((a) => a.actionId === 'reply:' + merged)
      ?.parts[0]?.detail,
  ).toBeNull();
  f.access('B', true, 3);
  expect(compare([other]).opened).toEqual([106_000]);

  f.db.close();
  f = fixture(path);
  expect(f.send('A', 105, true)).toBe(reply);
  expect(
    f.send('A', 105, true, true, {
      kind: 'edited',
      edited: '107.000000',
      observation: 2,
    }),
  ).toBe(reply);
  f.db.transaction((tx) => f.writer.acceptMessage(tx, first));
  expect(f.project).not.toHaveBeenCalled();
  expect(compare([first], [later], [other]).opened).toEqual([
    106_000, 105_000, 106_000,
  ]);
  expect(
    f.db.read((db) =>
      db.get<{ snapshots: string }>(
        sql`SELECT snapshots FROM attention_actions WHERE action_id = ${legacyId}`,
      ),
    )?.snapshots,
  ).toBe(legacy);
  expect(f.db.read((db) => db.select().from(actions).all())).toHaveLength(
    oracle.size + 1,
  );
});

test('one batch captures and projects once while each reply keeps its own time and sequence', () => {
  const f = fixture();
  f.channel('A');
  const capture = vi.spyOn(scopes, 'captureScope');
  const ids = f.db.transaction((tx) =>
    [101, 103, 102].map((time) => f.post(tx, 'A', time, true)),
  );
  expect(capture).toHaveBeenCalledTimes(1);
  expect(f.project).toHaveBeenCalledTimes(1);
  const history = f.history(f.item(ids[0]!));
  expect(history.map((row) => row.occurredAt).sort()).toEqual([
    101_000, 102_000, 103_000,
  ]);
  expect(new Set(history.map((row) => row.sequence)).size).toBe(3);
  let latest = 0;
  for (const row of history) {
    latest = Math.max(latest, row.occurredAt);
    expect(row.parts[0]?.members).toEqual([...ids].sort());
    expect(row.parts[0]?.detail?.lastOpenedAt).toBe(latest);
  }
});

test.each([1, -1])(
  'reply rows and payload bytes grow with a 4x longer conversation (order %i)',
  (order) => {
    function measure(n: number) {
      const f = fixture();
      f.channel('A');
      for (let i = 0; i < n; i++) f.send('A', 1000 + order * i, true);
      return f.db.read((db) =>
        db.get<{ rows: number; bytes: number }>(sql`
      SELECT
        (SELECT count(*) FROM attention_actions) +
        (SELECT count(*) FROM attention_action_members) +
        (SELECT count(*) FROM attention_reply_spans) AS rows,
          (SELECT sum(pgsize) FROM dbstat
           WHERE name GLOB 'attention_action*' OR name GLOB 'attention_reply_*'
             OR name GLOB 'sqlite_autoindex_attention_action*'
             OR name = 'attention_compact_reply_time') AS bytes
    `)!,
      );
    }
    const empty = measure(0);
    const small = measure(24);
    const large = measure(96);
    expect(large.rows).toBeGreaterThanOrEqual(small.rows * 4 - 16);
    expect(large.rows).toBeLessThan(small.rows * 5);
    expect(small.bytes).toBeGreaterThan(empty.bytes);
    expect(large.bytes - empty.bytes).toBeLessThan(
      (small.bytes - empty.bytes) * 5,
    );
  },
);
