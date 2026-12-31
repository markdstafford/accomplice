import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import {
  imageFilename,
  imageTempDirectory,
  signingIdentity,
  requireNodeDirectory,
} from './package.mjs';

test('image mount uses the OS temp directory without either override', () => {
  assert.equal(imageTempDirectory({}), tmpdir());
});

test('image mount prefers the explicit override to the runner temp directory', () => {
  const runner = { RUNNER_TEMP: '/scratch/runner' };
  assert.equal(imageTempDirectory(runner), '/scratch/runner');
  assert.equal(
    imageTempDirectory({ ...runner, ACCOMPLICE_IMAGE_TEMP: '/scratch/image' }),
    '/scratch/image',
  );
});

test('an absent identity selects the labeled ad hoc image without reading Keychain', () => {
  const signing = signingIdentity({}, () =>
    assert.fail('Unexpected Keychain read'),
  );
  assert.equal(signing.name, '-');
  assert.equal(
    imageFilename(signing),
    'Accomplice-unsigned-for-distribution.dmg',
  );
});

test('an explicitly configured but unavailable or ambiguous identity never falls back', () => {
  const fingerprint = 'A'.repeat(40);
  assert.throws(
    () => signingIdentity({ ACCOMPLICE_SIGN_IDENTITY: '' }),
    /Invalid configured signing identity/,
  );
  const env = {
    ACCOMPLICE_SIGN_IDENTITY: 'Example',
    ACCOMPLICE_SIGN_KEYCHAIN: 'example.keychain-db',
  };
  assert.throws(
    () => signingIdentity(env, () => '0 identities found'),
    /unavailable or ambiguous/,
  );
  assert.throws(
    () =>
      signingIdentity(
        env,
        () => `1) ${fingerprint} "Example"\n2) ${'B'.repeat(40)} "Example"`,
      ),
    /unavailable or ambiguous/,
  );
  const signing = signingIdentity(env, (_security, args) => {
    assert.deepEqual(args, [
      'find-identity',
      '-p',
      'codesigning',
      'example.keychain-db',
    ]);
    return `1) ${fingerprint} "Example" (CSSMERR_TP_NOT_TRUSTED)\nValid identities only\n0 valid identities found`;
  });
  assert.deepEqual(signing, {
    name: fingerprint,
    keychain: 'example.keychain-db',
  });
  assert.equal(imageFilename(signing), 'Accomplice.dmg');
});

test('arm64 Node must have one page size and one exact reviewed CDHash', () => {
  const pin = '091930021060b31d59d2e33733bae1ce582d39d9';
  const header = 'CodeDirectory v=20500 size=100 flags=0x10000(runtime)\n';
  const expected = header + 'Page size=4096\nCDHash=' + pin + '\n';
  assert.equal(requireNodeDirectory(expected, pin), pin);
  for (const wrong of [
    expected.replace('4096', '16384'),
    expected.replace(pin, 'a'.repeat(40)),
    expected.replace('CDHash', 'CandidateCDHash sha256'),
    expected + 'CDHash=' + pin,
    expected + 'Page size=4096',
    expected + 'Total signatures=2',
    header + expected,
  ])
    assert.throws(() => requireNodeDirectory(wrong, pin));
  assert.equal(
    requireNodeDirectory(expected.replace('4096', '16384'), undefined, 16384),
    pin,
  );
});
