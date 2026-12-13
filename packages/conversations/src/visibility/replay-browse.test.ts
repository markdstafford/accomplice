import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { placeKey } from '../units/partition.js';
import type { Delta, MessageFact } from './facts.js';
import { replayBrowseSlice } from './replay.js';

const viewer = 'synthetic-viewer';
const message = (seconds: number): MessageFact => ({
  id: 'm-' + seconds,
  sourceId: 'synthetic',
  placeId: 'C',
  identifier: String(seconds),
  timestamp: seconds + '.000000',
  parentId: null,
  part: null,
  version: 1,
  deletion: 'none',
});
const tuning = (runGapMs: number) => ({
  key: placeKey(message(1)),
  value: { kind: 'channel' as const, runGapMs, dmSegmentGapMs: 120_000 },
});
const operation = (sequence: number, delta: Delta) => ({
  sequence,
  id: 'op-' + sequence,
  kind: 'placement' as const,
  delta,
});
const ref = (sequence: number, anchor: string) =>
  createHash('sha256')
    .update(JSON.stringify([viewer, 'op-' + sequence, anchor]))
    .digest('base64url');

test('unchanged tuning preserves births, but a gap crossing and a late bridge cannot be skipped', () => {
  const first = message(1);
  const late = message(51);
  const second = message(101);
  const history = [
    operation(1, { facts: [first], tuning: tuning(60_000) }),
    operation(2, { facts: [second] }),
    operation(3, { tuning: tuning(90_000) }),
    operation(4, { tuning: tuning(100_000) }),
    operation(5, { tuning: tuning(90_000) }),
    operation(6, { facts: [late] }),
    operation(7, { tuning: tuning(55_000) }),
    operation(8, { tuning: tuning(45_000) }),
    operation(9, { tuning: tuning(40_000) }),
  ];
  function rows(through: number) {
    const replay = replayBrowseSlice(
      history.slice(0, through),
      viewer,
      new Map(),
      () => true,
      () => true,
    );
    for (;;) {
      const step = replay.next();
      if (step.done)
        return Object.fromEntries(
          Array.from(step.value, ({ id, members }) => [id, members]),
        );
    }
  }
  expect(rows(3)).toEqual({
    [ref(1, first.id)]: [first.id],
    [ref(2, second.id)]: [second.id],
  });
  expect(rows(5)).toEqual({
    [ref(1, first.id)]: [first.id],
    [ref(5, second.id)]: [second.id],
  });
  expect(rows(9)).toEqual({
    [ref(1, first.id)]: [first.id],
    [ref(8, late.id)]: [late.id],
    [ref(8, second.id)]: [second.id],
  });
});

test('a single bulk operation yields inside graph assembly and identity assignment', () => {
  const facts = Array.from({ length: 16_384 }, (_, i) =>
    message(i + 1),
  ).reverse();
  const replay = replayBrowseSlice(
    [operation(1, { tuning: tuning(1_000), facts })],
    viewer,
    new Map(),
    () => true,
    () => true,
  );
  let turns = 0;
  for (;;) {
    const step = replay.next();
    if (step.done) {
      const rows = [...step.value];
      expect(rows).toHaveLength(1);
      expect(rows[0]!.id).toBe(ref(1, 'm-1'));
      expect(rows[0]!.members).toEqual(facts.map(({ id }) => id).reverse());
      // The input pass alone already yields by fact. Require additional
      // checkpoints in the single operation's own partition/graph/sort work.
      expect(turns).toBeGreaterThan(facts.length + 1_000);
      return;
    }
    turns++;
  }
});

test('an older absent fact cannot claim the birth of a still-readable run', () => {
  const absent = message(1);
  const present = message(2);
  const replay = replayBrowseSlice(
    [
      operation(1, { facts: [absent], tuning: tuning(60_000) }),
      operation(2, { facts: [present] }),
      operation(3, {
        facts: [{ ...absent, version: 2, deletion: 'inferred' }],
      }),
    ],
    viewer,
    new Map(),
    (fact) => fact.deletion !== 'inferred',
    () => true,
  );
  for (;;) {
    const step = replay.next();
    if (step.done) {
      expect([...step.value]).toMatchObject([
        { id: ref(2, present.id), members: [present.id] },
      ]);
      return;
    }
  }
});
