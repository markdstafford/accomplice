import { topicDetail } from '@accomplice/contract';
import { expect, test } from 'vitest';
import { pairAnswer } from '../grouping.test-support.js';
import {
  claudeWalkthrough,
  outcomeWalkthrough,
  groupingViewer,
} from './source-outcome.test-support.js';
import {
  topicMemberChanges,
  topicStates,
} from './source-topics.test-support.js';

test.each([
  ['API key', outcomeWalkthrough],
  ['Claude', claudeWalkthrough],
] as const)(
  '(%s) personal topics over the emitted writer: mapping, judgment, revisions, receipts, and withdrawal',
  async (_provider, walkthrough) => {
    let calls = 0;
    const w = await walkthrough(
      (turn) =>
        turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined,
      undefined,
      undefined,
      groupingViewer,
      (turn) => {
        calls++;
        return {
          judgments: turn.topics.map(({ id, name }) => {
            const belongs =
              name === 'Launch' &&
              turn.conversation.includes('Rollout options');
            return {
              topicId: id,
              belongs,
              reason: belongs ? 'Rollout decision' : 'Unrelated',
              supportingMessageIds: belongs ? [turn.messageIds[0]] : [],
            };
          }),
        };
      },
    );
    await w.places([
      ['CLAUNCH', 'channel'],
      ['GENGINEERING', 'private-channel'],
    ]);
    const [mappedId, inferredId] = await w.send({
      messages: [
        w.post('CLAUNCH', 0, 'Launch checklist'),
        w.post('GENGINEERING', 1000, 'Rollout options'),
      ],
    });
    const mapped = await w.address(mappedId!);
    const inferred = await w.address(inferredId!);
    const { client } = w;
    const list = async () => (await client.listTopics({ query: {} })).topics;
    expect(await list()).toEqual([]);
    const createBody = {
      name: 'Launch',
      description: 'Rollout decisions',
      relationship: ['owner' as const],
    };
    const first = await client.createTopic({
      body: createBody,
      identity: 'create-launch',
    });
    expect(first).toMatchObject({
      revision: 1,
      status: 'active',
      computedWeight: 'high',
      effectiveWeight: 'high',
    });
    expect(
      (
        await client.createTopic({
          body: createBody,
          identity: 'create-launch',
        })
      ).id,
    ).toBe(first.id);
    expect(
      await w.request('/v1/topics', 'POST', { name: 'Other' }, 'create-launch'),
    ).toMatchObject({ status: 409 });
    expect(
      await w.request('/v1/topics', 'GET', undefined, '', false),
    ).toMatchObject({ status: 401 });
    const params = { topicId: first.id };
    const detail = () => client.getTopic({ params, query: {} });
    const picker = await client.listTopicMappingOptions({
      query: { kind: 'slack-channel' },
    });
    const channel = picker.options.find(
      ({ label }) => label === 'CLAUNCH',
    )!.target;
    const engineering = picker.options.find(
      ({ label }) => label === 'GENGINEERING',
    )!.target;
    const mapping = await client.addTopicMapping({
      params,
      body: { revision: 1, target: channel },
      identity: 'add-channel',
    });
    expect(mapping.revision).toBe(2);
    expect(
      await client.addTopicMapping({
        params,
        body: { revision: 2, target: channel },
      }),
    ).toEqual(mapping);
    expect(
      (await client.listTopicMappings({ params, query: {} })).mappings,
    ).toEqual([mapping.mapping]);
    await w.wait('both launch assignments published', async () => {
      const result = await detail();
      if (result.assignments.length !== 2) return;
      return result;
    });
    expect(
      (await client.listConversationTopics({ params: { address: mapped } }))
        .decisions[0]?.winningBasis?.kind,
    ).toBe('mapping');
    expect(
      (await client.listConversationTopics({ params: { address: inferred } }))
        .decisions[0]?.winningBasis,
    ).toMatchObject({ kind: 'model', reason: 'Rollout decision' });
    expect(await w.signals(inferred)).toEqual([
      { topicId: first.id, relationship: ['owner'], effectiveWeight: 'high' },
    ]);
    const lighter = await client.updateTopic({
      params,
      body: { revision: 2, relationship: [] },
    });
    expect(lighter).toMatchObject({
      computedWeight: 'low',
      effectiveWeight: 'low',
    });
    expect(lighter.assignments).toHaveLength(2);
    expect(
      await w.request('/v1/topics/' + first.id, 'PATCH', {
        revision: 2,
        name: 'Stale edit',
      }),
    ).toMatchObject({ status: 409 });

    const workCount = () =>
      w.rows<{ n: number }>(
        "SELECT count(*) n FROM jobs WHERE type = 'topics.assign'",
      )[0]!.n;
    await w.wait(
      'topic assignments idle',
      () =>
        w.rows(
          "SELECT id FROM jobs WHERE type LIKE 'topics.%' AND state IN ('pending','running','blocked')",
        ).length === 0 || undefined,
    );
    const before = [calls, workCount()];
    const cycle = w.checkpoint();
    const permitted = (await detail()).assignments;
    const heldSignal = await w.signals(inferred);
    await w.holdTopics(true);
    expect((await detail()).assignments).toEqual(permitted);
    expect(await w.signals(inferred)).toEqual(heldSignal);
    await w.holdTopics(false);
    expect([calls, workCount()]).toEqual(before);
    expect(w.topicEvents(cycle)).toEqual([
      expect.objectContaining({ type: 'caught-up' }),
    ]);

    await w.holdTopics(true);
    await w.send({
      messages: [
        w.post('GENGINEERING', 1_001, 'Rollout options updated', {
          parent: w.post('GENGINEERING', 1000, 'Rollout options'),
        }),
      ],
    });
    await w.wait(
      'genuine input work parks at the liveness gate',
      () =>
        w.rows(
          "SELECT id FROM jobs WHERE type='topics.assign' AND state='blocked'",
        ).length || undefined,
    );
    expect(calls).toBe(before[0]);
    expect((await detail()).assignments).toHaveLength(2);
    await w.holdTopics(false);
    await w.wait(
      'parked work resumes on reopen',
      () => calls === before[0]! + 1 || undefined,
    );

    await w.holdTopics(true);
    await w.access('GENGINEERING', false, 2);
    expect((await detail()).assignments.map(({ address }) => address)).toEqual([
      mapped,
    ]);
    expect(await w.signals(inferred)).toEqual([]);
    expect(
      (
        await client.createTopic({
          body: createBody,
          identity: 'create-launch',
        })
      ).assignments.map(({ address }) => address),
    ).toEqual([mapped]);
    await w.holdTopics(false);
    await w.access('GENGINEERING', true, 3);

    const other = await client.createTopic({
      body: { name: 'Docs', description: '', weightOverride: 'high' },
    });
    expect(other.description).toBe('');
    const otherParams = { topicId: other.id };
    const archived = await client.archiveTopic({
      params: otherParams,
      body: { revision: other.revision },
    });
    expect(archived).toMatchObject({
      status: 'archived',
      computedWeight: 'low',
      effectiveWeight: 'high',
    });
    expect(
      (
        await client.setConversationTopic({
          params: { address: mapped },
          body: { topicId: other.id, choice: 'add' },
        })
      ).belongs,
    ).toBe(true);
    expect(await w.signals(mapped)).toHaveLength(2);
    const movedMapping = await client.updateTopicMapping({
      params: { ...params, mappingId: mapping.mapping.id },
      body: { revision: lighter.revision, target: engineering },
    });
    expect(movedMapping.mapping).toMatchObject({
      id: mapping.mapping.id,
      target: engineering,
    });
    await client.deleteTopicMapping({
      params: { ...params, mappingId: mapping.mapping.id },
      body: { revision: movedMapping.revision },
    });
    const cleared = await client.updateTopic({
      params,
      body: { revision: (await detail()).revision, description: '' },
    });
    expect(cleared.description).toBe('');
    expect((await w.request('/v1/topics/' + first.id)).body).toEqual(
      topicDetail.parse((await w.request('/v1/topics/' + first.id)).body),
    );
    const merged = await client.mergeTopic({
      params,
      body: {
        revision: cleared.revision,
        sourceTopicId: other.id,
        sourceRevision: archived.revision,
      },
    });
    expect(merged).toMatchObject({
      name: 'Launch',
      description: '',
      effectiveWeight: 'high',
    });
    expect(await list()).toHaveLength(1);
    expect((await client.getTopic({ params: otherParams, query: {} })).id).toBe(
      first.id,
    );
    await client.deleteTopic({ params, body: { revision: merged.revision } });
    expect(await list()).toEqual([]);
    expect((await w.request('/v1/conversations/' + mapped)).status).toBe(200);
  },
  40_000,
);

