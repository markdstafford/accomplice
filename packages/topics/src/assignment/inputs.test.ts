import { expect, test, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { topicDecision } from '@accomplice/contract';
import {
  conversationProjectedMembers,
  conversationProjectedRows,
} from '@accomplice/conversations';
import { Embeddings, recipeText } from '@accomplice/embeddings';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  ensureSourceIdentity,
  initialHealth,
  registerSourceChanges,
  sourceMessages,
  writeSlackConnection,
  writeSourceHealth,
  type RecordIdentity,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import {
  binding,
  mappingProofs,
  mappingRows,
  putMapping,
  picker,
  readTarget,
} from '../mappings.js';
import {
  personalTopicBases,
  topicEmbeddingVersions,
} from '../schema/topics.js';
import { Topics, type TopicOptions } from '../topics.js';
import { captureConversation } from './rows.js';
import { saveBasis } from './storage.js';

const viewer = 'UOWNER';
const sourceId = 'slack-fixture';
const sam = { id: 'sam', name: 'Sam', material: ['participant-view:sam'] };
const edit = (at: number) => ({ at, action: 'edit-' + at });
function fixture(options: Partial<TopicOptions> = {}) {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db, {
    clock: {
      now: Date.now,
      timer(ms, run) {
        const handle = setTimeout(run, ms);
        return () => clearTimeout(handle);
      },
    },
  });
  const p = new Properties(db, jobs);
  const records = new CommonRecords(db, p, jobs);
  p.registerItemKind(
    'conversation',
    ({ itemId }) => 'conversation-row:' + itemId,
  );
  p.registerItemKind(
    'participant',
    ({ itemId }) => 'participant-view:' + itemId,
  );
  const embeddings = new Embeddings(db, jobs, {
    vectorEnabled: false,
    checkSupport: () => true,
    compute: async () => ({ kind: 'finished' }),
  });
  const topics = new Topics(db, p, jobs, {
    viewer: 'local',
    now: () => 100,
    person: (_db, id) => (id === sam.id ? sam : undefined),
    author: () => undefined,
    scope: () => ({ kind: 'not_found' }),
    prepare: () => false,
    generate: async () => ({ kind: 'finished' }),
    embeddings,
    ...options,
  });
  topics.vectors!.register({
    kind: 'unit',
    changes: { upsert: 'fixture-unit.upsert', remove: 'fixture-unit.remove' },
    page: () => ({ inputs: [], next: null }),
    versionAt: () => null,
    read: () => ({ status: 'removed' }),
  });
  p.seal();
  db.transaction((tx) => {
    writeSlackConnection(
      tx,
      sourceId,
      {
        workspaceId: 'TFIXTURE',
        workspaceName: 'Synthetic workspace',
        workspaceDomain: 'fixture',
        slackUserId: viewer,
        slackUserDisplayName: null,
        appId: 'AFIXTURE',
        grantedScopes: [],
      },
      100,
      false,
    );
    writeSourceHealth(tx, sourceId, initialHealth(100), 100);
    p.materialChanged(tx, sam.material[0]!, 1);
    p.materialAccessGained(tx, sam.material);
  });
  return { db, jobs, p, records, topics, embeddings, vectors: topics.vectors! };
}

function post(
  f: ReturnType<typeof fixture>,
  channel: string,
  id: string,
  linkTo?: RecordIdentity,
  markdown?: string,
) {
  const place = { sourceId, identifier: channel };
  const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
  return f.db.transaction((tx) => {
    const stored = f.records.place(
      tx,
      {
        ...place,
        type: 'channel',
        name: channel,
        link: null,
        sourceVersion,
      },
      100,
      viewer,
    );
    f.records.access(tx, { place, viewer, visible: true, sourceVersion }, 100);
    const message = f.records.message(
      tx,
      {
        sourceId,
        identifier: id,
        place,
        link: null,
        timestamp: '1.00',
        sourceTime: 1_000,
        sourceVersion: { kind: 'original' },
        ...(markdown === undefined
          ? {}
          : {
              body: {
                original: {},
                normalize: () => ({ markdown, context: {}, translation: {} }),
              },
            }),
        markup: {
          text: id,
          mentions: [],
          links: [],
          references: linkTo
            ? [
                {
                  position: 0,
                  namespace: 'slack',
                  identifier: linkTo.identifier,
                  label: null,
                  nativeEvent: null,
                  resolution: 'unresolved',
                },
              ]
            : [],
        },
      },
      100,
      viewer,
    );
    return {
      target: { kind: 'place' as const, sourceId, id: stored.id },
      message: tx.db
        .select()
        .from(sourceMessages)
        .where(eq(sourceMessages.id, message.id))
        .get()!,
    };
  });
}

