import { spawnSync } from 'node:child_process';
import {
  cpSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  helperGeneration,
  helperIdentifier,
  helperInApp,
} from './keychain-helper.mjs';
import {
  copyReusedHelper,
  planHelper,
  verifyReusedHelper,
} from './helper-continuity.mjs';
import { mountedImage, signCode, signingIdentity } from './package.mjs';

const [scratch] = process.argv.slice(2);
const keychain = process.env.ACCOMPLICE_SIGN_KEYCHAIN;
if (
  process.env.GITHUB_ACTIONS !== 'true' ||
  !process.env.GITHUB_WORKFLOW_REF?.startsWith(
    process.env.GITHUB_REPOSITORY + '/.github/workflows/ci.yml@',
  ) ||
  !scratch ||
  !basename(scratch).startsWith('accomplice-ci.') ||
  !process.env.RUNNER_TEMP ||
  dirname(scratch) !== process.env.RUNNER_TEMP ||
  !lstatSync(scratch).isDirectory() ||
  lstatSync(scratch).isSymbolicLink() ||
  keychain !== join(scratch, 'package.keychain-db') ||
  realpathSync(keychain) !==
    join(realpathSync(scratch), 'package.keychain-db') ||
  !lstatSync(keychain).isFile() ||
  lstatSync(keychain).isSymbolicLink() ||
  process.env.ACCOMPLICE_IMAGE_TEMP !== join(scratch, 'mounts')
)
  throw new Error('Signed Keychain probes require the disposable signing job.');

const began = performance.now();
const signing = signingIdentity();
if (signing.name === '-')
  throw new Error('Signed Keychain probes require a signing identity.');
const root = new URL('../../', import.meta.url);
const pathOf = (file) => fileURLToPath(new URL(file, root));
const probes = join(scratch, 'keychain-probes');
mkdirSync(probes, { mode: 0o700 });
const fixturePath =
  '-DACCOMPLICE_TEST_KEYCHAIN_PATH=' + JSON.stringify(realpathSync(keychain));
const generation = helperGeneration();
const helper = join(probes, 'listed-helper');
const changed = join(probes, 'changed-helper');
const direct = join(probes, 'direct-window');
const windowId = 'com.accomplice.mac';
const development = 'com.accomplice.service';
const service = development + '.installed.v' + generation;
const slotService = service + '.slots';
const account = 'local-access';
const invented = Buffer.alloc(32, 19).toString('base64url');
const slot = 'invented-slot';
const guard = join(probes, 'guard');

