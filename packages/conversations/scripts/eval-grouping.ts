import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  EvalInputError,
  evaluateGrouping,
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

try {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--model'))
    throw new Error('Unsupported option');
  const cases = normalizeGroupingArchive(
    await read('grouping_review.json'),
    await read('grouping_labels.json', true),
  );
  const live = args.includes('--model');
  const admitted = cases
    .map((c) => c.input)
    .filter((input) => input.admitted.length > 0);
  let outputs;
  if (live) {
    const { runGroupingMaintenance } =
      await import('../../../apps/service/dist/grouping-maintenance.js');
    outputs = admitted.length ? await runGroupingMaintenance(admitted) : [];
  }
  const report = evaluateGrouping(cases, outputs);
  if (!report.ownerLabels)
    console.log(
      'No owner labels: scores measure earlier model agreement, not ground truth.',
    );
  console.table(
    report.rows.map(
      ({ cohort, approach, band, stats: { matrix: _, ...counts } }) => ({
        cohort,
        approach,
        band,
        ...counts,
      }),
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
  const output = join(lab, 'grouping-eval-report.json');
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
