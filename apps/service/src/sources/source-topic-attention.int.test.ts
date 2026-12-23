import { expect, test, vi } from 'vitest';
import { ConversationReservation } from '../conversation-reservation.js';
import { pairAnswer } from '../grouping.test-support.js';
import {
  outcomeWalkthrough,
  groupingViewer,
} from './source-outcome.test-support.js';
import {
  topicWalkthrough,
  judgeTopics,
  topicDetailFor,
  topicStates,
} from './source-topics.test-support.js';

test('Launch keeps its manual choice, carries a merged mapping, and accepts a new survivor judgment', async () => {
  let merged = false;
  const captured: string[] = [];
  const w = await topicWalkthrough((turn) => {
    if (merged && turn.conversation.includes('Needs new model')) {
      captured.push(
        ...turn.topics
          .filter(({ name }) => name === 'Launch')
          .map(({ description }) => description ?? ''),
      );
      return judgeTopics(
        turn,
        (name) => name === 'Launch',
        'Surviving Launch judgment',
      );
    }
    return judgeTopics(turn, () => false);
  });
  await w.places([
    ['CMANUAL', 'channel'],
    ['CMAPPED', 'channel'],
    ['CMODEL', 'channel'],
  ]);
  const [a, b, c] = await w.send({
    messages: [
      w.post('CMANUAL', 0, 'Pinned Launch work'),
      w.post('CMAPPED', 1000, 'Channel plan'),
      w.post('CMODEL', 2000, 'Needs new model'),
    ],
  });
  const manual = await w.address(a!),
    mapped = await w.address(b!),
    inferred = await w.address(c!);
  const launch = await w.client.createTopic({
    body: { name: 'Launch', description: 'Keep Launch scope' },
  });
  const incoming = await w.client.createTopic({
    body: {
      name: 'Archive duplicate',
      description: 'Do not keep duplicate scope',
    },
  });
  const target = (
    await w.client.listTopicMappingOptions({ query: { kind: 'slack-channel' } })
  ).options.find(({ label }) => label === 'CMAPPED')!.target;
  const mapping = await w.client.addTopicMapping({
    params: { topicId: incoming.id },
    body: { revision: incoming.revision, target },
  });
  await w.client.setConversationTopic({
    params: { address: manual },
    body: { topicId: launch.id, choice: 'add' },
  });
  await w.wait(
    'both topics and model settle before merge',
    () => topicStates(w).length === 0 || undefined,
  );
  expect(await w.signals(inferred)).toEqual([]);
  merged = true;
  const survivor = await w.client.mergeTopic({
    params: { topicId: launch.id },
    body: {
      revision: launch.revision,
      sourceTopicId: incoming.id,
      sourceRevision: mapping.revision,
    },
  });
  expect(survivor.description).toBe('Keep Launch scope');
  expect(survivor.assignments).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        address: manual,
        decision: expect.objectContaining({
          winningBasis: expect.objectContaining({
            kind: 'choice',
            originalTopicId: launch.id,
          }),
        }),
      }),
      expect.objectContaining({
        address: mapped,
        decision: expect.objectContaining({
          winningBasis: expect.objectContaining({
            kind: 'mapping',
            originalTopicId: incoming.id,
          }),
        }),
      }),
    ]),
  );
  expect(
    (
      await w.client.listTopicMappings({
        params: { topicId: launch.id },
        query: {},
      })
    ).mappings,
  ).toEqual([mapping.mapping]);
  await w.wait('survivor is evaluated against its own description', async () =>
    (await topicDetailFor(w, launch.id)).assignments.find(
      ({ address, decision }) =>
        address === inferred &&
        decision.winningBasis?.reason === 'Surviving Launch judgment',
    ),
  );
  expect(captured).toContain('Keep Launch scope');
  for (const address of [manual, mapped, inferred])
    expect(await w.signals(address)).toEqual([
      { topicId: launch.id, effectiveWeight: 'low', relationship: [] },
    ]);
}, 30_000);

