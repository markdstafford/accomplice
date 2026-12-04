import { expect, test } from 'vitest';
import { pairAnswer } from '../grouping.test-support.js';
import { outcomeWalkthrough } from './source-outcome.test-support.js';

test('outcome walkthrough: finished rollout, interleaved confirmation, hiring, and cut races', async () => {
  const hold = Promise.withResolvers<void>();
  const fresh = Promise.withResolvers<void>();
  let proposals = 0;
  const w = await outcomeWalkthrough(
    async (turn) => {
      if (turn.kind === 'pair') {
        if (
          [...turn.left, ...turn.right].some(
            ({ text }) => text === 'Held pre-cut proposal',
          )
        )
          await (++proposals === 1 ? hold.promise : fresh.promise);
        return pairAnswer(turn);
      }
      const messages = turn.messages;
      const bug = messages.find(({ text }) => text === 'Bug report');
      if (bug)
        return {
          segments: [
            {
              messageIds: messages
                .filter(({ id }) => id !== bug.id)
                .map(({ id }) => id),
              outcome: 'Rollout',
            },
            {
              messageIds: [bug.id],
              outcome: 'Fix bug',
              relation: 'related',
              supportingMessageIds: [bug.id],
            },
          ],
        };
      const hiring = messages.filter(({ text }) => text.startsWith('Hiring'));
      if (hiring.length)
        return {
          segments: [
            {
              messageIds: messages
                .filter((m) => !hiring.includes(m))
                .map(({ id }) => id),
              outcome: 'Rollout options',
            },
            {
              messageIds: hiring.map(({ id }) => id),
              outcome: 'Hire',
              relation: 'unrelated',
              supportingMessageIds: [],
            },
          ],
        };
      return {
        segments: [
          {
            messageIds: messages.map(({ id }) => id),
            outcome: 'Still rolling out',
          },
        ],
      };
    },
    () => [1, 0, 0, 0],
  );
  try {
    await w.places([
      ['CROLLOUT', 'channel'],
      ['CHELD', 'channel'],
      ['CBRIDGE', 'channel'],
      ['CHIRING', 'channel'],
    ]);
    await w.send({ accounts: [w.account('UCUT')] });
    const root = w.post('CROLLOUT', 0, 'Rollout shipped', { author: 'UCUT' });
    const bug = w.post('CROLLOUT', 1_000, 'Bug report', {
      author: 'UCUT',
      parent: root,
    });
    const confirm = w.post('CROLLOUT', 2_000, "Confirmed, it's live", {
      author: 'UCUT',
      parent: root,
    });
    const [r, b, c] = await w.send({ messages: [root, bug, confirm] });
    const ra = await w.address(r!);
    const shared = w.component(r!);
    const held = w.post('CHELD', 3_000, 'Held pre-cut proposal', {
      cites: [bug],
    });
    const [heldId] = await w.send({ messages: [held] });
    const ha = await w.address(heldId!);
    await w.wait(
      'pre-cut provider attempt entered the barrier',
      () => w.calls.length === 1 || undefined,
    );

    // Fake the lifecycle event for the newly arrived replies, not a trusted split.
    await w.afterOutcome(r!, [b!, c!]);
    await w.wait(
      'cut settled before held reply',
      () => w.cutCount() === 1 || undefined,
    );
    const ba = await w.address(b!);
    await w.said(ra, [r!, c!], [{ kind: 'related', address: ba }]);
    await w.said(ba, [b!], [{ kind: 'related', address: ra }]);
    expect(w.component(r!)).toBe(shared);
    expect(w.component(b!)).not.toBe(shared);

    hold.resolve();
    await w.wait(
      'late provider result accounted for but not accepted',
      () =>
        w.rows(
          "SELECT id FROM ai_usage WHERE task = 'grouping-judge' AND outcome = 'success'",
        ).length >= 2 || undefined,
    );
    expect(
      w.rows(
        "SELECT id FROM conversation_grouping_judgments WHERE kind = 'pair'",
      ),
    ).toEqual([]);
    // The re-evaluation would now compare only the cited bug and the held post.
    // Withdraw that citation before it can supply a new merge ground.
    await w.send({
      messages: [w.edit(held, w.post('CHELD', 3_000, 'Connection withdrawn'))],
    });
    fresh.resolve();
    await w.idle();
    await w.said(ha, [heldId!]);
    await w.said(ba, [b!], [{ kind: 'related', address: ra }]);
    expect(
      w.rows(
        "SELECT id FROM conversation_grouping_judgments WHERE kind = 'pair'",
      ),
    ).toEqual([]);
    const beforeVectors = w.calls.length;

    w.startVectors();
    await w.wait(
      'a fresh serving vector cannot cross the model fence',
      () =>
        (w.hasVector(r!) &&
          w.hasVector(b!) &&
          w.guard(r!, b!, 'cut', 'similarity')) ||
        undefined,
    );
    await w.idle();
    expect(w.calls).toHaveLength(beforeVectors);

    const bridge = w.post('CBRIDGE', 4_000, 'Rollout side bridge', {
      cites: [root],
    });
    const [bridgeId] = await w.send({ messages: [bridge] });
    await w.said(ra, [r!, c!, bridgeId!], [{ kind: 'related', address: ba }]);
    await w.send({
      messages: [
        w.edit(
          bridge,
          w.post('CBRIDGE', 4_000, 'Bridge now cites both sides', {
            cites: [root, bug],
          }),
        ),
      ],
    });
    await w.wait(
      'a would-be third-unit bridge is guarded',
      () => w.guard(b!, bridgeId!, 'cut') || undefined,
    );
    await w.said(ra, [r!, c!, bridgeId!], [{ kind: 'related', address: ba }]);
    expect(
      w.calls.some(
        (turn) =>
          turn.kind === 'pair' &&
          [...turn.left, ...turn.right].some(({ id }) => id === bridgeId) &&
          [...turn.left, ...turn.right].some(({ id }) => id === b),
      ),
    ).toBe(false);
    await w.said(ba, [b!], [{ kind: 'related', address: ra }]);

    const verifiedRoot = [r!, c!, bridgeId!];
    const distinctBug = w.component(b!);
    for (let batch = 0; batch < 2; batch++) {
      const prior = w.calls.filter(({ kind }) => kind === 'split').length;
      verifiedRoot.push(
        ...(await w.send({
          messages: Array.from({ length: 5 }, (_, i) =>
            w.post(
              'CROLLOUT',
              10_000 + batch * 10_000 + i,
              'Rollout confirmation',
              { parent: root, author: 'UCUT' },
            ),
          ),
        })),
      );
      await w.wait(
        'regular split check settled after five distinct arrivals',
        () =>
          w.calls.filter(({ kind }) => kind === 'split').length === prior + 1 ||
          undefined,
      );
      await w.idle();
      await w.said(ra, verifiedRoot, [{ kind: 'related', address: ba }]);
      await w.said(ba, [b!], [{ kind: 'related', address: ra }]);
      expect(w.cutCount()).toBe(1);
      expect(w.component(r!)).toBe(shared);
      expect(w.component(b!)).toBe(distinctBug);
    }
    const options = await w.send({
      messages: Array.from({ length: 5 }, (_, i) =>
        w.post('CHIRING', 40_000 + i, 'Rollout option ' + i),
      ),
    });
    const optionsAddress = await w.address(options[0]!);
    await w.idle();
    await w.said(optionsAddress, options);
    expect(w.calls.filter(({ kind }) => kind === 'split')).toHaveLength(4);
    expect(w.cutCount()).toBe(1);

    const hiring = await w.send({
      messages: Array.from({ length: 5 }, (_, i) =>
        w.post('CHIRING', 41_000 + i, 'Hiring plan ' + i),
      ),
    });
    await w.wait(
      'hiring tangent cut committed',
      () => w.cutCount() === 2 || undefined,
    );
    await w.said(optionsAddress, options);
    await w.said(await w.address(hiring[0]!), hiring);
    expect(w.calls.filter(({ kind }) => kind === 'split')).toHaveLength(5);
  } finally {
    hold.resolve();
    fresh.resolve();
  }
}, 75_000);

