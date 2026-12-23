import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { expect, test, vi } from 'vitest';
import { initialHealth, writeSourceHealth } from '../health.js';
import {
  lockSourceIdentity,
  readSlackSource,
  registerSourceChanges,
  writeSlackConnection,
} from '../records.js';
import {
  CommonRecords,
  readAccountWithEvidence,
  readCurrentEvidence,
  readMessage,
} from './writer.js';
import {
  ensureSourceIdentity,
  knownPlaceType,
  knownPlaceTypeWhere,
} from './identities.js';
import {
  sourceAccounts,
  sourceEmoji,
  sourceMessageBodies,
  sourceMessages,
  sourcePlaceAccess,
  sourcePlaces,
} from './tables.js';
import { sourceReferences } from './references.js';
import type {
  EmojiAnchorRequest,
  messageInput,
  MessageBodyWrite,
  MessageWriteInput,
} from './types.js';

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
  const write = (input: MessageWriteInput) =>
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

const bodySpy = () =>
  vi.fn<MessageBodyWrite['normalize']>((original, context) => ({
    markdown: original.text ?? '',
    translation: { blocks: original.blocks ?? [], occurrences: [] },
    context: { messagePermalink: context.messagePermalink },
  }));
const storedBodies = (db: ApplicationDatabase) =>
  db.readCommitted((d) => ({
    row: d.select().from(sourceMessages).get(),
    pair: d.select().from(sourceMessageBodies).get(),
  }));

test('rolls back the body pair after staging an edit or deletion', () => {
  for (const update of [false, true]) {
    const { db, write } = database();
    try {
      const normalize = bodySpy();
      if (update)
        write({ ...base, body: { original: { text: 'first' }, normalize } });
      const before = storedBodies(db);
      const head = db.changeLog.head();
      db.transaction((tx) => {
        tx.db
          .run(sql`CREATE TEMP TRIGGER fail_body BEFORE INSERT ON source_message_bodies
          WHEN (SELECT text FROM source_messages WHERE id = new.message_id) = 'edited'
          BEGIN SELECT raise(ABORT, 'staged original'); END`);
      });
      const input = {
        ...edited,
        body: { original: { text: 'edited' }, normalize },
      };
      expect(() => write(input)).toThrow('staged original');
      expect(storedBodies(db)).toEqual(before);
      expect(db.changeLog.head()).toBe(head);
      db.transaction((tx) => tx.db.run(sql`DROP TRIGGER fail_body`));
      write(input);
      expect(storedBodies(db)).toMatchObject({
        row: { text: 'edited', sourceVersion: edited.sourceVersion },
        pair: {
          markdown: 'edited',
          evidence: {
            revision: edited.sourceVersion,
            original: { text: 'edited' },
          },
        },
      });
      expect(normalize).toHaveBeenCalledTimes(update ? 3 : 2);
      const accepted = storedBodies(db);
      const editedHead = db.changeLog.head();
      db.transaction((tx) => {
        tx.db
          .run(sql`CREATE TEMP TRIGGER fail_clear BEFORE DELETE ON source_message_bodies
          WHEN EXISTS (SELECT 1 FROM source_messages WHERE id=old.message_id
            AND deleted=1 AND text IS NULL AND original_missing=0)
          BEGIN SELECT raise(ABORT, 'staged tombstone'); END`);
      });
      expect(() => write(tombstone)).toThrow('staged tombstone');
      expect(storedBodies(db)).toEqual(accepted);
      expect(db.changeLog.head()).toBe(editedHead);
      db.transaction((tx) => tx.db.run(sql`DROP TRIGGER fail_clear`));
      write(tombstone);
      expect(storedBodies(db)).toMatchObject({
        row: {
          id: accepted.row!.id,
          text: null,
          deleted: true,
          originalMissing: false,
        },
        pair: undefined,
      });
      expect(normalize).toHaveBeenCalledTimes(update ? 3 : 2);
    } finally {
      db.close();
    }
  }
});

function anchoredBody(
  request: EmojiAnchorRequest,
  repeat = 1,
): MessageBodyWrite {
  const names = Array.from({ length: repeat }, () => request.shortcode);
  return {
    original: { blocks: names },
    normalize: (original, { resolveEmoji }) => ({
      markdown: (original.blocks as string[])
        .map((shortcode) => resolveEmoji({ ...request, shortcode }))
        .join(' '),
      translation: {},
      context: {},
    }),
  };
}