test('a reference to a message in a mapped channel does not carry the mapping to the referrer', () => {
  const f = fixture();
  try {
    const original = post(f, 'CLAUNCH', 'original');
    const referrer = post(f, 'COTHER', 'referrer', original.message);
    f.db.transaction((tx) => {
      const topic = f.topics.create(tx, { name: 'Launch' }, edit(101));
      putMapping(tx, topic, original.target);
      const mappings = mappingRows(tx.db, topic);
      const live = binding(tx.db)!;
      expect(
        mappingProofs(tx.db, f.p, mappings, [original.message], live),
      ).toMatchObject([
        { basis: { coveredMessageIds: [original.message.id] } },
      ]);
      expect(
        mappingProofs(tx.db, f.p, mappings, [referrer.message], live),
      ).toEqual([]);
    });
  } finally {
    f.db.close();
  }
});

test('ranking requires complete same-space scores but does not depend on roster access', () => {
  const f = fixture();
  try {
    const { message } = post(f, 'CLAUNCH', 'Rollout');
    const address = 'launch-row';
    const candidate = f.db.transaction((tx) => {
      tx.db
        .insert(conversationProjectedRows)
        .values({ viewer, address, born: 1, explanations: [] })
        .run();
      tx.db
        .insert(conversationProjectedMembers)
        .values({ viewer, address, messageId: message.id, ordinal: 0 })
        .run();
      f.vectors.rowChanged(tx, address, false);
      return f.topics.create(
        tx,
        { name: 'Launch', peopleIds: [sam.id] },
        edit(101),
      );
    });
    const rank = () =>
      f.db.readCommitted((db) =>
        f.vectors.rank(db, address, [candidate.topicId]),
      );
    // Embeddings owns space compatibility and returns undefined for incomplete
    // or incompatible coverage, not an empty set of qualified scores.
    const scores = vi
      .spyOn(f.embeddings, 'completeScores')
      .mockReturnValue(undefined);
    expect(rank()).toBeUndefined();
    expect(scores).toHaveBeenCalledWith(
      expect.anything(),
      { kind: 'unit', id: 'topics-row:launch-row' },
      [{ kind: 'topic', id: candidate.topicId }],
    );
    scores.mockReturnValue(new Map());
    expect(rank()?.scores).toEqual(new Map());
    const ranked = new Map([[candidate.topicId, 0.75]]);
    scores.mockReturnValue(ranked);
    expect(rank()).toMatchObject({ scores: ranked, support: [] });
    f.db.transaction((tx) => f.p.materialAccessLost(tx, sam.material));
    expect(rank()).toMatchObject({ scores: ranked, support: [] });
  } finally {
    f.db.close();
  }
});

test('a topic that is not in the question does not ask it again', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const asked: string[] = [];
  const f = fixture({
    prepare: () => true,
    generate: async (_job, prompt) => {
      asked.push(prompt);
      if (asked.length === 1) create('Offsite', 0.1);
      const { topics, messageIds } = JSON.parse(prompt.split('\n').at(-1)!) as {
        topics: { id: string }[];
        messageIds: string[];
      };
      return {
        kind: 'result',
        value: {
          judgments: topics.map(({ id }) => ({
            topicId: id,
            belongs: true,
            reason: 'About launch',
            supportingMessageIds: messageIds,
          })),
        },
        provenance: {
          task: 'topic-assignment',
          provider: 'fixture',
          model: 'fast',
          profileId: 'fast',
          profileRevision: 1,
        },
      };
    },
  });
  const address = 'launch-row';
  const ranked = new Map<string, number>();
  vi.spyOn(f.embeddings, 'completeScores').mockReturnValue(ranked);
  const create = (name: string, score: number) =>
    f.db.transaction((tx) => {
      const topic = f.topics.create(tx, { name }, edit(101));
      ranked.set(topic.topicId, score);
    });
  const { message } = post(
    f,
    'CLAUNCH',
    'Rollout',
    undefined,
    'Rollout options',
  );
  try {
    f.db.transaction((tx) => {
      tx.db
        .insert(conversationProjectedRows)
        .values({ viewer, address, born: 1, explanations: [] })
        .run();
      tx.db
        .insert(conversationProjectedMembers)
        .values({ viewer, address, messageId: message.id, ordinal: 0 })
        .run();
    });
    create('Launch', 0.9);
    f.jobs.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toHaveLength(1);
    for (const name of ['Hiring', 'Budget']) {
      create(name, 0.1);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(asked).toHaveLength(1);
      expect(
        f.db.transaction((tx) => f.topics.attentionInputs(tx, address)),
      ).toMatchObject({ complete: true, values: [{ name: 'Launch' }] });
    }
  } finally {
    const stopping = f.jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    f.db.close();
    vi.useRealTimers();
  }
});

