import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

test('emitted Browse serves 1,500 rows and complete counts across real prefix rebuild turns', async ({
  onTestFailed,
}) => {
  const listener = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address();
      listener.close(() => {
        if (address && typeof address !== 'string') resolve(address.port);
        else reject(new Error('No fixture loopback address'));
      });
    });
  });
  const env = {
    ...process.env,
    PROBE_TCP: '1',
    PROBE_BASELINE: '0',
    ACCOMPLICE_FIXTURE_PORT: String(port),
  };
  delete (env as NodeJS.ProcessEnv).FORCE_COLOR;
  const run = promisify(execFile);
  const child = fileURLToPath(
    new URL('./view-read-process.test-support.mjs', import.meta.url),
  );
  const result = await run(process.execPath, [child, '1500'], {
    env,
    timeout: 240_000,
  }).catch((error: Error & { stdout?: string; stderr?: string }) => {
    throw new Error(error.message + '\n' + error.stdout + '\n' + error.stderr, {
      cause: error,
    });
  });
  onTestFailed(() => {
    console.error(result.stdout, result.stderr);
  });
  const samples = result.stdout
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          phase?: string;
          status?: number;
        },
    );
  expect(result.stderr).toBe('');
  expect(
    samples.filter(({ phase, status }) => phase === 'idle' && status === 200),
  ).toHaveLength(8);
  expect(
    samples.filter(
      ({ phase, status }) => phase === 'overlap' && status === 200,
    ),
  ).toHaveLength(6);
  expect(
    samples.filter(({ phase }) => phase === 'nonterminal-rebuild'),
  ).toHaveLength(6);
  expect(
    samples.filter(({ phase }) => phase === 'published-rebuild'),
  ).toHaveLength(6);
  expect(samples.at(-1)?.phase).toBe('complete');
  console.log(
    JSON.stringify({
      os: process.platform,
      arch: process.arch,
      node: process.version,
      run: process.env.GITHUB_RUN_ID,
      shard:
        process.env.ACCOMPLICE_VERIFY_SHARD ??
        process.env.VERIFY_INTEGRATION_SHARD,
      sha: process.env.GITHUB_SHA,
      samples,
    }),
  );
}, 250_000);
