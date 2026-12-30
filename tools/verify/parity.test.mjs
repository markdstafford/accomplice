import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { parse } from 'yaml';
import { groups } from './groups.mjs';

const workflow = () => parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const runPrefix = 'node tools/verify/ci.mjs run ';
const qualification = 'node tools/verify/mac-qualification.mjs';
const orchestration = {
  comparison: new Map([
    ['node tools/verify/ci-comparison.mjs fallback', 'fallback'],
    ['node tools/verify/ci-comparison.mjs publish', 'comparison'],
  ]),
  static: new Map(),
  browser: new Map(),
  integration: new Map(),
  'native-plan': new Map([['node tools/verify/ci.mjs native-plan', 'select']]),
  native: new Map([
    ['node tools/verify/ci.mjs prepare packaging', undefined],
    [qualification, undefined],
  ]),
};
const actions = {
  comparison: [
    'actions/checkout@v4',
    'actions/setup-node@v4',
    'nrwl/nx-set-shas@v4',
  ],
  static: [
    'actions/checkout@v4',
    'pnpm/action-setup@v4',
    'actions/setup-node@v4',
    'actions/upload-artifact@v4',
  ],
  browser: [
    'actions/checkout@v4',
    'pnpm/action-setup@v4',
    'actions/setup-node@v4',
    'actions/upload-artifact@v4',
  ],
  integration: [
    'actions/checkout@v4',
    'pnpm/action-setup@v4',
    'actions/setup-node@v4',
    'actions/upload-artifact@v4',
  ],
  'native-plan': [
    'actions/checkout@v4',
    'pnpm/action-setup@v4',
    'actions/setup-node@v4',
  ],
  native: [
    'actions/checkout@v4',
    'pnpm/action-setup@v4',
    'actions/setup-node@v4',
    'actions/cache@v4',
    'actions/cache@v4',
    'actions/cache@v4',
    'actions/upload-artifact@v4',
  ],
};
const cachePaths = [
  '.verify/cargo/registry',
  'apps/mac/src-tauri/target',
  '${{ runner.temp }}/accomplice-tauri-cli/bin/cargo-tauri',
];

