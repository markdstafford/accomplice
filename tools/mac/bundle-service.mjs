import console from 'node:console';
import process from 'node:process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { helperGeneration } from './keychain-helper.mjs';
import { releaseVersion } from './release-version.mjs';
import { audit, capture, minimumMacOS, run } from './native-payload.mjs';
import {
  stageWorkspacePayload,
  isOwnRuntimeFile,
} from './workspace-payload.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = join(root, 'tools/service/dist/service');
const work = join(root, 'tools/service/build');
const runtime = realpathSync(process.execPath);
const sdk = () =>
  capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path']);
const compiler = (name) =>
  capture('/usr/bin/xcrun', ['--sdk', 'macosx', '--find', name]);
const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8'));
const hash = (path) =>
  createHash('sha256').update(readFileSync(path)).digest('hex');
const runtimeRoot = dirname(dirname(runtime));

function inputs() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw new Error('Service bundle requires a native arm64 macOS build host');
  const pinned = readFileSync(join(root, '.node-version'), 'utf8').trim();
  if (pinned !== process.versions.node)
    throw new Error('Bundle build must run under the exact .node-version');
  const digest = hash(runtime);
  if (
    digest !== readJSON(join(root, 'tools/mac/node-darwin-arm64.json'))[pinned]
  )
    throw new Error(
      'Install the verified, pinned darwin-arm64 Node.js distribution',
    );
  return {
    platform: process.platform,
    releaseVersion: releaseVersion(),
    arch: process.arch,
    pinned,
    node: process.versions.node,
    abi: process.versions.modules,
    digest,
    clang: capture(compiler('clang'), ['--version']),
    clangxx: capture(compiler('clang++'), ['--version']),
    sdk: sdk(),
    sdkBuild: capture('/usr/bin/xcrun', [
      '--sdk',
      'macosx',
      '--show-sdk-build-version',
    ]),
    developerDirectory: capture('/usr/bin/xcode-select', ['-p']),
    nodeGyp: hash(
      join(
        runtimeRoot,
        'lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js',
      ),
    ),
    nodeConfig: hash(join(runtimeRoot, 'include/node/config.gypi')),
    minimumMacOS,
    flags: 'arch=arm64; helper=-fobjc-arc; node-gyp=--release',
    helperGeneration: helperGeneration(),
    installedNativeLock: hash(join(root, 'pnpm-lock.yaml')),
  };
}

