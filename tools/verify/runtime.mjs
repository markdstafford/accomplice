import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  appendFileSync,
  chmodSync,
  closeSync,
  copyFileSync,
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
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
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

// The default Vitest reporter includes per-file times and suite totals.
// Keep its original output; these are timing records, not test verdicts.
// Without color the project label prints as |integration|; with color (as in
// GitHub Actions) it is a badge that strips to plain spaces.
const vitestFile =
  /^\s*[✓×❯]\s+(?:\|(?:unit|integration)\||(?:unit|integration)\s)\s*([^\r\n]+?) \(\d+ tests?[^\r\n]*\)\s+(\d+(?:\.\d+)?)ms\s*$/;
const nxTestTask = /> nx run ([^\s:]+):test\b/;

// Qualification needs actual case counts, not just a green command or a clock.
// Nx commands can run alone or concurrently, so both paths record these.
const countedCommands = new Set([
  'Installed-app script, on a made-up Mac',
  'Full native service integration',
  'Build web assets and run locked Rust checks',
]);
function testCounts(output) {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, '');
  const count = (matches, index) =>
    [...matches].reduce((total, match) => total + Number(match[index]), 0);
  const rust = [
    ...plain.matchAll(
      /^test result: ok\. (\d+) passed; \d+ failed; (\d+) ignored;/gm,
    ),
  ];
  return {
    node: count(plain.matchAll(/^# pass (\d+)$/gm), 1),
    nodeSkipped: count(plain.matchAll(/^# skipped (\d+)$/gm), 1),
    rustSuites: rust.filter((match) => Number(match[1]) > 0).length,
    rustIgnored: count(rust, 2),
    vitest: count(plain.matchAll(/^\s*Tests\s+(\d+) passed\b/gm), 1),
  };
}

export function testFileTimes(output) {
  const files = [];
  let project;
  for (const line of output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const task = nxTestTask.exec(line);
    if (task) {
      project = task[1];
      continue;
    }
    const match = vitestFile.exec(line);
    if (match)
      files.push({
        ...(project && { project }),
        file: match[1],
        durationMs: Number(match[2]),
      });
  }
  return files;
}

export function slowestTestFiles(output) {
  return slowestOf(testFileTimes(output));
}

function slowestOf(files) {
  return [...files]
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, 10)
    .map(({ file, durationMs }) => ({ file, durationMs }));
}

export function nxTaskTimes(profile) {
  const targets = new Map();
  for (const event of profile) {
    const { ph, dur, args } = event;
    const target = args?.target?.target;
    if (
      ph !== 'X' ||
      typeof target !== 'string' ||
      typeof args?.status !== 'string' ||
      !Number.isFinite(dur) ||
      dur < 0
    )
      continue;
    const total = targets.get(target) ?? { target, durationMs: 0, cached: 0 };
    if (args.status.includes('cache')) total.cached++;
    else total.durationMs += Math.round(dur / 1000);
    targets.set(target, total);
  }
  return [...targets.values()];
}

// Only recognize setup/tool connectivity failures. Never inspect test output
// to reinterpret a launched check as a missing prerequisite.
const connectivity =
  /\b(?:EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ENETUNREACH|ETIMEDOUT|ECONNRESET|ERR_PNPM_META_FETCH_FAIL|ERR_PNPM_FETCH_50[234])\b|operation not permitted|could not resolve host|failed to connect|connection timed out|temporary failure in name resolution|dns error|network is unreachable/i;

function readableDirectory(path, key) {
  if (!isAbsolute(path)) throw new Blocked(key + ' must be an absolute path');
  try {
    const resolved = realpathSync(path);
    if (!lstatSync(resolved).isDirectory()) throw new Error('not a directory');
    accessSync(resolved, constants.R_OK | constants.X_OK);
    return resolved;
  } catch {
    throw new Blocked(
      key + ' in verify.conf must point to a readable directory',
    );
  }
}

// Copy only crates.io archives and sparse index files, not Cargo's mutable
// unpacked source, config, credentials, caches for other registries, or locks.
function seedCargoRegistry(source, destination, lockfile) {
  const locked = new Map();
  for (const entry of lockfile.split(/^\[\[package\]\]$/m)) {
    if (
      !/^source = "registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index"$/m.test(
        entry,
      )
    )
      continue;
    const name = /^name = "([\w-]+)"$/m.exec(entry)?.[1];
    const version = /^version = "([\w.+-]+)"$/m.exec(entry)?.[1];
    const checksum = /^checksum = "([a-f0-9]{64})"$/m.exec(entry)?.[1];
    if (name && version && checksum)
      locked.set(name + '-' + version + '.crate', checksum);
  }
  let archives = 0;
  function walk(from, to, archive) {
    try {
      const type = lstatSync(from);
      if (type.isDirectory()) {
        mkdirSync(to, { recursive: true, mode: 0o700 });
        for (const name of readdirSync(from))
          walk(join(from, name), join(to, name), archive);
      } else if (type.isFile()) {
        if (!archive) {
          if (!existsSync(to))
            copyFileSync(from, to, constants.COPYFILE_FICLONE);
          return;
        }
        const checksum = locked.get(basename(from));
        if (!checksum || existsSync(to)) return;
        const data = readFileSync(from);
        if (createHash('sha256').update(data).digest('hex') !== checksum)
          return;
        writeFileSync(to, data, { flag: 'wx', mode: 0o600 });
        archives++;
      }
    } catch (error) {
      // A concurrent provider may evict a cache entry. Treat it as a miss.
      if (error.code !== 'ENOENT') throw error;
    }
  }
  for (const kind of ['cache', 'index']) {
    const directory = join(source, kind);
    if (!existsSync(directory) || !lstatSync(directory).isDirectory()) continue;
    for (const name of readdirSync(directory)) {
      if (!/^index\.crates\.io-[a-f0-9]+$/.test(name)) continue;
      const from = join(directory, name);
      if (!existsSync(from) || !lstatSync(from).isDirectory()) continue;
      const to = join(destination, kind, name);
      if (kind === 'cache') walk(from, to, true);
      else
        for (const entry of ['.cache', 'config.json'])
          walk(join(from, entry), join(to, entry), false);
    }
  }
  return archives;
}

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
      /^NX_(?:BASE|HEAD|PROFILE)$/.test(key) ||
      /^ACCOMPLICE_VERIFY_(?:SHARD|NATIVE_SMOKE)$/.test(key) ||
      /^(?:RUSTUP_TOOLCHAIN|RUSTC|RUSTC_WRAPPER|RUSTC_WORKSPACE_WRAPPER|CARGO_TARGET_DIR|CARGO_NET_OFFLINE|VERIFY_PNPM_STORE|VERIFY_CARGO_CACHE|VERIFY_RUSTUP_PROVIDER|PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD|NPM_CONFIG_USERCONFIG|BASH_ENV|ENV)$/.test(
        key,
      )
    ) {
      delete env[key];
    }
  }
  env.npm_config_cache = join(state, 'npm-cache');
  const nodeBin = dirname(realpathSync(process.execPath));
  const evidence = { versions: {}, caches: {}, commands: [] };
  let serial = 0;
  let pnpm;

  function command(
    name,
    file,
    args,
    { cwd = root, extraEnv, capture = false, setup = false } = {},
  ) {
    console.log('  ' + name);
    const started = performance.now();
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
      const durationMs = Math.round(performance.now() - started);
      console.log('  Timing: ' + name + '=' + durationMs + ' ms');
      const testFiles = capture
        ? []
        : testFileTimes(readFileSync(output, 'utf8'));
      const samples = slowestOf(testFiles);
      if (samples.length) {
        console.log('  Slowest test files for ' + name + ':');
        for (const { file, durationMs } of samples)
          console.log('    ' + file + ' — ' + durationMs + ' ms');
      }
      evidence.commands.push({
        name,
        durationMs,
        ...(!capture && countedCommands.has(name)
          ? { testCounts: testCounts(readFileSync(output, 'utf8')) }
          : {}),
        ...(samples.length ? { slowestFiles: samples, testFiles } : {}),
      });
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
    Object.assign(evidence.versions, { node: nodePin, pnpm: pnpmPin });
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
      evidence.caches.pnpm = 'private store';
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
        evidence.caches.pnpm = 'GitHub-hosted store';
      }
      console.log(
        'pnpm dependencies: ' +
          evidence.caches.pnpm +
          '; pnpm reports reused and downloaded packages below',
      );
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
    } else {
      evidence.caches.pnpm = 'checkout-local prepared dependencies';
      console.log(
        'pnpm dependencies: reuse checkout-local prepared dependencies',
      );
    }
    env.PATH = join(root, 'node_modules/.bin') + delimiter + env.PATH;
  }

  function node(name, args, options) {
    return command(name, process.execPath, args, options);
  }
  function nx(name, args, options) {
    const task = ['run', 'run-many', 'affected'].includes(args[0]);
    if (!task) return node(name, [nxFile, ...args], options);
    const profile = join(phase, 'nx-profile-' + (serial + 1) + '.json');
    try {
      return node(name, [nxFile, ...args, '--output-style=static'], {
        ...options,
        extraEnv: { ...options?.extraEnv, NX_PROFILE: profile },
      });
    } finally {
      if (existsSync(profile)) {
        const record = evidence.commands.at(-1);
        try {
          record.nxTasks = nxTaskTimes(
            JSON.parse(readFileSync(profile, 'utf8')),
          );
          for (const { target, durationMs, cached } of record.nxTasks)
            console.log(
              '    Nx ' +
                target +
                ': ' +
                durationMs +
                ' ms of task time (' +
                cached +
                ' cache hits; tasks may overlap)',
            );
        } catch {
          console.log('    Nx task timing unavailable');
        }
      }
    }
  }
  // Run Nx task commands at the same time, each with its own output, profile
  // and timing record (#182). Outputs replay in order once all have finished.
  // Each failed result carries the CheckFailed or Blocked its command would
  // have thrown.
  async function nxConcurrent(runs) {
    const started = performance.now();
    // Open every output before starting any command, so a failed open
    // cannot leave an earlier command running unreported.
    const prepared = runs.map((run) => ({
      ...run,
      output: join(phase, 'output-' + ++serial),
      profile: join(phase, 'nx-profile-' + serial + '.json'),
    }));
    const fds = [];
    try {
      for (const { output } of prepared)
        fds.push(openSync(output, 'wx', 0o600));
    } catch (error) {
      for (const fd of fds) closeSync(fd);
      throw error;
    }
    const results = await Promise.all(
      prepared.map(async ({ name, args, extraEnv, output, profile }, i) => {
        const fd = fds[i];
        const begun = performance.now();
        let exit;
        try {
          exit = await new Promise((resolve) => {
            const child = spawn(
              process.execPath,
              [nxFile, ...args, '--output-style=static'],
              {
                cwd: root,
                env: { ...env, ...extraEnv, NX_PROFILE: profile },
                stdio: ['ignore', fd, fd],
              },
            );
            child.once('error', (error) => resolve({ error }));
            child.once('close', (status, signal) =>
              resolve({ status, signal }),
            );
          });
        } finally {
          closeSync(fd);
        }
        return {
          name,
          output,
          profile,
          durationMs: Math.round(performance.now() - begun),
          ...exit,
        };
      }),
    );
    for (const result of results) {
      console.log('  ' + result.name);
      replay(result.output);
      console.log('  Timing: ' + result.name + '=' + result.durationMs + ' ms');
      const testFiles = testFileTimes(readFileSync(result.output, 'utf8'));
      const samples = slowestOf(testFiles);
      if (samples.length) {
        console.log('  Slowest test files for ' + result.name + ':');
        for (const { file, durationMs } of samples)
          console.log('    ' + file + ' — ' + durationMs + ' ms');
      }
      let nxTasks;
      try {
        nxTasks = nxTaskTimes(JSON.parse(readFileSync(result.profile, 'utf8')));
      } catch {
        // A command that failed early writes no profile.
      }
      evidence.commands.push({
        name: result.name,
        durationMs: result.durationMs,
        ...(countedCommands.has(result.name)
          ? { testCounts: testCounts(readFileSync(result.output, 'utf8')) }
          : {}),
        ...(samples.length ? { slowestFiles: samples, testFiles } : {}),
        ...(nxTasks ? { nxTasks } : {}),
      });
      if (result.signal)
        console.error(result.name + ' terminated by ' + result.signal);
      // As in command(): a command that could not start is blocked, not failed.
      if (result.error)
        result.failure = new Blocked(result.name + ': ' + result.error.message);
      else if (result.status !== 0)
        result.failure = new CheckFailed(
          result.name,
          result.status || 1,
          result.output,
        );
    }
    console.log(
      '  Timing: concurrent wall time=' +
        Math.round(performance.now() - started) +
        ' ms',
    );
    return results;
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
    evidence.versions.playwright = version;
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
  const triple =
    process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  function rust() {
    const channel = /^channel\s*=\s*"(\d+\.\d+\.\d+)"\s*$/m.exec(
      readFileSync(join(rustCwd, 'rust-toolchain.toml'), 'utf8'),
    )?.[1];
    const lockfile = readFileSync(join(rustCwd, 'Cargo.lock'), 'utf8');
    if (!channel || !lockfile.length) {
      throw new Blocked('missing exact Rust channel or Cargo.lock');
    }
    const rustup = findTools('rustup', env.PATH)[0];
    const provider =
      process.env.VERIFY_RUSTUP_PROVIDER ||
      process.env.RUSTUP_HOME ||
      (ci && process.env.HOME ? join(process.env.HOME, '.rustup') : undefined);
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
      const components = [
        'cargo',
        'cargo-fmt',
        'cargo-clippy',
        'rustc',
        'rustfmt',
        'clippy-driver',
      ];
      if (!components.every((name) => executable(join(bin, name))))
        return false;
      // Reject rustup proxy directories: these resolve through a mutable
      // provider and may read/write its state when invoking Cargo subcommands.
      if (
        new Set(
          components.map((name) => {
            const info = lstatSync(realpathSync(join(bin, name)));
            return info.dev + ':' + info.ino;
          }),
        ).size !== components.length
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
      if (!ci)
        throw new Blocked(
          'pinned Rust ' +
            channel +
            ' with rustfmt and clippy is required; set RUSTUP_HOME and CARGO_HOME in ~/.config/accomplice/verify.conf (see commands.md), or put the direct pinned toolchain bin on PATH',
        );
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
          '--no-self-update',
        ],
        { cwd: rustCwd, setup: true },
      );
      bin = join(env.RUSTUP_HOME, 'toolchains', channel + '-' + triple, 'bin');
      if (!hasRust(bin))
        throw new Blocked('pinned Rust toolchain is not usable');
    }
    env.PATH = bin + delimiter + env.PATH;
    console.log('Tools: rust=' + channel);
    evidence.versions.rust = channel;
    if (!ci && process.env.VERIFY_CARGO_CACHE) {
      const registry = readableDirectory(
        process.env.VERIFY_CARGO_CACHE,
        'CARGO_HOME/registry',
      );
      const archives = seedCargoRegistry(
        registry,
        join(env.CARGO_HOME, 'registry'),
        lockfile,
      );
      evidence.caches.cargo =
        'read-only crates.io seed (' +
        archives +
        ' new verified archives); missing crates can download in check';
    } else evidence.caches.cargo = 'checkout-local registry';
    console.log('Cargo dependencies: ' + evidence.caches.cargo);
    return bin;
  }

  function cargoDependencies(bin) {
    if (ci || !process.env.VERIFY_CARGO_CACHE) return;
    const cargo = join(bin, 'cargo');
    const args = ['fetch', '--locked', '--target', triple];
    try {
      command('Resolve locked crates offline', cargo, [...args, '--offline'], {
        cwd: rustCwd,
      });
      console.log('Cargo dependencies: all locked crates available locally');
      evidence.caches.cargo += '; offline hit';
    } catch (error) {
      if (
        !(error instanceof CheckFailed) ||
        !/no matching package named|attempting to make an HTTP request, but --offline|can.t checkout.*offline/i.test(
          readFileSync(error.diagnostics, 'utf8'),
        )
      )
        throw error;
      command('Fetch missing locked crates from the network', cargo, args, {
        cwd: rustCwd,
        setup: true,
      });
      evidence.caches.cargo += '; network fallback';
    }
    env.CARGO_NET_OFFLINE = 'true';
  }

  return {
    state,
    phase,
    env,
    command,
    node,
    nx,
    nxConcurrent,
    tools,
    dependencies,
    chromium,
    rust,
    cargoDependencies,
    evidence,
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
