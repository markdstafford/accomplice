import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  helperIdentifier,
  helperInApp,
  validGeneration,
} from './keychain-helper.mjs';
import { inventory } from './native-payload.mjs';

const resetWarning =
  'This build cannot keep the earlier helper. You will have to enter your Slack and AI credentials again.';

export function packagingOptions(args, signed) {
  const options = {};
  const seen = new Set();
  while (args.length) {
    const flag = args.shift();
    if (seen.has(flag)) throw new Error('Duplicate packaging option.');
    seen.add(flag);
    switch (flag) {
      case '--installed-app':
        options.earlier = args.shift();
        if (!options.earlier || options.earlier.startsWith('--'))
          throw new Error('Expected a path after --installed-app.');
        break;
      case '--no-earlier-install':
        options.first = true;
        break;
      case '--accept-credential-reset':
        options.reset = true;
        break;
      case '--unused-helper-generation':
        options.unused = args.shift();
        if (!options.unused || !validGeneration(options.unused))
          throw new Error(
            'Expected a generation after --unused-helper-generation.',
          );
        break;
      default:
        throw new Error('Unknown packaging option.');
    }
  }
  if (!signed) {
    if (seen.size)
      throw new Error(
        'Credential continuity options require signed packaging.',
      );
  } else if (
    Boolean(options.earlier) === Boolean(options.first) ||
    (options.first && options.reset) ||
    (options.unused && !options.reset)
  )
    throw new Error(
      'For signed packaging specify --installed-app <path> or --no-earlier-install. Reset requires an earlier app.',
    );
  return options;
}

function command(program, args) {
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 64 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0 || result.error)
    throw new Error('Could not inspect packaged helper.');
  return result;
}

export function helperCode(app) {
  const root = realpathSync(app);
  const helper = join(root, helperInApp);
  if (realpathSync(helper) !== helper || !lstatSync(helper).isFile())
    throw new Error('Unexpected packaged helper path.');
  return helper;
}

const codesign = (args) => command('/usr/bin/codesign', args);
function metadata(file) {
  const { stderr } = codesign([
    '--display',
    '--arch',
    'arm64',
    '--verbose=4',
    file,
  ]);
  const id = /^Identifier=(.*)$/m.exec(stderr)?.[1];
  const generation = id?.slice(helperIdentifier('').length);
  const codeHash = /^CDHash=([a-f0-9]{40})$/im.exec(stderr)?.[1];
  return {
    generation:
      generation &&
      validGeneration(generation) &&
      id === helperIdentifier(generation)
        ? Number(generation)
        : undefined,
    codeHash,
  };
}

function verifier(app, scratch) {
  const file = helperCode(app);
  // Read the generation even if a subsequent whole-app validation fails.
  const { generation, codeHash } = metadata(file);
  const validate = () => {
    const root = realpathSync(app);
    const { code } = inventory(root);
    const helpers = code.filter((path) => path.endsWith('/keychain-helper'));
    if (
      !code.includes(join(root, 'Contents/MacOS/accomplice-mac')) ||
      helpers.length !== 1 ||
      helpers[0] !== file ||
      command('/usr/bin/lipo', ['-archs', file]).stdout.trim() !== 'arm64' ||
      !generation ||
      !codeHash
    )
      throw new Error('Invalid installed helper.');
    codesign([
      '--verify',
      '--strict',
      '-R',
      '=identifier "com.accomplice.mac"',
      root,
    ]);
    codesign(['--verify', '--strict', '--deep', root]);
    codesign(['--verify', '--strict', file]);
    const prefix = join(scratch, 'earlier-helper-cert-');
    codesign(['--display', '--extract-certificates=' + prefix, file]);
    return createHash('sha1')
      .update(readFileSync(prefix + '0'))
      .digest('hex');
  };
  return { file, generation, codeHash, validate };
}

export function planHelper(
  options,
  signing,
  generation,
  scratch,
  inspect = verifier,
) {
  if (signing.name === '-') return { kind: 'adhoc' };
  if (options.first) return { kind: 'first' };
  let earlier;
  try {
    earlier = inspect(options.earlier, scratch);
    const leaf = earlier.validate();
    if (
      earlier.generation === generation &&
      leaf.toLowerCase() === signing.name.toLowerCase()
    )
      return { kind: 'reuse', file: earlier.file, codeHash: earlier.codeHash };
  } catch {
    // Do not disclose input app paths, hashes or signing identities.
  }
  if (!options.reset)
    throw new Error(
      resetWarning +
        ' To proceed deliberately, retry with --accept-credential-reset and a fresh helper generation.',
    );
  if (earlier?.generation !== undefined) {
    if (generation <= earlier.generation)
      throw new Error(
        resetWarning + ' Increase the helper generation before retrying.',
      );
  } else if (Number(options.unused) !== generation) {
    throw new Error(
      resetWarning +
        ' Confirm an unused checked-in generation with --unused-helper-generation.',
    );
  }
  return { kind: 'reset' };
}

export function pinnedHelper(file, trust, signing, generation) {
  if (
    signing.name.toLowerCase() !== trust.signingLeaf ||
    generation !== trust.helperGeneration ||
    !/^[a-f0-9]{40}$/.test(trust.signingLeaf) ||
    !/^[a-f0-9]{64}$/.test(trust.helperSha256) ||
    !lstatSync(file).isFile() ||
    command('/usr/bin/lipo', ['-archs', file]).stdout.trim() !== 'arm64'
  )
    throw new Error('The signed helper did not match the reviewed trust pins.');
  const { generation: actual, codeHash } = metadata(file);
  if (
    actual !== generation ||
    !codeHash ||
    helperDigest(file) !== trust.helperSha256
  )
    throw new Error('The signed helper bytes or generation changed.');
  codesign([
    '--verify',
    '--strict',
    '-R',
    '=identifier "' +
      helperIdentifier(generation) +
      '" and certificate leaf = H"' +
      trust.signingLeaf +
      '"',
    file,
  ]);
  return { kind: 'reuse', file, codeHash, sha256: trust.helperSha256 };
}

export const helperDigest = (file) =>
  createHash('sha256').update(readFileSync(file)).digest('hex');

export function copyReusedHelper(plan, stagedFile) {
  if (plan.kind !== 'reuse') return false;
  cpSync(plan.file, stagedFile);
  // A downloaded helper is private data until it is staged here.
  chmodSync(stagedFile, 0o755);
  if (plan.sha256 && helperDigest(stagedFile) !== plan.sha256)
    throw new Error('The staged signed helper bytes changed.');
  return true;
}

export function verifyReusedHelper(plan, app, inspect = metadata) {
  if (
    plan.kind === 'reuse' &&
    (inspect(helperCode(app)).codeHash !== plan.codeHash ||
      (plan.sha256 && helperDigest(helperCode(app)) !== plan.sha256))
  )
    throw new Error('Signed helper changed while packaging the image.');
}