test('rename updates the blank-description recipe but only semantics edits invalidate model bases and rescan', () => {
  const f = fixture();
  try {
    f.db.transaction((tx) => {
      const scan = () =>
        tx.db.get<{ seq: number }>(sql`
        SELECT last_trigger_seq AS seq FROM jobs WHERE type = 'topics.scan'
      `)!.seq;
      const currentMode = () =>
        tx.db
          .select()
          .from(topicEmbeddingVersions)
          .orderBy(topicEmbeddingVersions.position)
          .all()
          .at(-1)?.mode;
      const create = f.topics.create(
        tx,
        { name: 'Launch', peopleIds: [sam.id] },
        edit(101),
      );
      const seedProof = () =>
        saveBasis(tx, {
          viewer: 'local',
          topicId: create.topicId,
          address: 'launch-row',
          originKey: 'model',
          born: 1,
          producerRevision: 1,
          support: [],
          basis: {
            kind: 'model',
            positive: true,
            stale: false,
            originalTopicId: create.topicId,
            coveredMessageIds: ['rollout'],
            citedMessageIds: ['rollout'],
            reason: 'About launch',
            provenance: {
              origin: 'model',
              task: 'topic-assignment',
              provider: 'fixture',
              profileId: 'fast',
              model: 'fast',
              profileRevision: 1,
              at: 101,
            },
          },
        });
      const before = scan();
      seedProof();
      const renamed = f.topics.update(
        tx,
        create,
        { name: 'Launch plan' },
        edit(102),
      );
      const ref = { kind: 'topic' as const, id: renamed.topicId };
      const input = f.embeddings.inputs.read(tx.db, ref);
      expect(
        input.status === 'permitted' && recipeText(input.fields, 'topic:v2'),
      ).toBe('Launch plan');
      expect(renamed).toMatchObject({
        semanticsRevision: 1,
        embeddingRevision: 2,
      });
      expect(currentMode()).toBe('keep-assignments');
      expect(f.vectors.reconsiderOnPublication(tx.db, ref)).toBeUndefined();
      expect(tx.db.select().from(personalTopicBases).all()).toHaveLength(1);
      expect(scan()).toBe(before);

      let previous = renamed;
      for (const patch of [
        { description: 'Launch scope' },
        { peopleIds: [] },
      ]) {
        const lastScan = scan();
        const updated = f.topics.update(
          tx,
          previous,
          patch,
          edit(previous.updatedAt + 1),
        );
        expect(updated.semanticsRevision).toBe(previous.semanticsRevision + 1);
        expect(currentMode()).toBe('reconsider');
        expect(f.vectors.reconsiderOnPublication(tx.db, ref)).toBe('scan');
        expect(tx.db.select().from(personalTopicBases).all()).toEqual([]);
        expect(scan()).toBeGreaterThan(lastScan);
        seedProof();
        previous = updated;
      }
    });
  } finally {
    f.db.close();
  }
});

