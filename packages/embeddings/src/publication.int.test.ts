import { afterEach, expect, test, vi } from 'vitest';
import { ApplicationDatabase } from '@accomplice/store';
import { localValidator, registerLocalTargetValidator } from '@accomplice/ai';
import { Jobs, type JobEvent } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { Embeddings } from './embeddings.js';
import { EntryStorage } from './storage.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  registerLocalTargetValidator(localValidator);
});

test('recovered embedding work parks until start and does not chase unrelated edits while pending', async () => {
  vi.useFakeTimers();
  let writes = 0;
  const db = new ApplicationDatabase(':memory:', Date.now, {
    beforeWrite: () => {
      writes++;
      return () => {};
    },
  });
  const jobs = new Jobs(db);
  db.migrate();
  db.changeLog.registerKind('fixture.unrelated', {});
  const embeddings = new Embeddings(db, jobs, {
    vectorEnabled: false,
    checkSupport: () => true,
    compute: () => Promise.reject(new Error('No input provider')),
  });
  db.transaction((tx) =>
    jobs.enqueue(tx, {
      type: 'embed.rebuild',
      key: 'embed.rebuild:space:normalized-v2:local',
      payload: { spaceId: 'space:normalized-v2:local' },
    }),
  );
  jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(100);
    expect(
      db.readCommitted((r) =>
        r.get(
          sql`SELECT state, blocked_reason FROM jobs WHERE type = 'embed.rebuild'`,
        ),
      ),
    ).toEqual({
      state: 'blocked',
      blocked_reason: 'embedding-storage-starting',
    });
    expect(db.readCommitted((r) => embeddings.status(r)).rebuild).toMatchObject(
      {
        phase: 'enumerating',
        throughPosition: null,
      },
    );

    embeddings.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(db.readCommitted((r) => embeddings.status(r)).rebuild).toMatchObject(
      {
        phase: 'enumerating',
        throughPosition: null,
      },
    );
    db.transaction((tx) =>
      tx.recordChange({
        kind: 'fixture.unrelated',
        subjectKind: 'fixture',
        subjectId: 'one',
        data: {},
      }),
    );
    const afterEdit = writes;
    await vi.advanceTimersByTimeAsync(100);
    expect(writes).toBe(afterEdit);
  } finally {
    embeddings.close();
    const stopped = jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    db.close();
  }
});

test('an in-flight version invalidated after dispatch writes no entry or coverage', async () => {
  vi.useFakeTimers();
  const db = new ApplicationDatabase(':memory:');
  const events: JobEvent[] = [];
  const jobs = new Jobs(db, { log: (event) => events.push(event) });
  let done!: (value: Float32Array) => void;
  const inFlight = new Promise<Float32Array>((resolve) => {
    done = resolve;
  });
  const compute = vi.fn(() => inFlight);
  const ddl = vi
    .spyOn(EntryStorage.prototype, 'ensure')
    .mockImplementation(() => undefined);
  db.migrate();
  db.changeLog.registerKind('embedding-space.changed', {
    spaceId: 'id',
    status: ['serving', 'retired'],
  });
  registerLocalTargetValidator({
    version: 'fixture',
    check: () => ({ status: 'valid', reason: null }),
  });
  db.transaction(({ db }) => {
    db.run(
      sql`CREATE TABLE sample (version INTEGER PRIMARY KEY, pos INTEGER NOT NULL)`,
    );
  });
  const embeddings = new Embeddings(db, jobs, {
    vectorEnabled: true,
    checkSupport: () => true,
    compute,
  });
  const ref = { kind: 'topic' as const, id: 'sample' };
  embeddings.inputs.register({
    kind: 'topic',
    changes: {
      upsert: 'fixture.embedding-upsert',
      remove: 'fixture.embedding-remove',
    },
    page(db, pos) {
      const row = db.get<{ version: number }>(
        sql`SELECT version FROM sample WHERE pos <= ${pos} ORDER BY pos DESC LIMIT 1`,
      );
      return {
        inputs: row ? [{ ...ref, version: row.version }] : [],
        next: null,
      };
    },
    versionAt: (db, _id, pos) =>
      db.get<{
        version: number;
      }>(sql`SELECT version FROM sample WHERE pos <= ${pos}
      ORDER BY pos DESC LIMIT 1`)?.version ?? null,
    read(db) {
      const row = db.get<{ version: number }>(
        sql`SELECT version FROM sample ORDER BY pos DESC LIMIT 1`,
      );
      return row
        ? {
            status: 'permitted',
            version: row.version,
            support: [],
            fields: {
              kind: 'topic',
              people: [],
              ...(row.version === 1 && { name: 'Synthetic title' }),
            },
          }
        : { status: 'removed' };
    },
  });
  const write = (version: number) =>
    db.transaction((tx) => {
      const pos = embeddings.changed(tx, ref, 'upsert');
      tx.db.run(sql`INSERT INTO sample VALUES (${version}, ${pos})`);
    });
  write(1);
  embeddings.start();
  jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(500);
    expect(compute).not.toHaveBeenCalled();
    expect(
      db.readCommitted((r) =>
        r.all(sql`SELECT id FROM jobs WHERE type = 'embed'`),
      ),
    ).toEqual([]);
    db.transaction(({ db }) => {
      db.run(
        sql`UPDATE ai_target_checks SET status = 'valid', reason = NULL, validator_version = 'fixture' WHERE revision_id = 'local:normalized-v2:local:2'`,
      );
    });
    embeddings.wake();
    await vi.advanceTimersByTimeAsync(500);
    expect(compute).toHaveBeenCalledTimes(1);
    write(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(db.readCommitted((r) => embeddings.status(r))).toMatchObject({
      serving: null,
      rebuild: { covered: 0, remaining: 1 },
    });
    expect(ddl).not.toHaveBeenCalled();
    done(Float32Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)));
    await vi.advanceTimersByTimeAsync(500);
    expect(
      events.some(
        (event) =>
          event.type === 'embed' && event.outcome === 'committed-stale',
      ),
    ).toBe(true);
    expect(
      db.readCommitted((r) =>
        r.all(sql`SELECT input_version, has_vector FROM embedding_entries`),
      ),
    ).toEqual([{ input_version: 2, has_vector: 0 }]);
    expect(db.readCommitted((r) => embeddings.status(r))).toMatchObject({
      serving: { spaceId: 'space:normalized-v2:local', available: true },
      rebuild: null,
    });
    expect(ddl).not.toHaveBeenCalled();
  } finally {
    embeddings.close();
    done(new Float32Array(1024));
    const stopped = jobs.stop();
    await vi.advanceTimersByTimeAsync(10);
    await stopped;
    db.close();
  }
});