const emojis = (db: ApplicationDatabase) =>
  db.readCommitted((d) => d.select().from(sourceEmoji).all());

test.each(['insert', 'update'] as const)(
  'rolls back a new emoji anchor when saving the body fails (%s)',
  (operation) => {
    const { db, write } = database();
    try {
      if (operation === 'update')
        write({
          ...base,
          body: anchoredBody({ scope: 'place', shortcode: 'before' }),
        });
      const before = storedBodies(db);
      const priorAnchors = emojis(db);
      const head = db.changeLog.head();
      db.transaction((tx) =>
        tx.db.run(
          sql.raw(
            'CREATE TEMP TRIGGER fail_emoji_body BEFORE ' +
              operation +
              " ON source_message_bodies BEGIN SELECT raise(ABORT, 'staged emoji'); END",
          ),
        ),
      );

      const body = anchoredBody({ scope: 'place', shortcode: 'shipit' });
      const staged: string[] = [];
      const input = {
        ...(operation === 'update' ? edited : base),
        body: {
          ...body,
          normalize: (...args: Parameters<MessageBodyWrite['normalize']>) => {
            const result = body.normalize(...args);
            staged.push(result.markdown);
            return result;
          },
        },
      };
      expect(() => write(input)).toThrow('staged emoji');
      expect(storedBodies(db)).toEqual(before);
      expect(emojis(db)).toEqual(priorAnchors);
      expect(db.changeLog.head()).toBe(head);
      db.transaction((tx) => tx.db.run(sql`DROP TRIGGER fail_emoji_body`));
      write(input);
      const rows = emojis(db);
      expect(rows).toHaveLength(priorAnchors.length + 1);
      expect(rows).toEqual(expect.arrayContaining(priorAnchors));
      expect(staged).toHaveLength(2);
      expect(staged[1]).not.toBe(staged[0]);
      expect(rows.find((row) => row.shortcode === 'shipit')?.id).toBe(
        staged[1],
      );
      expect(storedBodies(db).pair?.markdown).toBe(staged[1]);

      write(tombstone);
      expect(storedBodies(db).pair).toBeUndefined();
      expect(emojis(db)).toEqual(rows);
    } finally {
      db.close();
    }
  },
);

test.each([
  { scope: 'workspace', workspaceId: 'T1', shortcode: 'shipit' },
  { scope: 'place', shortcode: 'shipit' },
] as const)(
  'adds no per-item emoji reads during reconciliation ($scope)',
  (request) => {
    const { db, records, write } = database();
    try {
      write(base);
      const literal = {
        ...base,
        identifier: 'C1/102.000001',
        markup: { ...base.markup!, text: ':shipit:' },
        body: { original: { text: ':shipit:' }, normalize: bodySpy() },
      };
      const collect = (inputs: MessageWriteInput[], reconcile = true) =>
        db.transaction((tx) => {
          const { $client } = tx.db as typeof tx.db & {
            $client: { prepare(sql: string): unknown };
          };
          const prepare = vi.spyOn($client, 'prepare');
          try {
            for (const input of inputs) {
              if (reconcile) records.reconcileMessage(tx, input, 1000, user);
              else records.message(tx, input, 1000, user);
            }
            return prepare.mock.calls
              .map(([query]) => query)
              .filter((query) => /\bsource_emoji\b/i.test(query));
          } finally {
            prepare.mockRestore();
          }
        });

      const existingBody = anchoredBody(request, 3);
      const distinctBody = anchoredBody({ ...request, shortcode: 'ShipIt' }, 2);
      const firstEdit = { ...edited, body: existingBody };
      const returningUpsert = expect.stringMatching(
        /^insert into "source_emoji".*on conflict .* where workspace_id IS (?:NOT )?NULL do update set "shortcode" = excluded.shortcode returning "id"$/i,
      );
      expect(collect([firstEdit, literal])).toEqual([returningUpsert]);
      const [firstAnchor] = emojis(db);
      expect(firstAnchor?.shortcode).toBe('shipit');
      expect(
        collect([
          { ...base, body: distinctBody },
          {
            ...firstEdit,
            sourceVersion: { ...edited.sourceVersion, observation: 4 },
            body: distinctBody,
          },
        ]),
      ).toEqual([]);
      expect(
        collect(
          [
            {
              ...firstEdit,
              sourceVersion: { ...edited.sourceVersion, observation: 4 },
            },
          ],
          false,
        ),
      ).toEqual([]);

      const next = {
        ...firstEdit,
        sourceVersion: { ...edited.sourceVersion, edited: '106.000001' },
        body: anchoredBody(request, 2),
      };
      expect(
        collect([
          next,
          { ...next, identifier: 'C1/103.000001' },
          { ...next, identifier: 'C1/104.000001', body: distinctBody },
        ]),
      ).toEqual([returningUpsert, returningUpsert]);
      expect(emojis(db)).toEqual([
        firstAnchor,
        expect.objectContaining({ shortcode: 'ShipIt' }),
      ]);
      expect(storedBodies(db).pair?.markdown).toBe(
        firstAnchor!.id + ' ' + firstAnchor!.id,
      );
    } finally {
      db.close();
    }
  },
);

