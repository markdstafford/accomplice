import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apart, planShards } from './shards.mjs';
import { integrationSeconds, median } from './timings.mjs';

const at = (name) => 'apps/service/src/' + name + '.int.test.ts';

test('shards pack recorded durations largest first onto the lightest shard', () => {
  const seconds = { [at('a')]: 300, [at('b')]: 200, [at('c')]: 150 };
  for (const name of 'defgh') seconds[at(name)] = 40;
  const bins = planShards(Object.keys(seconds).reverse(), 3, {
    seconds,
    conflicts: [],
  });
  assert.deepEqual(
    bins.map(({ cost }) => cost),
    [300, 280, 270],
  );
  assert.deepEqual(bins[0].files, [at('a')]);
  // Stable: the same inputs in another order give the same plan.
  assert.deepEqual(
    planShards(Object.keys(seconds), 3, { seconds, conflicts: [] }),
    bins,
  );
});

test('an unrecorded file is planned at the median recorded cost', () => {
  const seconds = { [at('a')]: 10, [at('b')]: 20, [at('c')]: 90 };
  const bins = planShards([...Object.keys(seconds), at('new')], 2, {
    seconds,
    conflicts: [],
  });
  assert.deepEqual(
    bins.map(({ cost }) => cost),
    [90, 50],
  );
});

test('conflicting files never share a shard, even when it is the lightest', () => {
  const [left, right] = apart[0];
  const seconds = { [left]: 100, [right]: 1, [at('x')]: 99, [at('y')]: 98 };
  const bins = planShards(Object.keys(seconds), 3, { seconds });
  for (const [a, b] of apart)
    assert.ok(
      !bins.some(({ files }) => files.includes(a) && files.includes(b)),
      a + ' shares a shard with ' + b,
    );
});

test('timing records map project files to repository paths for shard planning', () => {
  const records = [
    {
      shard: '1/4',
      commands: [
        { name: 'build', durationMs: 900 },
        {
          name: 'Common integration tests (shard 1/4)',
          testFiles: [
            {
              project: '@accomplice/service',
              file: 'src/main.int.test.ts',
              durationMs: 71_940,
            },
            { project: '@accomplice/unknown', file: 'x', durationMs: 1 },
          ],
        },
      ],
    },
    {
      // Unsharded records (static, browser, the Mac) do not plan hosted shards.
      commands: [
        {
          testFiles: [
            {
              project: '@accomplice/service',
              file: 'src/main.int.test.ts',
              durationMs: 26_000,
            },
          ],
        },
      ],
    },
    {
      shard: '3/4',
      commands: [
        {
          testFiles: [
            {
              project: '@accomplice/service',
              file: 'src/main.int.test.ts',
              durationMs: 80_000,
            },
          ],
        },
      ],
    },
  ];
  const seconds = integrationSeconds(records, {
    '@accomplice/service': 'apps/service',
  });
  assert.deepEqual(seconds, {
    'apps/service/src/main.int.test.ts': [71.9, 80],
  });
  assert.equal(median(seconds['apps/service/src/main.int.test.ts']), 76);
});
