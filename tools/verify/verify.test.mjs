import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkMigrations, priorBaseline } from './baselines.mjs';
import {
  Blocked,
  CheckFailed,
  candidateComparison,
  changedPaths,
  ciComparison,
  localComparison,
  recordCandidate,
} from './comparison.mjs';
import { fixture, temporary, write } from './fixtures.mjs';
import { groups, packageSelected, selection } from './groups.mjs';
import {
  nxTaskTimes,
  runtime,
  slowestTestFiles,
  testFileTimes,
} from './runtime.mjs';
import { parseArgs, root, verify } from './verify.mjs';

test('local comparison uses origin/main and includes committed and all dirty path kinds', (t) => {
  const f = fixture(t);
  f.main();
  f.write('committed');
  const head = f.snapshot('committed change', f.head);
  f.runGit('mv', 'tools/mac/renamed.mjs', 'other name');
  unlinkSync(join(f.cwd, 'tools/mac/deleted.mjs'));
  f.write('plain', 'unstaged\n');
  f.write('new\nfile');
  f.write('staged');
  f.runGit('add', 'staged');
  f.write('ignored/file');
  const index = readFileSync(join(f.cwd, '.git/index'));
  const c = localComparison(f.cwd, false);
  assert.deepEqual(
    [c.source, c.base, c.head],
    ['refs/remotes/origin/main', f.head, head],
  );
  assert.deepEqual(c.dirty.map(({ status }) => status).sort(), [
    ' D',
    ' M',
    '??',
    'A ',
    'R ',
  ]);
  assert.deepEqual(
    new Set(changedPaths(f.cwd, c.base, c.head, c.dirty)),
    new Set([
      'committed',
      'tools/mac/renamed.mjs',
      'other name',
      'tools/mac/deleted.mjs',
      'plain',
      'new\nfile',
      'staged',
    ]),
  );
  assert.equal(packageSelected(f.cwd, c), true);
  assert.deepEqual(readFileSync(join(f.cwd, '.git/index')), index);
  assert.equal(readFileSync(join(f.cwd, 'plain'), 'utf8'), 'unstaged\n');
});

function ciEnv(head, base, event = 'pull_request', packageBase = base) {
  return {
    GITHUB_EVENT_NAME: event,
    VERIFY_HEAD: head,
    VERIFY_NX_BASE: base,
    VERIFY_PACKAGE_BASE: packageBase,
    VERIFY_MODE: base ? 'affected' : 'bootstrap',
  };
}

test('ref-free all, local fallback, and invalid local or CI comparisons', (t) => {
  const f = fixture(t);
  assert.throws(() => localComparison(f.cwd, false), Blocked);
  assert.equal(localComparison(f.cwd, true).full, true);
  f.runGit('update-ref', 'refs/heads/main', f.head);
  assert.equal(localComparison(f.cwd, false).source, 'refs/heads/main');
  assert.equal(ciComparison(f.cwd, ciEnv(f.head, f.head)).base, f.head);
  assert.throws(
    () => ciComparison(f.cwd, ciEnv('HEAD', f.head)),
    /resolved comparison/,
  );
  assert.throws(
    () => ciComparison(f.cwd, ciEnv(f.head, '0'.repeat(40))),
    Blocked,
  );
  f.write('untracked');
  assert.throws(
    () => ciComparison(f.cwd, ciEnv(f.head, f.head)),
    /clean checkout/,
  );
  f.runGit('add', 'untracked');
  assert.throws(
    () => ciComparison(f.cwd, ciEnv(f.head, f.head)),
    /clean checkout/,
  );
  f.runGit('reset', '--quiet', 'HEAD', '--', 'untracked');
  unlinkSync(join(f.cwd, 'untracked'));
  f.write('plain');
  f.write('plain', 'unstaged\n');
  assert.throws(
    () => ciComparison(f.cwd, ciEnv(f.head, f.head)),
    /clean checkout/,
  );
});

