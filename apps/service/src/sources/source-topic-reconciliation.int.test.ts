import { expect, test } from 'vitest';
import { type TopicTurn } from '../grouping.test-support.js';
import {
  groupingSource,
  groupingViewer,
  outcomeWalkthrough,
} from './source-outcome.test-support.js';
import {
  topicWalkthrough,
  judgeTopics,
  topicMemberChanges,
  topicDetailFor,
  topicStates,
  noAutomaticJoin,
} from './source-topics.test-support.js';

test('ordinary source edits and unchanged topic scans do not enqueue row work or call the judge again', async () => {
  const calls: TopicTurn[] = [];
  const w = await topicWalkthrough((turn) => {
    calls.push(turn);
    return judgeTopics(turn, () => turn.conversation.includes('Rollout'));
  });
  const revision = (sequence: number) => ({
    kind: 'snapshot' as const,
    sequence,
  });
  const item = (identifier: string) => ({
    ...w.identity(identifier),
    title: identifier,
    visibility: { viewer: groupingViewer },
    sourceVersion: revision(1),
    link: null,
    state: 'open',
    assignee: null,
    requestedActors: [],
  });
  await w.places([
    ['CROLLOUT', 'channel'],
    ['CRANDOM', 'channel'],
  ]);
  const original = w.post('CROLLOUT', 0, 'Rollout options');
  const unrelated = item('unmapped-work-item');
  const [a, b] = await w.send({
    messages: [original, w.post('CRANDOM', 1_000, 'Unrelated notes')],
    workItems: [item('mapped-work-item'), unrelated],
    evidence: [
      {
        sourceId: groupingSource,
        subject: w.identity(unrelated.identifier),
        subjectKind: 'work-item',
        factKey: 'discussion',
        visibility: { viewer: groupingViewer },
        sourceVersion: revision(1),
        assertion: {
          state: 'asserted',
          value: {
            kind: 'work-item-discussion',
            place: w.identity('CROLLOUT'),
          },
        },
      },
    ],
  });
  const address = await w.address(a!);
  const other = await w.address(b!);
  const topic = await w.client.createTopic({ body: { name: 'Launch' } });
  const target = w.rows<{ id: string }>(
    "SELECT id FROM source_work_items WHERE identifier = 'mapped-work-item'",
  )[0]!;
  await w.client.addTopicMapping({
    params: { topicId: topic.id },
    body: {
      revision: topic.revision,
      target: {
        kind: 'work_item',
        sourceId: groupingSource,
        id: target.id,
      },
    },
  });
  const idle = (reason: string) =>
    w.wait(reason, () => topicStates(w).length === 0 || undefined);
  const jobs = (kind: string) =>
    w
      .rows<{ id: number }>(
        'SELECT id FROM jobs WHERE type = ? ORDER BY id',
        kind,
      )
      .map(({ id }) => id);
  await idle('both initial topic evaluations settle');
  expect(calls.map(({ messageIds }) => messageIds)).toEqual(
    expect.arrayContaining([[a], [b]]),
  );
  expect(await w.signals(address)).toMatchObject([{ topicId: topic.id }]);
  expect(await w.signals(other)).toEqual([]);
  const assignmentJobs = jobs('topics.assign');
  const scanJobs = jobs('topics.scan');
  const called = calls.length;
  const evidence = topicMemberChanges(w, topic.id);

  await w.send({
    workItems: [{ ...unrelated, state: 'closed', sourceVersion: revision(2) }],
  });
  await w.send({
    places: [
      {
        ...w.identity('CROLLOUT'),
        type: 'channel',
        name: 'renamed rollout',
        sourceVersion: revision(2),
        link: null,
      },
    ],
  });
  await idle('ordinary source work settles');
  expect(jobs('topics.scan')).toEqual(scanJobs);
  expect(jobs('topics.assign')).toEqual(assignmentJobs);
  expect(calls).toHaveLength(called);
  expect(topicMemberChanges(w, topic.id)).toEqual(evidence);

  for (const history of [false, true]) {
    await w.scanTopics(history);
    await idle(history ? 'history pass settles' : 'explicit scan settles');
    expect(jobs('topics.assign')).toEqual(assignmentJobs);
    expect(calls).toHaveLength(called);
  }
  expect(jobs('topics.scan')).toHaveLength(scanJobs.length + 2);
  await w.retryTopic(address);
  await idle('duplicate row obligation settles');
  expect(jobs('topics.assign')).toHaveLength(assignmentJobs.length + 1);
  expect(calls).toHaveLength(called);

  await w.send({
    messages: [
      w.edit(original, {
        ...original,
        normalizedMarkdown: 'Rollout decision',
        markup: { ...original.markup!, text: 'Rollout decision' },
      }),
    ],
  });
  await idle('a genuine message edit settles');
  expect(calls.slice(called).map(({ messageIds }) => messageIds)).toEqual([
    [a],
  ]);
  expect(await w.signals(address)).toMatchObject([{ topicId: topic.id }]);
  expect(topicMemberChanges(w, topic.id).slice(evidence.length)).toMatchObject([
    { kind: 'topic.membership.removed', row: 'r-' + address },
    { kind: 'topic.membership.added', row: 'r-' + address },
  ]);
}, 30_000);

