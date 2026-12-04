import { expect, test } from 'vitest';
import { pairAnswer } from '../grouping.test-support.js';
import {
  outcomeWalkthrough,
  groupingSource,
  groupingViewer,
} from './source-outcome.test-support.js';

test('emitted attention REST holds a manager ask during checking and fences a pre-revocation response', async () => {
  const replyCheck = Promise.withResolvers<void>();
  const heldModel = Promise.withResolvers<void>();
  const captured = Promise.withResolvers<void>();
  const publish = Promise.withResolvers<void>();
  let stopBeforePublish = false;
  let admittedCheck = false;
  let policyCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    undefined,
    undefined,
    async (turn) => {
      if (turn.triggeringReply) {
        admittedCheck = true;
        await replyCheck.promise;
        return {
          decisions: turn.prior
            .filter(({ status }) => status === 'outstanding')
            .map(({ id }) => ({
              status: 'handled',
              askId: id,
              reason: 'answered-by-user',
              witnessMessageIds: [turn.triggeringReply],
            })),
        };
      }
      const intro = turn.messages.find(
        ({ text }) => text === 'Decide the release date',
      );
      const prior = turn.prior.find(
        ({ introducingMessageId }) => introducingMessageId === intro?.id,
      );
      return {
        outstanding:
          intro?.author && prior?.status !== 'handled'
            ? [
                {
                  kind: 'decision',
                  askerId: intro.author,
                  introducingMessageId: intro.id,
                  supportingMessageIds: [intro.id],
                  text: 'Decide the release date',
                  existingAskId: prior?.id ?? null,
                },
              ]
            : [],
        handled: [],
      };
    },
    async () => {
      if (!stopBeforePublish) return;
      stopBeforePublish = false;
      captured.resolve();
      await publish.promise;
    },
    async (turn) => {
      policyCalls++;
      await heldModel.promise;
      return {
        decisions: turn.rules.flatMap(({ id, askIds }) =>
          askIds.map((askId) => ({
            ruleId: id,
            askId,
            matched: false,
            messageIds: [],
          })),
        ),
      };
    },
  );
  try {
    await w.places([['DMANAGER', 'dm']]);
    await w.send({
      accounts: [w.account(groupingViewer), w.account('UMANAGER')],
      evidence: [
        {
          sourceId: groupingSource,
          subject: { sourceId: groupingSource, identifier: groupingViewer },
          subjectKind: 'account',
          factKey: 'participant-manager-field',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: { kind: 'slack-manager-field', field: 'MANAGER', at: 1 },
          },
        },
        {
          sourceId: groupingSource,
          subject: { sourceId: groupingSource, identifier: groupingViewer },
          subjectKind: 'account',
          factKey: 'participant-manager',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: {
              kind: 'slack-manager',
              field: 'MANAGER',
              manager: 'UMANAGER',
              at: 1,
            },
          },
        },
      ],
    });
    expect((await w.client.getAttentionPolicy()).rules).toHaveLength(14);
    expect((await w.request('/v1/attention/todo?viewer=someone')).status).toBe(
      400,
    );
    expect(
      (await w.request('/v1/attention/todo', 'GET', undefined, '', false))
        .status,
    ).toBe(401);
    expect((await w.request('/v1/items/not-an-id/attention')).status).toBe(400);
    const root = w.post('DMANAGER', 1000, 'Decide the release date', {
      author: 'UMANAGER',
    });
    const [message] = await w.send({ messages: [root] });
    const address = await w.address(message!);
    const itemId = 'r-' + address;
    const read = () => w.client.getItemAttention({ params: { id: itemId } });
    await w.advanceWork(5_100);
    const initial = await w
      .wait('formal manager DM with policy model blocked', async () => {
        const detail = await read();
        return detail.state !== 'pending' && detail.attention === 'input'
          ? detail
          : undefined;
      })
      .catch(async (error: unknown) => {
        const detail = await read();
        const state =
          detail.state === 'pending'
            ? detail.state
            : [
                detail.state,
                detail.attention,
                detail.why.matches.map(({ ruleId }) => ruleId),
              ];
        throw new Error(
          JSON.stringify({
            state,
            asks: detail.topAsk?.status,
            jobs: w.rows(
              "SELECT type,state,attempts,blocked_reason,last_error,run_after FROM jobs WHERE type like 'attention.%'",
            ),
            policyCalls,
          }),
          { cause: error },
        );
      });
    const timing = w.rows<{ elapsed: number }>(
      `SELECT value.committed_at - admitted.committed_at AS elapsed
       FROM change_log admitted JOIN change_log value ON value.subject_id = admitted.subject_id
       WHERE admitted.subject_id = ? AND admitted.kind = 'attention.ask.changed'
         AND value.kind = 'property.changed' AND json_extract(value.data, '$.name') = 'attention'
         AND value.position > admitted.position ORDER BY value.position LIMIT 1`,
      itemId,
    )[0];
    expect(timing?.elapsed).toBeDefined();
    expect(timing!.elapsed).toBeLessThan(5_000);
    expect(initial).toMatchObject({
      attention: 'input',
      importance: 'high',
      headline: 'Manager asks you',
    });
    expect(initial.why.matches.map(({ name }) => name)).toEqual([
      'Manager asks you',
      'Your manager is part of it',
      'A message from a person',
    ]);
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      { itemId, checking: false },
    ]);
    await w.advanceWork(5_200);
    await w.wait(
      'unstructured rules are held in flight',
      () => policyCalls === 1 || undefined,
    );
    await w.send({
      messages: [
        w.post('DMANAGER', 2000, 'Friday', {
          author: groupingViewer,
          parent: root,
        }),
      ],
    });
    await w.wait(
      'reply reaches separate priority check',
      () => admittedCheck || undefined,
    );
    expect(await read()).toMatchObject({
      attention: 'input',
      importance: 'high',
      checking: true,
    });
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      { itemId, checking: true },
    ]);
    replyCheck.resolve();
    const cleared = await w.wait(
      'formal fallback follows admitted clearance',
      async () => {
        const detail = await read();
        return detail.state !== 'pending' && detail.attention === 'watch'
          ? detail
          : undefined;
      },
    );
    expect(cleared).toMatchObject({
      importance: 'high',
      checking: false,
      topAsk: null,
    });
    expect(await w.client.getAttentionTodo()).toEqual({ items: [] });
    expect(policyCalls).toBe(1);
    stopBeforePublish = true;
    const response = w.request('/v1/items/' + itemId + '/attention');
    let responseCaptured = false;
    void captured.promise.then(() => {
      responseCaptured = true;
    });
    await w.wait(
      'attention read captured before permit',
      () => responseCaptured || undefined,
    );
    await w.access('DMANAGER', false, 2);
    publish.resolve();
    expect(await response).toMatchObject({
      status: 404,
      body: { error: { code: 'not_found' } },
    });
    expect(await w.client.getAttentionTodo()).toEqual({ items: [] });
    heldModel.resolve();
    await w.wait(
      'late attention model result is rejected',
      () =>
        w.rows(
          "SELECT a.id FROM job_attempts a JOIN jobs j ON j.id=a.job_id WHERE j.type IN ('attention.unstructured', 'attention.unstructured.background') AND a.outcome='rejected-access'",
        ).length || undefined,
    );
    expect(w.rows('SELECT 1 FROM attention_unstructured_results')).toEqual([]);
  } finally {
    replyCheck.resolve();
    heldModel.resolve();
    publish.resolve();
  }
}, 30_000);

