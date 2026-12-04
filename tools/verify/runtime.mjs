import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { constants } from 'node:fs';
import { createServer } from 'node:net';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { atomicJSON, Blocked, CheckFailed } from './comparison.mjs';

function privateDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory())
    throw new Blocked('not a private directory: ' + path);
  chmodSync(path, 0o700);
  return path;
}

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findTools(name, path) {
  return [
    ...new Set(
      path
        .split(delimiter)
        .filter(isAbsolute)
        .map((dir) => join(dir, name))
        .filter(executable),
    ),
  ];
}

export function replay(file) {
  const result = spawnSync('/bin/cat', [file], { stdio: 'inherit' });
  if (result.error || result.status !== 0)
    throw new Error('could not replay ' + file);
}

// Only recognize setup/tool connectivity failures. Never inspect test output
// to reinterpret a launched check as a missing prerequisite.
const connectivity =
  /\b(?:EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ENETUNREACH|ETIMEDOUT|ECONNRESET|ERR_PNPM_META_FETCH_FAIL|ERR_PNPM_FETCH_50[234])\b|operation not permitted|could not resolve host|failed to connect|connection timed out|temporary failure in name resolution|dns error|network is unreachable/i;

export function runtime(root, { ci = false } = {}) {
  const state = privateDirectory(join(root, '.verify'));
  const phase = mkdtempSync(join(state, 'phase-'));
  const originalPath = process.env.PATH ?? '/usr/bin:/bin';
  const env = {
    ...process.env,
    PATH: [
      dirname(realpathSync(process.execPath)),
      ...originalPath.split(delimiter).filter(isAbsolute),
    ].join(delimiter),
    HOME: privateDirectory(join(phase, 'home')),
    TMPDIR: privateDirectory(join(phase, 'tmp')),
    XDG_CONFIG_HOME: privateDirectory(join(phase, 'config')),
    XDG_DATA_HOME: privateDirectory(join(phase, 'data')),
    XDG_CACHE_HOME: privateDirectory(join(state, 'cache')),
    PNPM_HOME: privateDirectory(join(state, 'pnpm')),
    CARGO_HOME: privateDirectory(join(state, 'cargo')),
    RUSTUP_HOME: privateDirectory(join(state, 'rustup')),
    PLAYWRIGHT_BROWSERS_PATH: privateDirectory(join(state, 'chromium')),
    NX_CACHE_DIRECTORY: privateDirectory(join(state, 'nx-cache')),
    NX_WORKSPACE_DATA_DIRECTORY: privateDirectory(join(state, 'nx-data')),
    NX_NATIVE_FILE_CACHE_DIRECTORY: privateDirectory(join(state, 'nx-native')),
    NX_DAEMON: 'false',
    NX_ISOLATE_PLUGINS: 'false',
    NX_NO_CLOUD: 'true',
    GIT_OPTIONAL_LOCKS: '0',
  };
  // Do not let CLI wrappers or owner configuration redirect state or select
  // a comparison. Pass Nx its own explicit flags instead.
  for (const key of Object.keys(env)) {
    if (
      /^(?:npm|pnpm)_config_/i.test(key) ||
      /^NX_(?:BASE|HEAD)$/.test(key) ||
      /^(?:RUSTUP_TOOLCHAIN|RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|CARGO_TARGET_DIR|PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD|NPM_CONFIG_USERCONFIG|BASH_ENV|ENV)$/.test(
        key,
      )
    ) {
      delete env[key];
    }
  }
  env.npm_config_cache = join(state, 'npm-cache');
  const nodeBin = dirname(realpathSync(process.execPath));
  let serial = 0;
  let pnpm;

  function command(
    name,
    file,
    args,
    { cwd = root, extraEnv, capture = false, setup = false } = {},
  ) {
    console.log('  ' + name);
    const output = join(phase, 'output-' + ++serial);
    const fd = openSync(output, 'wx', 0o600);
    const stderr = capture ? openSync(output + '-stderr', 'wx', 0o600) : fd;
    let result;
    try {
      result = spawnSync(file, args, {
        cwd,
        env: { ...env, ...extraEnv },
        stdio: ['ignore', fd, stderr],
      });
    } finally {
      closeSync(fd);
      if (capture) closeSync(stderr);
    }
    if (result.error?.code === 'ENOENT' || result.error?.code === 'EACCES') {
      throw new Blocked(name + ': ' + result.error.message);
    }
    if (result.error || result.status !== 0) {
      if (capture) appendFileSync(output, readFileSync(output + '-stderr'));
      if (
        setup &&
        /ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK/.test(
          readFileSync(output, 'utf8'),
        )
      ) {
        replay(output);
        throw new Blocked(
          name +
            ': pnpm cannot open its store operation lock in this environment',
        );
      }
      if (setup && connectivity.test(readFileSync(output, 'utf8'))) {
        replay(output);
        throw new Blocked(name + ': setup connectivity is unavailable');
      }
      if (result.error) console.error(result.error.message);
      if (result.signal)
        console.error(name + ' terminated by ' + result.signal);
      throw new CheckFailed(name, result.status || 1, output);
    }
    if (capture) {
      replay(output + '-stderr');
      return readFileSync(output, 'utf8');
    }
    replay(output);
  }

  function version(file, args, options = {}) {
    const result = spawnSync(file, args, {
      cwd: options.cwd ?? root,
      env,
      encoding: 'utf8',
      timeout: 15_000,
    });
    return result.status === 0 ? result.stdout?.trim() : undefined;
  }

  function tools() {
    const nodePin = readFileSync(join(root, '.node-version'), 'utf8').trim();
    const pnpmPin = /^pnpm@(\d+\.\d+\.\d+)$/.exec(
      JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
        .packageManager,
    )?.[1];
    if (nodePin !== process.versions.node)
      throw new Blocked(
        'Node ' + nodePin + ' is required; found ' + process.versions.node,
      );
    if (!pnpmPin) throw new Blocked('package.json has no exact pnpm pin');
    if (!pnpm) {
      // Isolate the version probe from this project's and its ancestors'
      // packageManager fields. An old pnpm must not download the right version
      // and pass the probe while the selected executable is still unpinned.
      writeFileSync(join(phase, 'package.json'), '{"private":true}\n');
      writeFileSync(
        join(phase, 'pnpm-workspace.yaml'),
        'packages: []\nverifyDepsBeforeRun: false\n',
      );
      pnpm = findTools('pnpm', originalPath).find(
        (file) => version(file, ['--version'], { cwd: phase }) === pnpmPin,
      );
    }
    if (!pnpm)
      throw new Blocked(
        'pnpm ' + pnpmPin + ' is required on PATH or in PNPM_BIN',
      );
    env.PATH = [nodeBin, dirname(pnpm), env.PATH].join(delimiter);
    console.log('Tools: node=' + nodePin + '; pnpm=' + pnpmPin);
    return { nodePin, pnpmPin };
  }

  const nxFile = join(root, 'node_modules/nx/dist/bin/nx.js');
  function dependencies() {
    const { nodePin, pnpmPin } = tools();
    const hash = createHash('sha256');
    const manifests = [
      'package.json',
      '.npmrc',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
    ];
    for (const directory of ['apps', 'packages', 'tools']) {
      for (const entry of readdirSync(join(root, directory)).sort()) {
        const file = join(directory, entry, 'package.json');
        if (existsSync(join(root, file))) manifests.push(file);
      }
    }
    for (const file of manifests)
      hash
        .update(file + '\0')
        .update(readFileSync(join(root, file)))
        .update('\0');
    const key = [
      process.platform,
      process.arch,
      nodePin,
      pnpmPin,
      hash.digest('hex'),
    ].join(':');
    const marker = join(state, 'dependencies.json');
    let prior;
    try {
      prior = JSON.parse(readFileSync(marker, 'utf8'));
    } catch {
      /* install again */
    }
    if (prior !== key || !existsSync(nxFile)) {
      let store = privateDirectory(join(state, 'store'));
      // actions/setup-node caches this store on ephemeral hosted runners only.
      if (ci && process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
        const hosted = spawnSync(pnpm, ['store', 'path'], {
          cwd: root,
          encoding: 'utf8',
        });
        if (hosted.status !== 0 || !isAbsolute(hosted.stdout.trim())) {
          throw new Blocked(
            'could not resolve the GitHub-hosted pnpm cache store',
          );
        }
        store = hosted.stdout.trim();
      }
      command(
        'Install frozen workspace dependencies',
        pnpm,
        [
          '--reporter=append-only',
          'install',
          '--frozen-lockfile',
          '--store-dir',
          store,
        ],
        { setup: true },
      );
      atomicJSON(marker, key);
    }
    env.PATH = join(root, 'node_modules/.bin') + delimiter + env.PATH;
  }

  function node(name, args, options) {
    return command(name, process.execPath, args, options);
  }
  function nx(name, args, options) {
    const task = ['run', 'run-many', 'affected'].includes(args[0]);
    return node(
      name,
      [nxFile, ...args, ...(task ? ['--output-style=static'] : [])],
      options,
    );
  }
  function pnpmCommand(name, args, options) {
    return command(name, pnpm, ['--reporter=append-only', ...args], options);
  }
  function chromium() {
    const version = JSON.parse(
      readFileSync(
        join(root, 'packages/ui/node_modules/playwright-core/package.json'),
        'utf8',
      ),
    ).version;
    console.log('Tools: playwright=' + version);
    const args = [
      '--filter',
      '@accomplice/ui',
      'exec',
      'playwright-core',
      'install',
    ];
    if (ci && process.platform === 'linux') args.push('--with-deps');
    pnpmCommand(
      'Install pinned Chromium',
      [...args, '--only-shell', 'chromium'],
      { setup: true },
    );
  }

  const rustCwd = join(root, 'apps/mac/src-tauri');
  function rust() {
    const channel = /^channel\s*=\s*"(\d+\.\d+\.\d+)"\s*$/m.exec(
      readFileSync(join(rustCwd, 'rust-toolchain.toml'), 'utf8'),
    )?.[1];
    if (!channel || !readFileSync(join(rustCwd, 'Cargo.lock')).length) {
      throw new Blocked('missing exact Rust channel or Cargo.lock');
    }
    const triple =
      process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
    const rustup = findTools('rustup', env.PATH)[0];
    const provider =
      process.env.VERIFY_RUSTUP_PROVIDER ||
      process.env.RUSTUP_HOME ||
      (ci ? join(process.env.HOME, '.rustup') : undefined);
    const bins = [
      ...new Set([
        ...env.PATH.split(delimiter),
        ...[provider, env.RUSTUP_HOME]
          .filter((directory) => directory && isAbsolute(directory))
          .map((location) =>
            join(location, 'toolchains', channel + '-' + triple, 'bin'),
          ),
      ]),
    ];
    function hasRust(bin) {
      const components = ['cargo', 'cargo-fmt', 'cargo-clippy', 'rustc'];
      if (!components.every((name) => executable(join(bin, name))))
        return false;
      // Reject rustup proxy directories: these resolve through a mutable
      // provider and may read/write its state when invoking Cargo subcommands.
      if (
        new Set(components.map((name) => realpathSync(join(bin, name))))
          .size !== components.length
      )
        return false;
      return (
        version(join(bin, 'rustc'), ['--version'])?.startsWith(
          'rustc ' + channel + ' ',
        ) &&
        version(join(bin, 'cargo'), ['--version'])?.startsWith(
          'cargo ' + channel + ' ',
        )
      );
    }
    let bin = bins.find(hasRust);
    if (!bin) {
      if (!rustup)
        throw new Blocked(
          'rustup or a complete pinned Rust ' +
            channel +
            ' toolchain is required',
        );
      command(
        'Install pinned Rust ' + channel,
        rustup,
        [
          'toolchain',
          'install',
          channel,
          '--profile',
          'minimal',
          '--component',
          'rustfmt',
          '--component',
          'clippy',
        ],
        { cwd: rustCwd, setup: true },
      );
      bin = join(env.RUSTUP_HOME, 'toolchains', channel + '-' + triple, 'bin');
      if (!hasRust(bin))
        throw new Blocked('pinned Rust toolchain is not usable');
    }
    env.PATH = bin + delimiter + env.PATH;
    console.log('Tools: rust=' + channel);
    return bin;
  }

  return {
    state,
    phase,
    env,
    command,
    node,
    nx,
    dependencies,
    chromium,
    rust,
    rustCwd,
    pnpmCommand,
    version,
    loopback,
    close: () => rmSync(phase, { recursive: true, force: true }),
  };
}

export async function loopback() {
  await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', (error) =>
      reject(
        new Blocked(
          'IPv4 loopback bind unavailable (' +
            error.code +
            '); rerun on a host permitting 127.0.0.1 listeners',
        ),
      ),
    );
    server.listen(0, '127.0.0.1', () =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
}