test('Enzo archives Following-only Hiring and keeps its low-weight assignment', async () => {
  const w = await topicWalkthrough((turn) => judgeTopics(turn, () => true));
  await w.places([['CHIRING', 'channel']]);
  const [id] = await w.send({
    messages: [w.post('CHIRING', 0, 'Panel schedule')],
  });
  const address = await w.address(id!);
  const hiring = await w.client.createTopic({
    body: { name: 'Hiring', status: 'upcoming', relationship: ['following'] },
  });
  expect(hiring).toMatchObject({
    relationship: ['following'],
    computedWeight: 'low',
    effectiveWeight: 'low',
  });
  await w.wait(
    'Hiring membership commits',
    async () => (await topicDetailFor(w, hiring.id)).assignments[0],
  );
  const archived = await w.client.archiveTopic({
    params: { topicId: hiring.id },
    body: { revision: hiring.revision },
  });
  expect(archived).toMatchObject({
    status: 'archived',
    relationship: ['following'],
    computedWeight: 'low',
    effectiveWeight: 'low',
    assignments: [
      { address, decision: { belongs: true, winningBasis: { kind: 'model' } } },
    ],
  });
  expect(await w.signals(address)).toEqual([
    { topicId: hiring.id, effectiveWeight: 'low', relationship: ['following'] },
  ]);
  expect(topicMemberChanges(w, hiring.id).map(({ kind }) => kind)).toEqual([
    'topic.membership.added',
  ]);
});