test('setup loss removes just model effects; restoration admits no old decisions', async () => {
  const replacement = Promise.withResolvers<void>();
  let holdReplacement = false;
  let replacements = 0;
  let policyCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    undefined,
    undefined,
    (turn) => {
      const rollout = turn.messages.find(
        ({ text }) => text === 'Rollout choice',
      );
      return {
        outstanding: rollout?.author
          ? [
              {
                kind: 'decision',
                askerId: rollout.author,
                introducingMessageId: rollout.id,
                supportingMessageIds: [rollout.id],
                text: 'Choose the rollout',
                existingAskId: turn.prior[0]?.id ?? null,
              },
            ]
          : [],
        handled: [],
      };
    },
    undefined,
    async (turn) => {
      policyCalls++;
      if (holdReplacement) {
        replacements++;
        await replacement.promise;
      }
      const rollout = turn.messages.find(
        ({ text }) => text === 'Rollout choice',
      );
      const support = turn.messages.find(
        ({ text }) => text === 'Covered by engineering',
      );
      return {
        decisions: turn.rules.flatMap(({ id, askIds }) =>
          askIds.map((askId) => ({
            ruleId: id,
            askId,
            matched:
              (id === 'owned-decision' && !!rollout && askId !== null) ||
              (id === 'someone-else' && !!support),
            messageIds: rollout
              ? [rollout.id]
              : support
                ? [support.id, 'not-visible']
                : [],
          })),
        ),
      };
    },
  );
  try {
    await w.places([
      ['CROLLOUT', 'channel'],
      ['CSUPPORT', 'channel'],
    ]);
    const identity = (identifier: string) => ({
      sourceId: groupingSource,
      identifier,
    });
    await w.send({
      accounts: [
        w.account(groupingViewer),
        w.account('UMANAGER'),
        w.account('UENGINEER'),
      ],
      evidence: [
        {
          sourceId: groupingSource,
          subject: identity(groupingViewer),
          subjectKind: 'account',
          factKey: 'participant-manager-field',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: { kind: 'slack-manager-field', field: 'MANAGER', at: 1 },
          },
        },
        {
          sourceId: groupingSource,
          subject: identity(groupingViewer),
          subjectKind: 'account',
          factKey: 'participant-manager',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: {
              kind: 'slack-manager',
              field: 'MANAGER',
              manager: 'UMANAGER',
              at: 1,
            },
          },
        },
      ],
    });
    const tagged = w.post('CSUPPORT', 1_000, 'Covered by engineering', {
      author: 'UMANAGER',
    });
    tagged.markup!.mentions = [
      { kind: 'user', identifier: groupingViewer, label: null },
    ];
    const [rollout, support] = await w.send({
      messages: [
        w.post('CROLLOUT', 1_000, 'Rollout choice', { author: 'UENGINEER' }),
        tagged,
      ],
    });
    const ids = {
      rollout: 'r-' + (await w.address(rollout!)),
      support: 'r-' + (await w.address(support!)),
    };
    const project = await w.client.createTopic({
      body: { name: 'Rollout', relationship: ['owner'] },
    });
    const places = await w.client.listTopicMappingOptions({
      query: { kind: 'slack-channel' },
    });
    const target = places.options.find(
      ({ label }) => label === 'CROLLOUT',
    )!.target;
    await w.client.addTopicMapping({
      params: { topicId: project.id },
      body: { revision: project.revision, target },
    });
    const read = (id: string) => w.client.getItemAttention({ params: { id } });
    await w.advanceWork(5_200);
    const admitted = await w.wait(
      'rollout ask reaches the authorized row',
      async () => (await read(ids.rollout)).topAsk ?? undefined,
    );
    await w.advanceWork(5_200);
    const settled = () =>
      w.wait('rollout and support policy settle', async () => {
        const [r, s] = await Promise.all([
          read(ids.rollout),
          read(ids.support),
        ]);
        return r.state === 'set' &&
          r.attention === 'input' &&
          s.state === 'set' &&
          s.attention === 'watch' &&
          s.importance === 'medium'
          ? { r, s }
          : undefined;
      });
    const first = await settled();
    expect(first.r).toMatchObject({
      importance: 'high',
      headline: 'Your decision on something you own',
    });
    expect(
      first.s.why.matches.find(({ ruleId }) => ruleId === 'someone-else')
        ?.evidence,
    ).toEqual(expect.arrayContaining([{ kind: 'message', id: support }]));
    expect(JSON.stringify(first.s.why)).not.toContain('not-visible');
    expect(
      (await w.client.getAttentionTodo()).items.map(({ itemId }) => itemId),
    ).toEqual([ids.rollout]);

    const callsBefore = policyCalls;
    await w.send({ accounts: [w.account('UUNRELATED')] });
    await w.holdTopics(true);
    expect(await read(ids.rollout)).toEqual(first.r);
    await w.holdTopics(false);
    await w.advanceWork(5_200);
    expect(await read(ids.rollout)).toEqual(first.r);
    expect(await read(ids.support)).toEqual(first.s);
    expect(policyCalls).toBe(callsBefore);

    const route = (await w.client.listAiRoutes({})).items.find(
      ({ task }) => task === 'attention',
    )!;
    const blocked = await w.client.updateAiRoute({
      params: { task: 'attention' },
      body: { profileId: 'stronger', expectedVersion: route.version },
    });
    expect(blocked.status).toBe('needs-setup');
    const fallback = await w.wait(
      'previously settled rows switch to formal only',
      async () => {
        const [r, s] = await Promise.all([
          read(ids.rollout),
          read(ids.support),
        ]);
        return r.state === 'set' &&
          r.attention === 'watch' &&
          s.state === 'set' &&
          s.importance === 'high'
          ? { r, s }
          : undefined;
      },
    );
    expect(fallback.r).toMatchObject({
      topAsk: admitted,
      importance: 'high',
      headline: 'Something you own',
    });
    expect(
      fallback.r.why.model.every(
        ({ state }) => state === 'waiting for AI setup',
      ),
    ).toBe(true);
    expect(fallback.s.why.matches.map(({ ruleId }) => ruleId)).not.toContain(
      'someone-else',
    );
    expect(await w.client.getAttentionTodo()).toEqual({ items: [] });
    await w.advanceWork(5_200);
    expect(
      w.rows(
        "SELECT id FROM jobs WHERE type IN ('attention.unstructured', 'attention.unstructured.background') AND state IN ('pending', 'running', 'blocked')",
      ),
    ).toEqual([]);
    expect(policyCalls).toBe(callsBefore);

    holdReplacement = true;
    const restoredRoute = await w.client.updateAiRoute({
      params: { task: 'attention' },
      body: { profileId: 'fast', expectedVersion: blocked.version },
    });
    expect(restoredRoute.status).toBe('ready');
    await w
      .wait('restored route says it is checking', async () => {
        const r = await read(ids.rollout);
        return (
          (r.state === 'set' &&
            r.why.model.every(({ state }) => state === 'checking')) ||
          undefined
        );
      })
      .catch(async (error: unknown) => {
        const r = await read(ids.rollout);
        throw new Error(
          JSON.stringify({
            state: r.state,
            model: r.state === 'pending' ? null : r.why.model,
            route: w.rows(
              'SELECT route_identity, route_generation, sweeping FROM attention_refresh',
            ),
            jobs: w.rows(
              "SELECT type,state,attempts,blocked_reason,last_error FROM jobs WHERE type LIKE 'attention.sweep%' OR type LIKE 'attention.judge.background%'",
            ),
          }),
          { cause: error },
        );
      });
    await w.advanceWork(5_200);
    await w.wait(
      'fresh policy is held at provider',
      () => replacements > 0 || undefined,
    );
    expect(await read(ids.rollout)).toMatchObject({
      attention: 'watch',
      topAsk: admitted,
    });
    expect(await read(ids.support)).toMatchObject({
      attention: 'watch',
      importance: 'high',
    });
    replacement.resolve();
    await settled();
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      { itemId: ids.rollout, topAsk: admitted },
    ]);
  } finally {
    replacement.resolve();
  }
}, 40_000);