test('keeps a permitted survivor model proof across merge refresh without republishing membership', async () => {
  const release = Promise.withResolvers<void>();
  let holding = false;
  let admitted = false;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    async (turn) => {
      if (holding) {
        admitted = true;
        await release.promise;
      }
      return {
        judgments: turn.topics.map(({ id, name }) => {
          const belongs = turn.conversation.includes(name + ' work');
          return {
            topicId: id,
            belongs,
            reason: belongs ? 'Work decision' : 'Unrelated',
            supportingMessageIds: belongs ? [turn.messageIds[0]] : [],
          };
        }),
      };
    },
  );
  try {
    await w.places([
      ['CA', 'channel'],
      ['GB', 'private-channel'],
    ]);
    const [a, b] = await w.send({
      messages: [
        w.post('CA', 0, 'Alpha work'),
        w.post('GB', 1000, 'Beta work'),
      ],
    });
    const aa = await w.address(a!),
      ba = await w.address(b!);
    const { client } = w;
    const alpha = await client.createTopic({
      body: { name: 'Alpha', description: 'Alpha description' },
    });
    const beta = await client.createTopic({
      body: { name: 'Beta', description: 'Beta description' },
    });
    const params = { topicId: alpha.id };
    const detail = () => client.getTopic({ params, query: {} });
    await w.wait(
      'initial model decisions settle',
      async () =>
        (((await w.signals(aa)) as unknown[]).length === 1 &&
          ((await w.signals(ba)) as unknown[]).length === 1) ||
        undefined,
    );
    const transitionCount = () =>
      w.rows(
        "SELECT position FROM change_log WHERE subject_id = ? AND kind IN ('topic.membership.added','topic.membership.removed')",
        alpha.id,
      ).length;
    expect(transitionCount()).toBe(1);
    holding = true;
    const survivor = await client.mergeTopic({
      params,
      body: {
        revision: alpha.revision,
        sourceTopicId: beta.id,
        sourceRevision: beta.revision,
      },
    });
    expect(survivor.description).toBe('Alpha description');
    await w.wait(
      'survivor refresh at the model barrier',
      () => admitted || undefined,
    );
    expect(
      (await detail()).assignments.map(({ address, decision }) => [
        address,
        decision.winningBasis?.stale,
      ]),
    ).toEqual([[aa, true]]);
    expect(await w.signals(aa)).toEqual([
      { topicId: alpha.id, effectiveWeight: 'low', relationship: [] },
    ]);
    expect(await w.signals(ba)).toEqual([]);
    release.resolve();
    await w.wait(
      'survivor proof is fresh',
      async () =>
        (await detail()).assignments[0]?.decision.winningBasis?.stale ===
          false || undefined,
    );
    expect(transitionCount()).toBe(1);
  } finally {
    release.resolve();
  }
}, 30_000);