test('a reference-only place is not a channel option or mapping target even with access', () => {
  const f = fixture();
  try {
    const place = { sourceId, identifier: 'CREFERENCE' };
    const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
    const id = f.db.transaction((tx) => {
      const id = ensureSourceIdentity(
        f.records,
        tx,
        'place',
        place,
        100,
        viewer,
      );
      f.records.access(
        tx,
        { place, viewer, visible: true, sourceVersion },
        100,
      );
      return id;
    });
    const target = { kind: 'place' as const, sourceId, id };
    expect(
      f.db.readCommitted((db) => [picker(db, '', 1), readTarget(db, target)]),
    ).toEqual([[], undefined]);
    f.db.transaction((tx) =>
      f.records.place(
        tx,
        {
          ...place,
          type: 'channel',
          name: 'Discovered',
          sourceVersion,
        },
        101,
        viewer,
      ),
    );
    const [options, admitted] = f.db.readCommitted(
      (db) => [picker(db, '', 1), readTarget(db, target)] as const,
    );
    expect(options).toEqual([{ target, label: 'Discovered' }]);
    expect(admitted?.native).toMatchObject(place);
  } finally {
    f.db.close();
  }
});

test('a bare external link covers the topic judge but not the vector, and placeholders cover neither', () => {
  const f = fixture();
  try {
    const link = post(
      f,
      'C1',
      'quoted',
      undefined,
      '<https://example.test/pull/42>',
    ).message;
    const mention = post(
      f,
      'C2',
      'mention',
      undefined,
      '[private](accomplice://accounts/opaque)',
    ).message;
    const work = post(
      f,
      'C3',
      'work',
      undefined,
      '[Fix checkout timeout](https://example.test/42)',
    ).message;
    f.db.readCommitted((db) => {
      const judge = captureConversation(
        db,
        f.p,
        [],
        [link, mention, work],
        'judge',
      );
      expect(judge.coverage).toEqual([link.id, work.id]);
      expect(judge.text).toContain('<https://example.test/pull/42>');
      expect(judge.text).not.toContain('private');
      const vector = captureConversation(
        db,
        f.p,
        [],
        [link, mention, work],
        'vector',
      );
      expect(vector.coverage).toEqual([work.id]);
      expect(vector.text).toBe(
        'Conversation in : \nsomeone: Fix checkout timeout',
      );
    });
  } finally {
    f.db.close();
  }
});

test('sparse topic paging matches single-row decisions and skips an inaccessible lookahead', () => {
  const f = fixture();
  try {
    const reasons = post(f, 'CPROOF', 'off-row proof');
    const matching = post(f, 'CMAPPED', 'mapped content');
    const other = post(f, 'COTHER', 'not mapped');
    const ids = Array.from({ length: 130 }, (_, i) =>
      String(i).padStart(3, '0'),
    );
    const messages = ids.map((_address, i) =>
      i === 14
        ? matching.message
        : i === 0
          ? other.message
          : post(
              f,
              i === 67 || i === 126 ? 'CMAPPED' : 'COTHER',
              'candidate ' + i,
            ).message,
    );
    const topic = f.db.transaction((tx) => {
      const topic = f.topics.create(tx, { name: 'Sparse' }, edit(100));
      putMapping(tx, topic, matching.target);
      const proof = f.p.captureLastKnownMaterial(
        tx,
        'source-message:' + reasons.message.id,
      );
      // Different visible rows need independent member messages.
      for (const [i, address] of ids.entries()) {
        tx.db
          .insert(conversationProjectedRows)
          .values({
            address,
            viewer,
            born: 1,
            explanations: i === 67 ? [[proof]] : [],
          })
          .run();
        tx.db
          .insert(conversationProjectedMembers)
          .values({
            address,
            viewer,
            messageId: messages[i]!.id,
            ordinal: 0,
          })
          .run();
      }
      return topic;
    });
    const compare = (after: string) =>
      f.db.readCommitted((db) => {
        const live = binding(db)!;
        const expected = ids
          .filter((address) => address > after)
          .flatMap((address) =>
            f.topics.membership
              .decisions(db, 'local', address, live)
              .filter(
                ({ topicId, belongs }) => topicId === topic.topicId && belongs,
              )
              .map((decision) => ({ address, decision })),
          );
        const actual = f.topics.membership.assigned(
          db,
          'local',
          topic,
          live,
          after,
          2,
        );
        expect(
          actual.map(({ address, decision }) => ({ address, decision })),
        ).toEqual(expected.slice(0, 2));
        return actual.map(({ address }) => address);
      });
    expect(compare('')).toEqual(['014', '067']);
    f.db.transaction(({ db }) =>
      db.run(
        sql`UPDATE source_place_access SET visible=0 WHERE place='CPROOF'`,
      ),
    );
    expect(compare('014')).toEqual(['126']);
    expect(compare('126')).toEqual([]);
  } finally {
    f.db.close();
  }
});

