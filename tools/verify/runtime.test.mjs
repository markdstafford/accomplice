import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  symlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Blocked } from './comparison.mjs';
import { fixture, temporary, write } from './fixtures.mjs';
import { verifyMacQualification } from './mac-qualification.mjs';
import { runtime } from './runtime.mjs';

function executable(dir, name, lines) {
  write(dir, name, '#!/bin/bash\nset -eu\n' + lines.join('\n') + '\n');
  chmodSync(join(dir, name), 0o700);
}

function withEnv(changes, use) {
  const previous = Object.fromEntries(
    Object.keys(changes).map((key) => [key, process.env[key]]),
  );
  const apply = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  apply(changes);
  try {
    return use();
  } finally {
    apply(previous);
  }
}

const rustRoot = 'apps/mac/src-tauri';
const channel = '1.100.1';
const rustBinaries = [
  'cargo',
  'cargo-fmt',
  'cargo-clippy',
  'rustc',
  'rustfmt',
  'clippy-driver',
];
const triple =
  process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';

function rustFixture(t, lock = 'version = 4\n') {
  const f = fixture(t);
  f.write(
    rustRoot + '/rust-toolchain.toml',
    '[toolchain]\nchannel = "' + channel + '"\n',
  );
  f.write(rustRoot + '/Cargo.lock', lock);
  return f;
}

test('host Rust fails as an unavailable prerequisite without trying rustup proxies', (t) => {
  const f = rustFixture(t);
  const bin = temporary(t);
  executable(bin, 'rustup', [
    'echo invoked > ' + JSON.stringify(join(bin, 'called')),
    'exit 99',
  ]);
  for (const tool of rustBinaries) symlinkSync('rustup', join(bin, tool));
  withEnv(
    {
      PATH: bin + ':/usr/bin:/bin',
      VERIFY_RUSTUP_PROVIDER: undefined,
      RUSTUP_HOME: undefined,
      VERIFY_CARGO_CACHE: undefined,
    },
    () => {
      const rt = runtime(f.cwd);
      try {
        assert.throws(
          () => rt.rust(),
          (error) =>
            error instanceof Blocked &&
            /pinned Rust 1\.100\.1.*set RUSTUP_HOME and CARGO_HOME.*verify\.conf/.test(
              error.message,
            ),
        );
        assert.ok(!existsSync(join(bin, 'called')));
      } finally {
        rt.close();
      }
    },
  );
});