test('the latest scoped choice wins on conversation merge and each original scope returns on split', async () => {
  const w = await outcomeWalkthrough((turn) =>
    turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined,
  );
  await w.places([
    ['CSCOPEA', 'channel'],
    ['CSCOPEB', 'channel'],
  ]);
  const [a, b] = await w.send({
    messages: [
      w.post('CSCOPEA', 0, 'First'),
      w.post('CSCOPEB', 1000, 'Second'),
    ],
  });
  const aa = await w.address(a!),
    ba = await w.address(b!);
  const { client } = w;
  const topic = await client.createTopic({ body: { name: 'Docs' } });
  const choice = (address: string, action: 'add' | 'remove') =>
    client.setConversationTopic({
      params: { address },
      body: { topicId: topic.id, choice: action },
    });
  const decision = async (address: string) =>
    (await client.listConversationTopics({ params: { address } })).decisions[0];
  await choice(aa, 'add');
  await choice(ba, 'remove');
  await w.merge(a!, b!);
  const merged = await w.address(a!);
  expect(await decision(merged)).toMatchObject({
    belongs: false,
    winningBasis: { coveredMessageIds: [b!] },
    otherBases: [{ coveredMessageIds: [a!] }],
  });
  await w.split(a!, [b!]);
  const aa2 = await w.address(a!),
    ba2 = await w.address(b!);
  expect(await decision(aa2)).toMatchObject({
    belongs: true,
    winningBasis: { coveredMessageIds: [a!] },
  });
  expect(await decision(ba2)).toMatchObject({
    belongs: false,
    winningBasis: { coveredMessageIds: [b!] },
  });
  await w.merge(a!, b!);
  await choice(await w.address(a!), 'add');
  await w.split(a!, [b!]);
  expect(await decision(await w.address(a!))).toMatchObject({
    belongs: true,
    winningBasis: { coveredMessageIds: [a!] },
  });
  expect(await decision(await w.address(b!))).toMatchObject({
    belongs: true,
    winningBasis: { coveredMessageIds: [b!] },
  });
}, 30_000);