test('migration PRs keep service coverage and a rename cannot conceal a packaging deletion', (t) => {
  const f = fixture(t);
  f.write('packages/store/migrations/0037_added.sql');
  f.write('packages/store/migrations/meta/_journal.json');
  const head = f.snapshot('migration', f.head);
  const comparison = ciComparison(
    f.cwd,
    ciEnv(head, f.head, 'pull_request', f.head),
  );
  const select = selection(f.cwd, comparison, {
    dependencies() {},
    nx() {
      return JSON.stringify(['@accomplice/service']);
    },
  });
  assert.equal(select.group('static-unit').selected, true);
  assert.equal(select.group('integration').service, true);
  assert.equal(select.group('native-mac').service, true);
  assert.equal(select.group('packaging').selected, false);
  assert.equal(packageSelected(f.cwd, { full: true }), true);
  f.runGit(
    'mv',
    'tools/mac/renamed.mjs',
    'packages/store/migrations/0038_moved.sql',
  );
  const moved = f.snapshot('move packaging file into migrations', head);
  assert.equal(
    packageSelected(
      f.cwd,
      ciComparison(f.cwd, ciEnv(moved, head, 'pull_request', head)),
    ),
    true,
  );
});

test('CI packaging keeps its own PR range and event policy', (t) => {
  const f = fixture(t);
  f.write('tools/mac/package-only.mjs');
  const beforePR = f.snapshot(
    'last successful was before a packaging change',
    f.head,
  );
  f.write('plain', 'non-packaging');
  const head = f.snapshot('PR change', beforePR);
  const cases = [
    [ciEnv(head, f.head, 'pull_request', beforePR), false],
    [ciEnv(head, beforePR, 'pull_request', f.head), true],
    [ciEnv(head, f.head, 'push'), false],
    [ciEnv(head, undefined, 'push'), false],
    [ciEnv(head, undefined, 'schedule'), true],
    [ciEnv(head, undefined, 'workflow_dispatch'), true],
  ];
  for (const [env, wanted] of cases)
    assert.equal(packageSelected(f.cwd, ciComparison(f.cwd, env)), wanted);
});

test('candidate setup pins independent upstream movements and check never fetches again', (t) => {
  const f = fixture(t);
  f.write('upstream');
  const tip1 = f.snapshot('upstream #1', f.head);
  f.write('upstream', 'more');
  const tip2 = f.snapshot('upstream #2', tip1);
  f.runGit('checkout', '--quiet', '--detach', f.head);
  f.write('candidate');
  const head = f.snapshot('candidate', f.head);
  const state = join(f.cwd, '.verify');
  mkdirSync(state);
  const record = (name, tip) => {
    const result = candidateComparison(
      f.cwd,
      name,
      'setup',
      state,
      {},
      () => tip,
    );
    recordCandidate(state, name, result);
    return result;
  };
  const integration = record('integration', tip1);
  const browser = record('browser', tip2);
  assert.equal(integration.base, f.head);
  assert.equal(browser.base, integration.base);
  assert.equal(browser.head, head);
  assert.equal(f.runGit('for-each-ref'), '');
  assert.deepEqual(
    candidateComparison(f.cwd, 'integration', 'run', state, {}, () => {
      assert.fail('check must not fetch');
    }),
    integration,
  );
  assert.throws(
    () => candidateComparison(f.cwd, 'native-mac', 'run', state, {}),
    /rerun setup/,
  );
  f.write('.verify/candidate-browser.json', '{"bad":');
  assert.throws(
    () => candidateComparison(f.cwd, 'browser', 'run', state, {}),
    /rerun setup/,
  );
  assert.throws(
    () => record('integration', '0'.repeat(40)),
    /fix connectivity.*history/,
  );
  const other = fixture(t);
  other.write('unrelated');
  const unrelated = other.snapshot('unrelated root');
  f.runGit('fetch', '--no-tags', other.cwd, unrelated);
  assert.throws(
    () => record('browser', unrelated),
    /fix connectivity.*history/,
  );
  assert.throws(
    () =>
      candidateComparison(f.cwd, 'integration', 'setup', state, {}, () => {
        throw new Error('network denied');
      }),
    /fix connectivity.*network denied/,
  );
  f.write('next');
  f.snapshot('new checkout head', head);
  assert.throws(
    () => candidateComparison(f.cwd, 'integration', 'run', state, {}),
    /stale/,
  );
  f.write('dirty');
  assert.throws(
    () => candidateComparison(f.cwd, 'integration', 'run', state, {}),
    /clean checkout/,
  );
});

