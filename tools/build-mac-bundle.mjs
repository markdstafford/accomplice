import { execFileSync, spawnSync } from 'node:child_process';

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
const [toolchain] = execFileSync('rustup', ['show', 'active-toolchain'], {
  cwd: 'src-tauri',
  encoding: 'utf8',
})
  .trim()
  .split(/\s+/);
const cargoArgs = [`+${toolchain}`, 'tauri'];

const installed = execFileSync('cargo', [...cargoArgs, '--version'], {
  encoding: 'utf8',
}).trim();

if (installed !== `tauri-cli ${tauriCli}`) {
  throw new Error(
    `Install the pinned CLI: cargo install tauri-cli --locked --version ${tauriCli}`,
  );
}

const build = spawnSync(
  'cargo',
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
