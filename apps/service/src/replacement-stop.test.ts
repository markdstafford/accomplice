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
