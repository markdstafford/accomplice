import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { predictMac, reportMacShadow } from './mac-shadow.mjs';

const comparison = { base: 'nx', packageBase: 'pkg', head: 'head' };
const ui = 'packages/ui/src/lab/main.tsx';
const predict = (nx, pkg = nx, packaging = false) =>
  predictMac('.', comparison, packaging, (_, base) =>
    base === 'nx' ? nx : pkg,
  );

test('only positive evidence for both comparisons predicts a skip', () => {
  assert.equal(predict([ui], ['README.md']), 'skip');
  assert.equal(predict([ui], [ui], true), 'run (packaging)');
  assert.equal(predict([], [ui]), 'inconclusive');
  assert.equal(predict([ui], []), 'inconclusive');
  assert.equal(predictMac('.', comparison, undefined), 'inconclusive');
  assert.equal(
    predictMac('.', { ...comparison, base: undefined }, false),
    'inconclusive',
  );
});

test('a deleted native path or either side of a mixed rename keeps Mac', () => {
  for (const path of [
    'apps/mac/src/connection/native.ts',
    'tools/local-service-settings.json',
    'packages/store/migrations/001.sql',
    'unknown',
    'packages/ui/src/components/shell.tsx',
    'packages/ui/src/lab/extension.m',
  ]) {
    assert.equal(predict([path, ui], [ui]), 'run (other paths)');
    assert.equal(predict([ui], [ui, path]), 'run (other paths)');
  }
});

test('unavailable Git evidence is advisory and non-PR events are silent', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  reportMacShadow(
    '/missing-checkout',
    { ...comparison, event: 'schedule' },
    false,
  );
  assert.equal(warn.mock.callCount(), 0);
  reportMacShadow(
    '/missing-checkout',
    { ...comparison, event: 'pull_request' },
    false,
  );
  assert.equal(warn.mock.callCount(), 1);
});

test('real Git rename preserves the deleted native path and flags a false skip', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mac-shadow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const save = () => {
    git('add', '.');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--no-gpg-sign',
      '-qm',
      'fixture',
    );
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  writeFileSync(join(root, 'native.ts'), 'example');
  const base = save();
  mkdirSync(join(root, 'packages/ui/src/lab'), { recursive: true });
  renameSync(join(root, 'native.ts'), join(root, ui));
  const moved = save();
  writeFileSync(join(root, ui), 'updated');
  const head = save();
  const pr = { event: 'pull_request', head, base: moved, packageBase: base };
  assert.equal(predictMac(root, pr, false), 'run (other paths)');
  const log = t.mock.method(console, 'log', () => {});
  const summary = process.env.GITHUB_STEP_SUMMARY;
  delete process.env.GITHUB_STEP_SUMMARY;
  try {
    reportMacShadow(root, { ...pr, packageBase: moved }, false, {
      service: true,
      rust: false,
    });
    assert.match(log.mock.calls[0].arguments[0], /Review required/);
  } finally {
    if (summary !== undefined) process.env.GITHUB_STEP_SUMMARY = summary;
  }
});