test('topic mappings require authoritative cross-source work-item and account evidence', async () => {
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    ({ conversation, topics, messageIds }) => ({
      judgments: topics.map(({ id, name }) => {
        const belongs =
          name === 'Second customer' &&
          conversation.includes('Customer escalation');
        return {
          topicId: id,
          belongs,
          reason: belongs ? 'Customer discussion' : 'Unrelated',
          supportingMessageIds: belongs ? [messageIds[0]] : [],
        };
      }),
    }),
    ['synthetic-linear', 'synthetic-pylon'],
  );
  const linear = 'synthetic-linear',
    pylon = 'synthetic-pylon';
  const issue = { sourceId: linear, identifier: 'native-issue-1' };
  const ticket = { sourceId: pylon, identifier: 'ticket-1' };
  const oldAccount = { sourceId: pylon, identifier: 'account-1' };
  const newAccount = { sourceId: pylon, identifier: 'account-2' };
  const version = (sequence: number) => ({
    kind: 'snapshot' as const,
    sequence,
  });
  const visibility = { viewer: groupingViewer };
  const item = (subject: typeof issue, title: string) => ({
    ...subject,
    title,
    visibility,
    sourceVersion: version(1),
    link: null,
    state: 'open',
    assignee: null,
    requestedActors: [],
  });
  const grouping = (subject: typeof oldAccount, name: string) => ({
    sourceId: subject.sourceId,
    subject,
    subjectKind: 'grouping' as const,
    visibility,
    factKey: 'identity',
    sourceVersion: version(1),
    assertion: {
      state: 'asserted' as const,
      value: { kind: 'topic-grouping' as const, name },
    },
  });
  const link = (
    subject: typeof issue,
    target: typeof oldAccount,
    throughTicket?: typeof ticket,
    sequence = 1,
  ) => ({
    sourceId: subject.sourceId,
    subject,
    subjectKind: 'work-item' as const,
    factKey: 'account',
    visibility,
    sourceVersion: version(sequence),
    assertion: {
      state: 'asserted' as const,
      value: {
        kind: 'work-item-topic-link' as const,
        targetKind: 'grouping' as const,
        target,
        ...(throughTicket && { throughTicket }),
      },
    },
  });
  await w.places([
    ['CENGINEERING', 'channel'],
    ['COTHER', 'channel'],
  ]);
  const message = w.post('CENGINEERING', 0, 'Issue linked in engineering');
  message.markup!.references = [
    {
      position: 0,
      namespace: 'linear',
      identifier: 'WORK-101',
      label: null,
      nativeEvent: null,
      resolution: 'unresolved',
    },
  ];
  const bare = w.post('COTHER', 1000, 'No authoritative resolution');
  bare.markup!.references = message.markup!.references;
  const [a, b] = await w.send({
    messages: [message, bare],
    workItems: [
      item(issue, 'Engineer discussion'),
      item(ticket, 'Customer ticket'),
    ],
    evidence: [
      grouping(oldAccount, 'First account'),
      grouping(newAccount, 'Second account'),
    ],
  });
  const addr = await w.address(a!),
    unresolved = await w.address(b!);
  const groups = w.rows<{ id: string; subject_identifier: string }>(
    "SELECT id,subject_identifier FROM source_evidence WHERE subject_kind='grouping' AND current=1",
  );
  const { client } = w;
  const first = await client.createTopic({ body: { name: 'First customer' } });
  const second = await client.createTopic({
    body: { name: 'Second customer' },
  });
  for (const [topic, native] of [
    [first, oldAccount],
    [second, newAccount],
  ] as const)
    await client.addTopicMapping({
      params: { topicId: topic.id },
      body: {
        revision: topic.revision,
        target: {
          sourceId: pylon,
          kind: 'grouping',
          id: groups.find(
            (row) => row.subject_identifier === native.identifier,
          )!.id,
        },
      },
    });
  await w.wait(
    'initial cross-source evaluations settle',
    () => topicStates(w).length === 0 || undefined,
  );
  const tail = w.rows<{ id: number }>('SELECT max(id) AS id FROM jobs')[0]!.id;
  const ids = async (address: string) =>
    ((await w.signals(address)) as { topicId: string }[]).map(
      ({ topicId }) => topicId,
    );
  expect(await ids(addr)).toEqual([]);
  await w.send({
    evidence: [
      {
        sourceId: linear,
        subject: issue,
        subjectKind: 'work-item',
        factKey: 'resolved-reference',
        visibility,
        sourceVersion: version(1),
        assertion: {
          state: 'asserted',
          value: {
            kind: 'resolved-work-item-reference',
            position: 0,
            reference: { namespace: 'linear', identifier: 'WORK-101' },
            message: {
              sourceId: message.sourceId,
              identifier: message.identifier,
            },
          },
        },
      },
      link(issue, oldAccount, ticket),
    ],
  });
  expect(await ids(addr)).toEqual([]);
  await w.send({ evidence: [link(ticket, oldAccount)] });
  expect(await ids(addr)).toEqual([first.id]);
  expect(topicMemberChanges(w, first.id)).toMatchObject([
    { kind: 'topic.membership.added', row: 'r-' + addr },
  ]);
  expect(await ids(unresolved)).toEqual([]);
  await w.send({
    evidence: [
      link(issue, newAccount, ticket, 2),
      link(ticket, newAccount, undefined, 2),
    ],
  });
  expect(await ids(addr)).toEqual([second.id]);
  expect(topicMemberChanges(w, first.id)).toMatchObject([
    { kind: 'topic.membership.added' },
    { kind: 'topic.membership.removed', row: 'r-' + addr },
  ]);
  expect(topicMemberChanges(w, second.id)).toMatchObject([
    { kind: 'topic.membership.added', row: 'r-' + addr },
  ]);
  await w.send({
    evidence: [
      {
        ...link(ticket, newAccount, undefined, 3),
        assertion: { state: 'withdrawn' },
      },
    ],
  });
  // With the account assertion withdrawn, content can still supply an independent judgment.
  await w.send({
    messages: [
      w.edit(
        message,
        {
          ...message,
          normalizedMarkdown: 'Customer escalation',
          markup: { ...message.markup!, text: 'Customer escalation' },
        },
        4,
      ),
    ],
  });
  await w.wait(
    'Curtis receives model fallback, not the withdrawn account proof',
    async () => {
      const { decisions } = await client.listConversationTopics({
        params: { address: addr },
      });
      const decision = decisions.find(({ topicId }) => topicId === second.id);
      return decision?.winningBasis?.kind === 'model' && decision.belongs
        ? decision
        : undefined;
    },
  );
  expect(await ids(addr)).toEqual([second.id]);
  const neither = await w.wait(
    'another pasted reference gets a negative judgment without any mapping',
    async () => {
      const { decisions } = await client.listConversationTopics({
        params: { address: unresolved },
      });
      return decisions.length === 2 ? decisions : undefined;
    },
  );
  expect(
    neither.every((d) => !d.belongs && d.winningBasis?.kind === 'model'),
  ).toBe(true);
  expect(await ids(unresolved)).toEqual([]);
  const followups = w.rows<{ type: string; address: string | null }>(
    "SELECT type, json_extract(payload, '$.address') AS address FROM jobs WHERE id > ? AND type LIKE 'topics.%'",
    tail,
  );
  expect(followups.length).toBeGreaterThan(0);
  expect(followups).toEqual(
    followups.map(() => ({ type: 'topics.assign', address: addr })),
  );
}, 30_000);