test('outcome walkthrough: citation edit, surviving evidence, and authoritative deletion follow saved addresses', async () => {
  const held = Promise.withResolvers<void>();
  const stale = Promise.withResolvers<void>();
  let pairs = 0;
  const w = await outcomeWalkthrough(async (turn) => {
    if (turn.kind !== 'pair') throw new Error('Unexpected split');
    if (++pairs === 2) await held.promise;
    if (pairs === 3) await stale.promise;
    return pairAnswer(turn);
  });
  try {
    await w.places([
      ['CSTART', 'channel'],
      ['CCONTINUE', 'channel'],
      ['CBRANCH1', 'channel'],
      ['CBRANCH2', 'channel'],
      ['CBRANCH3', 'channel'],
    ]);
    const first = w.post('CSTART', 0, 'Original question', {
      references: ['same-external-thread'],
    });
    const bare = w.post('CCONTINUE', 1_000, 'No longer cites anything');
    const second = w.post('CCONTINUE', 1_000, 'Continues the question', {
      cites: [first],
      references: ['same-external-thread'],
    });
    const [a, b] = await w.send({ messages: [first, bare] });
    const aa = await w.address(a!),
      saved = await w.address(b!);
    await w.send({ messages: [w.edit(bare, second)] });
    await w.said(saved, [a!, b!]);
    const shared = w.component(a!);
    await w.send({
      messages: [
        w.edit(
          bare,
          w.post('CCONTINUE', 1_000, 'Direct citation removed', {
            references: ['same-external-thread'],
          }),
          3,
        ),
      ],
    });
    await w.wait(
      'surviving reference gets a new judgment',
      () => pairs === 2 || undefined,
    );
    const temp = await w.address(b!);
    await w.said(saved, [b!]);
    expect(w.component(b!)).toBe(shared);
    held.resolve();
    await w.said(temp, [a!, b!]);
    expect(w.component(b!)).toBe(shared);

    await w.send({ messages: [w.edit(bare, bare, 4)] });
    await w.idle();
    await w.said(saved, [b!]);
    await w.said(aa, [a!]);
    expect(pairs).toBe(2);
    expect(w.component(b!)).not.toBe(shared);

    const citation = w.post('CCONTINUE', 1_000, 'Cites the original again', {
      cites: [first],
    });
    await w.send({ messages: [w.edit(bare, citation, 5)] });
    await w.wait(
      'provider dispatched before the citation edit',
      () => pairs === 3 || undefined,
    );
    await w.send({ messages: [w.edit(bare, bare, 6)] });
    stale.resolve();
    await w.idle();
    await w.said(saved, [b!]);
    expect(
      w.rows(
        "SELECT id FROM conversation_grouping_judgments WHERE kind = 'pair'",
      ),
    ).toHaveLength(2);

    await w.send({ messages: [w.edit(bare, citation, 7)] });
    await w.said(saved, [a!, b!]);
    await w.send({
      messages: [{ ...bare, sourceVersion: { kind: 'deleted' } }],
    });
    await w.idle();
    await w.said(aa, [a!]);
    const tombstone = await w.said(saved, [b!]);
    expect(tombstone.messages).toMatchObject([
      { id: b, deleted: true, text: null },
    ]);
    expect(pairs).toBe(4);

    const branch1 = w.post('CBRANCH1', 20_000, 'Branch one');
    const branch2 = w.post('CBRANCH2', 21_000, 'Branch two', {
      cites: [branch1],
    });
    const branch3 = w.post('CBRANCH3', 22_000, 'Branch three', {
      cites: [branch1, branch2],
    });
    const branchIds = await w.send({ messages: [branch1, branch2, branch3] });
    const branchAddr = await w.address(branchIds[2]!);
    await w.idle();
    await w.said(branchAddr, branchIds);
    expect(pairs).toBe(7);
    const splitCount = () =>
      w.rows("SELECT id FROM conversation_history WHERE kind = 'split'").length;
    const baseline = splitCount();
    await w.send({
      messages: [
        w.edit(
          branch3,
          w.post('CBRANCH3', 22_000, 'Redundant citation gone', {
            cites: [branch2],
          }),
        ),
      ],
    });
    await w.idle();
    await w.said(branchAddr, branchIds);
    expect(pairs).toBe(8);
    expect(splitCount()).toBe(baseline);
    await w.send({
      messages: [
        w.edit(branch3, w.post('CBRANCH3', 22_000, 'Last citation gone'), 3),
      ],
    });
    await w.idle();
    await w.said(branchAddr, branchIds.slice(2));
    await w.said(await w.address(branchIds[0]!), branchIds.slice(0, 2));
    expect(splitCount()).toBe(baseline + 1);
    expect(pairs).toBe(8);
  } finally {
    held.resolve();
    stale.resolve();
  }
}, 60_000);