test('unmapping a topic while checking retains To do without buying another policy decision', async () => {
  const held = Promise.withResolvers<void>();
  let checking = false;
  let policyCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    (turn) => ({
      judgments: turn.topics.map(({ id }) => ({
        topicId: id,
        belongs: false,
        reason: 'Only an explicit mapping assigns this topic',
        supportingMessageIds: [],
      })),
    }),
    [],
    async (turn) => {
      if (turn.triggeringReply) {
        checking = true;
        await held.promise;
        return {
          decisions: turn.prior
            .filter(({ status }) => status === 'outstanding')
            .map(({ id }) => ({ status: 'kept', askId: id })),
        };
      }
      const intro = turn.messages.find(
        ({ text }) => text === 'Choose a rollout size',
      );
      return {
        outstanding: intro?.author
          ? [
              {
                kind: 'decision',
                askerId: intro.author,
                introducingMessageId: intro.id,
                supportingMessageIds: [intro.id],
                text: 'Choose a rollout size',
                existingAskId: turn.prior[0]?.id ?? null,
              },
            ]
          : [],
        handled: [],
      };
    },
    undefined,
    (turn) => {
      policyCalls++;
      return {
        decisions: turn.rules.flatMap(({ id, askIds }) =>
          askIds.map((askId) => ({
            ruleId: id,
            askId,
            matched: id === 'owned-decision' && askId !== null,
            messageIds: turn.messages[0] ? [turn.messages[0].id] : [],
          })),
        ),
      };
    },
  );
  try {
    await w.places([['CROLLOUT', 'channel']]);
    await w.send({
      accounts: [w.account(groupingViewer), w.account('UENGINEER')],
    });
    const project = await w.client.createTopic({
      body: { name: 'Rollout', relationship: ['owner'] },
    });
    const places = await w.client.listTopicMappingOptions({
      query: { kind: 'slack-channel' },
    });
    const target = places.options.find(
      ({ label }) => label === 'CROLLOUT',
    )!.target;
    const mapping = await w.client.addTopicMapping({
      params: { topicId: project.id },
      body: { revision: project.revision, target },
    });
    const root = w.post('CROLLOUT', 1000, 'Choose a rollout size', {
      author: 'UENGINEER',
    });
    const [rootId] = await w.send({ messages: [root] });
    const itemId = 'r-' + (await w.address(rootId!));
    const params = { id: itemId };
    const read = () => w.client.getItemAttention({ params });
    await w.advanceWork(5_200);
    await w.wait(
      'rollout ask admitted',
      async () => (await read())?.topAsk ?? undefined,
    );
    await w.advanceWork(5_200);
    await w.wait('owned rollout has a settled policy result', async () => {
      const detail = await read();
      return detail?.state === 'set' && detail.attention === 'input'
        ? detail
        : undefined;
    });
    const count = policyCalls;
    const stored = () =>
      w.rows(
        'SELECT * FROM attention_unstructured_results WHERE item_id = ?',
        itemId,
      );
    const before = stored();
    expect(before).toHaveLength(1);
    await w.send({
      messages: [
        w.post('CROLLOUT', 2_000, 'What date?', {
          author: groupingViewer,
          parent: root,
        }),
      ],
    });
    await w.wait('reply check entered provider', () => checking || undefined);

    await w.client.deleteTopicMapping({
      params: { topicId: project.id, mappingId: mapping.mapping.id },
      body: { revision: mapping.revision },
    });
    await w.advanceWork(8_000);
    expect(await read()).toMatchObject({
      checking: true,
      attention: 'input',
      headline: 'Your decision on something you own',
    });
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      { itemId, checking: true },
    ]);
    expect(stored()).toEqual(before);
    expect(policyCalls).toBe(count);

    held.resolve();
    await w.wait(
      'formal judgment uses the new topic membership after checking',
      async () => {
        const detail = await read();
        return detail &&
          detail.state !== 'pending' &&
          !detail.checking &&
          detail.attention === 'watch'
          ? detail
          : undefined;
      },
    );
    await w.advanceWork(5_200);
    const refreshed = await w.wait(
      'model settles on the new inputs',
      async () => {
        const detail = await read();
        return detail?.state === 'set' &&
          detail.why.model.every(({ state }) => state === 'ready')
          ? detail
          : undefined;
      },
    );
    const afterCalls = policyCalls;
    const afterModel = stored();
    const restarted = await w.restart();
    await restarted.advanceWork(40_000);
    expect(await restarted.client.getItemAttention({ params })).toEqual(
      refreshed,
    );
    expect(stored()).toEqual(afterModel);
    expect(policyCalls).toBe(afterCalls);
  } finally {
    held.resolve();
  }
}, 35_000);