test('workspace anchors do not collapse equal names from different workspaces', () => {
  const { db, records } = database();
  try {
    const make = (workspaceId: string, placeKey = place) =>
      db.transaction((tx) =>
        records.anchorSourceEmoji(tx, placeKey, {
          scope: 'workspace',
          workspaceId,
          shortcode: 'shipit',
        }),
      );
    const home = make('T1');
    expect(make('T1', { ...place, identifier: 'C2' })).toBe(home);
    expect(make('T2')).not.toBe(home);
    expect(emojis(db)).toHaveLength(2);
  } finally {
    db.close();
  }
});

test('normalizes only the body admitted by the existing ordering rules', () => {
  const { db, records, write } = database();
  try {
    const normalize = bodySpy();
    const body = (original: MessageBodyWrite['original']) => ({
      original,
      normalize,
    });
    const version = (observation: number) =>
      ({ kind: 'original', observation }) as const;
    const { markup, ...rest } = base;
    const identity = { ...rest, attachmentNames: undefined };
    const reconcile = (input: MessageWriteInput) =>
      db.transaction((tx) => records.reconcileMessage(tx, input, 1000, user));
    write(identity);
    expect(storedBodies(db).pair).toBeUndefined();
    const blocks = [{ type: 'rich_text' }];
    reconcile({
      ...identity,
      sourceVersion: version(2),
      markup,
      body: body({ text: 'first', blocks, files: [{ name: 'kept' }] }),
      attachmentNames: ['kept'],
    });
    const initial = storedBodies(db).pair;
    expect(initial).toMatchObject({
      markdown: 'first',
      evidence: {
        revision: version(2),
        original: { text: 'first', blocks },
        translation: { blocks },
      },
    });
    const latest = {
      ...identity,
      markup: { ...markup!, text: 'unaccepted snapshot' },
      body: body({
        text: 'unaccepted snapshot',
        blocks: [{ type: 'unknown' }],
      }),
    };
    write(latest); // stale
    write({ ...latest, sourceVersion: version(2) }); // duplicate
    reconcile({
      ...latest,
      sourceVersion: version(3),
      link: 'https://fixture.test/fill',
    });
    write({ ...identity, sourceVersion: version(4), author: null });
    expect(storedBodies(db)).toMatchObject({
      row: { link: 'https://fixture.test/fill', observation: 4, text: 'first' },
      pair: initial,
    });
    expect(normalize).toHaveBeenCalledTimes(1);
    write({
      ...identity,
      sourceVersion: version(5),
      body: body({ files: [{ name: 'updated' }] }),
      attachmentNames: ['updated'],
    });
    expect(storedBodies(db).pair?.evidence.original).toEqual({
      text: 'first',
      blocks,
      files: [{ name: 'updated' }],
    });
    write({
      ...edited,
      sourceVersion: { ...edited.sourceVersion, observation: 6 },
      attachmentNames: undefined,
      body: body({ text: 'edited' }),
    });
    expect(storedBodies(db).pair?.evidence.original).toEqual({
      text: 'edited',
      files: [{ name: 'updated' }],
    });
    write({
      ...edited,
      sourceVersion: { ...edited.sourceVersion, observation: 7 },
      markup: { ...markup!, text: '' },
      attachmentNames: [],
      body: body({ text: '', files: [] }),
    });
    expect(storedBodies(db)).toMatchObject({
      row: { text: '' },
      pair: {
        markdown: '',
        evidence: {
          revision: { observation: 7 },
          original: { text: '', files: [] },
        },
      },
    });
    write({ ...tombstone, body: body({ text: 'ignored' }) });
    expect(storedBodies(db)).toMatchObject({
      row: { text: null, deleted: true },
      pair: undefined,
    });
    expect(normalize).toHaveBeenCalledTimes(4);
  } finally {
    db.close();
  }
});

