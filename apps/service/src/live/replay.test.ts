import {
  previewContentChange,
  previewEmojiChange,
  previewItemPurge,
  readViewReadFence,
  trackPreviewContentChanges,
} from '@accomplice/store';
import { previewItemCoverage } from '../attention-live.js';
import {
  addMessage,
  address,
  itemId,
  now,
  referenceFixture,
  sourceId,
  viewer,
} from '../reference-resolution.test-support.js';
import { routes, type StreamEvent } from '@accomplice/contract';
import {
  ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { viewFence, viewIds } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  mutateScratch,
  registerScratch,
  type ScratchInput,
} from '../dev/scratch/actions.js';
import { scratchProvider } from '../dev/scratch/provider.js';
import { attentionLive } from '../attention-live.js';
import { topicsLive } from '../topics-live.js';
import { decodeMarker } from './marker.js';
import { LiveProviders, type LiveProvider } from './providers.js';
import { renderBatch, WorkBudgetExceeded } from './replay.js';

let db: ApplicationDatabase;
const scratch = new Set(['scratch']);
const alternate: LiveProvider = {
  kind: 'proof',
  views: ['elsewhere'],
  read: () => ({
    view: () => ({ snapshot: () => [] }),
    visibility: {
      isVisible: () => true,
      *denied() {},
      withdrawal: () => undefined,
      project: (row, views) =>
        views.has('elsewhere')
          ? [
              {
                type: 'left',
                position: row.position,
                viewId: 'elsewhere',
                itemRef: { kind: 'proof', id: row.subjectId },
              },
            ]
          : [],
    },
  }),
};
const providers = new LiveProviders([
  scratchProvider,
  alternate,
  topicsLive,
  { ...attentionLive, ready: () => true },
]);
beforeEach(() => {
  db = new ApplicationDatabase(':memory:', () => 100);
  db.migrate();
  registerScratch(db);
  db.changeLog.registerKind('proof', {});
});
afterEach(() => db.close());

const run = (input: ScratchInput) =>
  db.transaction((tx) => mutateScratch(tx, input));
const create = (id: string) =>
  run({
    route: 'createScratchItem',
    params: undefined,
    body: { id, title: id, rank: 1 },
  });
const hide = (id: string) =>
  run({ route: 'hideScratchItem', params: { id }, body: undefined });
const restore = (id: string) =>
  run({ route: 'restoreScratchItem', params: { id }, body: undefined });
const title = (id: string, value: string) =>
  run({ route: 'setScratchTitle', params: { id }, body: { title: value } });
const proof = (tx: DatabaseTransaction, requiresResnapshot = false) =>
  tx.recordChange({
    kind: 'proof',
    subjectKind: 'proof',
    subjectId: 'one',
    data: {},
    requiresResnapshot,
  });
const read = (
  after?: number,
  options: {
    initial?: boolean;
    limit?: number;
    views?: Set<string>;
    id?: string;
    check?: () => void;
  } = {},
) =>
  db.readCommitted((scope) => {
    const { databaseId } = scope.get<{ databaseId: string }>(
      sql`SELECT database_id AS databaseId FROM meta`,
    )!;
    const result = renderBatch(
      scope,
      providers,
      options.views ?? scratch,
      after === undefined
        ? undefined
        : { databaseId: options.id ?? databaseId, position: after },
      options.initial ?? true,
      options.limit ?? 1000,
      options.check ?? (() => {}),
    );
    const events = result.data
      .split('\n\n')
      .filter(Boolean)
      .map((line) =>
        routes.stream.responses[200].schema.parse(JSON.parse(line.slice(6))),
      );
    return { result, events };
  });

test('checks all replay rejection reasons before emitting, including an empty log with retained floor', () => {
  create('one');
  expect(read(0, { id: 'foreign' }).result.reason).toBe('unknown-database');
  expect(read(3).result.reason).toBe('ahead-of-head');
  expect(read(0, { limit: 1 }).result.reason).toBe('gap-too-large');
  expect(read(0, { limit: 2 }).events.map(({ type }) => type)).toEqual([
    'entered',
    'count',
    'caught-up',
  ]);
  db.transaction((tx) => proof(tx, true));
  expect(read(0, { limit: 1 }).events).toEqual([
    { type: 'snapshot-required', position: 3, reason: 'not-replayable' },
  ]);
  db.transaction((tx) => db.changeLog.prune(tx, 101, 100));
  expect(read(0).result.reason).toBe('too-old');
  expect(read(3).events).toEqual([
    { type: 'caught-up', position: 3, marker: expect.any(String) },
  ]);
});