test('CLI list and parser are independent of pins and reject public CI bypasses', () => {
  assert.deepEqual(parseArgs(['--only', 'integration', '--all']), {
    full: true,
    only: 'integration',
  });
  assert.deepEqual(parseArgs(['setup', 'browser', '--candidate']), {
    phase: 'setup',
    only: 'browser',
    candidate: true,
  });
  for (const args of [
    ['--ci'],
    ['--list', '--all'],
    ['--candidate'],
    ['--only', 'missing'],
    ['--all', '--all'],
  ]) {
    assert.throws(() => parseArgs(args), /usage/);
  }
  const list = spawnSync(
    process.execPath,
    ['tools/verify/verify.mjs', '--list'],
    { cwd: root, env: {}, encoding: 'utf8' },
  );
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(list.stdout.trim().split('\n'), [...groups.keys()]);
  const ci = spawnSync(
    process.execPath,
    ['tools/verify/ci.mjs', 'run', 'packaging'],
    {
      cwd: root,
      env: { CI: 'true' },
      encoding: 'utf8',
    },
  );
  assert.notEqual(ci.status, 0);
  assert.match(ci.stderr, /CI workflow context/);
});

test('selected host packaging never installs tools; --only ignores other groups', async (t) => {
  const f = fixture(t);
  const rt = {
    dependencies: () => assert.fail('unexpected dependency setup'),
    close() {},
  };
  assert.equal(
    await verify(
      { full: true, only: 'packaging' },
      { cwd: f.cwd, makeRuntime: () => rt },
    ),
    1,
  );
  f.main();
  assert.equal(
    await verify({ only: 'packaging' }, { cwd: f.cwd, makeRuntime: () => rt }),
    0,
  );
});

test('a confirmed loopback denial does not prevent independent selected group work', async (t) => {
  const f = fixture(t);
  const commands = [];
  const phase = temporary(t);
  const rt = {
    phase,
    dependencies() {},
    close() {},
    loopback() {
      throw new Blocked('IPv4 loopback denied in fixture');
    },
    nx(name, argv, options) {
      if (options?.capture) return '["@accomplice/service","@accomplice/ui"]';
      commands.push(name);
    },
    node(name) {
      commands.push(name);
    },
    command(name) {
      commands.push(name);
    },
    version() {
      return '';
    },
  };
  f.write('packages/store/migrations/meta/_journal.json', '{}');
  assert.notEqual(
    await verify({ full: true }, { cwd: f.cwd, makeRuntime: () => rt }),
    0,
  );
  assert.ok(commands.includes('Build, lint, and type check'));
  assert.ok(!commands.includes('Common integration tests'));
  assert.ok(!commands.includes('Design lab and UI unit tests'));
});

test('local and affected CI comparisons give identical Nx selection for the same base', (t) => {
  const f = fixture(t);
  f.main();
  const local = localComparison(f.cwd, false);
  const ci = ciComparison(f.cwd, ciEnv(f.head, f.head));
  function plan(comparison) {
    const rt = {
      dependencies() {},
      nx(name, argv) {
        assert.ok(argv.includes('--base=' + f.head));
        assert.equal(
          argv.some((arg) => arg.startsWith('--head=')),
          comparison === ci,
        );
        return JSON.stringify(
          argv.includes('--with-target=rust-check')
            ? []
            : ['@accomplice/service'],
        );
      },
    };
    const select = selection(f.cwd, comparison, rt);
    return [...groups.keys()].map((name) => select.group(name));
  }
  assert.deepEqual(plan(local), plan(ci));
});

