import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { affectsPackage } from '../mac/package-selected.mjs';
import { checkMigrations, checkOpenAPI } from './baselines.mjs';
import { Blocked, CheckFailed, changedPaths } from './comparison.mjs';
import { replay } from './runtime.mjs';

const ui = '@accomplice/ui';
const mac = '@accomplice/mac';
const service = '@accomplice/service';
const store = '@accomplice/store';
const boundary = 'boundary-check';
export const hostPackagingBlocker =
  'packaging is not yet proven safe on this host; CI covers it';

export const groups = new Map([
  ['static-unit', { ciJob: 'static', run: staticUnit }],
  ['browser', { ciJob: 'browser', run: browser }],
  ['integration', { ciJob: 'integration', run: integration }],
  ['native-mac', { ciJob: 'native', run: nativeMac }],
  ['packaging', { ciJob: 'native', run: packaging }],
]);

export function packageSelected(root, comparison) {
  if (comparison.event === 'push') return false;
  if (
    comparison.event === 'schedule' ||
    comparison.event === 'workflow_dispatch'
  )
    return true;
  return Boolean(
    comparison.full ||
    affectsPackage(
      changedPaths(
        root,
        comparison.packageBase,
        comparison.head,
        comparison.dirty,
      ),
    ),
  );
}

export function selection(root, comparison, rt) {
  const push = comparison.event === 'push';
  const nightly = ['schedule', 'workflow_dispatch'].includes(comparison.event);
  const commonFull = comparison.full || nightly;
  let paths;
  const changes = () =>
    (paths ??= changedPaths(
      root,
      comparison.base,
      comparison.head,
      comparison.dirty,
    ));
  const docsOnly = () =>
    !commonFull &&
    changes().length > 0 &&
    changes().every((path) =>
      /^(?:(?:context-agent|context-human)\/.*|AGENTS|CLAUDE|README)\.md$/.test(
        path,
      ),
    );
  const affected = () => [
    '--base=' + comparison.base,
    ...(comparison.dirty ? [] : ['--head=' + comparison.head]),
  ];
  const list = (full, target) =>
    new Set(
      JSON.parse(
        rt.nx(
          'Resolve Nx ' + target + ' projects',
          [
            'show',
            'projects',
            '--json',
            '--with-target=' + target,
            ...(!full ? ['--affected', ...affected()] : []),
          ],
          { capture: true },
        ),
      ),
    );
  let dependenciesReady = false;
  let dependencyError;
  function dependencies() {
    if (dependencyError) throw dependencyError;
    if (!dependenciesReady) {
      try {
        rt.dependencies();
      } catch (error) {
        dependencyError = error;
        throw error;
      }
      dependenciesReady = true;
    }
  }
  let commonTests;
  const tests = () => {
    dependencies();
    return (commonTests ??= list(commonFull, 'test'));
  };
  function native() {
    if (push || docsOnly())
      return {
        service: false,
        rust: false,
        installed: false,
        nativeFull: false,
      };
    const nativeFull = Boolean(commonFull);
    const rust =
      nativeFull ||
      changes().some((path) =>
        /^(?:apps\/mac\/(?:src-tauri\/|project\.json$)|packages\/ui\/src\/(?:app-icons\/|tokens\/shipped\.ts$)|tools\/(?:build-mac-bundle\.mjs$|generate-local-service-settings\.mjs$|local-service-settings\.json$)|\.github\/workflows\/ci\.yml$|\.node-version$|\.npmrc$|nx\.json$|package\.json$|pnpm-(?:lock|workspace)\.yaml$)/.test(
          path,
        ),
      );
    return {
      service: nativeFull || tests().has(service),
      rust,
      // Script transaction tests need macOS file tools; the load check is portable.
      installed:
        nativeFull ||
        changes().some((path) =>
          /^(?:tools\/(?:reingestion\/|verify\/reingestion-installed\.|mac\/release[-.]|mac\/helper-continuity)|apps\/mac\/src-tauri\/(?:release-feed\/|src\/connection\/update(?:\.rs$|\/))|\.github\/workflows\/release-mac\.yml$)/.test(
            path,
          ),
        ),
      nativeFull,
    };
  }

  function group(name) {
    if (name === 'packaging')
      return { selected: packageSelected(root, comparison) };
    switch (name) {
      case 'static-unit':
        return { selected: true };
      case 'browser':
        if (push || docsOnly()) return { selected: false };
        if (commonFull) return { selected: true, ui: true, mac: true };
        return {
          selected: tests().has(ui) || tests().has(mac),
          ui: tests().has(ui),
          mac: tests().has(mac),
        };
      case 'integration':
        if (push || docsOnly()) return { selected: false };
        if (commonFull) return { selected: true, service: true };
        return {
          selected: [...tests()].some((project) => project !== mac),
          service: tests().has(service),
        };
      case 'native-mac': {
        const parts = native();
        return {
          ...parts,
          selected: parts.service || parts.rust || parts.installed,
        };
      }
      default:
        throw new Error('Unknown verification group: ' + name);
    }
  }

  return {
    group,
    dependencies,
    boundaryFallback: () => !commonFull && !tests().has(boundary),
    common: () => (commonFull ? ['run-many'] : ['affected', ...affected()]),
  };
}

