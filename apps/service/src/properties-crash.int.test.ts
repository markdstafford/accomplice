import { fork, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Sqlite from 'better-sqlite3';
import { expect, test } from 'vitest';
import { waitFor } from './wait-for.test-support.js';

const launcher = fileURLToPath(
  new URL('./properties-process.test-support.mjs', import.meta.url),
);

test('a property commit and its downstream job survive SIGKILL before the first claim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-property-crash-'));
  const filename = join(root, 'properties.sqlite');
  const children: { child: ChildProcess; closed: Promise<unknown> }[] = [];
  function launch(jobFixture: 'seed-properties' | 'resume-properties') {
    const child = fork(launcher, {
      execPath: process.execPath,
      execArgv: [],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      cwd: root,
      env: { ...process.env, FORCE_COLOR: undefined },
    });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr!.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', () => undefined);
    const closed = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve) => {
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    children.push({ child, closed });
    const messages: unknown[] = [];
    child.on('message', (message: unknown) => messages.push(message));
    child.send({ filename, jobFixture });
    return {
      child,
      messages,
      async verifyExit(code: number | null, signal: NodeJS.Signals | null) {
        expect(await closed).toEqual({ code, signal });
        expect(stdout).toBe('');
        expect(stderr).toBe('');
      },
    };
  }
  try {
    const original = launch('seed-properties');
    // Ready follows the fixture transaction commit. Claims are held.
    await waitFor(() => original.messages[0], {
      deadlineMs: 10_000,
      intervalMs: 50,
      description: 'the property producer commit',
    });
    expect(original.messages).toEqual([{ ready: true }]);
    original.child.kill('SIGKILL');
    await original.verifyExit(null, 'SIGKILL');

    const db = new Sqlite(filename, { readonly: true });
    try {
      expect(
        db
          .prepare(
            "SELECT key, state, payload FROM jobs WHERE type = 'property.fixture.number'",
          )
          .all(),
      ).toEqual([
        {
          key: 'property:fixture:one:number',
          state: 'pending',
          payload: '{"itemId":"one"}',
        },
      ]);
      expect(
        db.prepare('SELECT count(*) AS n FROM job_attempts').get(),
      ).toEqual({ n: 0 });
      expect(
        db
          .prepare(
            'SELECT property_name, value_json FROM property_values_personal ORDER BY property_name',
          )
          .all(),
      ).toEqual([
        { property_name: 'choice', value_json: '"second"' },
        { property_name: 'date', value_json: '0' },
        { property_name: 'flag', value_json: 'false' },
        { property_name: 'labels', value_json: '["red","blue"]' },
        {
          property_name: 'reference',
          value_json: '{"itemKind":"fixture","itemId":"two"}',
        },
      ]);
      expect(
        db.prepare('SELECT value_json FROM property_values_shared').get(),
      ).toEqual({ value_json: '"fixture text"' });
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM change_log WHERE kind = 'property.changed'",
          )
          .get(),
      ).toEqual({ n: 6 });

      const replacement = launch('resume-properties');
      await waitFor(() => replacement.messages[1], {
        deadlineMs: 10_000,
        intervalMs: 50,
        description: 'the downstream property job commit',
      });
      expect(replacement.messages).toEqual([
        { ready: true },
        { committed: 'committed-current' },
      ]);
      expect(
        db
          .prepare(
            "SELECT value_json FROM property_values_personal WHERE property_name = 'number'",
          )
          .get(),
      ).toEqual({ value_json: '12' });
      expect(
        db
          .prepare(
            `SELECT a.outcome FROM job_attempts a JOIN jobs j ON j.id = a.job_id
        WHERE j.type = 'property.fixture.number'`,
          )
          .all(),
      ).toEqual([{ outcome: 'committed-current' }]);
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM change_log WHERE kind = 'property.changed'",
          )
          .get(),
      ).toEqual({ n: 7 });
      replacement.child.send({ close: true });
      await replacement.verifyExit(0, null);
    } finally {
      db.close();
    }
  } finally {
    for (const { child } of children) child.kill('SIGKILL');
    await Promise.all(children.map(({ closed }) => closed));
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