test('common target/configuration union matches old full and affected coverage', async (t) => {
  const f = fixture(t);
  f.write('packages/store/migrations/meta/_journal.json', '{}');
  const all = [
    '@accomplice/ui',
    '@accomplice/mac',
    '@accomplice/service',
    'boundary-check',
  ];
  for (const [projects, full] of [
    [all, true],
    [all, false],
    [all.slice(0, 3), false],
    [['@accomplice/mac'], false],
  ]) {
    const observed = [];
    let prebuilt = false;
    const rt = {
      phase: temporary(t),
      dependencies() {},
      chromium() {},
      loopback() {},
      node() {},
      command() {},
      // Host integration builds once, then runs every shard of the same
      // targets without rebuilding; count those targets once.
      async nxConcurrent(runs) {
        assert.ok(prebuilt, 'integration shards ran before the build');
        assert.ok(runs.length > 1);
        assert.equal(
          new Set(runs.map(({ extraEnv }) => extraEnv.ACCOMPLICE_VERIFY_SHARD))
            .size,
          runs.length,
        );
        for (const { args } of runs) {
          assert.ok(args.includes('--excludeTaskDependencies'));
          assert.deepEqual(args, runs[0].args);
        }
        this.nx(runs[0].name, runs[0].args);
        return runs.map(() => ({}));
      },
      nx(name, argv, options) {
        if (name === 'Build integration prerequisites') {
          assert.ok(argv.includes('--skip-nx-cache'));
          prebuilt = true;
          return;
        }
        if (options?.capture) return JSON.stringify(projects);
        if (!argv.includes('-t')) {
          const single = argv[1];
          if (single?.includes(':test:')) observed.push(single);
          if (
            single?.endsWith(':test:integration') ||
            single?.startsWith('@accomplice/ui:test:')
          ) {
            assert.ok(argv.includes('--skip-nx-cache'));
          }
          return;
        }
        const targets = argv
          .slice(argv.indexOf('-t') + 1)
          .filter((target) =>
            ['test', 'build', 'lint', 'typecheck'].includes(target),
          );
        const configuration = argv.includes('-c')
          ? ':' + argv[argv.indexOf('-c') + 1]
          : '';
        if (configuration) assert.ok(argv.includes('--parallel=1'));
        if (configuration === ':integration')
          assert.ok(argv.includes('--skip-nx-cache'));
        for (const target of targets)
          for (const project of projects) {
            if (!argv.includes('--exclude=' + project))
              observed.push(project + ':' + target + configuration);
          }
      },
    };
    const comparison = { full, base: f.head, head: f.head, dirty: [] };
    const select = selection(f.cwd, comparison, rt);
    for (const name of ['static-unit', 'browser', 'integration']) {
      const plan = select.group(name);
      if (plan.selected)
        await groups
          .get(name)
          .run({ root: f.cwd, comparison, rt, select, plan });
    }
    const old = projects.flatMap((project) =>
      ['build', 'lint', 'typecheck', 'test:unit', 'test:integration'].map(
        (target) => project + ':' + target,
      ),
    );
    if (!projects.includes('boundary-check') && !full)
      old.push('boundary-check:test:unit');
    assert.deepEqual(observed.sort(), old.sort());
  }
});

test('a group reports every failing check rather than stopping at the first', async (t) => {
  const dir = temporary(t);
  const ran = [];
  const rt = {
    dependencies() {},
    chromium() {},
    loopback() {},
    nx(name) {
      ran.push(name);
      const output = join(dir, ran.length + '.log');
      write(dir, ran.length + '.log', name + ' output\n');
      throw new CheckFailed(name, ran.length, output);
    },
  };
  const select = { dependencies() {} };
  await assert.rejects(
    groups.get('browser').run({
      rt,
      select,
      plan: { selected: true, ui: true, mac: true },
    }),
    (error) =>
      error instanceof CheckFailed &&
      error.message ===
        'Design lab and UI unit tests; Mac Settings browser fixtures' &&
      error.code === 1,
  );
  assert.deepEqual(ran, [
    'Design lab and UI unit tests',
    'Mac Settings browser fixtures',
  ]);
});

test('host integration reports every failed concurrent shard', async (t) => {
  const dir = temporary(t);
  const ran = [];
  const rt = {
    dependencies() {},
    loopback() {},
    nx(name) {
      ran.push(name);
    },
    async nxConcurrent(runs) {
      return runs.map(({ name }, i) => {
        ran.push(name);
        write(dir, i + '.log', name + ' output\n');
        return { failure: new CheckFailed(name, 3 + i, join(dir, i + '.log')) };
      });
    },
  };
  await assert.rejects(
    groups.get('integration').run({
      rt,
      select: { dependencies() {}, common: () => ['run-many'] },
      plan: { selected: true, service: false },
    }),
    (error) =>
      error instanceof CheckFailed &&
      error.message ===
        'Common integration tests (shard 1/2); Common integration tests (shard 2/2)' &&
      error.code === 3,
  );
  assert.deepEqual(ran, [
    'Build integration prerequisites',
    'Common integration tests (shard 1/2)',
    'Common integration tests (shard 2/2)',
  ]);
});

