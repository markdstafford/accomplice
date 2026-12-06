import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { affectsPackage } from '../mac/package-selected.mjs';
import { checkMigrations, checkOpenAPI } from './baselines.mjs';
import { Blocked, changedPaths } from './comparison.mjs';

const ui = '@accomplice/ui';
const mac = '@accomplice/mac';
const service = '@accomplice/service';
const store = '@accomplice/store';
const boundary = 'boundary-check';
export const hostPackagingBlocker =
  'packaging is not yet proven safe on this host; CI covers it';

export const groups = new Map([
  ['static-unit', { ciJob: 'static', run: staticUnit }],
  ['browser', { ciJob: 'static', run: browser }],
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
      return { service: false, rust: false, nativeFull: false };
    const nativeFull = Boolean(commonFull);
    const rust =
      nativeFull ||
      changes().some((path) =>
        /^(?:apps\/mac\/(?:src-tauri\/|project\.json$)|tools\/(?:build-mac-bundle\.mjs$|generate-local-service-settings\.mjs$|local-service-settings\.json$)|\.github\/workflows\/ci\.yml$|\.node-version$|\.npmrc$|nx\.json$|package\.json$|pnpm-(?:lock|workspace)\.yaml$)/.test(
          path,
        ),
      );
    return {
      service: nativeFull || tests().has(service),
      rust,
      nativeFull,
      nightly,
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
        return { ...parts, selected: parts.service || parts.rust };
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

function staticUnit({ root, comparison, rt, select, setup }) {
  select.dependencies();
  if (setup) return;
  rt.nx('Format', ['format:check', '--all']);
  rt.node('Mac packaging script fixtures', ['--test', 'tools/mac/*.test.mjs']);
  rt.node('Generated local-service settings', [
    'tools/generate-local-service-settings.mjs',
    '--check',
  ]);
  checkMigrations(root, rt);
  checkOpenAPI(root, comparison.base, rt);
  rt.node('Verification and CI parity fixtures', [
    '--test',
    'tools/verify/*.test.mjs',
  ]);
  rt.nx('Build, lint, and type check', [
    ...select.common(),
    '-t',
    'build',
    'lint',
    'typecheck',
  ]);
  rt.nx('Unit tests (except UI browser group)', [
    ...select.common(),
    '-t',
    'test',
    '-c',
    'unit',
    '--parallel=1',
    '--exclude=' + ui,
  ]);
  if (select.boundaryFallback())
    rt.nx('Boundary unit tests', ['run', boundary + ':test:unit']);
}

async function browser({ rt, select, plan, setup }) {
  await rt.loopback();
  select.dependencies();
  // Keep Chromium provisioning in the check phase in the private .verify cache.
  rt.chromium();
  if (setup) return;
  if (plan.ui)
    rt.nx('Design lab and UI unit tests', [
      'run',
      ui + ':test:unit',
      '--parallel=1',
      '--skip-nx-cache',
    ]);
  if (plan.mac)
    rt.nx('Mac Settings browser fixtures', [
      'run',
      mac + ':test:integration',
      '--parallel=1',
      '--skip-nx-cache',
    ]);
}

export const selectsReplayWriterCheck = ({ ci, service, shard }, platform) =>
  Boolean(ci && service && shard === '1/4' && platform === 'linux');

async function integration({ root, rt, select, plan, setup, ci }) {
  if (plan.service) await rt.loopback();
  select.dependencies();
  if (!setup)
    rt.nx(
      'Common integration tests' +
        (plan.shard ? ' (shard ' + plan.shard + ')' : ''),
      [
        ...select.common(),
        '-t',
        'test',
        '-c',
        'integration',
        '--parallel=1',
        '--skip-nx-cache',
        '--exclude=' + mac,
      ],
      plan.shard
        ? { extraEnv: { ACCOMPLICE_VERIFY_SHARD: plan.shard } }
        : undefined,
    );
  if (!setup && selectsReplayWriterCheck({ ci, ...plan }, process.platform))
    rt.node(
      'Conversation replay writer wall holds',
      [
        join(root, 'node_modules/vitest/vitest.mjs'),
        'run',
        '--config',
        join(root, 'vitest.config.ts'),
        '--project',
        'unit',
        'src/conversations.test.ts',
        '-t',
        '1,500-conversation normalized operation',
      ],
      {
        cwd: join(root, 'packages/conversations'),
        extraEnv: { ACCOMPLICE_TEST_REPLAY_WRITER: '1' },
      },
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
  if (plan.service) {
    if (!setup)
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
      ]);
    await part(async () => {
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
        rt.nx(
          'Full native service integration',
          [
            'run',
            service + ':test:integration',
            '--parallel=1',
            '--skip-nx-cache',
          ],
          plan.nightly
            ? { extraEnv: { ACCOMPLICE_VERIFY_IMPORT_BUDGET: '1' } }
            : undefined,
        );
    });
  }
  if (plan.rust && !setup) {
    rt.cargoDependencies(rustBin);
    rt.nx('Build web assets and run locked Rust checks', [
      'run',
      mac + ':rust-check',
    ]);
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
