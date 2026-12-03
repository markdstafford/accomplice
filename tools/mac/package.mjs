import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  audit,
  capture,
  inventory,
  minimumMacOS,
  run,
} from './native-payload.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const mac = join(root, 'apps/mac');
const output = join(root, 'tools/mac/dist/package');
const label = 'com.accomplice.service.installed.plist';
const appName = 'Accomplice.app';
export const nodeInApp = 'Contents/Resources/service/bin/node';
const bundleId = 'com.accomplice.mac';

export function signingIdentity(env = process.env, find = capture) {
  const configured = env.ACCOMPLICE_SIGN_IDENTITY;
  const keychain = env.ACCOMPLICE_SIGN_KEYCHAIN;
  if (configured === undefined) return { name: '-', keychain };
  if (configured.trim() === '' || configured === '-')
    throw new Error('Invalid configured signing identity');
  const identities = find('/usr/bin/security', [
    'find-identity',
    '-p',
    'codesigning',
    ...(keychain ? [keychain] : []),
  ]);
  const matches = identities
    .split('Valid identities only')[0]
    .split('\n')
    .map((line) => /^\s*\d+\)\s+([a-f0-9]{40})\s+"([^"]+)"/i.exec(line))
    .filter(
      (row) =>
        row &&
        (row[1].toUpperCase() === configured.toUpperCase() ||
          row[2] === configured),
    );
  if (matches.length !== 1)
    throw new Error('Configured signing identity is unavailable or ambiguous');
  return { name: matches[0][1], keychain };
}

export function imageFilename(signing) {
  return signing.name === '-'
    ? 'Accomplice-unsigned-for-distribution.dmg'
    : 'Accomplice.dmg';
}

export function mountedImage(image, use) {
  const temporary =
    process.env.ACCOMPLICE_IMAGE_TEMP ?? process.env.RUNNER_TEMP ?? tmpdir();
  const mount = mkdtempSync(join(temporary, 'accomplice-image-'));
  let attached = false;
  try {
    run(
      '/usr/bin/hdiutil',
      ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image],
      { stdio: 'ignore' },
    );
    attached = true;
    return use(join(mount, appName), mount);
  } finally {
    if (attached)
      run('/usr/bin/hdiutil', ['detach', mount], { stdio: 'ignore' });
    rmSync(mount, { recursive: true, force: true });
  }
}

export function verifyApp(app) {
  app = realpathSync(app);
  const main = join(app, 'Contents/MacOS/accomplice-mac');
  const node = join(app, nodeInApp);
  const { code } = inventory(app);
  if (![main, node].every((file) => code.includes(file)))
    throw new Error('Packaged entry points missing from Mach-O inventory');
  audit(
    app,
    (file) => (file.includes('/Resources/service/') ? node : main),
    code,
  );
  verifySignatures(app, code);
  console.log(
    'Verified image app and ' + code.length + ' individual Mach-O files.',
  );
}

function verifySignatures(app, code) {
  for (const file of code)
    run('/usr/bin/codesign', ['--verify', '--strict', file], {
      stdio: 'ignore',
    });
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {
    stdio: 'ignore',
  });
}

export function signCode(signing, file, id, entitlements) {
  const args = [
    '--force',
    '--sign',
    signing.name,
    '--identifier',
    id,
    '--options',
    'runtime',
    '--timestamp=none',
  ];
  if (signing.keychain && signing.name !== '-')
    args.push('--keychain', signing.keychain);
  if (signing.name !== '-')
    args.push(
      // A leading "=" marks inline requirement text; without it codesign
      // reads the argument as a file path.
      '--requirements',
      '=designated => identifier "' +
        id +
        '" and certificate leaf = H"' +
        signing.name +
        '"',
    );
  if (entitlements) args.push('--entitlements', entitlements);
  // codesign reports progress on stderr. Keep the log quiet, but show what
  // it said when it fails.
  try {
    run('/usr/bin/codesign', [...args, file], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (error) {
    process.stderr.write(String(error.stderr ?? ''));
    throw error;
  }
}

function packageMac() {
  const signing = signingIdentity();
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'accomplice-package-')));
  const app = join(temp, appName);
  const image = join(output, imageFilename(signing));
  try {
    run(process.execPath, ['../../tools/build-mac-bundle.mjs', '--installed'], {
      cwd: mac,
      // The helper must use this build's known staging path.
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(mac, 'src-tauri/target'),
        MACOSX_DEPLOYMENT_TARGET: minimumMacOS,
      },
    });
    cpSync(
      join(
        mac,
        'src-tauri/target/aarch64-apple-darwin/release/bundle/macos',
        appName,
      ),
      app,
      { recursive: true },
    );
    const agents = join(app, 'Contents/Library/LaunchAgents');
    mkdirSync(agents, { recursive: true });
    cpSync(join(mac, 'src-tauri/LaunchAgents', label), join(agents, label));
    run('/usr/bin/plutil', ['-lint', join(agents, label)], { stdio: 'ignore' });
    cpSync(
      join(root, 'tools/service/dist/service'),
      join(app, 'Contents/Resources/service'),
      {
        recursive: true,
        verbatimSymlinks: true,
      },
    );
    const main = join(app, 'Contents/MacOS/accomplice-mac');
    const node = join(app, nodeInApp);
    const { code, nested } = inventory(app);
    audit(
      app,
      (file) => (file.includes('/Resources/service/') ? node : main),
      code,
    );
    function identifier(file) {
      if (file === node) return 'com.accomplice.service.node';
      if (file.endsWith('/dist/keychain-helper'))
        return 'com.accomplice.service.keychain-helper';
      const name = relative(app, file).replace(
        /^Contents\/Resources\/service\/deps\/\d+\//,
        '',
      );
      return (
        'com.accomplice.payload.' + name.replaceAll(/[^A-Za-z0-9_.-]/g, '.')
      );
    }
    for (const file of code) {
      if (file !== main)
        signCode(
          signing,
          file,
          identifier(file),
          file === node
            ? join(root, 'tools/mac/node.entitlements.plist')
            : undefined,
        );
    }
    for (const container of nested)
      signCode(signing, container, identifier(container));
    signCode(signing, app, bundleId);
    verifySignatures(app, code);
    console.log(
      'Verified staged app and ' + code.length + ' Mach-O signatures.',
    );
    symlinkSync('/Applications', join(temp, 'Applications'));
    run('/usr/bin/hdiutil', [
      'create',
      '-quiet',
      '-volname',
      'Accomplice',
      '-fs',
      'HFS+',
      '-format',
      'UDZO',
      '-srcfolder',
      temp,
      image,
    ]);
    mountedImage(image, verifyApp);
    console.log(
      signing.name === '-'
        ? 'Accomplice: ad hoc, unsigned for distribution.'
        : 'Accomplice: signed, not notarized.',
    );
  } catch (error) {
    rmSync(image, { force: true });
    throw error;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) packageMac();