test.each(['live', 'reconciliation'] as const)(
  'a pre-existing original is paired on a newer body-bearing edit (%s)',
  (path) => {
    const { db, records, write } = database();
    try {
      write(base);
      const normalize = bodySpy();
      const same = {
        ...base,
        body: { original: { text: 'first' }, normalize },
      };
      db.transaction((tx) => records.reconcileMessage(tx, same, 1000, user));
      write({ ...same, sourceVersion: { kind: 'original', observation: 2 } });
      expect(storedBodies(db).pair).toBeUndefined();
      expect(normalize).not.toHaveBeenCalled();
      write({ ...edited, markup: undefined, attachmentNames: undefined });
      // A bodyless edit and then the same provider edit with no legacy delta
      // must not establish a pair just because its observation changed.
      write({
        ...same,
        sourceVersion: { ...edited.sourceVersion, observation: 4 },
      });
      expect(storedBodies(db).pair).toBeUndefined();
      const revision = {
        kind: 'edited',
        edited: '110.000001',
        observation: 5,
      } as const;
      const input = {
        ...same,
        sourceVersion: revision,
        body: {
          original: { text: 'first', blocks: [{ type: 'rich_text' }] },
          normalize,
        },
      };
      const edit = () =>
        db.transaction((tx) =>
          path === 'live'
            ? records.message(tx, input, 1000, user, false)
            : records.reconcileMessage(tx, input, 1000, user),
        );
      edit();
      edit();
      expect(storedBodies(db)).toMatchObject({
        row: { text: 'first', sourceVersion: revision },
        pair: {
          markdown: 'first',
          evidence: { revision, original: input.body.original },
        },
      });
      expect(normalize).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  },
);

test('drops stale normalization on an accepted legacy body change without replacement input', () => {
  const { db, write } = database();
  try {
    const normalize = bodySpy();
    const id = write({
      ...base,
      body: { original: { text: 'first' }, normalize },
    }).id;
    const initial = storedBodies(db).pair;
    write({ ...base, sourceVersion: { kind: 'original', observation: 2 } });
    expect(storedBodies(db).pair).toEqual(initial);
    write(edited);
    expect(storedBodies(db)).toMatchObject({
      row: {
        id,
        text: 'edited',
        deleted: false,
        sourceVersion: edited.sourceVersion,
      },
      pair: undefined,
    });
    expect(normalize).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});

test('only a later authoritative body can repair an inferred tombstone', () => {
  const { db, records, write } = database();
  try {
    const normalize = bodySpy();
    const id = write({
      ...base,
      body: { original: { text: 'first' }, normalize },
    }).id;
    const revision = { kind: 'inferred-deleted', observation: 3 } as const;
    write({ ...base, sourceVersion: revision });
    const cleared = storedBodies(db);
    expect(cleared).toMatchObject({
      row: { id, sourceVersion: revision, deleted: true, text: null },
      pair: undefined,
    });
    const body = { original: { blocks: [{ type: 'rich_text' }] }, normalize };
    const repair = {
      ...base,
      markup: undefined,
      attachmentNames: undefined,
      sourceVersion: { kind: 'original', observation: 4 } as const,
      body,
    };
    write({ ...repair, sourceVersion: { kind: 'original', observation: 2 } });
    db.transaction((tx) => records.message(tx, repair, 1000, user, false));
    expect(storedBodies(db)).toEqual(cleared);
    expect(normalize).toHaveBeenCalledTimes(1);
    write(repair);
    expect(storedBodies(db)).toMatchObject({
      row: { id, deleted: false, text: null, originalMissing: false },
      pair: {
        evidence: { revision: repair.sourceVersion, original: body.original },
      },
    });
    expect(normalize).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

test('a text omission fill does not replace already accepted rich formatting', () => {
  const { db, records, write } = database();
  try {
    const normalize = bodySpy();
    const blocks = [{ type: 'rich_text' }];
    write({
      ...base,
      markup: undefined,
      body: { original: { blocks }, normalize },
    });
    const revision = { kind: 'original', observation: 2 } as const;
    db.transaction((tx) =>
      records.reconcileMessage(
        tx,
        {
          ...base,
          sourceVersion: revision,
          body: {
            original: { text: 'first', blocks: [{ type: 'section' }] },
            normalize,
          },
        },
        1000,
        user,
      ),
    );
    expect(storedBodies(db)).toMatchObject({
      row: { text: 'first' },
      pair: { evidence: { revision, original: { text: 'first', blocks } } },
    });
    expect(normalize).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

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

test('keeps the same native account and place IDs distinct across connections', () => {
  const { db, records } = database();
  try {
    const first = db.readCommitted((read) => readSlackSource(read))!;
    db.transaction((tx) => {
      // The installed service has one Slack slot. Relax only that fixture
      // restriction to exercise both common-record keys in the same database.
      tx.db.run(sql`DROP INDEX sources_kind_unique`);
      writeSlackConnection(
        tx,
        'other',
        { ...first.identity, workspaceId: 'TOTHER' },
        1001,
        false,
      );
      for (const target of ['account', 'place'] as const) {
        const local = (sourceId: string) =>
          ensureSourceIdentity(
            records,
            tx,
            target,
            { sourceId, identifier: 'REPEATED' },
            1001,
            user,
          );
        expect(local('src')).not.toBe(local('other'));
      }
    });
  } finally {
    db.close();
  }
});

test('reuses one local ID on repeated observation and promotes it without granting place access', () => {
  const { db, records } = database();
  try {
    const target = { sourceId: 'src', identifier: 'ANCHOR' };
    const ensure = () =>
      db.transaction((tx) => ({
        account: ensureSourceIdentity(
          records,
          tx,
          'account',
          target,
          1000,
          user,
        ),
        place: ensureSourceIdentity(records, tx, 'place', target, 1000, user),
      }));
    const ids = ensure();
    const head = db.changeLog.head();
    expect(ensure()).toEqual(ids);
    expect(db.changeLog.head()).toBe(head);
    db.readCommitted((read) => {
      expect(read.select().from(sourceAccounts).get()).toMatchObject({
        id: ids.account,
        kind: 'unknown',
        ordered: false,
        name: null,
        kindObservation: null,
        materialVersion: 1,
      });
      expect(
        read.select().from(sourcePlaces).where(knownPlaceTypeWhere()).all(),
      ).toHaveLength(1);
      expect(read.select().from(sourcePlaceAccess).all()).toHaveLength(1);
    });
    db.transaction((tx) => {
      records.access(
        tx,
        {
          place: target,
          viewer: user,
          visible: true,
          sourceVersion: snapshot(2),
        },
        1001,
      );
      expect(
        tx.db.select().from(sourcePlaces).where(knownPlaceTypeWhere()).all(),
      ).toHaveLength(1);
      const account = records.account(
        tx,
        {
          ...target,
          kind: 'person',
          name: 'First',
          sourceVersion: snapshot(1),
          observation: 'directory',
        },
        1002,
      );
      expect(account).toMatchObject({
        id: ids.account,
        kind: 'person',
        ordered: true,
        kindObservation: {
          sourceId: 'src',
          observation: 'directory',
          sourceVersion: snapshot(1),
        },
      });
      const partial = records.account(
        tx,
        {
          ...target,
          name: 'Later',
          sourceVersion: snapshot(2),
        },
        1003,
      );
      expect(partial).toMatchObject({
        kind: 'person',
        name: 'Later',
        nameSeed: { value: 'First' },
      });
      expect(partial.kindObservation).toEqual(account.kindObservation);
      const typed = records.place(
        tx,
        {
          ...target,
          type: 'dm',
          sourceVersion: snapshot(1),
          dmPeer: 'U2',
          link: 'https://test.slack.com/archives/ANCHOR',
        },
        1003,
        user,
      );
      expect(typed).toMatchObject({
        id: ids.place,
        ordered: true,
        referenceOnly: false,
        dmPeer: 'U2',
      });
      expect(knownPlaceType(typed)).toBe('dm');
    });
    expect(ensure()).toEqual(ids);
  } finally {
    db.close();
  }
});

test('rolls back anchors and never restores a tombstoned anchor with metadata', () => {
  const { db, records } = database();
  try {
    const target = { sourceId: 'src', identifier: 'ANCHOR' };
    expect(() =>
      db.transaction((tx) => {
        ensureSourceIdentity(records, tx, 'account', target, 1000, user);
        ensureSourceIdentity(records, tx, 'place', target, 1000, user);
        throw new Error('fixture rollback');
      }),
    ).toThrow('fixture rollback');
    db.readCommitted((read) => {
      expect(read.select().from(sourceAccounts).all()).toHaveLength(0);
      expect(read.select().from(sourcePlaces).all()).toHaveLength(1);
    });
    expect(() =>
      db.transaction((tx) =>
        records.account(
          tx,
          {
            ...target,
            name: 'Unclassified',
            sourceVersion: snapshot(1),
          },
          1000,
        ),
      ),
    ).toThrow('requires an observed kind');
    db.transaction((tx) => {
      const id = ensureSourceIdentity(records, tx, 'place', target, 1000, user);
      records.place(
        tx,
        { ...target, removed: true, sourceVersion: snapshot(2) },
        1001,
        user,
      );
      expect(
        ensureSourceIdentity(records, tx, 'place', target, 1002, user),
      ).toEqual(id);
      expect(
        records.place(
          tx,
          {
            ...target,
            type: 'channel',
            name: 'Too late',
            sourceVersion: snapshot(3),
          },
          1002,
          user,
        ),
      ).toMatchObject({ id, type: 'unknown', removed: true, name: null });
    });
  } finally {
    db.close();
  }
});

test('display profiles fill name and photo independently without ordering or classifying the anchor', () => {
  const { db, records } = database();
  try {
    db.transaction((tx) => {
      const target = { sourceId: 'src', identifier: 'UINVENTED' };
      const id = ensureSourceIdentity(
        records,
        tx,
        'account',
        target,
        1000,
        user,
      );
      const first = records.account(
        tx,
        {
          ...target,
          name: 'First',
          observation: 'profile',
          sourceVersion: snapshot(7),
        },
        1000,
      );
      expect(first).toMatchObject({
        id,
        ordered: false,
        kind: 'unknown',
        name: 'First',
        photoSeed: null,
        nameSeed: {
          value: 'First',
          observation: { observation: 'profile', sourceVersion: snapshot(7) },
        },
      });
      const photo = 'https://media.example.test/avatar.png';
      const later = records.account(
        tx,
        {
          ...target,
          name: 'Not a replacement',
          photo,
          observation: 'profile',
          sourceVersion: snapshot(8),
        },
        1001,
      );
      expect(later).toMatchObject({
        id,
        kind: 'unknown',
        name: 'First',
        photoSeed: { value: photo },
      });
      expect(later.nameSeed).toEqual(first.nameSeed);
      expect(
        records.account(
          tx,
          {
            ...target,
            name: 'Directory name',
            photo: null,
            kind: 'person',
            observation: 'directory',
            sourceVersion: snapshot(2),
          },
          1002,
        ),
      ).toMatchObject({
        id,
        kind: 'person',
        nameSeed: first.nameSeed,
        photoSeed: { value: null },
      });
      expect(
        records.account(
          tx,
          {
            ...target,
            observation: 'profile',
            sourceVersion: snapshot(9),
            photo,
          },
          1003,
        ),
      ).toMatchObject({
        id,
        kind: 'person',
        photo: null,
        photoSeed: { value: null },
      });
    });
  } finally {
    db.close();
  }
});

test('notifies only committed changes to normalized Markdown on an unchanged source row', () => {
  const { db, records, write } = database();
  const changes: string[] = [];
  records.onProjectionChange((tx, change) => {
    if (change.kind === 'message-body')
      db.afterCommit(tx, () => {
        changes.push(change.id);
      });
  });
  const input = (observation: number, markdown: string) => ({
    ...base,
    sourceVersion: { kind: 'original', observation } as const,
    body: {
      original: { blocks: [{ type: markdown }] },
      normalize: () => ({ markdown, context: {}, translation: {} }),
    },
  });
  try {
    write(input(1, 'first'));
    expect(changes).toEqual([]);
    write(input(2, '**first**'));
    const id = storedBodies(db).row!.id;
    expect(changes).toEqual([id]);
    write(input(3, '**first**'));
    expect(changes).toEqual([id]);
    expect(() =>
      db.transaction((tx) => {
        records.message(tx, input(4, '*first*'), 1000, user);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(storedBodies(db).pair?.markdown).toBe('**first**');
    expect(changes).toEqual([id]);
  } finally {
    db.close();
  }
});
