// Read the timing records a CI run kept (#182) and print its baseline table.
//   node tools/verify/timings.mjs [--write] <run-id>...
// --write refreshes integration-durations.json, which plans the hosted shards,
// from the median hosted integration time of each file across the runs given.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const durationsFile = fileURLToPath(
  new URL('./integration-durations.json', import.meta.url),
);

// Nx project name -> repository-relative root, from the workspace manifests.
export function projectRoots(cwd = root) {
  const roots = {};
  for (const parent of ['apps', 'packages']) {
    for (const entry of readdirSync(join(cwd, parent))) {
      const manifest = join(cwd, parent, entry, 'package.json');
      if (existsSync(manifest))
        roots[JSON.parse(readFileSync(manifest, 'utf8')).name] =
          parent + '/' + entry;
    }
  }
  return roots;
}

// Per-file seconds from integration shard records: { path: [seconds, ...] }.
export function integrationSeconds(records, roots) {
  const seconds = {};
  for (const record of records) {
    if (!record.shard) continue;
    for (const { testFiles = [] } of record.commands ?? [])
      for (const { project, file, durationMs } of testFiles) {
        if (!roots[project]) continue;
        const path = roots[project] + '/' + file;
        (seconds[path] ??= []).push(Math.round(durationMs / 100) / 10);
      }
  }
  return seconds;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : Math.round(((sorted[middle - 1] + sorted[middle]) / 2) * 10) / 10;
}

function gh(args) {
  return execFileSync('gh', args, { cwd: root, encoding: 'utf8' });
}

function elapsed({ startedAt, completedAt }) {
  return startedAt && completedAt
    ? Math.round((Date.parse(completedAt) - Date.parse(startedAt)) / 1000)
    : undefined;
}

function readRun(id, directory) {
  const run = JSON.parse(
    gh(['run', 'view', id, '--json', 'jobs,headSha,event,createdAt,url']),
  );
  const target = join(directory, id);
  try {
    gh(['run', 'download', id, '--pattern', 'timings-*', '--dir', target]);
  } catch {
    // Runs from before #182 kept no records; the job table still prints.
  }
  const records = [];
  const walk = (path) => {
    if (!existsSync(path)) return;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.json'))
        records.push(JSON.parse(readFileSync(full, 'utf8')));
    }
  };
  walk(target);
  return { id, run, records };
}

function report({ id, run, records }, roots) {
  const lines = [
    '### Run ' + id + ' (' + run.event + ', ' + run.headSha.slice(0, 7) + ')',
    '',
    run.url,
    '',
    '| Job | Result | Wall time |',
    '| --- | --- | --- |',
  ];
  for (const job of run.jobs)
    lines.push(
      '| ' +
        job.name +
        ' | ' +
        job.conclusion +
        ' | ' +
        (elapsed(job) ?? '—') +
        ' s |',
    );
  const files = Object.entries(integrationSeconds(records, roots))
    .map(([path, [value]]) => [path, value])
    .sort((a, b) => b[1] - a[1]);
  if (files.length) {
    lines.push('', '| Hosted integration file | Seconds |', '| --- | --- |');
    for (const [path, value] of files)
      lines.push('| `' + path + '` | ' + value + ' |');
  }
  return lines.join('\n');
}

async function main(args) {
  const write = args[0] === '--write';
  const ids = write ? args.slice(1) : args;
  if (!ids.length || !ids.every((id) => /^\d+$/.test(id)))
    throw new Error('usage: timings.mjs [--write] <run-id>...');
  const roots = projectRoots();
  const directory = mkdtempSync(join(tmpdir(), 'accomplice-timings-'));
  try {
    const runs = ids.map((id) => readRun(id, directory));
    console.log(runs.map((run) => report(run, roots)).join('\n\n'));
    if (!write) return;
    const seconds = integrationSeconds(
      runs.flatMap(({ records }) => records),
      roots,
    );
    if (!Object.keys(seconds).length)
      throw new Error('no integration timing records in these runs');
    writeFileSync(
      durationsFile,
      JSON.stringify(
        {
          runs: ids.map(Number),
          seconds: Object.fromEntries(
            Object.entries(seconds)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([path, values]) => [path, median(values)]),
          ),
        },
        null,
        2,
      ) + '\n',
    );
    console.log('\nWrote ' + relative(root, durationsFile));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
