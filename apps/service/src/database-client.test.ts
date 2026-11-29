import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { expect, test } from 'vitest';

const entry = new URL('../dist/database-client.js', import.meta.url).href;
const { DatabaseWorker } = (await import(
  /* @vite-ignore */ entry
)) as typeof import('./database-client.js');

test('the built worker waits for migration, validates writes, and preserves revisions on disk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-worker-'));
  const filename = join(root, 'data.sqlite');
  const writer = new Sqlite(filename, { timeout: 0 });
  writer.pragma('journal_mode = WAL');
  writer.exec('BEGIN IMMEDIATE');
  let worker: InstanceType<typeof DatabaseWorker> | undefined;
  let crashed = false;
  const onExit = () => {
    crashed = true;
  };
  try {
    worker = new DatabaseWorker(
      { filename, composition: 'development' },
      onExit,
    );
    let reported = false;
    void worker.ready.then(() => {
      reported = true;
    });
    // The worker cannot commit until this connection ends its transaction.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reported).toBe(false);
    writer.close();

    expect(await worker.ready).toBeUndefined();
    expect(await worker.probe()).toBe(true);
    expect(await worker.list('missing')).toEqual({
      ok: false,
      code: 'unknown_namespace',
    });
    const value = { enabled: true, credential: { secretRef: 'test' } };
    const expected = {
      ok: true,
      value: {
        namespace: 'dev.test',
        key: 'one',
        value,
        revision: 1,
        updatedAtMs: 32,
      },
    };
    expect(await worker.put('dev.test', 'one', value, 32)).toEqual(expected);
    expect(
      await worker.put(
        'dev.test',
        'one',
        {
          enabled: true,
          credential: 'synthetic-private-value',
        },
        33,
      ),
    ).toEqual({ ok: false, code: 'invalid_config' });
    await worker.close();

    worker = new DatabaseWorker(
      { filename, composition: 'development' },
      onExit,
    );
    expect(await worker.ready).toBeUndefined();
    expect(await worker.list('dev.test')).toEqual({
      ok: true,
      value: [expected.value],
    });
    expect(crashed).toBe(false);
  } finally {
    if (writer.open) writer.close();
    await worker?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the worker distinguishes migration failures from database open failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-worker-'));
  const fail = async (filename: string) => {
    const worker = new DatabaseWorker(
      { filename, composition: 'standard' },
      () => {
        throw new Error(
          'Startup failure should have a stable stage, not a crash',
        );
      },
    );
    const stage = await worker.ready;
    await worker.close();
    return stage;
  };
  try {
    const filename = join(root, 'data.sqlite');
    const db = new Sqlite(filename);
    db.exec('CREATE TABLE config_records (obstruction text)');
    db.close();
    expect(await fail(filename)).toBe('migration');

    const directory = join(root, 'obstruction');
    mkdirSync(directory);
    expect(await fail(directory)).toBe('database');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
