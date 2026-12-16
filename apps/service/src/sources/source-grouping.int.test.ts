import { expect, test } from 'vitest';
import { pairAnswer } from '../grouping.test-support.js';
import {
  outcomeWalkthrough,
  teamWalkthrough,
} from './source-outcome.test-support.js';

test.each([
  ['HTTP', outcomeWalkthrough],
  ['Claude Team', teamWalkthrough],
] as const)(
  '(%s) outcome walkthrough: DM continuation, tangent, uncertainty, disconnected Amp, and digest',
  async (_transport, walkthrough) => {
    const w = await walkthrough((turn) => {
      if (turn.kind !== 'pair') throw new Error('Unexpected split');
      const text = [...turn.left, ...turn.right].map((m) => m.text).join(' ');
      return text.includes('Views tangent')
        ? pairAnswer(turn, 'related')
        : text.includes('Uncertain continuation')
          ? pairAnswer(turn, 'same', 'low')
          : pairAnswer(turn);
    });
    await w.places([
      ['GSPEND', 'group-dm'],
      ['DSPEND', 'dm'],
      ['CDOCS', 'channel'],
      ['DVIEWS', 'dm'],
      ['CUNCERTAIN', 'channel'],
      ['DUNCERTAIN', 'dm'],
      ['CAMP', 'channel'],
      ['CDIGEST', 'channel'],
      ...Array.from({ length: 6 }, (_, i): [string, 'channel'] => [
        'CTARGET' + i,
        'channel',
      ]),
    ]);
    const first = w.post('GSPEND', -86_400_000, 'AI spend question');
    const second = w.post('DSPEND', 1_000, 'AI spend continued elsewhere');
    const [a, b] = await w.send({ messages: [first, second] });
    const ba = await w.address(b!);
    await w.idle();
    await w.said(await w.address(a!), [a!]);
    await w.said(ba, [b!]);
    expect(w.calls).toHaveLength(0);
    await w.send({
      messages: [
        w.edit(
          second,
          w.post('DSPEND', 1_000, 'AI spend with context', { cites: [first] }),
        ),
      ],
    });
    await w.said(ba, [a!, b!]);
    expect(w.calls).toHaveLength(1);

    const config = w.post('CDOCS', 10_000, 'Configuration question');
    const question = w.post('CUNCERTAIN', 20_000, 'A different question');
    const roots = await w.send({ messages: [config, question] });
    const children = await w.send({
      messages: [
        w.post('DVIEWS', 11_000, 'Views tangent', { cites: [config] }),
        w.post('DUNCERTAIN', 21_000, 'Uncertain continuation', {
          cites: [question],
        }),
      ],
    });
    for (const [i, root] of roots.entries()) {
      const child = children[i]!;
      const aa = await w.address(root),
        ab = await w.address(child);
      await w.said(aa, [root], [{ kind: 'related', address: ab }]);
      await w.said(ab, [child], [{ kind: 'related', address: aa }]);
    }
    expect(w.calls).toHaveLength(3);

    const countRows = () =>
      w.rows('SELECT id FROM conversations WHERE retired IS NULL').length;
    const beforeAmp = countRows();
    const amp = w.post('CAMP', 30_000, 'Slack links an Amp thread', {
      references: ['T-synthetic-amp'],
    });
    const ampIds = await w.send({
      messages: [
        amp,
        w.post('CAMP', 31_000, 'Slack relay found the cause', { parent: amp }),
      ],
    });
    const ampRow = await w.said(await w.address(ampIds[0]!), ampIds);
    expect(ampRow.messages.map(({ text }) => text)).toEqual([
      'Slack links an Amp thread',
      'Slack relay found the cause',
    ]);
    expect(countRows()).toBe(beforeAmp + 1);

    const targets = Array.from({ length: 6 }, (_, i) =>
      w.post('CTARGET' + i, 40_000 + i, 'Synthetic cited thread ' + i),
    );
    const targetIds = await w.send({ messages: targets });
    const [digest] = await w.send({
      messages: [
        w.post('CDIGEST', 50_000, 'Weekly digest', {
          cites: targets,
          references: ['T-work-item-only'],
        }),
      ],
    });
    const da = await w.address(digest!);
    for (const id of targetIds)
      await w.said(
        await w.address(id),
        [id],
        [{ kind: 'mentioned_in', address: da }],
      );
    await w.said(da, [digest!]);
    await w.idle();
    expect(w.calls).toHaveLength(3);
  },
  40_000,
);