test('initial withdrawals are global and deduplicated; hide–restore uses only current content', () => {
  create('one');
  create('two');
  const after = db.changeLog.head();
  title('one', 'stale title');
  hide('one');
  title('one', 'hidden title');
  restore('one');
  title('one', 'current title');
  hide('two');
  const replay = read(after);
  expect(replay.events.slice(0, 2)).toEqual(
    ['one', 'two'].map((id, index) => ({
      type: 'withdrawn',
      position: index ? 12 : 6,
      early: true,
      itemRefs: [{ kind: 'scratch', id }],
    })),
  );
  expect(replay.result.data).not.toMatch(/stale title|hidden title/);
  expect(replay.events.filter((e) => e.type === 'entered')).toMatchObject([
    { position: 9, row: { fields: { title: 'current title' } } },
  ]);
  expect(replay.events.at(-1)?.position).toBe(13);
  expect(
    read(after, { views: new Set(['elsewhere']) }).events.map(
      ({ type }) => type,
    ),
  ).toEqual(['withdrawn', 'withdrawn', 'caught-up']);
  expect(read().events).toMatchObject([
    { type: 'withdrawn', position: 13, early: true, itemRefs: [{ id: 'two' }] },
    { type: 'caught-up' },
  ]);
});

test('tail omits unchanged head and denied rescans and can exceed the reconnect limit', () => {
  create('a');
  create('b');
  create('c');
  hide('c');
  const after = db.changeLog.head();
  expect(read(after, { initial: false }).events).toEqual([]);
  title('a', 'allowed');
  hide('b');
  expect(read(after, { limit: 1 }).result.reason).toBe('gap-too-large');
  expect(read(after, { initial: false, limit: 1 }).events).toMatchObject([
    { type: 'withdrawn', early: true, itemRefs: [{ id: 'b' }] },
    { type: 'property', position: after + 1, fields: { title: 'allowed' } },
    { type: 'count', count: 1 },
    { type: 'caught-up', position: after + 3 },
  ]);
  const next = db.changeLog.head();
  hide('a');
  expect(read(next, { initial: false }).events[0]).toMatchObject({
    type: 'withdrawn',
    early: false,
  });
  const last = read(next, { initial: false }).events.at(-1) as Extract<
    StreamEvent,
    { type: 'caught-up' }
  >;
  expect(decodeMarker(last.marker)?.position).toBe(last.position);
  expect(
    read(next, {
      initial: false,
      check() {
        throw new WorkBudgetExceeded();
      },
    }).events,
  ).toEqual([
    {
      type: 'snapshot-required',
      position: last.position,
      reason: 'not-replayable',
    },
  ]);
});

test('unsafe and discontinuous tails emit no partial batch', () => {
  create('one');
  const after = db.changeLog.head();
  title('one', 'no partial content');
  db.transaction((tx) => proof(tx, true));
  expect(read(after, { initial: false }).result.reason).toBe('not-replayable');
  db.transaction((tx) => db.changeLog.prune(tx, 101, 100));
  expect(read(after, { initial: false }).result.reason).toBe('too-old');
  title('one', 'new title');
  db.transaction((tx) =>
    tx.db.run(sql`DELETE FROM change_log WHERE position = 5`),
  );
  expect(read(4, { initial: false }).result.reason).toBe('not-replayable');
});

test('source health alone only resets subscriptions that include gate-sensitive views', () => {
  const topic = 'personal-topics';
  const topicViews = new Set([topic]);
  db.changeLog.registerKind('source-health-changed', {});
  db.changeLog.registerKind('topic.membership.removed', {});
  const after = db.changeLog.head();
  const health = db.transaction((tx) =>
    tx.recordChange({
      kind: 'source-health-changed',
      subjectKind: 'source',
      subjectId: 'slack',
      data: {},
      requiresResnapshot: true,
    }),
  );
  expect(read(after, { views: topicViews }).events).toEqual([
    { type: 'caught-up', position: health, marker: expect.any(String) },
  ]);
  expect(
    read(after, { views: new Set([topic, 'scratch']) }).result.reason,
  ).toBe('not-replayable');

  const loss = db.transaction((tx) =>
    tx.recordChange({
      kind: 'topic.membership.removed',
      subjectKind: 'topic',
      subjectId: 'launch',
      data: {},
      withdrawal: true,
      viewHints: [topic],
    }),
  );
  expect(read(after, { views: topicViews }).events).toMatchObject([
    {
      type: 'withdrawn',
      position: loss,
      itemRefs: [{ kind: 'topic', id: 'launch' }],
      early: true,
    },
    { type: 'caught-up', position: loss },
  ]);
  db.transaction((tx) => proof(tx, true));
  expect(read(after, { views: topicViews }).result.reason).toBe(
    'not-replayable',
  );
});