test('removing a historical Docs mapping withdraws only Docs across REST, signals, replay and the log', async () => {
  const w = await topicWalkthrough((turn) => judgeTopics(turn, () => false));
  await w.places([['CDOCS', 'channel']]);
  const [id] = await w.send({
    messages: [w.post('CDOCS', 0, 'Reference notes')],
  });
  const address = await w.address(id!);
  const docs = await w.client.createTopic({ body: { name: 'Docs' } });
  const mcp = await w.client.createTopic({ body: { name: 'MCP' } });
  const checkpoint = w.checkpoint();
  const serviceEvents = () => w.topicEvents(checkpoint);
  const target = (
    await w.client.listTopicMappingOptions({ query: { kind: 'slack-channel' } })
  ).options[0]!.target;
  const mapping = await w.client.addTopicMapping({
    params: { topicId: docs.id },
    body: { revision: docs.revision, target },
  });
  await w.client.setConversationTopic({
    params: { address },
    body: { topicId: mcp.id, choice: 'add' },
  });
  const [added] = await w.wait('historical Docs proof published', () => {
    const changes = topicMemberChanges(w, docs.id);
    return changes.length ? changes : undefined;
  });
  expect(added).toMatchObject({
    kind: 'topic.membership.added',
    row: 'r-' + address,
  });
  const historicalProofs = () =>
    w.rows(
      "SELECT address FROM personal_topic_bases WHERE topic_id = ? AND origin_key != 'model'",
      docs.id,
    );
  expect(historicalProofs()).toEqual([{ address }]);
  expect(serviceEvents()).toContainEqual({
    type: 'count',
    count: 0,
    viewId: 'personal-topics',
    position: added!.position,
  });
  expect((await topicDetailFor(w, docs.id)).assignments).toMatchObject([
    { address, decision: { winningBasis: { kind: 'mapping' } } },
  ]);
  expect(await w.signals(address)).toEqual(
    expect.arrayContaining([
      { topicId: docs.id, effectiveWeight: 'low', relationship: [] },
      { topicId: mcp.id, effectiveWeight: 'low', relationship: [] },
    ]),
  );
  await w.client.deleteTopicMapping({
    params: { topicId: docs.id, mappingId: mapping.mapping.id },
    body: { revision: mapping.revision },
  });
  expect((await topicDetailFor(w, docs.id)).assignments).toEqual([]);
  expect(historicalProofs()).toEqual([]);
  expect(await w.signals(address)).toEqual([
    { topicId: mcp.id, effectiveWeight: 'low', relationship: [] },
  ]);
  const changes = topicMemberChanges(w, docs.id);
  expect(changes.map(({ kind }) => kind)).toEqual([
    'topic.membership.added',
    'topic.membership.removed',
  ]);
  expect(changes[1]?.row).toBe('r-' + address);
  expect(serviceEvents()).toContainEqual({
    type: 'withdrawn',
    position: changes[1]!.position,
    early: true,
    itemRefs: [{ kind: 'topic', id: docs.id }],
  });
  await w.wait(
    'topic jobs settle after removal',
    () => topicStates(w).length === 0 || undefined,
  );
  expect(topicMemberChanges(w, docs.id)).toEqual(changes);
});