test('outcome walkthrough: serving similarity, automated and recurring starts, and independent explicit evidence', async () => {
  const w = await outcomeWalkthrough(
    (turn) => {
      if (turn.kind !== 'pair') throw new Error('Unexpected split');
      return pairAnswer(turn);
    },
    (text) =>
      text.includes('issue report')
        ? [0, 1, 0, 0]
        : text.includes('Weekly reminder')
          ? [0, 0, 1, 0]
          : [1, 0, 0, 0],
  );
  const names = ['AI1', 'AI2', 'BOT1', 'BOT2', 'W1', 'W2', 'W3'];
  await w.places(names.map((name) => [name, 'channel']));
  await w.send({
    accounts: [
      w.account('UASK'),
      w.account('UISSUE'),
      w.account('UWEEK'),
      w.account('APP', 'bot'),
    ],
  });
  const questionA = w.post('AI1', 0, 'AI assistant question', {
    author: 'UASK',
  });
  const questionB = w.post('AI2', 1_000, 'AI assistant question rephrased', {
    author: 'UASK',
  });
  const issueA = w.post('BOT1', 2_000, 'Automated issue report A', {
    author: 'APP',
  });
  const issueB = w.post('BOT2', 3_000, 'Automated issue report B', {
    author: 'APP',
  });
  const reminders = ['W1', 'W2', 'W3'].map((place, i) =>
    w.post(place, 4_000 + i, 'Weekly reminder: share review materials', {
      author: 'UWEEK',
    }),
  );
  const [a, b, issue1, issue2, , , r1, r2, r3] = await w.send({
    messages: [
      questionA,
      questionB,
      issueA,
      issueB,
      w.post('BOT1', 5_000, 'Human response A', {
        parent: issueA,
        author: 'UISSUE',
      }),
      w.post('BOT2', 6_000, 'Human response B', {
        parent: issueB,
        author: 'UISSUE',
      }),
      ...reminders,
    ],
  });
  const addressB = await w.address(b!);
  const issueAddr = await w.address(issue2!);
  await w.idle();
  expect(w.calls).toHaveLength(0);
  w.startVectors();
  await w.said(addressB, [a!, b!]);
  await w.wait(
    'serving vectors hit both start guards',
    () =>
      (w.guard(issue1!, issue2!, 'automated_start') &&
        w.guard(r1!, r2!, 'recurring_start') &&
        w.guard(r1!, r3!, 'recurring_start') &&
        w.guard(r2!, r3!, 'recurring_start')) ||
      undefined,
  );
  await w.idle();
  expect(w.calls).toHaveLength(1);
  for (const id of [r1!, r2!, r3!]) await w.said(await w.address(id), [id]);
  const initialIssue = await w.detail(issueAddr);
  expect(initialIssue).toMatchObject({
    kind: 'row',
    row: { visibleMessageIds: [issue2!, expect.any(String)], links: [] },
  });
  await w.send({
    messages: [
      w.edit(
        issueB,
        w.post('BOT2', 3_000, 'Automated issue report B cites A', {
          cites: [issueA],
        }),
      ),
    ],
  });
  const linked = await w.wait(
    'explicit citation admits the automated thread pair',
    async () => {
      const read = await w.detail(issueAddr);
      return read.kind === 'row' && read.row.visibleMessageIds.length === 4
        ? read.row
        : undefined;
    },
  );
  expect(linked.visibleMessageIds).toEqual(
    expect.arrayContaining([issue1, issue2]),
  );
  expect(w.calls).toHaveLength(2);
}, 35_000);
