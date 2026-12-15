import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, constants, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const probe = 'src/sources/speed.int.test.ts';

export function parseTime(output) {
  const matches = [
    ...stripVTControlCharacters(output).matchAll(
      /^12-place uninterrupted import: ([1-9]\d*) ms$/gm,
    ),
  ];
  if (matches.length !== 1)
    throw new Error('Expected one completed synthetic import');
  return Number(matches[0][1]);
}

function measure(root) {
  const cwd = join(root, 'apps/service');
  const file = join(cwd, probe);
  copyFileSync(
    new URL('import.ts.fixture', import.meta.url),
    file,
    constants.COPYFILE_EXCL,
  );
  try {
    const output = execFileSync(
      process.execPath,
      [
        '../../node_modules/vitest/vitest.mjs',
        'run',
        '--config',
        '../../vitest.config.ts',
        '--project=integration',
        '--reporter=default',
        probe,
      ],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
    );
    return parseTime(output);
  } catch (error) {
    if (error.stdout) console.error(error.stdout);
    throw error;
  } finally {
    unlinkSync(file);
  }
}

export function compare(base, head, sample = measure) {
  const rounds = [];
  for (let round = 0; round < 2; round++) {
    const pairs = [];
    for (let i = 0; i < 3; i++) {
      // Reverse the order in confirmation to expose systematic order effects.
      const [a, b] =
        round === 0
          ? [sample(base), sample(head)]
          : [sample(head), sample(base)];
      const [before, after] = round === 0 ? [a, b] : [b, a];
      pairs.push({ before, after, ratio: after / before });
      console.log({ round: round + 1, before, after });
    }
    const median = pairs.map((p) => p.ratio).sort((a, b) => a - b)[1];
    rounds.push({ pairs, median });
    if (median < 1.2) break;
  }
  return { rounds, confirmed: rounds.length === 2 && rounds[1].median >= 1.2 };
}

if (import.meta.main) {
  const [base, head] = process.argv.slice(2).map((p) => resolve(p));
  if (!base || !head || base === head)
    throw new Error('Expected two separate built checkout paths');
  const result = compare(base, head);
  const report = result.rounds
    .map(
      ({ pairs, median }, i) =>
        'Round ' +
        (i + 1) +
        ' (base → change in ms): ' +
        pairs.map((p) => p.before + ' → ' + p.after).join(', ') +
        '. Median ratio ' +
        median.toFixed(3) +
        '×.',
    )
    .join('\n\n');
  console.log(
    report,
    result.confirmed ? 'Confirmed slowdown' : 'No confirmed slowdown',
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n');
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      'confirmed=' +
        result.confirmed +
        '\nratios=' +
        result.rounds.map((r) => r.median.toFixed(3)).join(', ') +
        '\n',
    );
}
