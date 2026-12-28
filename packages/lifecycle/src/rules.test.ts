import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import {
  evidenceAnswer,
  evidenceSchema,
  outcomeStatus,
  validEvidence,
} from './status.js';
import { lifecycleState } from './state.js';
import { isEligibleForSummarizing } from './eligibility.js';
import { captureRecipe } from './recipe.js';
import { recoveryDisposition } from './fidelity/disposition.js';
import { day, lifecycleDefaults } from './tuning.js';

test('maps evidence, distinguishes empty and pending, and applies the exact inactivity boundary', () => {
  expect(['achieved', 'abandoned', 'unachieved', 'unachieved']).toEqual(
    evidenceSchema.shape.verdict.options.map(outcomeStatus),
  );
  expect(lifecycleState(undefined, null, 0, day)).toBeUndefined();
  expect(lifecycleState('unachieved', undefined, 0, day)).toBeUndefined();
  expect(lifecycleState('unachieved', null, 0, day)).toBe('inactive');
  expect(lifecycleState('unachieved', 7, day + 6, day)).toBe('active');
  expect(lifecycleState('unachieved', 7, day + 7, day)).toBe('inactive');
  expect(lifecycleState('abandoned', undefined, 0, day)).toBe('complete');
});

test('strict output and exact typed witness admission', () => {
  const id = randomUUID();
  const witness = { kind: 'message', id } as const;
  const answer = {
    verdict: 'achieved',
    witnesses: [witness],
  };
  const accepted = evidenceAnswer.parse(answer);
  expect(accepted).toEqual(answer);
  expect(validEvidence(accepted, [witness])).toBe(true);
  expect(validEvidence(accepted, [{ ...witness, kind: 'activity' }])).toBe(
    false,
  );
  expect(validEvidence(accepted, [])).toBe(false);
  expect(
    validEvidence({ ...accepted, witnesses: [witness, witness] }, [witness]),
  ).toBe(false);
  expect(validEvidence({ ...accepted, witnesses: [] }, [witness])).toBe(false);
  expect(
    validEvidence({ ...accepted, verdict: 'unsettled', witnesses: [] }, []),
  ).toBe(true);
  const echoed = { ...answer, reason: 'Confirmed.' };
  expect(evidenceAnswer.parse(echoed)).toEqual(accepted);
  expect(evidenceSchema.safeParse(echoed).success).toBe(false);
  expect(evidenceAnswer.safeParse({ ...echoed, estimate: 0.9 }).success).toBe(
    false,
  );
  expect(
    evidenceAnswer.safeParse({
      ...echoed,
      witnesses: [{ ...witness, reason: 'Confirmed.' }],
    }).success,
  ).toBe(false);
});

test('packs exact content versions in source order, preferring the latest changes and prior witnesses', () => {
  const all = Array.from({ length: 60 }, (_, i) => {
    const id = randomUUID();
    return {
      kind: 'message' as const,
      id,
      at: i,
      changedAt: i,
      text: '\\"🦥'.repeat(2000),
      support: [
        {
          materialRef: 'source-message:' + id,
          observedVersion: i + 1,
          accessEpoch: 0,
        },
      ],
    };
  });
  const witness = { kind: 'message' as const, id: all[0]!.id };
  const result = captureRecipe(all.reverse(), [witness], 'Outcome');
  expect(Buffer.byteLength(result.prompt)).toBeLessThanOrEqual(
    lifecycleDefaults.maxInputBytes,
  );
  expect(result.inputs.length).toBeLessThan(lifecycleDefaults.maxEntries);
  expect(result.inputs[0]).toMatchObject({ ...witness, version: 1 });
  expect(result.inputs.at(-1)).toMatchObject({ id: all[0]!.id, version: 60 });
  expect(result.inputs.map(({ version }) => version)).toEqual(
    result.inputs.map(({ version }) => version).sort((a, b) => a - b),
  );
});

test('eligibility requires a current finished or quiet row and a known date', () => {
  const row = {
    lifecycleState: { state: 'set', stale: false, value: 'inactive' },
    lastQualifyingActivityAt: { state: 'set', stale: false, value: 100 },
  } as const;
  expect(isEligibleForSummarizing(row, 30 * day + 99)).toBe(false);
  expect(isEligibleForSummarizing(row, 30 * day + 100)).toBe(true);
  expect(
    isEligibleForSummarizing(
      { ...row, lifecycleState: { ...row.lifecycleState, stale: true } },
      40 * day,
    ),
  ).toBe(false);
  expect(
    isEligibleForSummarizing(
      { ...row, lastQualifyingActivityAt: { state: 'empty', stale: false } },
      40 * day,
    ),
  ).toBe(false);
  expect(
    isEligibleForSummarizing(
      { ...row, lifecycleState: { ...row.lifecycleState, value: 'active' } },
      40 * day,
    ),
  ).toBe(false);
});

test('retry dates honor the cap and retry-after without treating absence as deletion', () => {
  expect(
    recoveryDisposition(
      {
        status: 'partial',
        originals: [{ id: '1', status: 'unavailable' }],
        limits: [],
      },
      0,
      100,
    ),
  ).toEqual({ reason: 'unknown', retryAt: 30100 });
  expect(recoveryDisposition({ status: 'retryable' }, 80, 100)).toEqual({
    reason: 'unknown',
    retryAt: 3600100,
  });
  expect(
    recoveryDisposition({ status: 'retryable', retryAt: 9_000_000 }, 80, 100),
  ).toEqual({ reason: 'unknown', retryAt: 9_000_000 });
  for (const status of ['deleted', 'not_visible'] as const)
    expect(
      recoveryDisposition(
        { status: 'partial', originals: [{ id: '1', status }], limits: [] },
        0,
        100,
      ),
    ).toEqual({ reason: status, retryAt: null });
});