test('a built-in projection fence does not replace a precise topic withdrawal', () => {
  const topic = 'personal-topics';
  db.changeLog.registerKind(viewFence, {});
  db.changeLog.registerKind('topic.membership.removed', {});
  const [loss, fence] = db.transaction((tx) => [
    tx.recordChange({
      kind: 'topic.membership.removed',
      subjectKind: 'topic',
      subjectId: 'launch',
      withdrawal: true,
      viewHints: [topic],
      data: {},
    }),
    tx.recordChange({
      kind: viewFence,
      subjectKind: 'conversation',
      subjectId: 'local',
      viewHints: [...viewIds],
      data: {},
    }),
  ]);
  const withdrawal = {
    type: 'withdrawn',
    position: loss,
    early: false,
    itemRefs: [{ kind: 'topic', id: 'launch' }],
  };
  const caughtUp = {
    type: 'caught-up',
    position: fence,
    marker: expect.any(String),
  };
  const tail = (views: string[]) =>
    read(0, { initial: false, views: new Set(views) }).events;
  expect(tail([topic])).toEqual([withdrawal, caughtUp]);
  expect(tail([topic, 'scratch'])).toEqual([withdrawal, caughtUp]);
  for (const views of [[viewIds[0]!], [topic, viewIds[0]!]])
    expect(tail(views)).toEqual([
      { type: 'snapshot-required', position: fence, reason: 'not-replayable' },
    ]);
});

test('a later hide suppresses earlier item content rather than exposing a private edit', () => {
  create('private');
  create('permitted');
  const after = db.changeLog.head();
  title('private', 'not for publication');
  title('permitted', 'current');
  hide('private');
  const replay = read(after);
  expect(replay.result.data).not.toContain('not for publication');
  expect(replay.events).toMatchObject([
    {
      type: 'withdrawn',
      position: after + 3,
      early: true,
      itemRefs: [{ id: 'private' }],
    },
    { type: 'property', position: after + 2, itemRef: { id: 'permitted' } },
    { type: 'count', count: 1 },
    { type: 'caught-up', position: after + 4 },
  ]);
});