test('outcome walkthrough: permission loss blocks a dispatched result, then recovery permits a fresh one', async () => {
  const held = Promise.withResolvers<void>();
  let pairs = 0;
  const w = await outcomeWalkthrough(async (turn) => {
    if (turn.kind !== 'pair') throw new Error('Unexpected split');
    if (++pairs === 1) await held.promise;
    return pairAnswer(turn);
  });
  try {
    await w.places([
      ['CPUBLIC', 'channel'],
      ['GPRIVATE', 'private-channel'],
    ]);
    const first = w.post('CPUBLIC', 0, 'Public question');
    const bare = w.post('GPRIVATE', 1_000, 'Private continuation');
    const [a, b] = await w.send({ messages: [first, bare] });
    const aa = await w.address(a!),
      ba = await w.address(b!);
    await w.send({
      messages: [
        w.edit(
          bare,
          w.post('GPRIVATE', 1_000, 'Private evidence', { cites: [first] }),
        ),
      ],
    });
    await w.wait(
      'provider received the permitted pair',
      () => pairs === 1 || undefined,
    );
    await w.access('GPRIVATE', false, 2);
    held.resolve();
    await w.idle();
    expect(
      w.rows(
        "SELECT id FROM conversation_grouping_judgments WHERE kind = 'pair'",
      ),
    ).toEqual([]);
    expect(await w.request('/v1/conversations/' + ba)).toEqual({
      status: 404,
      body: { kind: 'not_found' },
    });
    await w.said(aa, [a!]);
    await w.access('GPRIVATE', true, 3);
    await w.said(ba, [a!, b!]);
    expect(pairs).toBe(2);
    await w.access('GPRIVATE', false, 4);
    await w.said(aa, [a!]);
    expect(await w.request('/v1/conversations/' + ba)).toEqual({
      status: 404,
      body: { kind: 'not_found' },
    });
    expect(w.component(b!)).toBe(w.component(a!));
    expect(pairs).toBe(2);
  } finally {
    held.resolve();
  }
}, 40_000);
