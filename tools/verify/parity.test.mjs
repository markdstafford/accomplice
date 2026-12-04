import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { groups } from './groups.mjs';

const workflow = () => parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const runPrefix = 'node tools/verify/ci.mjs run ';
const orchestration = {
  common: new Map([
    ['node tools/verify/ci-comparison.mjs fallback', 'fallback'],
    ['node tools/verify/ci-comparison.mjs publish', 'comparison'],
  ]),
  native: new Map([
    ['node tools/verify/ci.mjs native-plan', 'select'],
    ['node tools/verify/ci.mjs prepare packaging', undefined],
  ]),
};
const actions = {
  common: [
    'actions/checkout@v4',
    'pnpm/action-setup@v4',
    'actions/setup-node@v4',
    'nrwl/nx-set-shas@v4',
  ],
  native: [
    'actions/checkout@v4',
    'pnpm/action-setup@v4',
    'actions/setup-node@v4',
    'actions/cache@v4',
    'actions/cache@v4',
    'actions/cache@v4',
  ],
};
const cachePaths = [
  '.verify/cargo/registry',
  'apps/mac/src-tauri/target',
  '${{ runner.temp }}/accomplice-tauri-cli/bin/cargo-tauri',
];

function checkWorkflow({ jobs }) {
  assert.deepEqual(Object.keys(jobs).sort(), ['common', 'native']);
  const seen = [];
  for (const [job, definition] of Object.entries(jobs)) {
    assert.equal(definition.uses, undefined);
    const actionUses = [];
    const orchestrationSeen = [];
    const caches = [];
    for (const step of definition.steps) {
      if (step.uses) {
        assert.equal(step.run, undefined);
        actionUses.push(step.uses);
        if (step.uses === 'actions/cache@v4') {
          assert.match(step.if, /&& runner\.environment == 'github-hosted'$/);
          caches.push(step.with.path);
        }
        if (job === 'native' && step.uses === 'actions/setup-node@v4') {
          assert.equal(
            step.with.cache,
            "${{ runner.environment == 'github-hosted' && 'pnpm' || '' }}",
          );
        }
        if (step.uses === 'pnpm/action-setup@v4')
          assert.equal(step.with, undefined);
        continue;
      }
      if (orchestration[job].has(step.run)) {
        assert.equal(step.id, orchestration[job].get(step.run));
        orchestrationSeen.push(step.run);
        continue;
      }
      assert.ok(
        step.run?.startsWith(runPrefix),
        'unexpected inline step: ' + step.run,
      );
      const name = step.run.slice(runPrefix.length);
      assert.equal(
        groups.get(name)?.ciJob,
        job,
        'unknown or misplaced group ' + name,
      );
      assert.equal(step.if, undefined, 'dispatcher owns selection for ' + name);
      assert.equal(step['continue-on-error'], undefined);
      seen.push(name);
    }
    assert.deepEqual(orchestrationSeen, [...orchestration[job].keys()]);
    assert.deepEqual(actionUses, actions[job]);
    assert.deepEqual(caches, job === 'native' ? cachePaths : []);
  }
  assert.deepEqual(
    seen,
    [...groups.keys()],
    'workflow group membership/order or duplicates',
  );
}

test('CI dispatches every registered group exactly once, on its intended runner', () => {
  checkWorkflow(workflow());
});

test('the workflow check rejects missing, extra, duplicate, misplaced and inline validations', () => {
  const edit = [
    (c, n) => c.pop(),
    (c, n) => n.push({ run: runPrefix + 'extra' }),
    (c, n) => c.push(c.at(-1)),
    (c, n) => n.push(c.pop()),
    (c, n) => c.push({ run: 'pnpm test' }),
    (c, n) => (c.find((step) => step.id === 'fallback').run += '\npnpm test'),
    (c, n) => (n.find((step) => step.uses === 'actions/cache@v4').if = 'true'),
  ];
  for (const mutate of edit) {
    const config = workflow();
    mutate(config.jobs.common.steps, config.jobs.native.steps);
    assert.throws(() => checkWorkflow(config));
  }
});