/** One row that a topic holds by mapping or by model judgment. `permit` puts an
 * account permit in the row's proof, or in the judgment's support. */
function heldRow(
  f: ReturnType<typeof fixture>,
  by: 'mapping' | 'model',
  permit?: 'proof' | 'support',
) {
  const held = post(f, 'CHELD', 'held content');
  return f.db.transaction((tx) => {
    const topic = f.topics.create(tx, { name: 'Held' }, edit(100));
    if (by === 'mapping') putMapping(tx, topic, held.target);
    const account = f.records.account(
      tx,
      {
        sourceId,
        identifier: 'UPEER',
        kind: 'person',
        name: 'Peer',
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
      100,
    );
    const ref = 'participant-account-access:' + account.id;
    f.p.bindSourceMaterial(tx, ref, sourceId);
    f.p.materialChanged(tx, ref, 1);
    f.p.materialAccessGained(tx, [ref]);
    const evidence = f.p.captureLastKnownMaterial(tx, ref);
    tx.db
      .insert(conversationProjectedRows)
      .values({
        address: 'held',
        viewer,
        born: 1,
        explanations: permit === 'proof' ? [[evidence]] : [],
      })
      .run();
    tx.db
      .insert(conversationProjectedMembers)
      .values({
        address: 'held',
        viewer,
        messageId: held.message.id,
        ordinal: 0,
      })
      .run();
    if (by === 'model')
      saveBasis(tx, {
        viewer: 'local',
        topicId: topic.topicId,
        address: 'held',
        originKey: 'model',
        born: 1,
        producerRevision: 1,
        support: permit === 'support' ? [evidence] : [],
        basis: {
          kind: 'model',
          positive: true,
          stale: false,
          originalTopicId: topic.topicId,
          coveredMessageIds: [held.message.id],
          citedMessageIds: [held.message.id],
          reason: 'About it',
          provenance: {
            origin: 'model',
            task: 'topic-assignment',
            provider: 'fixture',
            profileId: 'fast',
            model: 'fast',
            profileRevision: 1,
            at: 101,
            recipe: 'topic-assignment:v2',
            inputFingerprint: 'fixture-fingerprint',
          },
        },
      });
    const read = () =>
      f.db.readCommitted((db) => {
        const live = binding(db)!;
        const { membership } = f.topics;
        return {
          single: membership.decisions(db, 'local', 'held', live),
          page: membership
            .assigned(db, 'local', topic, live, '', 5)
            .map(({ decision }) => decision),
        };
      });
    return { accountId: account.id, ref, read };
  });
}

test('a topic page returns model decisions the public contract accepts', () => {
  const f = fixture();
  try {
    const { single, page } = heldRow(f, 'model').read();
    expect(page).toHaveLength(1);
    expect(page).toEqual(single);
    expect(topicDecision.parse(page[0])).toEqual(page[0]);
  } finally {
    f.db.close();
  }
});

test('a topic page admits a row proved by a current account permit only', () => {
  const f = fixture();
  try {
    const { ref, read } = heldRow(f, 'mapping', 'proof');
    const before = read();
    expect(before.page).toHaveLength(1);
    expect(before.page).toEqual(before.single);
    f.db.transaction((tx) => f.p.materialAccessLost(tx, [ref]));
    expect(read()).toEqual({ single: [], page: [] });
    // Regained access has a new epoch, so the old proof stays invalid.
    f.db.transaction((tx) => f.p.materialAccessGained(tx, [ref]));
    expect(read()).toEqual({ single: [], page: [] });
  } finally {
    f.db.close();
  }
});

// The page also checks raw grants for model support. The single read relies on
// the material clock, which the projector moves with the denial.
test.each(['local', viewer])(
  'a topic page drops an account permit denied for %s before its clock moves',
  (denied) => {
    for (const [by, permit] of [
      ['mapping', 'proof'],
      ['model', 'support'],
    ] as const) {
      const f = fixture();
      try {
        const { accountId, read } = heldRow(f, by, permit);
        expect(read().page).toHaveLength(1);
        f.db.transaction((tx) =>
          f.records.accountAccess(tx, accountId, denied, false, {
            kind: 'snapshot',
            sequence: 1,
          }),
        );
        expect(read().page).toEqual([]);
      } finally {
        f.db.close();
      }
    }
  },
);