// Run every check in a group even after one fails, so a single CI run reports
// all of the group's failures instead of hiding the later ones (#181).
async function everyCheck(checks) {
  const failed = [];
  const blocked = [];
  for (const check of checks) {
    try {
      await check();
    } catch (error) {
      if (error instanceof CheckFailed) {
        failed.push(error);
        continue;
      }
      if (error instanceof Blocked) {
        blocked.push(error.message);
        continue;
      }
      // A later check that cannot run (possibly because of an earlier
      // failure) must not replace the failures already found.
      if (!failed.length) throw error;
      console.error('Stopped after failures: ' + error.message);
      break;
    }
  }
  if (blocked.length && failed.length)
    console.error('Could not run: ' + blocked.join('; '));
  if (!failed.length) {
    if (blocked.length) throw new Blocked(blocked.join('; '));
    return;
  }
  // Later failures print here; the caller replays the first one last, with
  // its exit code, exactly as when the group stopped at it.
  for (const error of failed.slice(1)) {
    console.error('Also failed: ' + error.message);
    replay(error.diagnostics);
  }
  const [first] = failed;
  throw new CheckFailed(
    failed.map(({ message }) => message).join('; '),
    first.code,
    first.diagnostics,
  );
}

async function staticUnit({ root, comparison, rt, select, setup }) {
  select.dependencies();
  if (setup) return;
  await everyCheck([
    () => rt.nx('Format', ['format:check', '--all']),
    () =>
      rt.node(
        'Mac packaging script fixtures',
        ['--test', 'tools/mac/*.test.mjs'],
        { extraEnv: { ACCOMPLICE_HELPER_BASE: comparison.packageBase ?? '' } },
      ),
    () =>
      rt.node('Generated local-service settings', [
        'tools/generate-local-service-settings.mjs',
        '--check',
      ]),
    () => checkMigrations(root, rt),
    () => checkOpenAPI(root, comparison.base, rt),
    () =>
      rt.node(
        'Verification and CI parity fixtures',
        ['--test', 'tools/verify/*.test.mjs'],
        {
          extraEnv: { ACCOMPLICE_MIGRATION_BASE: comparison.packageBase ?? '' },
        },
      ),
    () =>
      rt.nx('Build, lint, and type check', [
        ...select.common(),
        '-t',
        'build',
        'lint',
        'typecheck',
      ]),
    () =>
      rt.nx('Unit tests (except UI browser group)', [
        ...select.common(),
        '-t',
        'test',
        '-c',
        'unit',
        '--parallel=1',
        '--exclude=' + ui,
      ]),
    () =>
      select.boundaryFallback() &&
      rt.nx('Boundary unit tests', ['run', boundary + ':test:unit']),
  ]);
}

async function browser({ rt, select, plan, setup }) {
  await rt.loopback();
  select.dependencies();
  // Keep Chromium provisioning in the check phase in the private .verify cache.
  rt.chromium();
  if (setup) return;
  await everyCheck([
    () =>
      plan.ui &&
      rt.nx('Design lab and UI unit tests', [
        'run',
        ui + ':test:unit',
        '--parallel=1',
        '--skip-nx-cache',
      ]),
    () =>
      plan.mac &&
      rt.nx('Mac Settings browser fixtures', [
        'run',
        mac + ':test:integration',
        '--parallel=1',
        '--skip-nx-cache',
      ]),
  ]);
}

// An unsharded run (the owner's Mac, candidates) splits the files into this
// many shards and runs them at the same time, each still serial (#182).
export const hostIntegrationShards = 2;

async function integration({ rt, select, plan, setup }) {
  if (plan.service) await rt.loopback();
  select.dependencies();
  if (setup) return;
  const tests = [
    ...select.common(),
    '-t',
    'test',
    '-c',
    'integration',
    '--parallel=1',
    '--skip-nx-cache',
    '--exclude=' + mac,
  ];
  if (plan.shard) {
    rt.nx('Common integration tests (shard ' + plan.shard + ')', tests, {
      extraEnv: { ACCOMPLICE_VERIFY_SHARD: plan.shard },
    });
    return;
  }
  // Build once, then keep the concurrent test commands from rebuilding: two
  // builds in one checkout can replace compiled files a fixture is importing.
  // Test targets depend only on build and ^build.
  rt.nx('Build integration prerequisites', [
    ...select.common(),
    '-t',
    'build',
    '--skip-nx-cache',
    '--exclude=' + mac,
  ]);
  const results = await rt.nxConcurrent(
    Array.from({ length: hostIntegrationShards }, (_, i) => {
      const shard = i + 1 + '/' + hostIntegrationShards;
      return {
        name: 'Common integration tests (shard ' + shard + ')',
        args: [...tests, '--excludeTaskDependencies'],
        extraEnv: { ACCOMPLICE_VERIFY_SHARD: shard },
      };
    }),
  );
  await everyCheck(
    results.map(({ failure }) => () => {
      if (failure) throw failure;
    }),
  );
}

