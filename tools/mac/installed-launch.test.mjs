import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { fixtureLaunch, nodeInApp } from './installed-launch.mjs';

const source = fileURLToPath(
  new URL(
    '../../apps/mac/src-tauri/LaunchAgents/com.accomplice.service.installed.plist',
    import.meta.url,
  ),
);

test('source plist selects bundled Node and allows only the known bootstrap', () => {
  const { node, args } = fixtureLaunch(
    '/Relocated App.app',
    source,
    '/scratch/test entry.mjs',
  );
  assert.equal(node, '/Relocated App.app/' + nodeInApp);
  assert.deepEqual(args.slice(0, -1), ['--no-global-search-paths', '--eval']);
  assert.ok(args.at(-1).includes('"/scratch/test entry.mjs"'));
  assert.doesNotMatch(args.at(-1), /installed\.js/);
});

test('old shipped eval flags fail with a file-backed worker (fixture only)', () => {
  const home = mkdtempSync(join(tmpdir(), 'accomplice-launch-'));
  try {
    const fixture = join(home, 'fixture.mjs');
    const worker = join(home, 'worker.mjs');
    writeFileSync(worker, 'process.exitCode = 0;');
    writeFileSync(
      fixture,
      `import { Worker } from 'node:worker_threads';
      const worker = new Worker(new URL('./worker.mjs', import.meta.url));
      await new Promise((resolve, reject) => {
        worker.once('exit', (code) => code === 0 ? resolve() : reject(new Error('worker exited')));
        worker.once('error', reject);
      });`,
    );
    const options = {
      cwd: home,
      env: { HOME: home, TMPDIR: home },
      encoding: 'utf8',
      timeout: 5000,
    };
    const old = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--no-global-search-paths',
        '--eval',
        "import { dirname, resolve } from 'node:path'; import { pathToFileURL } from 'node:url'; " +
          'await import(' +
          JSON.stringify(pathToFileURL(fixture).href) +
          ');',
      ],
      options,
    );
    assert.ifError(old.error);
    assert.notEqual(old.status, 0);
    assert.match(old.stderr, /ERR_INPUT_TYPE_NOT_ALLOWED/);
    const green = spawnSync(
      process.execPath,
      fixtureLaunch(home, source, fixture).args,
      options,
    );
    assert.ifError(green.error);
    assert.equal(green.status, 0, green.stderr);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