function dependency(from, name) {
  for (let path = from; path.startsWith(root); path = dirname(path)) {
    try {
      return realpathSync(join(path, 'node_modules', name, 'package.json'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

const devFiles =
  /^(?:\.github|tests?|__tests__|__fixtures__|fixtures|examples|test-support|coverage|\.bin)(?:[.-]|$)/i;
// Third-party packages also carry tests, examples and coverage reports.
function isRuntimeFile(path) {
  return isOwnRuntimeFile(path) && !devFiles.test(path.split('/').at(-1));
}
function clone(from, to, filter = isRuntimeFile) {
  cpSync(from, to, { recursive: true, dereference: true, filter });
}

function stage() {
  const cacheKey = inputs();
  rmSync(output, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(output, 'bin'), { recursive: true });
  mkdirSync(work, { recursive: true });
  cpSync(runtime, join(output, 'bin/node'));
  cpSync(join(runtimeRoot, 'LICENSE'), join(output, 'bin/Node-LICENSE'));
  const env = {
    // Keep shell build flags, overrides and headers out of the native build.
    HOME: work,
    PATH: dirname(runtime) + ':/usr/bin:/bin',
    TMPDIR: work,
    SDKROOT: sdk(),
    MACOSX_DEPLOYMENT_TARGET: minimumMacOS,
    CC: compiler('clang'),
    CXX: compiler('clang++'),
  };
  const staged = new Map();
  function visit(manifest, isApp = false) {
    const cached = staged.get(manifest);
    if (cached) return cached;
    const from = dirname(manifest);
    const pkg = readJSON(manifest);
    const workspace = isApp || from.startsWith(join(root, 'packages') + '/');
    const to = isApp
      ? join(output, 'app')
      : join(output, 'deps', String(staged.size), pkg.name);
    staged.set(manifest, to);
    mkdirSync(to, { recursive: true });
    if (isApp)
      writeFileSync(
        join(to, 'package.json'),
        JSON.stringify({ ...pkg, version: cacheKey.releaseVersion }) + '\n',
      );
    else cpSync(manifest, join(to, 'package.json'));
    if (workspace) {
      stageWorkspacePayload(from, to, pkg);
      if (pkg.name === '@accomplice/store') {
        const storeHelper = join(to, 'dist/keychain-helper');
        const bundledHelper = join(output, 'bin/keychain-helper');
        rmSync(storeHelper, { force: true });
        run(
          env.CC,
          [
            '-arch',
            'arm64',
            '-isysroot',
            env.SDKROOT,
            '-mmacosx-version-min=' + minimumMacOS,
            '-fobjc-arc',
            '-DACCOMPLICE_HELPER_GENERATION=' + cacheKey.helperGeneration,
            '-framework',
            'Foundation',
            '-framework',
            'Security',
            join(from, 'src/installed-keychain-helper.m'),
            '-o',
            bundledHelper,
          ],
          { env },
        );
        symlinkSync(relative(dirname(storeHelper), bundledHelper), storeHelper);
      }
    } else if (pkg.name === 'better-sqlite3') {
      const compile = join(work, 'better-sqlite3');
      clone(
        from,
        compile,
        (file) => isRuntimeFile(file) && !file.startsWith(join(from, 'build')),
      );
      run(
        runtime,
        [
          join(
            runtimeRoot,
            'lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js',
          ),
          'rebuild',
          '--release',
          '--arch=arm64',
          '--nodedir=' + runtimeRoot,
        ],
        { cwd: compile, env },
      );
      clone(join(from, 'lib'), join(to, 'lib'));
      mkdirSync(join(to, 'build/Release'), { recursive: true });
      cpSync(
        join(compile, 'build/Release/better_sqlite3.node'),
        join(to, 'build/Release/better_sqlite3.node'),
      );
    } else {
      clone(
        from,
        to,
        (file) =>
          isRuntimeFile(file) &&
          (pkg.name !== 'node-llama-cpp' ||
            relative(from, file) === 'llama' ||
            relative(from, file) === 'llama/binariesGithubRelease.json' ||
            !/^(?:llama|templates)(?:\/|$)/.test(relative(from, file))),
      );
    }
    const optional = { ...pkg.optionalDependencies };
    // Peer resolution follows the same physical installation as Node/pnpm.
    const dependencies = {
      ...pkg.peerDependencies,
      ...pkg.dependencies,
      ...optional,
    };
    for (const name of Object.keys(dependencies).sort()) {
      // Match the exact SDK package extension in pnpm-workspace.yaml. The
      // installed Claude adapter opens no MCP sessions and ships no MCP peer.
      if (
        pkg.name === '@anthropic-ai/claude-agent-sdk' &&
        pkg.version === '0.3.346' &&
        name === '@modelcontextprotocol/sdk'
      )
        continue;
      if (pkg.name === 'better-sqlite3' && name === 'prebuild-install')
        continue;
      if (
        pkg.name === 'node-llama-cpp' &&
        name.startsWith('@node-llama-cpp/') &&
        name !== '@node-llama-cpp/mac-arm64-metal'
      )
        continue;
      const resolved = dependency(from, name);
      if (!resolved) {
        if (
          (name in optional &&
            ![
              '@node-llama-cpp/mac-arm64-metal',
              'sqlite-vec-darwin-arm64',
            ].includes(name)) ||
          pkg.peerDependenciesMeta?.[name]?.optional
        )
          continue;
        throw new Error('Missing locked production dependency: ' + name);
      }
      // sqlite-vec 0.1.6 builds its loadable path with "../<platform-package>",
      // not Node's resolver. Keep that package alongside the adapter.
      const link =
        pkg.name === 'sqlite-vec' && name === 'sqlite-vec-darwin-arm64'
          ? join(dirname(to), name)
          : join(to, 'node_modules', name);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(relative(dirname(link), visit(resolved)), link);
    }
    return to;
  }
  try {
    visit(join(root, 'apps/service/package.json'), true);
    // The coordinator must replay using the same signed implementation
    // after exchange, even if the owner changes the checkout in between.
    for (const file of [
      'tools/reingestion/installed.sh',
      'tools/reingestion/numbered.sh',
      'tools/reingestion/numbered-files.mjs',
      'tools/reingestion/release-files.mjs',
      'tools/mac/release-version.mjs',
    ]) {
      const destination = join(output, 'maintenance', file);
      mkdirSync(dirname(destination), { recursive: true });
      cpSync(join(root, file), destination);
    }
    const node = join(output, 'bin/node');
    // Verify the actual staged SDK resolution without opening any session.
    // This detects missing peer files or an unsuitable package export.
    run(
      node,
      [
        '--input-type=module',
        '-e',
        `import { query } from '@anthropic-ai/claude-agent-sdk'; if (typeof query !== 'function') process.exit(1);`,
      ],
      { cwd: join(output, 'app'), env },
    );
    audit(output, () => node);
    // Record what was verified, without putting host paths into the bundle.
    console.log(
      'Verified bundled runtime: Node ' +
        cacheKey.node +
        ', ABI ' +
        cacheKey.abi,
    );
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--inputs') console.log(JSON.stringify(inputs()));
else stage();