test('host Rust uses the exact direct provider and only seeds verified Cargo archives into private state', (t) => {
  const checksum = createHash('sha256').update('good bytes').digest('hex');
  const lock = ['good', 'bad']
    .map((name) =>
      [
        '[[package]]',
        'name = "' + name + '"',
        'version = "1.0.0"',
        'source = "registry+https://github.com/rust-lang/crates.io-index"',
        'checksum = "' + checksum + '"',
        '',
      ].join('\n'),
    )
    .join('\n');
  const f = rustFixture(t, lock);
  const provider = temporary(t);
  const cargo = temporary(t);
  const registry = join(cargo, 'registry');
  const bin = join(provider, 'toolchains', channel + '-' + triple, 'bin');
  const record = join(temporary(t), 'cargo-requests');
  executable(bin, 'rustc', ['echo "rustc ' + channel + ' (fixture)"']);
  executable(bin, 'cargo-fmt', ['exit 0']);
  executable(bin, 'cargo-clippy', ['exit 0']);
  executable(bin, 'rustfmt', ['exit 0']);
  executable(bin, 'clippy-driver', ['exit 0']);
  executable(bin, 'cargo', [
    'if [[ "$1" == --version ]]; then echo "cargo ' +
      channel +
      ' (fixture)"; exit; fi',
    '[[ "$1" == fetch && "$2" == --locked ]]',
    'echo "$*" >> ' + JSON.stringify(record),
    'if [[ "$*" == *--offline* ]]; then echo "attempting to make an HTTP request, but --offline was specified" >&2; exit 1; fi',
  ]);
  const archive = 'cache/index.crates.io-123/good-1.0.0.crate';
  write(registry, archive, 'good bytes');
  write(registry, 'cache/index.crates.io-123/bad-1.0.0.crate', 'corrupt bytes');
  write(
    registry,
    'src/index.crates.io-123/good-1.0.0/src/lib.rs',
    'mutated source',
  );
  write(
    registry,
    'index/index.crates.io-123/.cache/go/od/good',
    'sparse index',
  );
  write(registry, 'cache/vendor.example-123/good-1.0.0.crate', 'third party');
  write(cargo, 'credentials.toml', 'not to be copied');
  withEnv(
    { VERIFY_RUSTUP_PROVIDER: provider, VERIFY_CARGO_CACHE: registry },
    () => {
      const rt = runtime(f.cwd);
      try {
        assert.equal(rt.rust(), bin);
        assert.equal(rt.env.PATH.split(':')[0], bin);
        const privateCargo = rt.env.CARGO_HOME;
        const staged = join(privateCargo, 'registry');
        assert.equal(readFileSync(join(staged, archive), 'utf8'), 'good bytes');
        assert.ok(
          existsSync(
            join(staged, 'index/index.crates.io-123/.cache/go/od/good'),
          ),
        );
        for (const file of [
          'credentials.toml',
          'registry/src',
          'registry/cache/index.crates.io-123/bad-1.0.0.crate',
          'registry/cache/vendor.example-123',
        ]) {
          assert.ok(!existsSync(join(privateCargo, file)), file);
        }
        assert.ok(
          !existsSync(record),
          'setup must not request crates from the network',
        );
        rt.cargoDependencies(bin);
        assert.deepEqual(readFileSync(record, 'utf8').trim().split('\n'), [
          'fetch --locked --target ' + triple + ' --offline',
          'fetch --locked --target ' + triple,
        ]);
        assert.match(rt.evidence.caches.cargo, /network fallback/);
        assert.equal(rt.env.CARGO_NET_OFFLINE, 'true');
        write(staged, archive, 'changed private copy');
        assert.equal(
          readFileSync(join(registry, archive), 'utf8'),
          'good bytes',
        );
      } finally {
        rt.close();
      }
    },
  );
});

test('CI can still provision pinned Rust without asking Rustup to self-update', (t) => {
  const f = rustFixture(t);
  const host = temporary(t);
  const payload = temporary(t);
  for (const tool of rustBinaries)
    executable(payload, tool, [
      'echo "' + tool + ' ' + channel + ' (fixture)"',
    ]);
  executable(host, 'rustup', [
    '[[ "$1 $2 $3" == "toolchain install ' +
      channel +
      '" && "$*" == *--no-self-update* ]]',
    '[[ "$RUSTUP_HOME" == */.verify/rustup && "$CARGO_HOME" == */.verify/cargo ]]',
    'mkdir -p "$RUSTUP_HOME/toolchains/' + channel + '-' + triple + '"',
    'cp -R ' +
      JSON.stringify(payload) +
      ' "$RUSTUP_HOME/toolchains/' +
      channel +
      '-' +
      triple +
      '/bin"',
  ]);
  withEnv(
    {
      PATH: host + ':/usr/bin:/bin',
      HOME: host,
      VERIFY_RUSTUP_PROVIDER: undefined,
      RUSTUP_HOME: undefined,
    },
    () => {
      const rt = runtime(f.cwd, { ci: true });
      try {
        assert.equal(
          rt.rust(),
          join(rt.env.RUSTUP_HOME, 'toolchains', channel + '-' + triple, 'bin'),
        );
      } finally {
        rt.close();
      }
    },
  );
});

