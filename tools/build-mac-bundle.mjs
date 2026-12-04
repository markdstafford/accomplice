import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const installedBuild = process.argv[2] === '--installed';
const tauriCli = '2.13.0';

if (process.argv[2] === '--cli-version') {
  console.log(tauriCli);
  process.exit(0);
}

if (process.platform !== 'darwin') {
  throw new Error('The Accomplice bundle can only be built on macOS.');
}

// The CLI runs from the web project, outside rust-toolchain.toml's scope.
const cargo = process.env.ACCOMPLICE_PINNED_CARGO || 'cargo';
const cargoArgs = [];
if (process.env.ACCOMPLICE_PINNED_CARGO) {
  // Verification uses direct toolchain binaries and a private Cargo home.
  const expected = /^channel\s*=\s*"(\d+\.\d+\.\d+)"\s*$/m.exec(
    readFileSync('src-tauri/rust-toolchain.toml', 'utf8'),
  )?.[1];
  const version = execFileSync(cargo, ['--version'], { encoding: 'utf8' });
  if (!expected || !version.startsWith('cargo ' + expected + ' ')) {
    throw new Error('Pinned Cargo does not match rust-toolchain.toml');
  }
} else {
  const [toolchain] = execFileSync('rustup', ['show', 'active-toolchain'], {
    cwd: 'src-tauri',
    encoding: 'utf8',
  })
    .trim()
    .split(/\s+/);
  cargoArgs.push('+' + toolchain);
}
cargoArgs.push('tauri');

const installed = execFileSync(cargo, [...cargoArgs, '--version'], {
  encoding: 'utf8',
}).trim();

if (installed !== `tauri-cli ${tauriCli}`) {
  throw new Error(
    `Install the pinned CLI: cargo install tauri-cli --locked --version ${tauriCli}`,
  );
}

const build = spawnSync(
  cargo,
  [
    ...cargoArgs,
    'build',
    ...(installedBuild
      ? [
          '--target',
          'aarch64-apple-darwin',
          '--features',
          'installed',
          '--config',
          'src-tauri/tauri.installed.conf.json',
        ]
      : []),
    '--bundles',
    'app',
    '--no-sign',
    // Keep the linker's ad-hoc signature intact on Apple Silicon.
    '--no-binary-patching',
    '--',
    '--locked',
  ],
  { stdio: 'inherit' },
);
if (build.error) throw build.error;
process.exitCode = build.status ?? 1;