test.each([false, true])(
  'ready saves follow earlier covered turns, but precede the next queued turn (mixed=%s)',
  async (mixed) => {
    const entered = Promise.withResolvers<void>();
    const submit = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    let first = true;
    let saves: Promise<unknown>[] = [];
    const w = await outcomeWalkthrough(
      () => undefined,
      undefined,
      undefined,
      groupingViewer,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      async ({ request, family }) => {
        if (
          family === 'attention' &&
          'kind' in request &&
          request.kind === 'policy'
        ) {
          if (first) {
            first = false;
            entered.resolve();
            await submit.promise;
          } else {
            // All four saves were already posted before the second turn.
            expect(
              w.rows(
                "SELECT 1 FROM source_places WHERE identifier LIKE 'COVERED-SAVE-%'",
              ),
            ).toHaveLength(4);
            waiting.resolve();
          }
        }
      },
    );
    const conversation = new ConversationReservation();
    try {
      if (mixed) {
        await w.places([['CMIXED', 'channel']]);
        const [message] = await w.send({
          messages: [w.post('CMIXED', 0, 'Synthetic conversation')],
        });
        const address = await w.address(message!);
        const offer = await w.database.conversation(
          address,
          undefined,
          conversation,
          false,
          new AbortController().signal,
        );
        expect(offer?.status).toBe(200);
      }
      const dispatched = Promise.withResolvers<void>();
      const covered = w.database.covered.bind(w.database);
      vi.spyOn(w.database, 'covered').mockImplementation((...args) => {
        const turn = covered(...args);
        dispatched.resolve();
        return turn;
      });
      const policy = w.client.getAttentionPolicy();
      if (mixed) await dispatched.promise;
      else await entered.promise;
      const next = w.client.getAttentionPolicy();
      saves = Array.from({ length: 4 }, (_, i) =>
        w.places([['COVERED-SAVE-' + i, 'channel']]),
      );
      if (mixed) {
        conversation.cancel();
        await entered.promise;
      }
      submit.resolve();
      const result = await policy;
      await waiting.promise;
      expect(await next).toEqual(result);
    } finally {
      conversation.cancel();
      submit.resolve();
      await Promise.allSettled(saves);
    }
  },
);

test('a withdrawal posted during a live covered offer commits only after reply submission', async () => {
  const place = 'CHELD';
  let armed = false;
  let offers = 0;
  let committedBeforeClaim: boolean | undefined;
  let withdrawal: Promise<unknown> | undefined;
  const visible = () =>
    w.rows<{ visible: number }>(
      'SELECT visible FROM source_place_access WHERE place = ?',
      place,
    )[0]!.visible;
  const w = await outcomeWalkthrough(
    () => undefined,
    undefined,
    undefined,
    groupingViewer,
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    async () => {
      if (!armed) return;
      offers++;
      if (withdrawal) return;
      withdrawal = w.database.conversationFixture({
        kind: 'quiet-profile-access',
        target: 'place',
        id: place,
        visible: false,
      });
      // Keep HTTP from claiming while the separate reader observes the writer.
      // This gives the writer a chance to run without using up its 100 ms offer.
      const until = performance.now() + 40;
      committedBeforeClaim = false;
      while (performance.now() < until) {
        if (visible() === 0) {
          committedBeforeClaim = true;
          break;
        }
      }
    },
  );
  try {
    await w.places([[place, 'private-channel']]);
    expect(visible()).toBe(1);
    armed = true;
    const response = await w.requestRaw(
      '/v1/topic-mapping-options?kind=slack-channel&limit=5',
    );
    await withdrawal;
    expect(response.statusCode).toBe(200);
    expect(response.json().options).toMatchObject([{ label: place }]);
    expect({ offers, committedBeforeClaim }).toEqual({
      offers: 1,
      committedBeforeClaim: false,
    });
    expect(visible()).toBe(0);
  } finally {
    await withdrawal;
  }
});

