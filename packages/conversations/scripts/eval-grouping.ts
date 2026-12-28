import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  EvalInputError,
  evaluateGrouping,
  groupingComparison,
  groupingComparisonCap,
  normalizeGroupingArchive,
} from '../dist/index.js';

const lab = join('data', 'lab');
async function read(
  name: 'grouping_review.json' | 'grouping_labels.json',
  optional = false,
) {
  try {
    return JSON.parse(await readFile(join(lab, name), 'utf8')) as unknown;
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT')
      return {};
    throw new EvalInputError(name);
  }
}

async function reportFile(name: string, report: unknown, replace: boolean) {
  const output = join(lab, name);
  if (!replace) {
    await writeFile(output, JSON.stringify(report, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    return;
  }
  const temp = output + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(report, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    await rename(temp, output);
  } finally {
    await rm(temp, { force: true });
  }
}

// This offline tool opts in to the emitted, installation-locked maintenance
// entry point. The Conversations library never imports the Service app.
const maintenance = () =>
  // eslint-disable-next-line @nx/enforce-module-boundaries
  import('../../../apps/service/dist/grouping-maintenance.js');

async function main() {
  const args = process.argv.slice(2);
  const compare = args.includes('--compare');
  const numeric = (flag: string, fallback: number) => {
    const options = args.filter((arg) => arg.startsWith(flag + '='));
    if (options.length > 1) throw new Error('Duplicate option');
    return options.length
      ? Number(options[0]!.slice(flag.length + 1))
      : fallback;
  };
  if (
    args.some(
      (arg) =>
        arg !== '--model' &&
        (!compare ||
          !/^(?:--compare|--(?:repeats|max-requests)=[0-9]+)$/u.test(arg)),
    )
  )
    throw new Error('Unsupported option');
  const repeats = numeric('--repeats', 1);
  const cap = numeric('--max-requests', groupingComparisonCap);
  if (repeats < 1 || repeats > 3 || cap < 1 || cap > groupingComparisonCap)
    throw new Error('Invalid grouping comparison bounds');
  const cases = normalizeGroupingArchive(
    await read('grouping_review.json'),
    await read('grouping_labels.json', true),
  );
  const live = args.includes('--model');
  if (compare) {
    const comparison = groupingComparison(
      cases.map((test) => ({
        id: test.id,
        input: test.input,
        label: test.cohort === 'owner' ? test.expected : undefined,
      })),
      repeats,
      cap,
    );
    console.log('Grouping comparison:', comparison.counts);
    if (!live) return;
    // Separate run IDs keep previous baselines intact.
    const runId = randomUUID();
    const { runGroupingComparison } = await maintenance();
    const report = await runGroupingComparison(comparison);
    for (const version of ['old', 'new'] as const)
      await reportFile(
        'grouping-' + version + '-' + runId + '.json',
        report.rows.filter((row) => row.version === version),
        false,
      );
    await reportFile('grouping-comparison-' + runId + '.json', report, false);
    console.log('Comparison finished:', {
      possible: report.possible,
      stop: report.stop,
    });
    return;
  }
  const admitted = cases
    .map((c) => c.input)
    .filter((input) => input.admitted.length > 0);
  let outputs;
  if (live) {
    const { runGroupingMaintenance } = await maintenance();
    outputs = admitted.length ? await runGroupingMaintenance(admitted) : [];
  }
  const report = evaluateGrouping(cases, outputs);
  if (!report.ownerLabels)
    console.log(
      'No owner labels: scores measure earlier model agreement, not ground truth.',
    );
  console.table(
    report.rows.map(
      ({ cohort, approach, band, stats: { matrix, ...counts } }) => {
        void matrix; // Matrices are printed separately below.
        return { cohort, approach, band, ...counts };
      },
    ),
  );
  console.log(
    'Confusion matrices (actual rows and predicted columns: same, related, unrelated)',
  );
  for (const { cohort, approach, band, stats } of report.rows)
    console.log(cohort, approach, band, JSON.stringify(stats.matrix));
  const held = report.skipped.heldDailyLimit;
  if (held)
    console.log(
      `Daily limit reached: ${held} cases were not asked. Run this again after the limit resets or is raised.`,
    );
  console.log('Unscored or incomplete inputs:', JSON.stringify(report.skipped));
  await reportFile('grouping-eval-report.json', report, true);
}

try {
  await main();
} catch (error) {
  const diagnostic = error instanceof Error ? error.message : '';
  console.error(
    error instanceof EvalInputError
      ? error.message
      : diagnostic === 'service_running'
        ? 'Stop the service before running --model.'
        : diagnostic === 'incompatible_store'
          ? 'Start and stop the upgraded service before running --model.'
          : 'Grouping evaluation unavailable; check data/lab inputs and maintenance setup.',
  );
  process.exitCode = 1;
}