test('concurrent checkouts install into separate private stores, not an inherited provider store', async (t) => {
  const provider = resolve(temporary(t));
  write(provider, 'sentinel', 'leave the provider untouched');
  const barrier = resolve(temporary(t));
  const bin = temporary(t);
  const signal = (name) => JSON.stringify(join(barrier, name));
  executable(bin, 'pnpm', [
    'if [[ "$1" == --version ]]; then echo 12.23.0; exit; fi',
    '[[ "$*" == *"install --frozen-lockfile --store-dir $PWD/.verify/store" ]]',
    '[[ -z "${VERIFY_PNPM_STORE:-}" && -z "${pnpm_config_store_dir:-}" ]]',
    '[[ "$HOME" == "$PWD/.verify/phase-"*"/home" ]]',
    'touch ' + signal('') + '/"$ENTRY"',
    'for ((i=0; i<200; i++)); do',
    '  if [[ -e ' +
      signal('first') +
      ' && -e ' +
      signal('second') +
      ' ]]; then break; fi',
    '  sleep .025',
    'done',
    '[[ -e ' + signal('first') + ' && -e ' + signal('second') + ' ]]',
    'mkdir -p node_modules/nx/dist/bin',
    'printf %s "$ENTRY" > node_modules/nx/dist/bin/nx.js',
    'printf %s "$ENTRY" > .verify/store/install-proof',
  ]);
  function start(entry) {
    const f = fixture(t);
    f.write('.node-version', process.versions.node);
    f.write('package.json', '{"packageManager":"pnpm@12.23.0"}');
    for (const file of [
      '.npmrc',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'apps/.keep',
      'packages/.keep',
    ])
      f.write(file, '');
    const module = JSON.stringify(
      new URL('./runtime.mjs', import.meta.url).href,
    );
    return new Promise((done, reject) => {
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          'import { runtime } from ' +
            module +
            '; const rt = runtime(process.cwd()); try { rt.dependencies(); } finally { rt.close(); }',
        ],
        {
          cwd: f.cwd,
          env: {
            ...process.env,
            VERIFY_PNPM_STORE: provider,
            pnpm_config_store_dir: provider,
            PATH: bin + ':/usr/bin:/bin',
            ENTRY: entry,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 10_000,
        },
      );
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      child.on('error', reject);
      child.on('close', (status) => {
        if (status !== 0) return reject(new Error(output));
        try {
          assert.match(output, /pnpm dependencies: private store/);
          assert.equal(
            readFileSync(join(f.cwd, 'node_modules/nx/dist/bin/nx.js'), 'utf8'),
            entry,
          );
          assert.equal(
            readFileSync(join(f.cwd, '.verify/store/install-proof'), 'utf8'),
            entry,
          );
          done();
        } catch (error) {
          reject(error);
        }
      });
    });
  }
  await Promise.all([start('first'), start('second')]);
  assert.deepEqual(readdirSync(provider), ['sentinel']);
  assert.equal(
    readFileSync(join(provider, 'sentinel'), 'utf8'),
    'leave the provider untouched',
  );
});

// The full run on main starts its Nx commands one at a time; pull requests run
// them together. Both have to leave the counts that a release requires.
for (const concurrent of [false, true])
  test(
    'the full Mac run qualifies from recorded counts, ' +
      (concurrent ? 'concurrent' : 'one at a time'),
    async (t) => {
      const f = fixture(t);
      f.write(
        'node_modules/nx/dist/bin/nx.js',
        `console.log(process.argv[3] === 'rust'
          ? 'test result: ok. 48 passed; 0 failed; 0 ignored; 0 measured\\n'.repeat(3)
          : '\\x1b[2m      Tests \\x1b[22m \\x1b[32m267 passed\\x1b[39m | 1 skipped (268)');`,
      );
      f.write('script.mjs', "console.log('# pass 43\\n# skipped 0');");
      const rt = runtime(f.cwd);
      try {
        rt.node('Installed-app script, on a made-up Mac', ['script.mjs']);
        const runs = [
          ['Full native service integration', ['run', 'service']],
          ['Build web assets and run locked Rust checks', ['run', 'rust']],
        ];
        if (concurrent)
          await rt.nxConcurrent(runs.map(([name, args]) => ({ name, args })));
        else for (const run of runs) rt.nx(...run);
        verifyMacQualification('sha', (group) => ({
          comparisons: [{ head: 'sha' }],
          groups: { [group]: { status: 'passed' } },
          commands:
            group === 'native-mac'
              ? rt.evidence.commands
              : [
                  {
                    name: 'Signed arm64 disk image and packaged service smoke',
                  },
                ],
        }));
      } finally {
        rt.close();
      }
    },
  );