test('a discarded page and mapping receipt are re-sealed after a raw same-head withdrawal', async () => {
  let abandon: ((last: boolean) => Promise<void>) | undefined;
  const w = await outcomeWalkthrough(
    () => undefined,
    undefined,
    undefined,
    groupingViewer,
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    async (_request, reservation, last) => {
      const boundary = abandon;
      if (!boundary) return;
      abandon = undefined;
      reservation.cancel();
      await boundary(last);
    },
  );
  const withdraw = async (visible: boolean) => {
    const heads = await w.database.conversationFixture({
      kind: 'quiet-profile-access',
      target: 'place',
      id: 'CWITHDRAWN',
      visible,
    });
    expect(heads).toEqual([heads![0], heads![0]]);
    expect(
      w.rows(
        "SELECT visible FROM source_place_access WHERE place='CWITHDRAWN'",
      ),
    ).toEqual([{ visible: visible ? 1 : 0 }]);
  };
  await w.places([['CWITHDRAWN', 'private-channel']]);
  const query = { kind: 'slack-channel' as const, limit: '1' };
  const { options } = await w.client.listTopicMappingOptions({ query });
  const target = options[0]!.target;
  expect(options[0]!.label).toBe('CWITHDRAWN');
  abandon = async (last) => {
    expect(last).toBe(false);
    await withdraw(false);
  };
  const page = await w.request(
    '/v1/topic-mapping-options?kind=slack-channel&limit=1',
  );
  expect(page).toEqual({
    status: 200,
    body: { options: [], nextCursor: null },
  });
  await withdraw(true);
  const topic = await w.client.createTopic({
    body: { name: 'Synthetic topic' },
  });
  const request = {
    params: { topicId: topic.id },
    body: { revision: topic.revision, target },
    identity: 'once-mapping',
  };
  abandon = async (last) => {
    expect(last).toBe(false);
    expect(w.rows('select 1 from personal_topic_mappings')).toHaveLength(1);
    await withdraw(false);
  };
  const saved = await w.client.addTopicMapping(request);
  expect(saved.mapping).toEqual({ id: saved.mapping.id, available: false });
  expect(await w.client.addTopicMapping(request)).toEqual(saved);
  expect(w.rows('select 1 from personal_topic_mappings')).toHaveLength(1);

  await withdraw(true);
  const [privateMessage] = await w.send({
    messages: [w.post('CWITHDRAWN', 0, 'Withdrawn topic evidence')],
  });
  const address = await w.address(privateMessage!);
  const detailPath = '/v1/topics/' + topic.id;
  const mappingsPath = detailPath + '/mappings';
  let sequence = 1;
  for (const raw of [true, false]) {
    for (const path of [detailPath, mappingsPath]) {
      const before = await w.requestRaw(path);
      expect(before.statusCode).toBe(200);
      expect(before.body).toContain(
        path === detailPath ? 'Withdrawn topic evidence' : 'CWITHDRAWN',
      );
      expect(before.body).toContain(path === detailPath ? address : target.id);
      const changeAccess = async (visible: boolean) => {
        if (raw) await withdraw(visible);
        else await w.access('CWITHDRAWN', visible, ++sequence);
        expect(
          w.rows(
            "SELECT visible FROM source_place_access WHERE place='CWITHDRAWN'",
          ),
        ).toEqual([{ visible: Number(visible) }]);
      };
      let withdrawal: Promise<void> | undefined;
      abandon = async (last) => {
        expect(last).toBe(false);
        withdrawal = changeAccess(false);
        await withdrawal;
      };
      const after = await w.requestRaw(path);
      expect(abandon).toBeUndefined();
      expect(withdrawal).toBeDefined();
      await withdrawal;
      expect(
        after.statusCode,
        `${raw ? 'raw' : 'service'} ${path}: ${after.body}`,
      ).toBe(200);
      for (const secret of [
        address,
        target.id,
        'CWITHDRAWN',
        'Withdrawn topic evidence',
        privateMessage!,
      ])
        expect(after.body).not.toContain(secret);
      expect(after.json()).toEqual(
        path === detailPath
          ? { ...before.json(), assignments: [], nextCursor: null }
          : {
              mappings: [{ id: saved.mapping.id, available: false }],
              nextCursor: null,
            },
      );
      await changeAccess(true);
    }
  }

  await w.places([
    ['CSEEK-A', 'channel'],
    ['CSEEK-B', 'private-channel'],
    ['CSEEK-C', 'channel'],
  ]);
  const seek = { ...query, search: 'CSEEK' };
  const all = (
    await w.client.listTopicMappingOptions({ query: { ...seek, limit: '50' } })
  ).options;
  const first = await w.client.listTopicMappingOptions({ query: seek });
  expect(first.options).toEqual(all.slice(0, 1));
  expect(first.nextCursor).not.toBeNull();
  await w.database.conversationFixture({
    kind: 'quiet-profile-access',
    target: 'place',
    id: first.options[0]!.label,
    visible: false,
  });
  const next = await w.client.listTopicMappingOptions({
    query: { ...seek, after: first.nextCursor! },
  });
  expect(next.options).toEqual(all.slice(1, 2));
  expect(next.nextCursor).not.toBeNull();
  expect(
    await w.client.listTopicMappingOptions({
      query: { ...seek, after: next.nextCursor! },
    }),
  ).toEqual({ options: all.slice(2), nextCursor: null });
  await expect(
    w.client.listTopicMappingOptions({
      query: { ...seek, search: 'other-scope', after: first.nextCursor! },
    }),
  ).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
});
