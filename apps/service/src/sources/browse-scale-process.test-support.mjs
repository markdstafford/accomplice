import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { makeTemplate } from './browse-scale-seed.test-support.mjs';

const mode = process.argv[2];
assert.ok(mode === 'join-heavy' || mode === 'large');
const start = performance.now();
// Hang guards. Phase times are logged for comparison, not asserted.
const setupDeadline = start + 240_000;
const childDeadline = start + 300_000;
const root = mkdtempSync(join(tmpdir(), 'browse-scale-'));
const helper = fileURLToPath(
  new URL('./browse-scale-probe.test-support.mjs', import.meta.url),
);
const run = promisify(execFile);
const failures = [];
console.log(JSON.stringify({ phase: 'setup-start', mode }));

async function probe(template, metadata, kind, suffix = '') {
  const path = template + '.' + kind + '.sqlite';
  copyFileSync(template + suffix, path);
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      [helper, path, metadata, kind, mode],
      {
        timeout: Math.max(1, Math.floor(childDeadline - performance.now())),
      },
    );
    process.stdout.write(stdout);
    assert.equal(stderr, '');
    return stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find(({ phase }) => phase === 'probe-complete')
      .reconstructions.at(-1);
  } catch (error) {
    if (error.stdout) process.stdout.write(error.stdout);
    failures.push(
      new Error('cold ' + kind + ': ' + (error.stderr || error.message), {
        cause: error,
      }),
    );
    return undefined;
  }
}

try {
  const name = mode === 'large' ? 'large' : 'padded';
  const main = join(root, name + '.sqlite');
  const metadata = join(root, name + '.json');
  writeFileSync(
    metadata,
    JSON.stringify(await makeTemplate(main, name, setupDeadline)),
  );
  if (mode === 'large') {
    for (const kind of ['directory', 'all', 'preview-a', 'preview-b'])
      await probe(main, metadata, kind);
  } else {
    const base = join(root, 'baseline.sqlite');
    const baseMetadata = join(root, 'baseline.json');
    writeFileSync(
      baseMetadata,
      JSON.stringify(await makeTemplate(base, 'baseline', setupDeadline)),
    );
    assert.ok(performance.now() < setupDeadline, 'two-template setup deadline');
    await probe(main, metadata, 'before', '.before');
    for (const kind of ['directory', 'all', 'small']) {
      const reference = await probe(base, baseMetadata, kind);
      const padded = await probe(main, metadata, kind);
      if (reference && padded)
        assert.deepEqual(
          padded,
          reference,
          kind + ' consulted unrelated history',
        );
    }
    await probe(main, metadata, 'recovery');
  }
  if (failures.length)
    throw new Error(failures.map((error) => error.message).join('\n'));
  assert.ok(performance.now() < childDeadline, 'child deadline');
  console.log(
    JSON.stringify({
      phase: 'complete',
      mode,
      elapsedMs: performance.now() - start,
    }),
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
