import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const run = promisify(execFile);

test('the compiled service starts, logs once, and exits cleanly', async () => {
  const entry = fileURLToPath(new URL('../dist/main.js', import.meta.url));
  const { stdout, stderr } = await run(process.execPath, [entry], {
    timeout: 5_000,
    killSignal: 'SIGKILL',
  });
  // execFile rejects on a timeout, signal, or non-zero exit.
  expect(stdout).toBe('Accomplice service\n');
  expect(stderr).toBe('');
}, 6_000);
