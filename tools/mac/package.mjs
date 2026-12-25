import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  audit,
  capture,
  inventory,
  minimumMacOS,
  run,
} from './native-payload.mjs';
import { installedPlist, nodeInApp } from './installed-launch.mjs';
import {
  helperGeneration,
  helperIdentifier,
  helperInApp,
} from './keychain-helper.mjs';
import {
  copyReusedHelper,
  packagingOptions,
  planHelper,
  verifyReusedHelper,
} from './helper-continuity.mjs';
export { nodeInApp };

const root = fileURLToPath(new URL('../..', import.meta.url));
const mac = join(root, 'apps/mac');
const output = join(root, 'tools/mac/dist/package');
const appName = 'Accomplice.app';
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

export function imageTempDirectory(env = process.env) {
  return env.ACCOMPLICE_IMAGE_TEMP ?? env.RUNNER_TEMP ?? tmpdir();
}

export function mountedImage(image, use) {
  const mount = mkdtempSync(join(imageTempDirectory(), 'accomplice-image-'));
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
  if (
    ![main, node, join(app, helperInApp)].every((file) => code.includes(file))
  )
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
  // Native signing diagnostics can contain identity and path information.
  try {
    run('/usr/bin/codesign', [...args, file], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch {
    throw new Error('Could not sign a Mac payload.');
  }
}

function packageMac() {
  const signing = signingIdentity();
  const options = packagingOptions(process.argv.slice(2), signing.name !== '-');
  const generation = helperGeneration();
  mkdirSync(output, { recursive: true });
  const temp = realpathSync(mkdtempSync(join(output, '.accomplice-package-')));
  const source = join(temp, 'image-source');
  const app = join(source, appName);
  const image = join(temp, imageFilename(signing));
  try {
    mkdirSync(source);
    const continuity = planHelper(options, signing, generation, temp);
    console.log(
      'Installed Keychain helper continuity: ' + continuity.kind + '.',
    );
    if (continuity.kind === 'reset')
      console.log(
        'This build cannot keep the earlier helper. You will have to enter your Slack and AI credentials again.',
      );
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
    cpSync(
      join(mac, 'src-tauri/LaunchAgents', basename(installedPlist)),
      join(app, installedPlist),
    );
    run('/usr/bin/plutil', ['-lint', join(app, installedPlist)], {
      stdio: 'ignore',
    });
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
    const helper = join(app, helperInApp);
    const reused = copyReusedHelper(continuity, helper);
    const { code, nested } = inventory(app);
    if (!code.includes(helper))
      throw new Error('Packaged helper missing from Mach-O inventory.');
    audit(
      app,
      (file) => (file.includes('/Resources/service/') ? node : main),
      code,
    );
    function identifier(file) {
      if (file === node) return 'com.accomplice.service.node';
      if (file === helper) return helperIdentifier(generation);
      const name = relative(app, file).replace(
        /^Contents\/Resources\/service\/deps\/\d+\//,
        '',
      );
      return (
        'com.accomplice.payload.' + name.replaceAll(/[^A-Za-z0-9_.-]/g, '.')
      );
    }
    for (const file of code) {
      if (file !== main && !(reused && file === helper))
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
    symlinkSync('/Applications', join(source, 'Applications'));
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
      source,
      image,
    ]);
    mountedImage(image, (mounted) => {
      verifyApp(mounted);
      verifyReusedHelper(continuity, mounted);
    });
    renameSync(image, join(output, imageFilename(signing)));
    console.log(
      signing.name === '-'
        ? 'Accomplice: ad hoc, unsigned for distribution.'
        : 'Accomplice: signed, not notarized.',
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    packageMac();
  } catch (error) {
    // Helpers return controlled diagnostics; native tool failures can include
    // real app paths and certificate identities.
    console.error(
      error.code || error.status !== undefined
        ? 'Installed Mac packaging failed in a filesystem or native tool check.'
        : error.message,
    );
    process.exitCode = 1;
  }
}