function invoke(program, args, input, env = process.env) {
  const result = spawnSync(program, args, {
    input,
    env,
    timeout: 10000,
    killSignal: 'SIGKILL',
    maxBuffer: 256 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.error || result.signal)
    throw new Error('Signed Keychain probe subprocess failed.');
  return result;
}
function check(result, message, status = 0) {
  if (result.status !== status) throw new Error(message);
  return result.stdout;
}
function compile(source, output, flags = []) {
  check(
    invoke('/usr/bin/clang', [
      '-arch',
      'arm64',
      '-mmacosx-version-min=14.0',
      '-fobjc-arc',
      fixturePath,
      ...flags,
      '-framework',
      'Foundation',
      '-framework',
      'Security',
      source,
      '-o',
      output,
    ]),
    'Could not compile the disposable Keychain probe.',
  );
}

const helperSource = pathOf('packages/store/src/keychain-helper.m');
const helperFlags = [
  '-DACCOMPLICE_INSTALLED',
  '-DACCOMPLICE_HELPER_GENERATION=' + generation,
];
compile(helperSource, helper, helperFlags);
compile(helperSource, changed, [...helperFlags, '-DACCOMPLICE_TEST_VARIANT']);
compile(pathOf('tools/mac/keychain-probe.m'), direct);
signCode(signing, helper, helperIdentifier(generation));
signCode(signing, changed, helperIdentifier(generation));
signCode(signing, direct, windowId);

const probeSource = join(probes, 'window.rs');
writeFileSync(
  probeSource,
  `
#[path = ${JSON.stringify(pathOf('apps/mac/src-tauri/src/connection/installed_bearer.rs'))}]
mod installed_bearer;
fn main() {
    std::hint::black_box(env!("ACCOMPLICE_PROBE_BUILD"));
    let helper = std::path::Path::new(env!("ACCOMPLICE_PROBE_HELPER"));
    match installed_bearer::read_bearer(helper, env!("ACCOMPLICE_PROBE_GENERATION")) {
        Ok(Some(value)) => print!("{}", value),
        Ok(None) => std::process::exit(3),
        Err(_) => std::process::exit(1),
    }
}
`,
);
const windows = ['one', 'two'].map((build) => {
  const path = join(probes, 'window-' + build);
  check(
    invoke(
      'rustc',
      [
        '--edition=2021',
        '--crate-name',
        'disposable_window',
        probeSource,
        '-o',
        path,
      ],
      undefined,
      {
        ...process.env,
        ACCOMPLICE_PROBE_BUILD: build,
        ACCOMPLICE_PROBE_HELPER: helper,
        ACCOMPLICE_PROBE_GENERATION: String(generation),
        MACOSX_DEPLOYMENT_TARGET: '14.0',
      },
    ),
    'Could not compile the disposable window probe.',
  );
  signCode(signing, path, windowId);
  return path;
});

check(
  invoke(direct, ['seed', development, account]),
  'Could not seed the synthetic development item.',
);
const snapshot = () =>
  check(
    invoke(direct, ['snapshot', development, account]),
    'Could not inspect the synthetic development item.',
  );
const before = snapshot();
check(
  invoke(windows[0], []),
  'First installed read did not report absence.',
  3,
);
check(
  invoke(helper, ['get', 'unknown.fixture', account]),
  'Installed helper accepted an unknown namespace.',
  1,
);
check(
  invoke(helper, ['read-local-bearer', slot]),
  'Fixed bearer read accepted a caller-supplied name.',
  1,
);
check(
  invoke(helper, ['set', development, account], invented),
  'Could not create the synthetic installed bearer.',
);
check(
  invoke(helper, ['set', development, account], 'replacement'),
  'Existing installed bearer was overwritten.',
  1,
);
const staged = check(
  invoke(
    helper,
    ['stage', development + '.slots', slot, guard],
    'invented managed value',
  ),
  'Could not stage the synthetic managed slot.',
);
if (!staged.equals(Buffer.from([1])))
  throw new Error('Unexpected stage handshake.');
if (
  check(
    invoke(helper, ['get', development + '.slots', slot]),
    'Could not read the staged slot.',
  ).toString() !== 'invented managed value'
)
  throw new Error('Wrong staged managed value.');
for (const [namespace, name] of [
  [service, account],
  [slotService, slot],
]) {
  check(
    invoke(direct, ['inspect', namespace, name, helper]),
    'Installed item lacks a helper-only read ACL.',
  );
  const result = invoke(direct, ['direct', namespace, name]);
  if (result.status === 0) {
    console.log(
      'Disposable Keychain enforcement gap: signed direct window read succeeded for the ' +
        (name === account ? 'bearer' : 'managed slot') +
        ' despite its helper-only ACL. Verify in the spare account.',
    );
  } else {
    const code = check(result, 'Unexpected direct window probe failure.', 3)
      .toString()
      .trim();
    if (!/^-\d+$/.test(code))
      throw new Error('Missing direct window refusal status.');
    console.log(
      'Disposable Keychain refused the direct window read (OSStatus ' +
        code +
        ').',
    );
  }
}
const controlSlot = 'invented-control-slot';
check(
  invoke(
    changed,
    ['stage', development + '.slots', controlSlot, guard],
    'changed helper control',
  ),
  'Changed helper could not create a control item in the disposable file.',
);
if (
  check(
    invoke(changed, ['get', development + '.slots', controlSlot]),
    'Changed helper could not read its own control.',
  ).toString() !== 'changed helper control'
)
  throw new Error('Changed helper obtained the wrong control value.');
const changedRead = invoke(changed, ['read-local-bearer']);
if (changedRead.status === 0) {
  if (changedRead.stdout.toString() !== invented)
    throw new Error('Changed helper returned the wrong fixture value.');
  console.log(
    'Disposable Keychain enforcement gap: a differently built helper with the same identity and identifier read the bearer. Verify in the spare account.',
  );
} else if (changedRead.status !== 1 && changedRead.status !== 3) {
  throw new Error('Unexpected changed helper probe failure.');
} else {
  console.log(
    'Disposable Keychain did not return the bearer to the differently built helper (exit ' +
      changedRead.status +
      ').',
  );
}

for (const window of windows) {
  if (
    check(
      invoke(window, []),
      'Signed window could not read through the listed helper.',
    ).toString() !== invented
  )
    throw new Error('Signed window obtained the wrong fixture bearer.');
}
if (!snapshot().equals(before))
  throw new Error('Synthetic development item or ACL changed.');
// Exercise production continuity verification with a tiny image rather than
// building the whole app again. Neither fabricated app is launched.
function stubApp(parent, window, inputHelper) {
  const app = join(parent, 'Accomplice.app');
  const file = join(app, helperInApp);
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  mkdirSync(dirname(file), { recursive: true });
  cpSync(window, join(app, 'Contents/MacOS/accomplice-mac'));
  cpSync(inputHelper, file);
  writeFileSync(
    join(app, 'Contents/Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.accomplice.mac</string>
<key>CFBundleExecutable</key><string>accomplice-mac</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
</dict></plist>`,
  );
  return { app, file };
}
const prior = stubApp(join(probes, 'previous'), windows[0], helper);
signCode(signing, prior.app, windowId);
const continuity = planHelper(
  { earlier: prior.app },
  signing,
  generation,
  probes,
);
const next = stubApp(join(probes, 'image-source'), windows[1], changed);
if (!copyReusedHelper(continuity, next.file))
  throw new Error('Fixture did not select helper reuse.');
signCode(signing, next.app, windowId);
const image = join(probes, 'continuity.dmg');
check(
  invoke('/usr/bin/hdiutil', [
    'create',
    '-quiet',
    '-format',
    'UDZO',
    '-fs',
    'HFS+',
    '-srcfolder',
    dirname(next.app),
    image,
  ]),
  'Could not create the disposable continuity image.',
);
mountedImage(image, (app) => {
  check(
    invoke('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]),
    'The disposable continuity image failed signature verification.',
  );
  verifyReusedHelper(continuity, app);
});
console.log(
  'Disposable signed Keychain and image continuity checks finished in ' +
    Math.round(performance.now() - began) +
    ' ms.',
);
