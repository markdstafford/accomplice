import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { ApplicationDatabase } from '@accomplice/store';
import { z } from 'zod';
import { expect, test } from 'vitest';
import { initialHealth, writeSourceHealth } from '../health.js';
import {
  lockSourceIdentity,
  registerSourceChanges,
  writeSlackConnection,
} from '../records.js';
import {
  CommonRecords,
  readAccountWithEvidence,
  readCurrentEvidence,
  readMessage,
} from './writer.js';
import { sourceReferences } from './references.js';
import type { messageInput } from './types.js';

const place = { sourceId: 'src', identifier: 'C1' };
const user = 'U1';
const key = { sourceId: place.sourceId, identifier: 'C1/100.000001' };
const parent = { sourceId: place.sourceId, identifier: 'C1/99.000001' };
const snapshot = (sequence: number) =>
  ({ kind: 'snapshot', sequence }) as const;
function database() {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  jobs.defineJobType({
    type: 'fixture.record',
    payload: z.strictObject({ id: z.uuid() }),
    debounceMs: 0,
    maxWaitMs: 0,
    priorityClass: 'background',
    retry: { kind: 'never' },
    onLeaseExpired: 'dead',
    handler() {},
  });
  records.onChange('message', (id) => ({
    type: 'fixture.record',
    key: 'fixture.record:' + id,
    payload: { id },
  }));
  properties.seal();
  db.transaction((tx) => {
    writeSlackConnection(
      tx,
      'src',
      {
        workspaceId: 'T1',
        workspaceName: 'Test',
        workspaceDomain: 'test',
        slackUserId: user,
        slackUserDisplayName: null,
        appId: 'A1',
        grantedScopes: [],
      },
      1000,
      false,
    );
    writeSourceHealth(tx, 'src', initialHealth(1000), 1000);
    lockSourceIdentity(tx, 'src');
    records.access(
      tx,
      { place, viewer: user, visible: true, sourceVersion: snapshot(1) },
      1000,
    );
    records.place(
      tx,
      {
        ...place,
        link: null,
        type: 'channel',
        sourceVersion: snapshot(1),
        name: 'test',
      },
      1000,
      user,
    );
  });
  const write = (input: z.input<typeof messageInput>) =>
    db.transaction((tx) => records.message(tx, input, 1000, user));
  return { db, records, write, properties };
}
const base: z.input<typeof messageInput> = {
  ...key,
  place,
  timestamp: '100.000001',
  sourceTime: 100_000,
  parent,
  author: { sourceId: place.sourceId, identifier: user },
  link: null,
  sourceVersion: { kind: 'original', observation: 1 },
  markup: { text: 'first', mentions: [], links: [], references: [] },
  reactions: [{ name: 'wave', count: 1, users: [user] }],
  attachmentNames: ['private-draft'],
};
const edited = {
  ...base,
  sourceVersion: {
    kind: 'edited',
    edited: '105.000002',
    observation: 3,
  } as const,
  markup: { ...base.markup!, text: 'edited' },
};
const tombstone = { ...base, sourceVersion: { kind: 'deleted' } as const };

test('reply collection ignores a channel timeline but tracks a known thread root', () => {
  const { db, records, write } = database();
  try {
    const collections: string[] = [];
    records.onProjectionChange((_tx, change) => {
      if (change.kind === 'reply-collection')
        collections.push(change.place.identifier);
    });
    const root = { ...base, parent: null };
    write(root);
    expect(collections).toEqual([]);
    write({
      ...base,
      identifier: 'C1/101.000001',
      timestamp: '101.000001',
      sourceTime: 101_000,
      parent: key,
    });
    expect(collections).toEqual([place.identifier]);
    write({ ...edited, parent: null });
    expect(collections).toEqual([place.identifier, place.identifier]);
  } finally {
    db.close();
  }
});

test('explicit deletion wins every arrival order, replays cause no work, and tombstones scrub content', () => {
  for (const order of [
    [base, edited, tombstone],
    [base, tombstone, edited],
    [edited, base, tombstone],
    [edited, tombstone, base],
    [tombstone, base, edited],
    [tombstone, edited, base],
  ]) {
    const { db, write } = database();
    const ids = order.map((input) => write(input).id);
    expect(new Set(ids).size).toBe(1);
    const head = db.changeLog.head();
    for (const copy of [
      ...order,
      tombstone,
      {
        ...edited,
        sourceVersion: {
          kind: 'edited',
          edited: '999.0',
          observation: 77,
        } as const,
      },
    ])
      write(copy);
    expect(db.changeLog.head()).toBe(head);
    expect(db.readCommitted((tx) => readMessage(tx, key))).toMatchObject({
      id: ids[0],
      text: null,
      deleted: true,
      parent,
      mentions: [],
      links: [],
      reactions: [],
      attachmentNames: [],
    });
    db.close();
  }
});