test('isolated migration drift fails without modifying the working migration baseline', (t) => {
  const f = fixture(t);
  const file = 'packages/store/migrations/meta/_journal.json';
  f.write(file, 'working baseline');
  const rt = runtime(f.cwd);
  try {
    assert.throws(
      () =>
        checkMigrations(f.cwd, {
          ...rt,
          nx(name, args, { extraEnv }) {
            const output = extraEnv.ACCOMPLICE_MIGRATIONS_OUT;
            assert.equal(
              readFileSync(join(output, 'meta/_journal.json'), 'utf8'),
              'working baseline',
            );
            write(output, 'meta/_journal.json', 'changed baseline');
          },
        }),
      CheckFailed,
    );
    assert.equal(readFileSync(join(f.cwd, file), 'utf8'), 'working baseline');
  } finally {
    rt.close();
  }
});

test('prior OpenAPI uses a private prior copy and only a valid absent path means no baseline', (t) => {
  const f = fixture(t);
  const out = temporary(t);
  assert.equal(priorBaseline(f.cwd, f.head, out), undefined);
  const file = 'packages/contract/openapi/baseline/v1.json';
  f.write(file, 'prior\n');
  const head = f.snapshot('released baseline', f.head);
  f.write(file, 'working\n');
  const prior = priorBaseline(f.cwd, head, out);
  assert.equal(readFileSync(prior, 'utf8'), 'prior\n');
  assert.equal(readFileSync(join(f.cwd, file), 'utf8'), 'working\n');
  assert.throws(() => priorBaseline(f.cwd, '0'.repeat(40), out), Blocked);
});

