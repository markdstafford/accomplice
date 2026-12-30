import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  copyReusedHelper,
  packagingOptions,
  planHelper,
  verifyReusedHelper,
} from './helper-continuity.mjs';
import {
  checkHelperHistory,
  helperHistoryPath,
  helperInApp,
} from './keychain-helper.mjs';
import { requireRunnable } from './package.mjs';
import { readInstalledBearer } from './read-installed-bearer.mjs';

const signing = { name: 'a'.repeat(40) };
const fakeHash = 'b'.repeat(40);

function bundle(t, bytes) {
  const temp = mkdtempSync(join(tmpdir(), 'accomplice-continuity-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  // On macOS tmpdir can be a symlink; do not simulate a bundle symlink.
  const app = join(temp.replace(/^\/var\//, '/private/var/'), 'Fixture.app');
  const file = join(app, helperInApp);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return { app, file, temp };
}

test('the current helper source has an append-only generation digest', () => {
  assert.ok(checkHelperHistory() >= 1);
  assert.throws(
    () => checkHelperHistory({ 1: '0'.repeat(64) }),
    /new generation/,
  );
  assert.throws(
    () => checkHelperHistory({}, { 1: '0'.repeat(64) }),
    /new generation/,
  );
  const base = process.env.ACCOMPLICE_HELPER_BASE;
  if (!base) return;
  const git = (args) => execFileSync('git', args, { encoding: 'utf8' });
  const earlier = git(['ls-tree', base, '--', helperHistoryPath]);
  if (earlier)
    checkHelperHistory(
      JSON.parse(git(['show', base + ':' + helperHistoryPath])),
    );
});

test('a verified earlier helper is copied verbatim and verified in the mounted payload', (t) => {
  const old = bundle(t, 'previous signed bytes');
  const next = bundle(t, 'compiler output after changing SDKs');
  const mounted = bundle(t, 'mount placeholder');
  const inspect = (app) => {
    assert.equal(app, old.app);
    return {
      generation: 1,
      file: old.file,
      codeHash: fakeHash,
      validate: () => signing.name.toUpperCase(),
    };
  };
  const plan = planHelper(
    packagingOptions(['--installed-app', old.app], true),
    signing,
    1,
    old.temp,
    inspect,
  );
  assert.equal(plan.kind, 'reuse');
  assert.equal(copyReusedHelper(plan, next.file), true);
  assert.deepEqual(readFileSync(next.file), readFileSync(old.file));
  cpSync(next.file, mounted.file);
  verifyReusedHelper(plan, mounted.app, (file) => {
    assert.deepEqual(readFileSync(file), readFileSync(old.file));
    return { codeHash: fakeHash };
  });
  assert.throws(
    () =>
      verifyReusedHelper(plan, mounted.app, () => ({ codeHash: 'changed' })),
    /changed/,
  );
  assert.equal(readFileSync(old.file, 'utf8'), 'previous signed bytes');
});

test('a downloaded helper can run once it is staged', (t) => {
  const downloaded = bundle(t, 'downloaded signed bytes');
  const next = bundle(t, 'compiler output');
  chmodSync(downloaded.file, 0o600);
  assert.throws(() => requireRunnable([downloaded.file]), /cannot run/);
  copyReusedHelper({ kind: 'reuse', file: downloaded.file }, next.file);
  requireRunnable([next.file]);
});

test('mismatched and unreadable earlier apps refuse or require deliberate reset with a new generation', () => {
  const args = ['--installed-app', '/fabricated.app'];
  const mismatch = () => ({ generation: 1, validate: () => 'different leaf' });
  const unreadable = () => {
    throw new Error('not found');
  };
  const invalid = () => ({
    generation: 1,
    validate() {
      throw new Error('invalid');
    },
  });
  for (const inspect of [mismatch, unreadable, invalid]) {
    assert.throws(
      () =>
        planHelper(packagingOptions([...args], true), signing, 1, '', inspect),
      /This build cannot keep the earlier helper. You will have to enter your Slack and AI credentials again\./,
    );
  }
  const reset = packagingOptions([...args, '--accept-credential-reset'], true);
  assert.throws(() => planHelper(reset, signing, 1, '', mismatch), /Increase/);
  assert.throws(() => planHelper(reset, signing, 1, '', invalid), /Increase/);
  assert.throws(() => planHelper(reset, signing, 2, '', unreadable), /unused/);
  assert.equal(planHelper(reset, signing, 2, '', mismatch).kind, 'reset');
  assert.equal(
    planHelper(
      packagingOptions(
        [
          ...args,
          '--accept-credential-reset',
          '--unused-helper-generation',
          '2',
        ],
        true,
      ),
      signing,
      2,
      '',
      unreadable,
    ).kind,
    'reset',
  );
  assert.equal(
    planHelper(
      packagingOptions(['--no-earlier-install'], true),
      signing,
      1,
      '',
      unreadable,
    ).kind,
    'first',
  );
  assert.equal(
    planHelper(packagingOptions([], false), { name: '-' }, 1, '', unreadable)
      .kind,
    'adhoc',
  );
  assert.throws(() => packagingOptions([], true), /specify/);
  assert.throws(
    () => packagingOptions([...args, '--no-earlier-install'], true),
    /specify/,
  );
  assert.throws(
    () =>
      packagingOptions(
        ['--no-earlier-install', '--accept-credential-reset'],
        true,
      ),
    /specify/,
  );
});

test('terminal uses a contained, validated helper and a fixed bearer-only operation', (t) => {
  const { app, file } = bundle(t, 'never executed');
  const canonical = 'A'.repeat(43);
  function reader(reply) {
    let checked = false;
    return readInstalledBearer(app, (program, args, options) => {
      assert.ok(options.timeout <= 4000);
      assert.deepEqual(options.env, {});
      if (program === '/usr/bin/codesign') {
        if (args[0] === '-d')
          return {
            status: 0,
            stderr: Buffer.from(
              'Identifier=com.accomplice.service.keychain-helper.v1\n',
            ),
          };
        assert.deepEqual(args, [
          '--verify',
          '--strict',
          '-R',
          '=identifier "com.accomplice.service.keychain-helper.v1"',
          file,
        ]);
        checked = true;
        return { status: 0 };
      }
      assert.equal(program, file);
      assert.ok(checked);
      assert.deepEqual(args, ['read-local-bearer']);
      return reply;
    });
  }
  assert.equal(
    reader({ status: 0, stdout: Buffer.from(canonical) }),
    canonical,
  );
  assert.equal(reader({ status: 3, stdout: Buffer.alloc(0) }), undefined);
  assert.throws(() => reader({ status: 1 }), /unavailable/);
  assert.throws(
    () =>
      reader({ status: 0, stdout: Buffer.from(canonical.slice(0, -1) + 'B') }),
    /Invalid/,
  );
  const elsewhere = bundle(t, 'a different fake');
  rmSync(file);
  symlinkSync(elsewhere.file, file);
  assert.throws(
    () => readInstalledBearer(app, () => assert.fail('should not spawn')),
    /unavailable/,
  );
});

test('the development helper source is unchanged', () => {
  // Saved development items trust the exact compiled program. A code change here
  // refuses the development app its own password and tokens.
  assert.equal(
    createHash('sha256')
      .update(
        readFileSync(
          new URL(
            '../../packages/store/src/keychain-helper.m',
            import.meta.url,
          ),
        ),
      )
      .digest('hex'),
    '9471c99170fb19ae48cdaa0165d59865b0acbc5fbcc813d690d8c8ec3ee0eff1',
  );
});