function checkWorkflow({ jobs }) {
  assert.deepEqual(Object.keys(jobs).sort(), [
    'browser',
    'common',
    'comparison',
    'integration',
    'native',
    'native-plan',
    'static',
  ]);
  assert.equal(jobs.common.name, 'Common checks');
  assert.deepEqual(jobs.common.needs, [
    'comparison',
    'static',
    'browser',
    'integration',
    'native-plan',
    'native',
  ]);
  assert.equal(jobs.common.if, 'always()');
  // The gate test injects these values, so pin how they are wired.
  assert.deepEqual(jobs.common.steps[0].env, {
    COMPARISON: '${{ needs.comparison.result }}',
    STATIC: '${{ needs.static.result }}',
    BROWSER: '${{ needs.browser.result }}',
    INTEGRATION: '${{ needs.integration.result }}',
    NATIVE_PLAN: '${{ needs.native-plan.result }}',
    NATIVE_SELECTED: '${{ needs.native-plan.outputs.selected }}',
    NATIVE: '${{ needs.native.result }}',
  });
  assert.equal(jobs.common.steps.length, 1);
  assert.deepEqual(jobs.integration.strategy, {
    'fail-fast': false,
    matrix: { shard: ['1/8', '2/8', '3/8', '4/8', '5/8', '6/8', '7/8', '8/8'] },
  });
  assert.equal(
    jobs.integration.env.VERIFY_INTEGRATION_SHARD,
    '${{ matrix.shard }}',
  );
  for (const name of [
    'static',
    'browser',
    'integration',
    'native-plan',
    'native',
  ]) {
    assert.deepEqual(
      jobs[name].needs,
      name === 'native' ? ['comparison', 'native-plan'] : 'comparison',
    );
    assert.ok(jobs[name]['timeout-minutes']);
    for (const [key, value] of Object.entries({
      VERIFY_HEAD: 'head',
      VERIFY_MODE: 'mode',
      VERIFY_NX_BASE: 'base',
      VERIFY_PACKAGE_BASE: 'package_base',
    }))
      assert.equal(
        jobs[name].env[key],
        '${{ needs.comparison.outputs.' + value + ' }}',
      );
  }
  assert.equal(jobs.browser.if, "github.event_name != 'push'");
  assert.equal(jobs.integration.if, "github.event_name != 'push'");
  assert.equal(jobs['native-plan'].if, "github.event_name != 'push'");
  // The macOS runner is used only when the hosted selection needs it.
  assert.equal(
    jobs.native.if,
    "github.event_name != 'push' && needs.native-plan.outputs.selected == 'true'",
  );
  assert.equal(
    jobs['native-plan'].outputs.selected,
    '${{ steps.select.outputs.selected }}',
  );
  const seen = [];
  for (const job of Object.keys(orchestration)) {
    const definition = jobs[job];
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
        // Timing records are kept even when a check fails, and never from
        // the owner's self-hosted Mac, whose records show local paths.
        if (step.uses === 'actions/upload-artifact@v4') {
          assert.equal(step, definition.steps.at(-1));
          assert.equal(
            step.if,
            job === 'native'
              ? "always() && runner.environment == 'github-hosted'"
              : 'always()',
          );
          assert.equal(step.with.path, '${{ runner.temp }}/verify-*.json');
        }
        continue;
      }
      if (orchestration[job].has(step.run)) {
        assert.equal(step.id, orchestration[job].get(step.run));
        if (step.run === qualification) {
          assert.equal(
            step.if,
            "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'",
          );
          assert.equal(step['continue-on-error'], undefined);
          assert.ok(seen.includes('native-mac') && seen.includes('packaging'));
        }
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

test('Vitest discovers each emitted service file in exactly one CI shard', () => {
  const files = (shard) => {
    const run = spawnSync(
      process.execPath,
      [
        '../../node_modules/vitest/vitest.mjs',
        'list',
        '--config',
        '../../vitest.config.ts',
        '--project=integration',
        '--filesOnly',
        '--json',
      ],
      {
        cwd: 'apps/service',
        env: { ...process.env, ACCOMPLICE_VERIFY_SHARD: shard },
        encoding: 'utf8',
      },
    );
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout).map(({ file }) => file);
  };
  const full = files('');
  const shards = workflow().jobs.integration.strategy.matrix.shard.map(
    (name) => ({ name, files: files(name) }),
  );
  assert.equal(
    new Set(full).size,
    full.length,
    'duplicate unsharded discovery',
  );
  assert.deepEqual(
    shards.flatMap(({ files }) => files).sort(),
    [...full].sort(),
  );

  const scales = [
    'browse-join-heavy-recovery.int.test.ts',
    'browse-large-closure.int.test.ts',
  ];
  const reserved = ['sources.int.test.ts', 'source-history-import.int.test.ts'];
  const placement = new Map(
    [...scales, ...reserved, 'source-reconciliation.int.test.ts'].map(
      (file) => {
        const matches = (path) => path.endsWith('/' + file);
        assert.equal(
          full.filter(matches).length,
          1,
          file + ': expected one unsharded discovery',
        );
        const owners = shards.flatMap(({ name, files }) =>
          files.filter(matches).map(() => name),
        );
        assert.equal(
          owners.length,
          1,
          file + ': expected one shard; got ' + owners.join(', '),
        );
        return [file, owners[0]];
      },
    ),
  );
  for (const [left, right] of [
    scales,
    ...scales.flatMap((scale) => reserved.map((file) => [scale, file])),
  ]) {
    assert.notEqual(
      placement.get(left),
      placement.get(right),
      left +
        ' (' +
        placement.get(left) +
        ') must not share a shard with ' +
        right +
        ' (' +
        placement.get(right) +
        ')',
    );
  }
});

test('the workflow check rejects missing, extra, duplicate, misplaced and inline validations', () => {
  const edit = [
    (c, n) => c.pop(),
    (c, n) => n.push({ run: runPrefix + 'extra' }),
    (c, n) => c.push(c.at(-1)),
    (c, n) => n.push(c.pop()),
    (c, n) => c.push({ run: 'pnpm test' }),
    (c, n, comparison) =>
      (comparison.find((step) => step.id === 'fallback').run += '\npnpm test'),
    (c, n) => (n.find((step) => step.uses === 'actions/cache@v4').if = 'true'),
  ];
  for (const mutate of edit) {
    const config = workflow();
    mutate(
      config.jobs.static.steps,
      config.jobs.native.steps,
      config.jobs.comparison.steps,
    );
    assert.throws(() => checkWorkflow(config));
  }
});

test('the required check cannot pass with a failed, cancelled, or accidentally skipped job', () => {
  const [gate] = workflow().jobs.common.steps;
  // Each case: event, comparison, static, browser, integration, native plan,
  // native selected, native, expected pass.
  const ok = ['pull_request', 'success', 'success', 'success', 'success'];
  for (const [
    event,
    comparison,
    staticResult,
    browser,
    integration,
    plan,
    selected,
    native,
    pass,
  ] of [
    [...ok, 'success', 'true', 'success', true],
    [...ok, 'success', 'false', 'skipped', true],
    [
      'pull_request',
      'success',
      'failure',
      'success',
      'success',
      'success',
      'false',
      'skipped',
      false,
    ],
    [
      'pull_request',
      'success',
      'success',
      'failure',
      'success',
      'success',
      'false',
      'skipped',
      false,
    ],
    [
      'pull_request',
      'success',
      'success',
      'cancelled',
      'success',
      'success',
      'false',
      'skipped',
      false,
    ],
    [
      'pull_request',
      'success',
      'success',
      'skipped',
      'success',
      'success',
      'false',
      'skipped',
      false,
    ],
    [
      'pull_request',
      'success',
      'success',
      'success',
      'failure',
      'success',
      'false',
      'skipped',
      false,
    ],
    [
      'pull_request',
      'success',
      'success',
      'success',
      'cancelled',
      'success',
      'false',
      'skipped',
      false,
    ],
    [
      'pull_request',
      'success',
      'success',
      'success',
      'skipped',
      'success',
      'false',
      'skipped',
      false,
    ],
    // A selected native job must pass; never queued, failed or skipped.
    [...ok, 'success', 'true', 'failure', false],
    [...ok, 'success', 'true', 'cancelled', false],
    [...ok, 'success', 'true', 'skipped', false],
    // The selection itself must succeed and say something definite.
    [...ok, 'failure', '', 'skipped', false],
    [...ok, 'cancelled', '', 'skipped', false],
    [...ok, 'success', '', 'skipped', false],
    // A native job that ran despite no selection is a gating mistake.
    [...ok, 'success', 'false', 'success', false],
    [
      'schedule',
      'success',
      'success',
      'success',
      'success',
      'success',
      'true',
      'success',
      true,
    ],
    [
      'schedule',
      'success',
      'success',
      'success',
      'success',
      'success',
      'true',
      'failure',
      false,
    ],
    [
      'push',
      'success',
      'success',
      'skipped',
      'skipped',
      'skipped',
      '',
      'skipped',
      true,
    ],
    [
      'push',
      'success',
      'failure',
      'skipped',
      'skipped',
      'skipped',
      '',
      'skipped',
      false,
    ],
    [
      'push',
      'failure',
      'skipped',
      'skipped',
      'skipped',
      'skipped',
      '',
      'skipped',
      false,
    ],
    [
      'push',
      'success',
      'success',
      'skipped',
      'skipped',
      'success',
      'true',
      'success',
      false,
    ],
  ]) {
    const run = spawnSync('/bin/bash', ['-c', gate.run], {
      env: {
        GITHUB_EVENT_NAME: event,
        COMPARISON: comparison,
        STATIC: staticResult,
        BROWSER: browser,
        INTEGRATION: integration,
        NATIVE_PLAN: plan,
        NATIVE_SELECTED: selected,
        NATIVE: native,
      },
    });
    assert.equal(run.status === 0, pass);
  }
});