test('fresh equal edits can replace markup, reactions and references; identical reads only move the watermark', () => {
  const { db, write } = database();
  const before = write(edited);
  const changed = z.number().parse(before.materialVersion);
  const newer = {
    ...edited,
    sourceVersion: { ...edited.sourceVersion, observation: 9 },
    markup: {
      text: 'rewritten',
      mentions: [],
      links: [
        { url: 'https://ampcode.com/threads/T-1', label: 'Title', position: 0 },
      ],
      references: [
        {
          namespace: 'amp',
          identifier: 'T-1',
          position: 0,
          label: 'Title',
          resolution: 'unresolved',
          nativeEvent: 'E-1',
        },
      ] as const,
    },
    reactions: [],
  } satisfies z.input<typeof messageInput>;
  const winner = write(newer);
  expect(winner).toMatchObject({
    materialVersion: changed + 1,
    edited: '105.000002',
    text: 'rewritten',
    reactions: [],
    attachmentNames: ['private-draft'],
  });
  expect(
    db.readCommitted((d) => d.select().from(sourceReferences).all()),
  ).toMatchObject([{ identifier: 'T-1', nativeEvent: 'E-1' }]);
  const head = db.changeLog.head();
  write({
    ...newer,
    sourceVersion: { ...newer.sourceVersion, observation: 12 },
  });
  write({
    ...newer,
    sourceVersion: { ...newer.sourceVersion, observation: 10 },
    markup: { ...newer.markup, text: 'old in-flight' },
  });
  write({
    ...edited,
    sourceVersion: { kind: 'edited', edited: '105.000001', observation: 100 },
  });
  write({ ...edited, sourceVersion: { kind: 'edited', edited: '105.000002' } });
  write({ ...base, sourceVersion: { kind: 'original', observation: 200 } });
  expect(db.changeLog.head()).toBe(head);
  expect(db.readCommitted((d) => readMessage(d, key))).toMatchObject({
    observation: 12,
    text: 'rewritten',
  });
  const { markup: unused, ...partial } = newer;
  expect(unused.text).toBe('rewritten');
  write({
    ...partial,
    sourceVersion: { ...newer.sourceVersion, observation: 13 },
    attachmentNames: [],
  });
  expect(db.readCommitted((d) => readMessage(d, key))).toMatchObject({
    text: 'rewritten',
    attachmentNames: [],
  });
  write({
    ...newer,
    sourceVersion: { ...newer.sourceVersion, observation: 14 },
    markup: { text: 'no references', mentions: [], links: [], references: [] },
  });
  expect(
    db.readCommitted((d) => d.select().from(sourceReferences).all()),
  ).toEqual([]);
  db.close();
});

test('permission loss withdraws supported properties, filters current evidence, and fences late content', () => {
  const { db, records, properties, write } = database();
  const record = write(base);
  const item = { itemKind: 'source-message', itemId: record.id };
  const account = { sourceId: place.sourceId, identifier: user };
  const fact = {
    sourceId: place.sourceId,
    subject: account,
    subjectKind: 'account',
    factKey: 'membership:C1',
    visibility: { viewer: user, place },
  } as const;
  db.transaction((tx) =>
    records.account(
      tx,
      { ...account, kind: 'person', link: null, sourceVersion: snapshot(1) },
      1000,
    ),
  );
  db.transaction((tx) =>
    records.evidence(tx, {
      ...fact,
      sourceVersion: snapshot(1),
      assertion: { state: 'asserted', value: { kind: 'membership', place } },
    }),
  );
  expect(
    db.readCommitted((d) => readCurrentEvidence(d, 'account', account, user)),
  ).toHaveLength(1);
  expect(
    db.readCommitted((d) => readAccountWithEvidence(d, account, user)),
  ).toMatchObject({
    record: { identifier: user },
    evidence: [
      {
        assertion: { state: 'asserted', value: { kind: 'membership', place } },
      },
    ],
  });

  expect(
    db.readCommitted((d) => readCurrentEvidence(d, 'account', account, 'U2')),
  ).toEqual([]);
  expect(
    db.transaction((tx) => properties.readValue(tx, item, 'text')),
  ).toMatchObject({ state: 'set', value: 'first' });
  db.transaction((tx) =>
    records.access(
      tx,
      { place, viewer: user, visible: false, sourceVersion: snapshot(10) },
      1000,
    ),
  );
  write(edited);
  db.transaction((tx) =>
    records.access(
      tx,
      { place, viewer: user, visible: true, sourceVersion: snapshot(9) },
      1000,
    ),
  );
  expect(
    db.transaction((tx) => properties.readValue(tx, item, 'text')),
  ).not.toMatchObject({ state: 'set' });
  expect(
    db.readCommitted((d) => readCurrentEvidence(d, 'account', account, user)),
  ).toEqual([]);
  db.transaction((tx) => {
    records.evidence(tx, {
      ...fact,
      sourceVersion: snapshot(2),
      assertion: { state: 'withdrawn' },
    });
    records.access(
      tx,
      { place, viewer: user, visible: true, sourceVersion: snapshot(11) },
      1000,
    );
  });
  expect(
    db.readCommitted((d) => readCurrentEvidence(d, 'account', account, user)),
  ).toEqual([]);
  db.close();
});

test('rollback includes messages, materials, change log and registered jobs', () => {
  const { db, records, write } = database();
  const head = db.changeLog.head();
  expect(() =>
    db.transaction((tx) => {
      records.message(tx, base, 1000, user);
      throw new Error('checkpoint failed');
    }),
  ).toThrow('checkpoint failed');
  expect(db.changeLog.head()).toBe(head);
  expect(db.readCommitted((d) => readMessage(d, key))).toBeUndefined();
  expect(db.changeLog.readAfter(head, 10)).toEqual([]);
  const row = write(base);
  expect(row.materialVersion).toBe(1);
  expect(db.changeLog.readAfter(head, 10).map((e) => e.kind)).toEqual([
    'property.changed',
    'source-message.new',
  ]);
  db.close();
});