test('settles empty coverage before a model file or vector storage is available', async () => {
  vi.useFakeTimers();
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  db.changeLog.registerKind('embedding-space.changed', {
    spaceId: 'id',
    status: ['serving', 'retired'],
  });
  const jobs = new Jobs(db);
  const compute = vi.fn(() =>
    Promise.reject(new Error('Empty targets cannot dispatch')),
  );
  const ddl = vi.spyOn(EntryStorage.prototype, 'ensure');
  let vectorEnabled = false;
  registerLocalTargetValidator({
    version: 'fixture',
    check: () => ({ status: 'valid', reason: null }),
  });
  const embeddings = new Embeddings(db, jobs, {
    compute,
    vectorEnabled: () => vectorEnabled,
    checkSupport: () => true,
  });
  const ref = { kind: 'unit' as const, id: 'reference-only' };
  let version = 0;
  embeddings.inputs.register({
    kind: 'unit',
    changes: { upsert: 'fixture.empty-upsert', remove: 'fixture.empty-remove' },
    page: () => ({ inputs: [{ ...ref, version }], next: null }),
    versionAt: () => version,
    read: () => ({
      status: 'permitted',
      fields: {
        kind: 'unit',
        fidelity: 'full',
        places: ['launch'],
        messages: [],
      },
      support: [],
      version,
    }),
  });
  db.transaction((tx) => {
    version = embeddings.changed(tx, ref, 'upsert');
  });
  embeddings.start();
  jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(2000);
    expect(compute).not.toHaveBeenCalled();
    expect(
      db.readCommitted((r) =>
        r.get(sql`SELECT input_version, has_vector FROM embedding_entries`),
      ),
    ).toEqual({ input_version: version, has_vector: 0 });
    expect(db.readCommitted((r) => embeddings.status(r))).toMatchObject({
      serving: null,
      rebuild: { phase: 'catching-up', covered: 1, remaining: 0 },
    });
    expect(
      db.readCommitted((r) =>
        r.get(
          sql`SELECT position FROM change_log WHERE kind = 'embedding-space.changed'`,
        ),
      ),
    ).toBeUndefined();
    vectorEnabled = true;
    db.transaction(({ db }) => {
      db.run(
        sql`UPDATE ai_target_checks SET status = 'valid', reason = NULL, validator_version = 'fixture' WHERE revision_id = 'local:normalized-v2:local:2'`,
      );
    });
    embeddings.wake();
    await vi.advanceTimersByTimeAsync(500);
    expect(
      db.readCommitted((r) =>
        embeddings.compareServingUnits(r, ref.id, ref.id),
      ),
    ).toEqual({ status: 'none' });
    expect(compute).not.toHaveBeenCalled();
    expect(ddl).not.toHaveBeenCalled();
  } finally {
    embeddings.close();
    const stopped = jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    db.close();
  }
});