test('preview notices coalesce reference changes and suppress only item-covered body edits', () => {
  referenceFixture(db);
  db.transaction((tx) => addMessage(tx, 0, 'original'));
  trackPreviewContentChanges(db, viewIds, previewItemCoverage);
  db.changeLog.registerKind('fixture.item-changed', {});
  const after = db.changeLog.head();
  const recordItem = (tx: DatabaseTransaction) =>
    tx.recordChange({
      kind: 'fixture.item-changed',
      subjectKind: 'conversation',
      subjectId: itemId,
      data: {},
    });
  const notices = () =>
    db.changeLog
      .readAfter(after, 100)
      .filter((row) => row.kind === previewContentChange);
  db.transaction((tx) => {
    tx.db.run(sql`UPDATE source_message_bodies SET markdown = 'covered'`);
    recordItem(tx);
  });
  expect(notices()).toHaveLength(0);

  db.transaction((tx) => {
    tx.db.run(sql`UPDATE source_messages SET text = 'not an item event'`);
    tx.db.run(sql`UPDATE source_message_bodies SET markdown = 'uncovered'`);
  });
  expect(notices()).toHaveLength(1);

  db.transaction((tx) => {
    tx.db.run(sql`UPDATE source_message_bodies SET markdown = 'covered again'`);
    tx.db.run(sql`UPDATE source_emoji SET shortcode = 'launch'`);
    tx.db.run(
      sql`UPDATE source_accounts SET name = 'Enriched' WHERE id = 'account-alex'`,
    );
    tx.db.run(
      sql`UPDATE source_place_access SET visible = 0 WHERE place = 'CREFERENCE'`,
    );
    recordItem(tx);
  });
  expect(notices()).toHaveLength(2);

  expect(() =>
    db.transaction((tx) => {
      tx.db.run(sql`UPDATE source_emoji SET shortcode = 'rolledback'`);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  db.transaction((tx) => {
    tx.db.run(
      sql`UPDATE source_message_bodies SET markdown = markdown, evidence = '{"new":"evidence"}'`,
    );
    tx.db.run(sql`UPDATE source_accounts SET name = name`);
    tx.db.run(sql`UPDATE source_emoji SET shortcode = shortcode`);
    tx.db.run(sql`UPDATE source_places SET archived = 1`);
    tx.db
      .run(sql`INSERT INTO material_state (material_ref, current_version, accessible, content_version)
      VALUES ('property:source-account:account-alex:unrelated', 1, 1, 1)`);
  });
  expect(notices()).toHaveLength(2);
  const last = notices()[1]!.position;
  const before = notices()[0]!.position;
  const batch = read(before, { views: new Set(['local-all']), initial: false });
  expect(
    batch.events.filter(({ type }) => type === 'preview-content-invalidated'),
  ).toEqual([{ type: 'preview-content-invalidated', position: last }]);
  expect(batch.events.at(-1)).toMatchObject({
    type: 'caught-up',
    position: db.changeLog.head(),
  });
  expect(
    read(before, { views: scratch, initial: false }).events.map(
      ({ type }) => type,
    ),
  ).toEqual(['caught-up']);

  db.readCommitted((scope) => {
    const { databaseId } = scope.get<{ databaseId: string }>(
      sql`SELECT database_id AS databaseId FROM meta`,
    )!;
    const stalled = new LiveProviders([
      { ...attentionLive, ready: () => false },
    ]);
    const early = renderBatch(
      scope,
      stalled,
      new Set(['local-all']),
      { databaseId, position: before },
      false,
      100,
      () => {},
    );
    expect(early).toMatchObject({ head: before, frames: 1 });
    expect(JSON.parse(early.data.slice(6))).toEqual({
      type: 'preview-content-invalidated',
      position: last,
    });
  });
});

test('source gate renewals are quiet unless the prior window no longer covers the checkpoint', () => {
  const { records } = referenceFixture(db);
  trackPreviewContentChanges(db, viewIds, previewItemCoverage);
  const check = (write: (tx: DatabaseTransaction) => void, count: number) => {
    const before = db.read(readViewReadFence);
    db.transaction(write);
    const after = db.read(readViewReadFence);
    const notices = db.changeLog
      .readAfter(before.head, 100)
      .filter(({ kind }) => kind === previewContentChange);
    expect(notices).toHaveLength(count);
    expect(BigInt(after.revision) - BigInt(before.revision)).toBe(
      BigInt(count),
    );
  };
  const renew = (at: number, mono: number, count: number) =>
    check((tx) => records.setSourceGate(tx, sourceId, false, at, mono), count);
  const remove = ({ db }: DatabaseTransaction) => {
    db.run(sql`DELETE FROM material_source_gate WHERE source_id = ${sourceId}`);
  };
  check((tx) => records.setSourceGate(tx, sourceId, false, null, null), 0);
  check(remove, 0);
  check((tx) => records.setSourceGate(tx, sourceId, true, null, null), 1);
  check(remove, 1);

  renew(now, 0, 1);
  for (let i = 1; i <= 12; i++) renew(now + i * 5000, i * 5000, 0);
  check((tx) => records.setSourceGate(tx, sourceId, true, null, null), 1);
  renew(now + 65_000, 65_000, 1); // reopen after a hold
  renew(now + 86_000, 86_000, 1); // both clocks passed the old deadline
  renew(now + 105_500, 106_500, 1); // only the monotonic clock passed it
  check(remove, 1);

  const wall = Date.now();
  renew(wall - 25_000, 0, 1);
  renew(wall - 10_000, 15_000, 1); // sampled in time, written after wall expiry
});

test.each(['edit', 'tombstone', 'repair'] as const)(
  'covered %s purges in the first settled item batch, even with a later append',
  (change) => {
    referenceFixture(db);
    db.transaction((tx) =>
      addMessage(tx, 0, change === 'repair' ? null : 'old'),
    );
    trackPreviewContentChanges(db, viewIds, previewItemCoverage);
    db.changeLog.registerKind('fixture.item-changed', {});
    const cover = (tx: DatabaseTransaction) =>
      tx.recordChange({
        kind: 'fixture.item-changed',
        subjectKind: 'conversation',
        subjectId: itemId,
        data: {},
      });
    const views = new Set(['local-all']);
    const after = db.changeLog.head();
    db.transaction((tx) => {
      if (change === 'edit')
        tx.db.run(sql`UPDATE source_message_bodies SET markdown = 'new'`);
      else if (change === 'tombstone') {
        tx.db.run(
          sql`UPDATE source_messages SET deleted = 1 WHERE id = 'message-0'`,
        );
        tx.db.run(
          sql`DELETE FROM source_message_bodies WHERE message_id = 'message-0'`,
        );
      } else
        tx.db.run(
          sql`INSERT INTO source_message_bodies VALUES ('message-0', 'repaired', '{}')`,
        );
      cover(tx);
    });
    const marked = db.changeLog
      .readAfter(after, 100)
      .filter(({ kind }) => kind === previewItemPurge);
    expect(marked).toHaveLength(1);
    db.transaction((tx) => {
      addMessage(tx, 1, 'additive');
      cover(tx);
    });
    db.readCommitted((scope) => {
      const { databaseId } = scope.get<{ databaseId: string }>(
        sql`SELECT database_id AS databaseId FROM meta`,
      )!;
      const stalled = new LiveProviders([
        { ...attentionLive, ready: () => false },
      ]);
      expect(
        renderBatch(
          scope,
          stalled,
          views,
          { databaseId, position: after },
          false,
          100,
          () => {},
        ),
      ).toEqual({ head: after, frames: 0, data: '' });
    });
    expect(read(after, { views, initial: false }).events).toEqual([
      {
        type: 'preview-invalidated',
        itemRef: { kind: 'conversation', id: itemId },
        position: after + 1,
        purge: true,
      },
      {
        type: 'preview-invalidated',
        itemRef: { kind: 'conversation', id: itemId },
        position: after + 3,
      },
      { type: 'caught-up', marker: expect.any(String), position: after + 3 },
    ]);
  },
);

test('paired bodies only notify for uncovered former or current conversation rows', () => {
  referenceFixture(db);
  const { key } = db.transaction((tx) => {
    const message = addMessage(tx, 0, null);
    tx.db.run(sql`DELETE FROM conversation_projected_members`);
    return message;
  });
  trackPreviewContentChanges(db, viewIds, previewItemCoverage);
  const after = db.changeLog.head();
  const notices = () =>
    db.changeLog
      .readAfter(after, 100)
      .filter(({ kind }) => kind === previewContentChange);
  db.transaction(({ db }) => {
    db.run(
      sql`INSERT INTO source_message_bodies VALUES (${key}, 'unplaced', '{}')`,
    );
  });
  expect(notices()).toHaveLength(0);
  db.transaction(({ db }) => {
    db.run(sql`UPDATE source_message_bodies SET markdown = 'joining'`);
    db.run(sql`INSERT INTO conversation_projected_members
      VALUES (${viewer}, ${key}, ${address}, 0, NULL)`);
  });
  expect(notices()).toHaveLength(1);
  db.transaction(({ db }) => {
    db.run(sql`UPDATE source_message_bodies SET markdown = 'leaving'`);
    db.run(sql`DELETE FROM conversation_projected_members`);
  });
  expect(notices()).toHaveLength(2);
  db.transaction(({ db }) => {
    db.run(sql`DELETE FROM source_message_bodies`);
  });
  expect(notices()).toHaveLength(2);
});

test('proof loss reaches an already-open preview even while Browse is settling', () => {
  referenceFixture(db);
  trackPreviewContentChanges(db, viewIds, previewItemCoverage);
  const after = db.changeLog.head();
  db.transaction((tx) =>
    tx.recordChange({
      kind: previewEmojiChange,
      subjectKind: 'preview-content',
      subjectId: 'preview-content',
      viewHints: ['local-all'],
      data: {},
    }),
  );
  const stalled = new LiveProviders([
    { ...attentionLive, ready: () => false, reconciling: () => true },
  ]);
  const result = db.readCommitted((scope) => {
    const { databaseId } = readViewReadFence(scope);
    return renderBatch(
      scope,
      stalled,
      new Set(['local-all']),
      { databaseId, position: after },
      false,
      100,
      () => {},
    );
  });
  expect(result.head).toBe(after);
  expect(result.frames).toBe(1);
  expect(JSON.parse(result.data.trim().slice(6))).toEqual({
    type: 'preview-content-invalidated',
    position: after + 1,
    emojiOnly: true,
  });
});