test.each(['access issue', 'disconnect', 'identity change'] as const)(
  'a source %s withdraws settled topic evidence and restart cannot restore it',
  async (mode) => {
    const judge = (turn: TopicTurn) =>
      judgeTopics(turn, () => true, 'Withdrawable source reason');
    const w =
      mode === 'identity change'
        ? await topicWalkthrough(judge)
        : await outcomeWalkthrough(
            noAutomaticJoin,
            undefined,
            () => ({
              verdict: 'unsettled',
              witnesses: [],
              reason: 'No confirmation',
            }),
            groupingViewer,
            judge,
          );
    await w.places([['GLOSS', 'private-channel']]);
    const [id] = await w.send({
      messages: [w.post('GLOSS', 0, 'Old private topic text')],
    });
    const address = await w.address(id!);
    const body = { name: 'Private notes' };
    const identity = 'create-with-replay';
    const topic = await w.client.createTopic({ body, identity });
    if (mode !== 'identity change') await w.advanceWork(61_100);
    await w.wait(
      'model assignment commits before losing authority',
      async () => (await topicDetailFor(w, topic.id)).assignments[0],
    );
    if (mode !== 'identity change') {
      // Exercise the wider replay fence with an accepted lifecycle projection.
      // Topic settlement can now precede the first lifecycle evidence call.
      await w.wait(
        'lifecycle projection settles before source withdrawal',
        async () => {
          const result = await w.client.getConversation({
            params: { address },
            query: { properties: 'lifecycle' },
          });
          return (
            (result.kind === 'row' &&
              result.row.properties.lifecycleState.state === 'set' &&
              !result.row.properties.lifecycleState.stale) ||
            undefined
          );
        },
      );
    }
    const checkpoint = w.checkpoint();
    await w.holdTopics(true);
    if (mode === 'access issue')
      expect(await w.sourceIssue()).toMatchObject({
        status: 200,
        body: {
          source: { health: { accessIssue: { code: 'token-revoked' } } },
        },
      });
    else if (mode === 'disconnect') {
      await w.client.disconnectSource({ params: { id: groupingSource } });
      expect((await w.client.listSources()).sources[0]?.status).toBe(
        'disconnected',
      );
    } else {
      await w.changeViewer('UOTHER');
      expect((await w.client.listSources()).sources[0]?.slackUserId).toBe(
        'UOTHER',
      );
    }
    expect((await topicDetailFor(w, topic.id)).assignments).toEqual([]);
    expect(await w.signals(address)).toEqual([]);
    const changes = topicMemberChanges(w, topic.id);
    expect(changes.map(({ kind }) => kind)).toEqual([
      'topic.membership.added',
      'topic.membership.removed',
    ]);
    const events = w.topicEvents(checkpoint);
    if (mode === 'identity change') {
      expect(events).toContainEqual({
        type: 'withdrawn',
        position: changes[1]!.position,
        early: false,
        itemRefs: [{ kind: 'topic', id: topic.id }],
      });
      // The same change withdraws this row's attention judgment. That entry
      // must not carry the global resnapshot flag, or no view could replay
      // across it.
      expect(
        w.rows<{ withdrawal: number; resnapshot: number }>(
          "SELECT withdrawal, requires_resnapshot AS resnapshot FROM change_log WHERE kind = 'attention.judgment.changed' AND withdrawal = 1 AND position > ?",
          checkpoint.position,
        ),
      ).toEqual([{ withdrawal: 1, resnapshot: 0 }]);
    } else {
      // The wider source withdrawal can require a new snapshot; it cannot
      // authorize replay over the old explanations.
      expect(events).toEqual([
        expect.objectContaining({
          type: 'snapshot-required',
          reason: 'not-replayable',
        }),
      ]);
    }
    const resumed = await w.restart();
    expect(
      (await resumed.client.createTopic({ body, identity })).assignments,
    ).toEqual([]);
    if (mode !== 'identity change') {
      // Restart starts at real fixture time. Pass the previously advanced clock
      // so recovery can claim its persisted obligations.
      await resumed.advanceWork(65_000);
    }
    await w.wait(
      'recovered topic obligations settle',
      () => topicStates(w).length === 0 || undefined,
    );
    if (mode === 'identity change') {
      const generations = w.rows<{ viewer: string; position: number }>(
        'SELECT viewer, position FROM conversation_projection_generation ORDER BY viewer',
      );
      expect(generations.map(({ viewer }) => viewer)).toEqual([
        'UOTHER',
        groupingViewer,
      ]);
      expect(
        w.rows(`
          SELECT value->>'viewer' AS viewer, value->>'position' AS position
          FROM browse_routing_coverage, json_each(certification, '$[2]')
        `),
      ).toEqual([generations[0]]);
    }
    expect(await resumed.signals(address)).toEqual([]);
    expect(
      w.rows(
        'SELECT address FROM personal_topic_bases WHERE topic_id = ?',
        topic.id,
      ),
    ).toEqual([]);
    expect(topicMemberChanges(w, topic.id)).toEqual(changes);
  },
  30_000,
);

