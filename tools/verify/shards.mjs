// Place integration files on the hosted CI shards from recorded durations
// (#182). Refresh the record from a nightly run with tools/verify/timings.mjs;
// a file without a record is planned at the median recorded cost.
import { readFileSync } from 'node:fs';

const record = JSON.parse(
  readFileSync(
    new URL('./integration-durations.json', import.meta.url),
    'utf8',
  ),
);

// The two Browse scale cases measure cold reads against the shard's other work,
// so keep them apart from each other and from both large imports.
const scales = [
  'apps/service/src/sources/browse-join-heavy-recovery.int.test.ts',
  'apps/service/src/sources/browse-large-closure.int.test.ts',
];
const imports = [
  'apps/service/src/sources/sources.int.test.ts',
  'apps/service/src/sources/source-history-import.int.test.ts',
];
export const apart = [
  scales,
  ...scales.flatMap((scale) => imports.map((file) => [scale, file])),
];

// One test in this file is CPU-bound and runs 1.7x slower on some hosted
// runners (256-468 s); anything sharing its shard can push it over the 600 s
// budget. With at least soloFrom shards it runs alone. Fewer shards (the
// Mac's two) would leave the rest on one shard, so it is packed normally.
export const solo = [
  'apps/service/src/sources/source-reconciliation-deep.int.test.ts',
];
export const soloFrom = 4;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

// files: repository-relative paths. Returns one list of paths per shard, each
// with its planned cost in seconds. Largest first onto the least-loaded shard
// that holds no conflicting file; ties keep path order, so the plan is stable.
// Solo files are placed first, each on an empty shard.
export function planShards(
  files,
  count,
  { seconds = record.seconds, conflicts = apart, alone = solo } = {},
) {
  const typical = median(Object.values(seconds));
  const against = new Map();
  for (const [left, right] of conflicts) {
    against.set(left, [...(against.get(left) ?? []), right]);
    against.set(right, [...(against.get(right) ?? []), left]);
  }
  const bins = Array.from({ length: count }, () => ({ cost: 0, files: [] }));
  const kept =
    count >= soloFrom ? alone.filter((file) => files.includes(file)) : [];
  const ranked = files
    .map((file) => ({ file, cost: seconds[file] ?? typical }))
    .sort(
      (a, b) =>
        kept.includes(b.file) - kept.includes(a.file) ||
        b.cost - a.cost ||
        a.file.localeCompare(b.file),
    );
  for (const { file, cost } of ranked) {
    const blocked = against.get(file) ?? [];
    const open = bins.filter((bin) =>
      kept.includes(file)
        ? !bin.files.length
        : !bin.files.some(
            (other) => blocked.includes(other) || kept.includes(other),
          ),
    );
    const bin = (open.length ? open : bins).reduce((a, b) =>
      a.cost <= b.cost ? a : b,
    );
    bin.files.push(file);
    bin.cost += cost;
  }
  return bins;
}

// Each Nx project runs its own Vitest process with the same shard index, so
// plan every recorded file across all projects together and return this
// project's share. Otherwise every project packs its files onto the same low
// shard numbers, including the one a solo file was meant to have alone.
export function shardFor(files, index, count, options = {}) {
  const seconds = options.seconds ?? record.seconds;
  const all = [...new Set([...Object.keys(seconds), ...files])];
  const mine = new Set(files);
  return planShards(all, count, { ...options, seconds })[
    index - 1
  ].files.filter((file) => mine.has(file));
}
