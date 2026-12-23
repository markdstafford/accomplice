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
  let onPrepared: ((prepared: string) => Promise<void>) | undefined;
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
    undefined,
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
    undefined,
    async (_input, reservation, last, offer) => {
      if (onPrepared) {
        const withdraw = onPrepared;
        onPrepared = undefined;
        expect(last).toBe(false);
        expect(offer.status).toBe(200);
        reservation.cancel();
        await withdraw(Buffer.from(offer.body!).toString('utf8'));
        return;
      }
      if (!stopBeforePublish) return;
      reservation.cancel();
      stopBeforePublish = false;
      captured.resolve();
      await publish.promise;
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
    const rawAccess = async (visible: boolean) => {
      const heads = await w.database.conversationFixture({
        kind: 'quiet-profile-access',
        target: 'place',
        id: 'DMANAGER',
        visible,
      });
      expect(heads).toEqual([heads![0], heads![0]]);
      expect(
        w.rows(
          "SELECT visible FROM source_place_access WHERE place='DMANAGER'",
        ),
      ).toEqual([{ visible: Number(visible) }]);
    };
    for (const [url, kind] of [
      ['/v1/items/' + itemId + '/attention', 'legacy'],
      [
        '/v1/items/' + itemId + '/attention?includeChoiceState=true',
        'extended',
      ],
      ['/v1/attention/todo', 'todo'],
    ] as const) {
      onPrepared = async (prepared) => {
        expect(prepared).toContain(itemId);
        expect(prepared).toContain('Decide the release date');
        if (kind !== 'todo') {
          expect(Object.hasOwn(JSON.parse(prepared), 'activeChoice')).toBe(
            kind === 'extended',
          );
        }
        await rawAccess(false);
      };
      const response = await w.requestRaw(url);
      expect(onPrepared).toBeUndefined();
      expect(response.statusCode).toBe(kind === 'todo' ? 200 : 404);
      expect(response.json()).toEqual(
        kind === 'todo'
          ? { items: [] }
          : { error: { code: 'not_found', message: 'Not found' } },
      );
      for (const secret of [
        itemId,
        message!,
        'Decide the release date',
        'UMANAGER',
      ])
        expect(response.body).not.toContain(secret);
      await rawAccess(true);
    }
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
    const response = w.requestRaw('/v1/items/' + itemId + '/attention');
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
    const admitted = await response;
    expect(admitted.statusCode).toBe(404);
    expect(admitted.json()).toEqual({
      error: { code: 'not_found', message: 'Not found' },
    });
    expect(admitted.body).not.toContain(itemId);
    expect(admitted.body).not.toContain(message!);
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

    // Use distinct rows for service-mediated revocation, which can retire the
    // judgment and ask rather than just flipping the current permission.
    for (const kind of ['extended', 'todo'] as const) {
      const place = 'DM_' + kind.toUpperCase();
      await w.places([[place, 'dm']]);
      const [id] = await w.send({
        messages: [
          w.post(place, 3000, 'Decide the release date', {
            author: 'UMANAGER',
          }),
        ],
      });
      const item = 'r-' + (await w.address(id!));
      await w.advanceWork(5_200);
      await w.wait(
        'the new manager ask is input',
        () =>
          w.rows(
            "SELECT 1 FROM attention_effective WHERE item_id=? AND attention='input'",
            item,
          ).length || undefined,
      );
      onPrepared = async (prepared) => {
        expect(prepared).toContain(item);
        await w.access(place, false, 2);
        expect(
          w.rows(
            'SELECT visible FROM source_place_access WHERE place=?',
            place,
          ),
        ).toEqual([{ visible: 0 }]);
      };
      const response = await w.requestRaw(
        kind === 'todo'
          ? '/v1/attention/todo'
          : '/v1/items/' + item + '/attention?includeChoiceState=true',
      );
      expect(onPrepared).toBeUndefined();
      expect(response.statusCode).toBe(kind === 'todo' ? 200 : 404);
      expect(response.json()).toEqual(
        kind === 'todo'
          ? { items: [] }
          : { error: { code: 'not_found', message: 'Not found' } },
      );
      for (const secret of [item, id!, 'Decide the release date', 'UMANAGER'])
        expect(response.body).not.toContain(secret);
    }
  } finally {
    replyCheck.resolve();
    heldModel.resolve();
    publish.resolve();
  }
}, 30_000);

