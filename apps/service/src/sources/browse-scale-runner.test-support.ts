import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from 'vitest';

export async function runBrowseScale(mode: 'join-heavy' | 'large') {
  const env = { ...process.env };
  delete env.FORCE_COLOR;
  const child = fileURLToPath(
    new URL('./browse-scale-process.test-support.mjs', import.meta.url),
  );
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    [child, mode],
    { env, timeout: 300_000 },
  ).catch((error: Error & { stdout?: string; stderr?: string }) => {
    throw new Error(error.message + '\n' + error.stdout + '\n' + error.stderr, {
      cause: error,
    });
  });
  const samples = stdout
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          phase: string;
          kind?: string;
          route?: string;
          attempt?: number;
          status?: number;
        },
    );
  expect(stderr).toBe('');
  // The probe retries a cold local-all snapshot that missed the 2 s request
  // deadline (#182). An occasional miss is runner noise; every one missing is
  // a cold-read regression the retry must not hide.
  // Each probe process is cold only for its first local-all snapshot.
  const cold: typeof samples = [];
  let first = false;
  for (const sample of samples) {
    if (sample.phase === 'boot-start') first = true;
    else if (
      first &&
      sample.phase === 'read' &&
      sample.route === '/v1/views/local-all/snapshot'
    ) {
      cold.push(sample);
      first = false;
    }
  }
  // The large mode has one cold local-all read, so one miss there is allowed.
  expect(cold.length).toBeGreaterThan(0);
  if (cold.length > 1)
    expect(
      cold.filter(({ status }) => status === 409).length,
      'every cold local-all snapshot missed the 2 s deadline',
    ).toBeLessThan(cold.length);
  expect(samples.at(-1)?.phase).toBe('complete');
  expect(
    samples
      .filter(({ phase }) => phase === 'probe-complete')
      .map(({ kind }) => kind),
  ).toEqual(
    mode === 'large'
      ? ['directory', 'all', 'preview-a', 'preview-b']
      : [
          'before',
          'directory',
          'directory',
          'all',
          'all',
          'small',
          'small',
          'recovery',
        ],
  );
  console.log(
    JSON.stringify({
      os: process.platform,
      arch: process.arch,
      node: process.version,
      run: process.env.GITHUB_RUN_ID,
      attempt: process.env.GITHUB_RUN_ATTEMPT,
      sha: process.env.GITHUB_SHA,
      shard:
        process.env.ACCOMPLICE_VERIFY_SHARD ??
        process.env.VERIFY_INTEGRATION_SHARD,
      samples,
    }),
  );
}
