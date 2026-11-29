import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { KeychainSecretStore } from './secrets.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

class StageHelper extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  kill = vi.fn();
  unref = vi.fn();
}

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  vi.useFakeTimers();
});
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.useRealTimers();
});

test('a stalled native stage times out after readiness without killing its fenced helper', async () => {
  const helper = new StageHelper();
  vi.mocked(spawn).mockReturnValueOnce(
    helper as unknown as ReturnType<typeof spawn>,
  );
  const slots = KeychainSecretStore.privateSlots(
    '/fixture/keychain-slots.lock',
  );
  const failed = vi.fn();
  const activated = vi.fn();
  const request = slots
    .set('keychain-fixture', 'synthetic-value')
    .then(activated, failed);

  helper.stdout.write(Buffer.from([1]));
  expect(helper.stdin.read()?.toString()).toBe('synthetic-value');
  await vi.advanceTimersByTimeAsync(9_999);
  expect(failed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await request;

  expect(failed).toHaveBeenCalledWith(
    new Error('Keychain operation timed out'),
  );
  expect(helper.kill).not.toHaveBeenCalled();
  expect(helper.unref).toHaveBeenCalledOnce();
  expect(helper.stdin.destroyed && helper.stdout.destroyed).toBe(true);
  helper.emit('close', 0);
  expect(activated).not.toHaveBeenCalled();
});

test('a stage that has not acquired its fence can be killed at the deadline', async () => {
  const helper = new StageHelper();
  vi.mocked(spawn).mockReturnValueOnce(
    helper as unknown as ReturnType<typeof spawn>,
  );
  const rejected = expect(
    KeychainSecretStore.privateSlots('/fixture/guard').set('slot', 'synthetic'),
  ).rejects.toThrow('Keychain operation timed out');
  await vi.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(helper.kill).toHaveBeenCalledWith('SIGKILL');
  expect(helper.stdin.writableLength).toBe(0);
});