function pnpmFixture(t) {
  const f = fixture(t);
  copyFileSync(
    join(root, 'pnpm-workspace.yaml'),
    join(f.cwd, 'pnpm-workspace.yaml'),
  );
  // A fresh pinned pnpm still resolves the manager from the committed lock,
  // even when the script itself does not prepare dependencies.
  copyFileSync(join(root, 'pnpm-lock.yaml'), join(f.cwd, 'pnpm-lock.yaml'));
  const pinned = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ).packageManager;
  f.write(
    'package.json',
    JSON.stringify({
      packageManager: pinned,
      scripts: { verify: 'node exercise.mjs' },
      devDependencies: { prettier: '3.10.1' },
    }),
  );
  const env = {
    PATH: process.env.PATH,
    HOME: temporary(t),
    TMPDIR: temporary(t),
  };
  write(env.HOME, 'package.json', '{"private":true}');
  write(
    env.HOME,
    'pnpm-workspace.yaml',
    'packages: []\nverifyDepsBeforeRun: false\n',
  );
  const version = spawnSync('pnpm', ['--version'], {
    cwd: env.HOME,
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.ifError(version.error);
  assert.equal(version.stdout.trim(), pinned.slice(5), version.stderr);
  return {
    ...f,
    pnpm(...args) {
      const log = join(temporary(t), 'combined');
      const fd = openSync(log, 'w');
      try {
        const run = spawnSync('pnpm', args, {
          cwd: f.cwd,
          env,
          stdio: ['ignore', fd, fd],
          timeout: 10_000,
        });
        assert.ifError(run.error);
        return { status: run.status, output: readFileSync(log, 'utf8') };
      } finally {
        closeSync(fd);
      }
    },
  };
}

const verifyModule = JSON.stringify(
  new URL('./verify.mjs', import.meta.url).href,
);
const runtimeModule = JSON.stringify(
  new URL('./runtime.mjs', import.meta.url).href,
);

test('real pinned pnpm preserves original stderr and the exit code after stopped groups', (t) => {
  const f = pnpmFixture(t);
  f.write(
    'exercise.mjs',
    [
      'import { parseArgs, verify } from ' + verifyModule,
      'import { runtime } from ' + runtimeModule,
      'process.exitCode = await verify(parseArgs(process.argv.slice(2)), { cwd: process.cwd(), makeRuntime(cwd) {',
      '  const rt = runtime(cwd);',
      '  return { ...rt, dependencies() {}, nx(name) {',
      '    rt.node(name, ["-e", "console.log(\\\"integration: passed\\\"); console.error(\\\"original command stderr\\\"); process.exit(7)"]);',
      '  } };',
      '} });',
    ].join('\n'),
  );
  for (const reporter of [[], ['--reporter=silent']]) {
    const summary = join(temporary(t), 'dispatcher.json');
    const { status, output } = f.pnpm(
      ...reporter,
      'verify',
      '--all',
      '--evidence-out',
      summary,
    );
    assert.equal(status, 7, output);
    assert.match(output, /static-unit: failed — Format/);
    assert.match(output, /integration: could not run — verification stopped/);
    assert.match(output, /integration: passed/);
    const { groups } = JSON.parse(readFileSync(summary, 'utf8'));
    assert.equal(groups['static-unit'].status, 'failed');
    assert.equal(groups.integration.status, 'could not run');
    if (reporter.length) {
      assert.match(output, /original command stderr\n$/);
    } else {
      assert.match(output, /original command stderr\n\[ELIFECYCLE\] [^\n]+\n$/);
    }
  }
});

test('plain pnpm verify names a Node pin mismatch and pnpm still reports its own errors', (t) => {
  const f = pnpmFixture(t);
  f.write('.node-version', '0.0.0\n');
  f.write(
    'exercise.mjs',
    [
      'import { parseArgs, verify } from ' + verifyModule,
      'process.exitCode = await verify(parseArgs(process.argv.slice(2)), { cwd: process.cwd() });',
    ].join('\n'),
  );
  const verifyRun = f.pnpm('verify', '--all', '--only', 'static-unit');
  assert.equal(verifyRun.status, 1, verifyRun.output);
  assert.match(
    verifyRun.output,
    /static-unit: could not run — Node 0\.0\.0 is required; found /,
  );
  assert.doesNotMatch(
    verifyRun.output,
    /Install frozen workspace dependencies/,
  );
  const launcherError = f.pnpm('run', 'missing-verify-script');
  assert.notEqual(launcherError.status, 0);
  assert.match(launcherError.output, /ERR_PNPM_NO_SCRIPT/);
  assert.match(launcherError.output, /Missing script: missing-verify-script/);
});

test('plain pnpm verify --list works before dependency installation', (t) => {
  const f = pnpmFixture(t);
  f.write(
    'exercise.mjs',
    [
      'import { parseArgs, verify } from ' + verifyModule,
      'process.exitCode = await verify(parseArgs(process.argv.slice(2)), { cwd: process.cwd() });',
    ].join('\n'),
  );
  const { status, output } = f.pnpm('verify', '--list');
  assert.equal(status, 0, output);
  assert.deepEqual(output.trim().split('\n').slice(-groups.size), [
    ...groups.keys(),
  ]);
  assert.doesNotMatch(output, /install|warn|error/i);
  assert.equal(existsSync(join(f.cwd, 'node_modules')), false);
  assert.equal(existsSync(join(f.cwd, '.verify')), false);
});

test('candidate setup records comparison without installing; check uses its own home and private store', async (t) => {
  const f = fixture(t);
  const bin = temporary(t);
  f.write('.node-version', process.versions.node + '\n');
  f.write('package.json', '{"packageManager":"pnpm@12.23.0"}');
  for (const file of [
    '.npmrc',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'apps/.keep',
    'packages/.keep',
  ])
    f.write(file, '');
  f.write(
    'stub-nx.cjs',
    [
      'if (process.env.NX_HEAD) throw new Error("inherited NX_HEAD");',
      'if (process.argv[2] === "show") console.log(JSON.stringify(["@accomplice/service"]));',
      'else {',
      '  const fs = require("node:fs");',
      '  const prior = fs.readFileSync(".verify/install-home", "utf8");',
      '  if (process.env.HOME !== prior) throw new Error("install was not in check");',
      '  if (!process.argv.includes("--head=" + process.env.FIXTURE_HEAD)) throw new Error("candidate head not pinned");',
      '}',
    ].join('\n'),
  );
  write(
    bin,
    'pnpm',
    [
      '#!/bin/bash',
      'set -eu',
      'if [[ "$1" == --version ]]; then echo 12.23.0; exit 0; fi',
      '[[ "$*" == *"install --frozen-lockfile --store-dir $PWD/.verify/store" ]]',
      '[[ "$HOME" == "$PWD/.verify/phase-"*"/home" ]]',
      'printf %s "$HOME" > .verify/install-home',
      'echo installed >> .verify/install-log',
      'mkdir -p node_modules/nx/dist/bin',
      'cp stub-nx.cjs node_modules/nx/dist/bin/nx.js',
    ].join('\n'),
  );
  chmodSync(join(bin, 'pnpm'), 0o700);
  const head = f.snapshot('setup inputs', f.head);
  const privateA = temporary(t);
  const privateB = temporary(t);
  const original = { ...process.env };
  const setPhase = (home) =>
    Object.assign(process.env, {
      HOME: home,
      TMPDIR: home,
      XDG_CACHE_HOME: home,
      PATH: bin + ':' + original.PATH,
      NX_HEAD: 'ignore-inherited-head',
      FIXTURE_HEAD: head,
    });
  let setupHome;
  const makeRuntime = (cwd) => {
    const rt = runtime(cwd);
    if (setupHome) {
      assert.notEqual(rt.env.HOME, setupHome);
      assert.equal(existsSync(setupHome), false);
    } else {
      setupHome = rt.env.HOME;
    }
    return { ...rt, loopback() {} };
  };
  try {
    setPhase(privateA);
    assert.equal(
      await verify(
        { candidate: true, phase: 'setup', only: 'integration' },
        {
          cwd: f.cwd,
          makeRuntime,
          fetchMain: () => f.head,
        },
      ),
      0,
    );
    assert.equal(existsSync(join(f.cwd, '.verify/install-log')), false);
    assert.equal(existsSync(join(f.cwd, '.verify/store')), false);
    assert.equal(existsSync(join(f.cwd, 'node_modules')), false);
    setPhase(privateB);
    assert.equal(
      await verify(
        { candidate: true, phase: 'run', only: 'integration' },
        {
          cwd: f.cwd,
          makeRuntime,
          fetchMain: () => assert.fail('unexpected fetch in check'),
        },
      ),
      0,
    );
    assert.equal(
      readFileSync(join(f.cwd, '.verify/install-log'), 'utf8'),
      'installed\n',
    );
    assert.deepEqual(
      JSON.parse(
        readFileSync(join(f.cwd, '.verify/candidate-integration.json'), 'utf8'),
      ),
      {
        version: 1,
        group: 'integration',
        head,
        tip: f.head,
        base: f.head,
      },
    );
  } finally {
    for (const key of Object.keys(process.env))
      if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
  }
});

test('missing pins and setup connectivity are not launched test failures', (t) => {
  const f = fixture(t);
  f.write('.node-version', '0.0.0');
  f.write('package.json', '{"packageManager":"pnpm@12.23.0"}');
  const rt = runtime(f.cwd);
  try {
    assert.throws(() => rt.dependencies(), /Node 0\.0\.0 is required/);
    const child = ['-e', 'console.error("ENETUNREACH"); process.exit(2)'];
    assert.throws(() => rt.node('download', child, { setup: true }), Blocked);
    assert.throws(() => rt.node('test', child), CheckFailed);
  } finally {
    rt.close();
  }
});

test('docs-only changes skip dependency preparation in optional groups; client-only changes skip native and common integration', (t) => {
  const f = fixture(t);
  f.main();
  f.write('context-agent/wiki/commands.md');
  const docs = selection(f.cwd, localComparison(f.cwd, false), {
    dependencies: () => assert.fail('docs-only should not need Nx selection'),
  });
  assert.equal(docs.group('static-unit').selected, true);
  for (const group of ['browser', 'integration', 'native-mac', 'packaging'])
    assert.equal(docs.group(group).selected, false);
  f.write('apps/mac/src/components.tsx');
  const select = selection(f.cwd, localComparison(f.cwd, false), {
    dependencies() {},
    nx: () => '["@accomplice/mac"]',
  });
  assert.equal(select.group('browser').selected, true);
  for (const group of ['integration', 'native-mac', 'packaging'])
    assert.equal(select.group(group).selected, false);
  f.write('apps/mac/src-tauri/src/lib.rs');
  assert.equal(
    selection(f.cwd, localComparison(f.cwd, false), {
      dependencies() {},
      nx: () => '["@accomplice/mac"]',
    }).group('native-mac').rust,
    true,
  );
});

test('a change to the installed-app script runs its tests in the Mac job', (t) => {
  const f = fixture(t);
  f.main();
  for (const path of [
    'tools/reingestion/installed.sh',
    'tools/verify/reingestion-installed.test-support.mjs',
  ]) {
    f.write(path);
    const native = selection(f.cwd, localComparison(f.cwd, false), {
      dependencies() {},
      nx: () => '[]',
    }).group('native-mac');
    assert.deepEqual(native, {
      service: false,
      rust: false,
      installed: true,
      nativeFull: false,
      selected: true,
    });
    f.runGit('clean', '-fdq', 'tools');
  }
});

test('main pushes select static checks only; scheduled runs cover all projects', (t) => {
  const f = fixture(t);
  const rt = { dependencies: () => assert.fail('no Nx selection needed') };
  for (const event of ['push', 'schedule', 'workflow_dispatch']) {
    const compare = ciComparison(f.cwd, ciEnv(f.head, f.head, event));
    const selected = selection(f.cwd, compare, rt);
    assert.equal(selected.group('static-unit').selected, true);
    for (const name of ['browser', 'integration', 'native-mac', 'packaging'])
      assert.equal(selected.group(name).selected, event !== 'push');
    assert.equal(selected.group('native-mac').installed, event !== 'push');
    if (event !== 'push') assert.deepEqual(selected.common(), ['run-many']);
  }
});

test('timing summary reports the ten slowest Vitest file durations', () => {
  const raw = [
    'Run duration: 3m',
    ...Array.from(
      { length: 12 },
      (_, i) =>
        ' ✓ |integration| src/file-' +
        i +
        '.int.test.ts (2 tests) ' +
        (120 + i) +
        'ms',
    ),
    '   ✓ some test (ignored) 2000ms',
    ' ↓ |integration| src/skipped.int.test.ts (1 test | 1 skipped)',
  ].join('\n');
  assert.deepEqual(
    slowestTestFiles(raw),
    Array.from({ length: 10 }, (_, i) => ({
      file: 'src/file-' + (11 - i) + '.int.test.ts',
      durationMs: 131 - i,
    })),
  );
});

test('file timings read the colored CI label and attribute each file to its Nx project', () => {
  const badge = (label) => '\x1b[30m\x1b[46m ' + label + ' \x1b[49m\x1b[39m';
  const raw = [
    '##[group]✅ > nx run @accomplice/service:build',
    '##[group]✅ > nx run @accomplice/store:test:integration',
    ' ✓ ' + badge('integration') + ' src/migrate.int.test.ts (3 tests) 412ms',
    '##[group]✅ > nx run @accomplice/service:test:integration',
    ' RUN  v5.1.2 /home/runner/work/accomplice/accomplice/apps/service',
    ' ✓  integration  src/sources/sources.int.test.ts (9 tests) 30010ms',
    '   ✓ a slow case 2000ms',
    ' × ' +
      badge('integration') +
      ' src/main.int.test.ts (4 tests | 1 failed) 7100ms',
  ].join('\n');
  assert.deepEqual(testFileTimes(raw), [
    {
      project: '@accomplice/store',
      file: 'src/migrate.int.test.ts',
      durationMs: 412,
    },
    {
      project: '@accomplice/service',
      file: 'src/sources/sources.int.test.ts',
      durationMs: 30010,
    },
    {
      project: '@accomplice/service',
      file: 'src/main.int.test.ts',
      durationMs: 7100,
    },
  ]);
  assert.deepEqual(slowestTestFiles(raw)[0], {
    file: 'src/sources/sources.int.test.ts',
    durationMs: 30010,
  });
});

test('Nx timings separate prerequisite builds from tests and do not bill cache hits as work', () => {
  const task = (target, status, dur) => ({
    ph: 'X',
    dur,
    args: { target: { target }, status },
  });
  assert.deepEqual(
    nxTaskTimes([
      { ph: 'M' },
      task('build', 'success', 2_500_000),
      task('build', 'local-cache', 40_000),
      task('test', 'success', 6_500_000),
      task('build', 'success', 500_000),
    ]),
    [
      { target: 'build', durationMs: 3000, cached: 1 },
      { target: 'test', durationMs: 6500, cached: 0 },
    ],
  );
});