test('row retirement withdraws the old proof and private loss during a hold keeps the public manual choice', async () => {
  const w = await topicWalkthrough((turn) =>
    judgeTopics(
      turn,
      () => true,
      turn.conversation.includes('Private supplement')
        ? 'Private model explanation'
        : 'Public model explanation',
    ),
  );
  await w.places([
    ['CBASE', 'channel'],
    ['GSUPPLEMENT', 'private-channel'],
  ]);
  const [a, b] = await w.send({
    messages: [
      w.post('CBASE', 0, 'Public notes'),
      w.post('GSUPPLEMENT', 1000, 'Private supplement'),
    ],
  });
  const publicAddress = await w.address(a!);
  const privateAddress = await w.address(b!);
  const topic = await w.client.createTopic({ body: { name: 'Rollout' } });
  await w.wait('both original rows have standalone model proofs', async () => {
    const { assignments } = await topicDetailFor(w, topic.id);
    return assignments.length === 2 ? assignments : undefined;
  });
  await w.merge(a!, b!);
  const merged = await w.address(a!);
  expect(await w.address(b!)).toBe(merged);
  const retired = [publicAddress, privateAddress].find(
    (addr) => addr !== merged,
  )!;
  expect(await w.signals(retired)).toEqual([]);
  expect(topicMemberChanges(w, topic.id)).toContainEqual(
    expect.objectContaining({
      kind: 'topic.membership.removed',
      row: 'r-' + retired,
    }),
  );
  await w.wait('judge sees the merged row before the manual choice', async () =>
    (await topicDetailFor(w, topic.id)).assignments.find(
      ({ address, decision }) =>
        address === merged &&
        decision.winningBasis?.coveredMessageIds.includes(b!),
    ),
  );
  await w.client.setConversationTopic({
    params: { address: merged },
    body: { topicId: topic.id, choice: 'add' },
  });
  expect(
    (await topicDetailFor(w, topic.id)).assignments[0]?.decision.otherBases,
  ).toContainEqual(
    expect.objectContaining({
      kind: 'model',
      reason: 'Private model explanation',
    }),
  );
  await w.holdTopics(true);
  await w.access('GSUPPLEMENT', false, 2);
  const current = await w.address(a!);
  const { assignments } = await topicDetailFor(w, topic.id);
  expect(assignments).toHaveLength(1);
  expect(assignments[0]).toMatchObject({
    address: current,
    decision: {
      belongs: true,
      winningBasis: { kind: 'choice', coveredMessageIds: [a!] },
      otherBases: [],
    },
  });
  expect(await w.signals(current)).toEqual([
    { topicId: topic.id, effectiveWeight: 'low', relationship: [] },
  ]);
  if (merged !== current) expect(await w.signals(merged)).toEqual([]);
  expect(JSON.stringify(assignments)).not.toContain('Private');
  await w.holdTopics(false);
  await w.wait(
    'readable public choice settles independently',
    () => topicStates(w).length === 0 || undefined,
  );
  expect((await topicDetailFor(w, topic.id)).assignments).toEqual(assignments);
}, 30_000);

test.each(['delete', 'split'] as const)(
  '%s fences a late topic judge reply against the changed assignment scope',
  async (mode) => {
    let entered = false;
    const reply = Promise.withResolvers<void>();
    const w = await topicWalkthrough(async (turn) => {
      const original = mode === 'delete' || turn.messageIds.length === 2;
      if (original) {
        entered = true;
        await reply.promise;
      }
      return judgeTopics(turn, () => original, 'Obsolete in-flight proof');
    });
    try {
      await w.places([
        ['CONE', 'channel'],
        ['CTWO', 'channel'],
      ]);
      const [a, b] = await w.send({
        messages: [w.post('CONE', 0, 'One'), w.post('CTWO', 1000, 'Two')],
      });
      if (mode === 'split') await w.merge(a!, b!);
      const address = await w.address(a!);
      const topic = await w.client.createTopic({
        body: { name: 'In-flight topic' },
      });
      await w.wait(
        'model request reached provider',
        () => entered || undefined,
      );
      if (mode === 'delete')
        await w.client.deleteTopic({
          params: { topicId: topic.id },
          body: { revision: topic.revision },
        });
      else {
        expect(await w.address(b!)).toBe(address);
        await w.split(a!, [b!]);
        expect(await w.address(b!)).not.toBe(await w.address(a!));
      }
      expect(await w.signals(address)).toEqual([]);
      reply.resolve();
      await w.wait(
        'old and replacement assignment attempts settle',
        () => topicStates(w).length === 0 || undefined,
      );
      if (mode === 'delete') {
        expect(await w.request('/v1/topics/' + topic.id)).toMatchObject({
          status: 404,
        });
        expect(
          w.rows(
            'SELECT * FROM personal_topic_bases WHERE topic_id = ?',
            topic.id,
          ),
        ).toEqual([]);
      } else {
        expect((await topicDetailFor(w, topic.id)).assignments).toEqual([]);
        for (const item of [a!, b!]) {
          const address = await w.address(item);
          expect(await w.signals(address)).toEqual([]);
          expect(
            (await w.client.listConversationTopics({ params: { address } }))
              .decisions,
          ).toMatchObject([
            {
              topicId: topic.id,
              belongs: false,
              winningBasis: { kind: 'model', coveredMessageIds: [item] },
            },
          ]);
        }
      }
      expect(topicMemberChanges(w, topic.id)).toEqual([]);
    } finally {
      reply.resolve();
    }
  },
  30_000,
);