test('attention detail and To do drop a judgment when its off-row manager evidence is withdrawn', async () => {
  const dm = 'DMANAGER';
  const directory = 'CMANAGERPROOF';
  const ask = 'Choose the launch date';
  let withdrawAtOffer: ((prepared: string) => Promise<void>) | undefined;
  const w = await outcomeWalkthrough(
    () => undefined,
    undefined,
    undefined,
    groupingViewer,
    undefined,
    [],
    (turn) => {
      const intro = turn.messages.find(({ text }) => text === ask);
      return {
        outstanding: intro?.author
          ? [
              {
                kind: 'decision',
                askerId: intro.author,
                introducingMessageId: intro.id,
                supportingMessageIds: [intro.id],
                text: ask,
                existingAskId:
                  turn.prior.find(
                    ({ introducingMessageId }) =>
                      introducingMessageId === intro.id,
                  )?.id ?? null,
              },
            ]
          : [],
        handled: [],
      };
    },
    undefined,
    undefined,
    undefined,
    async (_input, reservation, last, offer) => {
      const withdraw = withdrawAtOffer;
      if (!withdraw) return;
      withdrawAtOffer = undefined;
      expect(last).toBe(false);
      expect(offer.status).toBe(200);
      reservation.cancel();
      await withdraw(Buffer.from(offer.body!).toString('utf8'));
    },
  );
  await w.places([
    [dm, 'dm'],
    [directory, 'private-channel'],
  ]);
  const manager = 'UMANAGER';
  const identity = (identifier: string) => ({
    sourceId: groupingSource,
    identifier,
  });
  await w.send({
    accounts: [w.account(groupingViewer), w.account(manager)],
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
        visibility: { viewer: groupingViewer, place: identity(directory) },
        sourceVersion: { kind: 'snapshot', sequence: 1 },
        assertion: {
          state: 'asserted',
          value: { kind: 'slack-manager', field: 'MANAGER', manager, at: 1 },
        },
      },
    ],
  });
  const [message] = await w.send({
    messages: [w.post(dm, 1_000, ask, { author: manager })],
  });
  const itemId = 'r-' + (await w.address(message!));
  const detailUrl =
    '/v1/items/' + itemId + '/attention?includeChoiceState=true';
  const todoUrl = '/v1/attention/todo';
  await w.advanceWork(5_100);
  await w.wait('manager evidence produces an input judgment', async () => {
    const detail = await w.client.getItemAttention({ params: { id: itemId } });
    return detail.state !== 'pending' && detail.headline === 'Manager asks you'
      ? detail
      : undefined;
  });
  const setDirectoryAccess = async (visible: boolean) => {
    const heads = await w.database.conversationFixture({
      kind: 'quiet-profile-access',
      target: 'place',
      id: directory,
      visible,
    });
    expect(heads).toEqual([heads?.[0], heads?.[0]]);
    expect(
      w.rows(
        'SELECT place, visible FROM source_place_access WHERE place IN (?, ?) ORDER BY place',
        directory,
        dm,
      ),
    ).toEqual([
      { place: directory, visible: Number(visible) },
      { place: dm, visible: 1 },
    ]);
  };
  const responses = [];
  for (const url of [detailUrl, todoUrl]) {
    withdrawAtOffer = async (prepared) => {
      expect(prepared).toContain(itemId);
      expect(prepared).toContain(ask);
      // The DM and every member stay readable; only the directory fact's
      // raw grant changes, leaving the projected material clocks untouched.
      await setDirectoryAccess(false);
    };
    const response = await w.requestRaw(url);
    expect(withdrawAtOffer).toBeUndefined();
    responses.push({ status: response.statusCode, body: response.body });
    await setDirectoryAccess(true);
  }
  expect(responses).toEqual([
    {
      status: 404,
      body: JSON.stringify({
        error: { code: 'not_found', message: 'Not found' },
      }),
    },
    { status: 200, body: JSON.stringify({ items: [] }) },
  ]);
});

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
            messageIds: rollout ? [rollout.id] : support ? [support.id] : [],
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
