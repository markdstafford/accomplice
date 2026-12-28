import { slackTime } from '@accomplice/source-slack';
import {
  conversationResponse,
  conversationGeneratedResponse,
  conversationLifecycleResponse,
} from '@accomplice/contract';
import { generatedAimWait } from '@accomplice/conversations';
import { expect, test } from 'vitest';
import {
  pairAnswer,
  type ModelTurn,
  type GeneratedTurn,
  type OutcomeTurn,
} from '../grouping.test-support.js';
import {
  outcomeWalkthrough,
  groupingSource,
  groupingViewer,
} from './source-outcome.test-support.js';

// Evidence can park until the current details debounce has elapsed.
const detailsTurnMs = 61_100;

test('emitted detail uses broker evidence, a durable timer, and finished-outcome reconsideration', async () => {
  const sevenDays = 7 * 86_400_000;
  let outcomeCalls = 0;
  const w = await outcomeWalkthrough(
    (turn) => {
      if (turn.kind === 'pair') return pairAnswer(turn, 'neither');
      const bug = turn.messages.find(({ text }) => text === 'Another bug');
      const rest = turn.messages.filter((entry) => entry !== bug);
      return {
        segments: [
          { messageIds: rest.map(({ id }) => id), outcome: 'Release' },
          ...(bug
            ? [
                {
                  messageIds: [bug.id],
                  outcome: 'Repair the bug',
                  relation: 'related',
                  supportingMessageIds: [bug.id, rest[0]!.id],
                },
              ]
            : []),
        ],
      };
    },
    undefined,
    ({ entries }) => {
      outcomeCalls++;
      const evidence = entries
        .slice()
        .reverse()
        .find(({ text }) =>
          ['Default on', 'Still off', 'Let’s drop it'].includes(text),
        );
      return evidence
        ? {
            verdict:
              evidence.text === 'Default on'
                ? 'achieved'
                : evidence.text === 'Still off'
                  ? 'unachieved_again'
                  : 'abandoned',
            reason: evidence.text,
            witnesses: [{ kind: evidence.kind, id: evidence.id }],
          }
        : { verdict: 'unsettled', witnesses: [], reason: 'No confirmation' };
    },
  );

  await w.places([
    ['CROLLOUT', 'channel'],
    ['CISSUE', 'channel'],
  ]);
  const draft = w.post('CROLLOUT', 0, 'Can we ship?');
  const issue = w.post('CISSUE', -sevenDays, 'Still blocked?');
  const [root, issueId] = await w.send({ messages: [draft, issue] });
  const address = await w.address(root!);
  const issueAddress = await w.address(issueId!);
  const read = async (id = address) => {
    const body = await w.client.getConversation({
      params: { address: id },
      query: { properties: 'lifecycle' },
    });
    if (body.kind !== 'row')
      throw new Error('Expected the authorized lifecycle row');
    return body.row.properties;
  };
  const waitForStatus = (value: string, addr = address) =>
    w.wait('the current authorized outcome', async () => {
      const props = await read(addr);
      return props.outcomeStatus.state === 'set' &&
        !props.outcomeStatus.stale &&
        props.outcomeStatus.value === value
        ? props
        : undefined;
    });
  expect(await read()).toMatchObject({
    outcomeStatus: { state: 'pending', stale: false },
    fidelity: { value: 'full' },
  });
  await w.advanceWork(detailsTurnMs);
  expect(await waitForStatus('unachieved')).toMatchObject({
    lifecycleState: { value: 'active' },
  });
  expect(await waitForStatus('unachieved', issueAddress)).toMatchObject({
    lifecycleState: { value: 'inactive' },
  });
  const callsBeforeTimer = outcomeCalls;
  await w.advanceWork(sevenDays);
  await w.wait(
    'the timer transition committed without a detail read',
    () =>
      w.rows(
        "SELECT position FROM change_log WHERE kind='conversation.lifecycle-state.changed' AND subject_id=?",
        'r-' + address,
      ).length >= 2 || undefined,
  );
  expect(outcomeCalls).toBe(callsBeforeTimer);
  expect(await read()).toMatchObject({ lifecycleState: { value: 'inactive' } });

  const active = w.post('CROLLOUT', sevenDays + 65_000, 'Are we shipping?', {
    parent: draft,
  });
  await w.send({ messages: [active] });
  expect(await read()).toMatchObject({
    outcomeStatus: { value: 'unachieved', stale: true },
    lifecycleState: { value: 'active', stale: true },
  });
  const confirmed = w.post('CROLLOUT', sevenDays + 66_000, 'Default on', {
    parent: draft,
  });
  const [confirmation] = await w.send({ messages: [confirmed] });
  await w.advanceWork(detailsTurnMs);
  expect(await waitForStatus('achieved')).toMatchObject({
    lifecycleState: { value: 'complete' },
    lastQualifyingActivityAt: { value: confirmed.sourceTime },
    outcomeStatus: {
      explanation: {
        verdict: 'achieved',
        witnesses: [{ id: confirmation, kind: 'message' }],
      },
    },
  });
  const reactedAt = confirmed.sourceTime + 2000;
  await w.send({
    reactions: [
      {
        message: w.identity(confirmed.identifier),
        name: 'ack',
        user: 'UACK',
        revision: slackTime(reactedAt),
        sequence: 20,
        present: true,
      },
    ],
  });
  expect(await read()).toMatchObject({
    lifecycleState: { value: 'complete' },
    lastQualifyingActivityAt: { value: reactedAt },
  });
  await w.advanceWork(detailsTurnMs);
  await waitForStatus('achieved');
  const bug = w.post('CROLLOUT', sevenDays + 69_000, 'Another bug', {
    parent: draft,
  });
  const [bugId] = await w.send({ messages: [bug] });
  expect(
    w.rows(
      'SELECT message_id FROM conversation_grouping_after_outcome WHERE message_id=?',
      bugId,
    ),
  ).toHaveLength(1);
  await w.wait(
    'grouping published the related bug row',
    () => w.component(root!) !== w.component(bugId!) || undefined,
  );
  const bugAddress = await w.address(bugId!);
  await w.said(
    address,
    [
      root!,
      w.rows<{ id: string }>(
        'SELECT id FROM source_messages WHERE identifier=?',
        active.identifier,
      )[0]!.id,
      confirmation!,
    ],
    [{ kind: 'related', address: bugAddress }],
  );
  await w.advanceWork(detailsTurnMs);
  expect(await waitForStatus('achieved')).toMatchObject({
    lifecycleState: { value: 'complete' },
  });
  const corrected = w.post('CROLLOUT', sevenDays + 70_000, 'Still off', {
    parent: draft,
  });
  await w.send({ messages: [corrected] });
  expect(await read()).toMatchObject({
    outcomeStatus: { value: 'achieved', stale: true },
  });
  await w.advanceWork(detailsTurnMs);
  expect(await waitForStatus('unachieved')).toMatchObject({
    lifecycleState: { value: 'active' },
  });
  const dropped = w.post('CROLLOUT', sevenDays + 73_000, 'Let’s drop it', {
    parent: draft,
  });
  await w.send({ messages: [dropped] });
  await w.advanceWork(detailsTurnMs);
  expect(await waitForStatus('abandoned')).toMatchObject({
    lifecycleState: { value: 'complete' },
  });

  const activityAt = dropped.sourceTime + 1000;
  const work = w.identity('TASK-1');
  await w.send({
    workItems: [
      {
        ...work,
        state: 'unblocked',
        title: 'Blocked work',
        assignee: null,
        requestedActors: [],
        visibility: { viewer: groupingViewer },
        link: null,
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
    ],
    evidence: [
      {
        sourceId: groupingSource,
        subject: work,
        subjectKind: 'work-item',
        factKey: 'explicit-work-item',
        visibility: { viewer: groupingViewer },
        sourceVersion: { kind: 'snapshot', sequence: 1 },
        assertion: {
          state: 'asserted',
          value: {
            kind: 'conversation-about-work-item',
            message: w.identity(issue.identifier),
          },
        },
      },
    ],
    activities: [
      {
        ...w.identity('task-unblocked'),
        affected: work,
        affectedKind: 'work-item',
        actor: null,
        link: null,
        type: 'status',
        sourceVersion: { kind: 'immutable' },
        visibility: { viewer: groupingViewer },
        sourceTime: activityAt,
        result: { kind: 'work-item-status', state: 'unblocked' },
      },
    ],
  });
  expect(await read(issueAddress)).toMatchObject({
    lifecycleState: { value: 'active' },
    lastQualifyingActivityAt: { value: activityAt },
  });
  await w.advanceWork(2100);
  expect(await waitForStatus('unachieved', issueAddress)).toMatchObject({
    lifecycleState: { value: 'active' },
  });
  expect(
    w.rows(
      "SELECT DISTINCT task FROM ai_usage WHERE task='outcome-evidence' AND outcome='success'",
    ),
  ).toEqual([{ task: 'outcome-evidence' }]);

  const basePath = '/v1/conversations/' + address;
  expect(
    conversationResponse.safeParse((await w.request(basePath)).body).success,
  ).toBe(true);
  expect(
    conversationGeneratedResponse.safeParse(
      (await w.request(basePath + '?properties=generated')).body,
    ).success,
  ).toBe(true);
  const combined = await w.client.getConversation({
    params: { address },
    query: { properties: 'generated,lifecycle' },
  });
  expect(combined).toMatchObject({
    kind: 'row',
    row: { properties: { title: {}, lifecycleState: { value: 'complete' } } },
  });
  expect(conversationLifecycleResponse.safeParse(combined).success).toBe(false);
}, 30_000);

test('the emitted detail selector withdraws private outcome evidence while preserving public activity', async () => {
  const held = Promise.withResolvers<void>();
  let pause = false;
  let waiting = false;
  const grouping = (turn: ModelTurn) =>
    turn.kind === 'pair'
      ? pairAnswer(turn, 'neither')
      : {
          segments: [
            {
              messageIds: turn.messages.map(({ id }) => id),
              outcome: 'Release',
            },
          ],
        };
  const result = ({ entries }: OutcomeTurn) => {
    const privateWitness = entries.find(
      ({ text }) => text === 'Private: default on',
    );
    return privateWitness
      ? {
          verdict: 'achieved',
          reason: privateWitness.text,
          witnesses: [{ kind: privateWitness.kind, id: privateWitness.id }],
        }
      : {
          verdict: 'unsettled',
          reason: 'No public confirmation',
          witnesses: [],
        };
  };
  try {
    const priya = await outcomeWalkthrough(
      grouping,
      undefined,
      async (turn) => {
        if (
          pause &&
          turn.entries.some(({ text }) => text === 'Private: default on')
        ) {
          waiting = true;
          await held.promise;
        }
        return result(turn);
      },
      'UPRIYA',
    );
    const curtis = await outcomeWalkthrough(
      grouping,
      undefined,
      result,
      'UCURTIS',
    );
    for (const w of [priya, curtis])
      await w.places([
        ['CPUBLIC', 'channel'],
        ['GPRIVATE', 'private-channel'],
      ]);
    await curtis.access('GPRIVATE', false, 2);
    const old = -8 * 86_400_000;
    const question = priya.post('CPUBLIC', old, 'Is the default on?');
    const answer = priya.post('GPRIVATE', 0, 'Private: default on');
    const missingParent = priya.post(
      'GPRIVATE',
      1000,
      'This original was never visible',
    );
    const privateReply = priya.post('GPRIVATE', 2000, 'Private reply', {
      parent: missingParent,
    });
    const [publicId, privateId] = await priya.send({
      messages: [question, answer, privateReply],
    });
    await priya.merge(publicId!, privateId!);
    const [curtisId] = await curtis.send({
      messages: [question, answer, privateReply],
    });
    const pa = await priya.address(publicId!);
    const ca = await curtis.address(curtisId!);
    const read = async (w: typeof priya, address: string) => {
      const result = await w.client.getConversation({
        params: { address },
        query: { properties: 'lifecycle' },
      });
      if (result.kind !== 'row')
        throw new Error('Expected the authorized lifecycle row');
      return result.row;
    };
    const ready = (w: typeof priya, address: string, value: string) =>
      w.wait('authorized and current outcome', async () => {
        const row = await read(w, address);
        const { outcomeStatus } = row.properties;
        return outcomeStatus.state === 'set' &&
          !outcomeStatus.stale &&
          outcomeStatus.value === value
          ? row
          : undefined;
      });
    await priya.advanceWork(detailsTurnMs);
    await curtis.advanceWork(detailsTurnMs);
    expect((await ready(priya, pa, 'achieved')).properties).toMatchObject({
      lifecycleState: { value: 'complete' },
      lastQualifyingActivityAt: { value: answer.sourceTime },
    });
    const visible = await ready(curtis, ca, 'unachieved');
    expect(visible).toMatchObject({
      visibleMessageIds: [curtisId],
      properties: {
        lifecycleState: { value: 'inactive' },
        lastQualifyingActivityAt: { value: question.sourceTime },
        fidelity: { value: 'full' },
      },
    });
    expect(JSON.stringify(visible)).not.toContain('Private:');
    expect(visible.properties.fidelity).not.toHaveProperty('missingOriginals');
    pause = true;
    const followUp = priya.post('CPUBLIC', old + 2000, 'Can anyone confirm?', {
      parent: question,
    });
    await priya.send({ messages: [followUp] });
    await priya.advanceWork(detailsTurnMs);
    await priya.wait(
      'private attempt waiting for the model',
      () => waiting || undefined,
    );
    await priya.access('GPRIVATE', false, 2);
    const withdrawn = await read(priya, pa);
    expect(withdrawn.properties).toMatchObject({
      outcomeStatus: { state: 'pending', stale: false },
      lifecycleState: { state: 'pending', stale: false },
      lastQualifyingActivityAt: { value: followUp.sourceTime },
    });
    expect(withdrawn.properties.outcomeStatus).not.toHaveProperty(
      'explanation',
    );
    expect(JSON.stringify(withdrawn)).not.toContain('Private:');
    pause = false;
    held.resolve();
    await priya.wait(
      'late outcome was rejected',
      () =>
        priya.rows(
          "SELECT a.id FROM job_attempts a JOIN jobs j ON j.id=a.job_id WHERE j.type='lifecycle.evidence' AND a.outcome='rejected-access'",
        ).length || undefined,
    );
    expect((await read(priya, pa)).properties.outcomeStatus).toEqual({
      state: 'pending',
      stale: false,
    });
    await priya.advanceWork(detailsTurnMs);
    expect((await ready(priya, pa, 'unachieved')).properties).toMatchObject({
      lifecycleState: { value: 'inactive' },
    });
  } finally {
    held.resolve();
  }
}, 30_000);

test('queued details release one broker evidence request per row without a timeout', async () => {
  const release = Promise.withResolvers<void>();
  const details: GeneratedTurn[] = [];
  const evidence: OutcomeTurn[] = [];
  const w = await outcomeWalkthrough(
    (turn) =>
      turn.kind === 'pair'
        ? pairAnswer(turn, 'neither')
        : {
            segments: [
              {
                messageIds: turn.messages.map(({ id }) => id),
                outcome: 'Open work',
              },
            ],
          },
    undefined,
    (turn) => {
      evidence.push(turn);
      return {
        verdict: 'unsettled',
        witnesses: [],
        reason: 'Waiting for sign-off',
      };
    },
    groupingViewer,
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    async (turn) => {
      details.push(turn);
      await release.promise;
      return {
        title: 'Fixture',
        summary: 'Open work',
        state: 'Open',
        outcome: 'Get a sign-off',
        progress: null,
        mover: [],
      };
    },
  );
  try {
    const channels: [string, 'channel'][] = Array.from(
      { length: 4 },
      (_, i) => ['CBACKLOG' + i, 'channel'],
    );
    await w.places(channels);
    const ids = await w.send({
      messages: channels.map(([channel], i) =>
        w.post(channel, 0, 'Open work item ' + i),
      ),
    });
    const addresses = await Promise.all(ids.map((id) => w.address(id)));
    const expectedHolds = addresses
      .map(generatedAimWait)
      .sort()
      .map((blocked_reason) => ({ blocked_reason }));
    const holds = () =>
      w.rows<{ blocked_reason: string }>(
        "SELECT blocked_reason FROM jobs WHERE type='lifecycle.evidence' AND state='blocked' ORDER BY blocked_reason",
      );
    await w.advanceWork(2_200);
    expect(
      await w.wait('every evidence job is blocked on details', () => {
        const waiting = holds();
        return waiting.length === addresses.length ? waiting : undefined;
      }),
    ).toEqual(expectedHolds);
    expect(evidence).toHaveLength(0);
    await w.advanceWork(114_000);
    await w.wait(
      'the first details request enters the provider barrier',
      () => details.length > 0 || undefined,
    );
    // Past the former two-minute deadline, details still control release.
    await w.advanceWork(9_000);
    expect(holds()).toEqual(expectedHolds);
    const outstanding = w.rows(
      "SELECT id FROM jobs WHERE type='conversations.conversation-properties' AND state IN ('pending','running')",
    );
    expect(outstanding).toHaveLength(addresses.length);
    expect(details.length).toBeLessThan(outstanding.length); // Waiting behind the destination, not in flight.
    expect(evidence).toHaveLength(0);
    release.resolve();
    await w.wait(
      'every released row commits current evidence',
      () =>
        w.rows(
          "SELECT DISTINCT j.key FROM jobs j JOIN job_attempts a ON a.job_id=j.id WHERE j.type='lifecycle.evidence' AND a.outcome='committed-current'",
        ).length === addresses.length || undefined,
    );
    expect(evidence).toHaveLength(addresses.length);
    for (const [i, id] of ids.entries()) {
      expect(
        evidence.filter(({ entries }) =>
          entries.some((entry) => entry.id === id),
        ),
      ).toEqual([
        {
          outcome: 'Get a sign-off',
          entries: [expect.objectContaining({ text: 'Open work item ' + i })],
        },
      ]);
    }
    expect(details).toHaveLength(addresses.length);
  } finally {
    release.resolve();
  }
}, 60_000);