function macPrerequisites(rt, arm64 = false) {
  if (process.platform !== 'darwin' || (arm64 && process.arch !== 'arm64')) {
    throw new Blocked(arm64 ? 'requires native arm64 macOS' : 'requires macOS');
  }
  if (!rt.version('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'])) {
    throw new Blocked('macOS SDK and Xcode command-line tools are required');
  }
}

async function nativeMac({ rt, select, plan, setup }) {
  macPrerequisites(rt);
  const rustBin = plan.rust ? rt.rust() : undefined;
  select.dependencies();
  const blockers = [];
  async function part(fn) {
    try {
      await fn();
    } catch (error) {
      if (!(error instanceof Blocked)) throw error;
      blockers.push(error.message);
    }
  }
  try {
    await everyCheck([
      () =>
        plan.installed &&
        !setup &&
        rt.node('Installed-app script, on a made-up Mac', [
          '--test',
          '--test-reporter=tap',
          'tools/verify/reingestion-installed.test.mjs',
        ]),
      () =>
        plan.service &&
        !setup &&
        rt.nx('Native SQLite and launch plist unit tests', [
          'run-many',
          '-t',
          'test',
          '-c',
          'unit',
          '-p',
          store,
          service,
          '--parallel=1',
        ]),
      () =>
        plan.service &&
        part(async () => {
          await rt.loopback();
          if (setup) return;
          // Linux exercises the whole common suite. On a Mac PR or candidate,
          // exercise native startup and secret-store integration without rebuilding
          // the service just built for the unit tests above.
          if (!plan.nativeFull)
            rt.nx('Native service smoke', [
              'run',
              service + ':test-native-smoke',
              '--parallel=1',
            ]);
          else
            rt.nx('Full native service integration', [
              'run',
              service + ':test:integration',
              '--parallel=1',
              '--skip-nx-cache',
            ]);
        }),
      () => {
        if (!plan.rust || setup) return;
        rt.cargoDependencies(rustBin);
        rt.nx('Build web assets and run locked Rust checks', [
          'run',
          mac + ':rust-check',
        ]);
      },
    ]);
  } catch (error) {
    // Keep a skipped smoke visible when another native check also failed.
    if (blockers.length) console.error('Could not run: ' + blockers.join('; '));
    throw error;
  }
  if (blockers.length) throw new Blocked(blockers.join('; '));
}

export function tauriVersion(rt) {
  const version = rt
    .node(
      'Read the pinned Tauri CLI version',
      ['tools/build-mac-bundle.mjs', '--cli-version'],
      { capture: true },
    )
    .trim();
  if (!/^\d+\.\d+\.\d+$/.test(version))
    throw new Blocked('missing exact Tauri CLI version');
  return version;
}

async function packaging({ rt, select, ci, setup }) {
  // The CI module is the only caller that can supply this capability; public
  // flags, candidate setup, and generic CI environment variables cannot.
  if (!ci) throw new Blocked(hostPackagingBlocker);
  macPrerequisites(rt, true);
  await rt.loopback();
  select.dependencies();
  const cargo = join(rt.rust(), 'cargo');
  const cli = join(ci.runnerTemp, 'accomplice-tauri-cli');
  const binary = join(cli, 'bin/cargo-tauri');
  rt.env.PATH = join(cli, 'bin') + ':' + rt.env.PATH;
  rt.env.ACCOMPLICE_PINNED_CARGO = cargo;
  const version = tauriVersion(rt);
  const correct = () =>
    existsSync(binary) &&
    rt.version(binary, ['--version']) === 'tauri-cli ' + version;
  if (setup) {
    rt.nx('Audit the unsigned payload against the approved macOS baseline', [
      'run',
      'service:bundle',
    ]);
    if (!correct())
      rt.command(
        'Install the pinned Tauri CLI',
        cargo,
        [
          'install',
          'tauri-cli',
          '--locked',
          '--version',
          version,
          '--root',
          cli,
          '--force',
        ],
        { cwd: rt.rustCwd, setup: true },
      );
  }
  if (!correct())
    throw new Blocked(
      'run CI packaging preparation with pinned Tauri CLI ' + version,
    );
  if (!setup) {
    rt.command(
      'Signed arm64 disk image and packaged service smoke',
      '/bin/bash',
      ['tools/mac/ci-package.sh'],
      { extraEnv: { RUNNER_TEMP: rt.env.TMPDIR } },
    );
  }
}
