import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  EvalInputError,
  evaluateGrouping,
  normalizeGroupingArchive,
} from './evaluation.js';

const synthetic = JSON.parse(
  readFileSync(
    new URL(
      '../../scripts/__fixtures__/grouping.synthetic.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
test('labels override earlier model agreement; gray and skipped cases have independent tallies', () => {
  const cases = normalizeGroupingArchive(synthetic, {
    'local-synthetic-1': 'same',
  });
  const report = evaluateGrouping(cases);
  expect(report.ownerLabels).toBe(1);
  expect(report.matrixOrder).toEqual(['same', 'related', 'unrelated']);
  expect(
    report.rows.filter((row) => row.approach === 'candidates only'),
  ).toEqual([
    expect.objectContaining({
      cohort: 'owner',
      band: 'gray',
      stats: expect.objectContaining({
        matrix: [
          [0, 0, 0],
          [1, 0, 0],
          [0, 0, 0],
        ],
      }),
    }),
    expect.objectContaining({
      cohort: 'earlier model agreement (not ground truth)',
      band: 'labeled',
      stats: expect.objectContaining({
        matrix: [
          [0, 0, 1],
          [0, 0, 0],
          [0, 0, 0],
        ],
      }),
    }),
  ]);
  expect(report.skipped.incompleteGuardInputs).toBe(1);
  expect(
    report.rows.find(
      (row) => row.band === 'gray' && row.approach === 'candidates only',
    )?.stats,
  ).toMatchObject({
    cases: 1,
    scored: 1,
    wrongMerges: 1,
    missedMerges: 0,
  });
  expect(
    report.rows.find(
      (row) =>
        row.cohort.includes('not ground truth') &&
        row.approach === 'candidates only',
    )?.stats,
  ).toMatchObject({
    cases: 1,
    scored: 1,
    wrongMerges: 0,
    missedMerges: 1,
  });
  expect(
    evaluateGrouping(cases, ['witness_budget']).skipped.witnessBudget,
  ).toBe(1);
  const held = evaluateGrouping(cases, ['held_daily_limit']);
  expect(held.skipped).toMatchObject({ heldDailyLimit: 1, failed: 0 });
  expect(
    held.rows.find((row) => row.approach.includes('configured'))?.stats.scored,
  ).toBe(0);
  expect(JSON.stringify(report)).not.toMatch(
    /local-synthetic-|Synthetic question/u,
  );
  expect(() =>
    normalizeGroupingArchive({
      cases: [synthetic.cases[0], synthetic.cases[0]],
    }),
  ).toThrow('case.id');
});

const archive = new URL(
  '../../../../data/lab/grouping_review.json',
  import.meta.url,
);
describe.skipIf(!!process.env.CI || !existsSync(archive))(
  'local grouping archive',
  () => {
    test('validates and scores the archive without a provider', () => {
      const labels = new URL('grouping_labels.json', archive);
      const read = (
        path: URL,
        field: 'grouping_review.json' | 'grouping_labels.json',
      ) => {
        try {
          return JSON.parse(readFileSync(path, 'utf8')) as unknown;
        } catch {
          throw new EvalInputError(field);
        }
      };
      const cases = normalizeGroupingArchive(
        read(archive, 'grouping_review.json'),
        existsSync(labels) ? read(labels, 'grouping_labels.json') : {},
      );
      expect(evaluateGrouping(cases).cases).toBeGreaterThan(0);
    });
  },
);
