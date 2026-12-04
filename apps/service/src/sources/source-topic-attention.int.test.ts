import { ApiError } from '@accomplice/sdk';
import { expect, test } from 'vitest';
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
    const readWhenAvailable = async () => {
      try {
        return await read();
      } catch (error) {
        // A worker commit can race the REST projection's access permit.
        if (error instanceof ApiError && error.code === 'storage_unavailable')
          return undefined;
        throw error;
      }
    };
    await w.advanceWork(5_200);
    await w.wait(
      'rollout ask admitted',
      async () => (await readWhenAvailable())?.topAsk ?? undefined,
    );
    await w.advanceWork(5_200);
    await w.wait('owned rollout has a settled policy result', async () => {
      const detail = await readWhenAvailable();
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
        const detail = await readWhenAvailable();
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
        const detail = await readWhenAvailable();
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
