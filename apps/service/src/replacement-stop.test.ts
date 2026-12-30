import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import {
  captureReplacementStop,
  finishReplacementStop,
  rememberStartupFailure,
  replacementStartAllowed,
  startIdentity,
} from './replacement-stop.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'replacement-stop-'));
  roots.push(root);
  const account = join(root, 'data');
  const directory = join(root, 'maintenance');
  mkdirSync(account, { mode: 0o700 });
  mkdirSync(directory, { mode: 0o700 });
  writeFileSync(
    join(account, 'background-service.json'),
    '{"version":1,"intent":"maintenance-hold"}',
    { mode: 0o600 },
  );
  const request = {
    transaction: 'legacy',
    pid: process.pid,
    started: '4200:40',
    release: '1.0.0',
    nonce: 'a'.repeat(48),
    deadlineMs: 31_000,
  };
  let now = 1000;
  const publish = () =>
    writeFileSync(
      join(directory, 'stop-request.json'),
      JSON.stringify(request),
      { mode: 0o600 },
    );
  publish();
  return {
    request,
    publish,
    capture(started = '4200:40') {
      return captureReplacementStop(
        directory,
        account,
        '1.0.0',
        () => now,
        () => started,
      );
    },
    expire() {
      now = 31_001;
    },
    receipt: join(directory, 'stop-receipt.json'),
  };
}

test('a clean checkpoint publishes the exact process identity and nonce', () => {
  const f = fixture();
  f.capture()!('checkpoint');
  expect(JSON.parse(readFileSync(f.receipt, 'utf8'))).toEqual({
    request: f.request,
    stoppedAtMs: 1000,
    result: 'checkpoint',
  });
});

test('a PID reuse or a late close cannot produce a receipt', () => {
  const f = fixture();
  expect(f.capture('4200:41')).toBeUndefined();
  const complete = f.capture()!;
  f.expire();
  expect(() => complete('checkpoint')).toThrow('expired');
  expect(existsSync(f.receipt)).toBe(false);
});

test('an invalidated nonce cannot publish even after a successful close', () => {
  const f = fixture();
  const complete = f.capture()!;
  f.request.nonce = 'b'.repeat(48);
  f.publish();
  expect(() => complete('health-only')).toThrow('expired');
  expect(existsSync(f.receipt)).toBe(false);
});

test('failed writer drain or checkpoint never turns a stop request into proof', () => {
  const f = fixture();
  const receipt = f.capture()!;
  // DatabaseWorker.close rejects on a busy checkpoint; writer_gate_timeout is
  // fatal before close. Both leave boot with a nonzero cleanup result.
  finishReplacementStop(receipt, 1, true);
  expect(existsSync(f.receipt)).toBe(false);
  expect(() =>
    finishReplacementStop(receipt, 0, false, () => {
      throw new Error('busy checkpoint');
    }),
  ).toThrow('busy checkpoint');
  expect(existsSync(f.receipt)).toBe(false);
});

test('replacement startup requires an approval for this transaction, release and exact running instance', async () => {
  const { home, directory, record, id, allowed } = startupFixture();
  expect(startIdentity(directory, home)).toBeUndefined();
  record('pending.json', { phase: 'drain', id });
  expect(() => startIdentity(directory, home)).toThrow('Start not authorized');
  await expect(allowed()).resolves.toBe(false);
  record('pending.json', { phase: 'start', id });
  expect(startIdentity(directory, home)).toBe(id);
  await expect(allowed()).resolves.toBe(false);
  const correct = {
    transaction: id,
    release: '1.0.0',
    pid: process.pid,
    started: '4200:40',
  };
  for (const mismatch of [
    { transaction: 'other' },
    { release: '2.0.0' },
    { pid: process.pid + 1 },
    { started: '4200:41' },
  ]) {
    record('start-approved.json', { ...correct, ...mismatch });
    await expect(allowed()).resolves.toBe(false);
  }
  record('start-approved.json', correct);
  await expect(allowed()).resolves.toBe(true);
});

test('first numbered startup uses the private legacy pointer as its approval identity', async () => {
  const { home, directory, record, allowed } = startupFixture();
  const keep = join(home, 'accomplice-installed');
  mkdirSync(keep, { mode: 0o700 });
  const pointer = join(keep, 'updating');
  writeFileSync(pointer, join(home, 'outside') + '\n', { mode: 0o600 });
  await expect(allowed()).resolves.toBe(false);
  const transaction = 'update-date-suffix';
  writeFileSync(pointer, join(keep, transaction) + '\n');
  expect(startIdentity(directory, home)).toBe(transaction);
  await expect(allowed()).resolves.toBe(false);
  record('start-approved.json', {
    transaction,
    release: '1.0.0',
    pid: process.pid,
    started: '4200:40',
  });
  await expect(allowed()).resolves.toBe(true);
});

test('a retained startup failure is not permission to write after the transaction closes', async () => {
  const { directory, id, allowed } = startupFixture();
  await expect(allowed()).resolves.toBe(true);
  writeFileSync(join(directory, 'latest-update'), id + '\n', { mode: 0o600 });
  rememberStartupFailure(directory, id, '1.0.0', 'migration_failed');
  await expect(allowed()).resolves.toBe(false);
  await expect(allowed('2.0.0')).resolves.toBe(true);
});

function startupFixture() {
  const home = mkdtempSync(join(tmpdir(), 'replacement-start-'));
  roots.push(home);
  const directory = join(home, 'maintenance');
  mkdirSync(directory, { mode: 0o700 });
  const record = (name: string, value: object) =>
    writeFileSync(join(directory, name), JSON.stringify(value), {
      mode: 0o600,
    });
  return {
    home,
    directory,
    record,
    id: 'abcdef01-1234-1234-1234-123456789abc',
    // Evaluate one poll without advancing the clock or running the real native app.
    allowed: (version = '1.0.0') =>
      replacementStartAllowed(
        directory,
        home,
        version,
        () => true,
        () => '4200:40',
      ),
  };
}

test('retirement intent blocks even a matching process approval before pointer writes', async () => {
  const { directory, record, id, allowed } = startupFixture();
  mkdirSync(join(directory, 'transactions', id), {
    recursive: true,
    mode: 0o700,
  });
  record('pending.json', { phase: 'start', id });
  record('start-approved.json', {
    transaction: id,
    release: '1.0.0',
    pid: process.pid,
    started: '4200:40',
  });
  const repair = 'transactions/' + id + '/start-repair.json';
  record(repair, { stage: 'repaired' });
  await expect(allowed()).resolves.toBe(true);
  record(repair, { stage: 'retiring' });
  await expect(allowed()).resolves.toBe(false);
});
