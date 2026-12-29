import { afterEach, expect, test, vi } from 'vitest';
import { ApplicationDatabase } from '@accomplice/store';
import {
  activeSpaces,
  localValidator,
  registerLocalTargetValidator,
} from '@accomplice/ai';
import { Jobs, type JobEvent } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Embeddings } from './embeddings.js';
import type { InputRef } from './inputs.js';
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

const building = 'space:normalized-v2:local';

test('stored serving inputs signal only committed usable edges across reopen and loss', async () => {
  vi.useFakeTimers();
  registerLocalTargetValidator({
    version: 'fixture',
    check: () => ({ status: 'valid', reason: null }),
  });
  const revision = 'local:normalized-v2:local:2';
  const dir = mkdtempSync(join(tmpdir(), 'serving-readiness-'));
  const file = join(dir, 'embedding.sqlite');
  const published = vi.fn();
  const compute = vi.fn(() =>
    Promise.reject(new Error('Stored vectors need no computation')),
  );
  let refuse = false;
  let ready = false;
  let current: ReturnType<typeof open> | undefined;
  function open() {
    const db = new ApplicationDatabase(file);
    db.migrate();
    db.loadVectorExtension();
    db.changeLog.registerKind('fixture.unrelated', {});
    const embeddings = new Embeddings(db, new Jobs(db), {
      vectorEnabled: () => ready,
      checkSupport: () => true,
      compute,
      published,
      servingReady: ({ db }) => {
        db.run(sql`INSERT INTO readiness_fixture DEFAULT VALUES`);
        if (refuse) throw new Error('Rollback readiness');
      },
    });
    embeddings.inputs.register({
      kind: 'unit',
      changes: { upsert: 'fixture.upsert', remove: 'fixture.remove' },
      page: () => ({ inputs: [], next: null }),
      versionAt: () => 1,
      read: () => ({
        status: 'permitted',
        version: 1,
        support: [],
        fields: {
          kind: 'unit',
          fidelity: 'full',
          places: [],
          messages: [{ text: 'Stored fixture' }],
        },
      }),
    });
    return {
      db,
      embeddings,
      close() {
        embeddings.close();
        db.close();
      },
    };
  }
  const settle = () => vi.advanceTimersByTimeAsync(10);
  const count = () =>
    current!.db.read(
      (db) =>
        db.get<{ n: number }>(sql`SELECT count(*) AS n FROM readiness_fixture`)!
          .n,
    );
  try {
    current = open();
    const storage = new EntryStorage(
      current.embeddings.inputs,
      () => true,
      true,
    );
    current.db.transaction(({ db }) => {
      db.run(sql`CREATE TABLE readiness_fixture (id INTEGER PRIMARY KEY)`);
      db.run(
        sql`UPDATE embedding_spaces SET status = 'serving' WHERE id = ${building}`,
      );
      db.run(sql`UPDATE ai_target_checks SET status = 'valid', reason = NULL,
        validator_version = 'fixture' WHERE revision_id = ${revision}`);
      const vector = Float32Array.from({ length: 1024 }, (_, i) => +(i === 0));
      for (const id of ['left', 'right'])
        storage.put(
          db,
          building,
          revision,
          { id, kind: 'unit', version: 1 },
          [],
          vector,
          1024,
          1,
        );
    });
    current.close();
    current = open();
    current.embeddings.start();
    await settle();
    expect(count()).toBe(0);
    ready = true;
    refuse = true;
    current.embeddings.wake();
    await expect(settle()).rejects.toThrow('Rollback readiness');
    expect(count()).toBe(0);
    refuse = false;
    current.embeddings.wake();
    await settle();
    expect(count()).toBe(1);
    expect(
      current.db.readCommitted((db) =>
        current!.embeddings.compareServingUnits(db, 'left', 'right'),
      ),
    ).toMatchObject({ status: 'ready', score: 1 });
    current.db.transaction((tx) =>
      tx.recordChange({
        kind: 'fixture.unrelated',
        subjectKind: 'fixture',
        subjectId: 'unrelated',
        data: {},
      }),
    );
    current.embeddings.wake();
    await settle();
    expect(count()).toBe(1);

    ready = false;
    current.embeddings.wake();
    await settle();
    expect(count()).toBe(1);
    ready = true;
    current.embeddings.wake();
    await settle();
    expect(count()).toBe(2);

    current.close();
    current = open();
    current.embeddings.start();
    await settle();
    expect(count()).toBe(3);
    current.embeddings.wake();
    await settle();
    expect(count()).toBe(3);
    expect(published).not.toHaveBeenCalled();
    expect(compute).not.toHaveBeenCalled();
  } finally {
    current?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Topic inputs, a compute the test releases, and every announcement made. */
function announcements(named: boolean, refuse = false) {
  vi.useFakeTimers();
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  db.loadVectorExtension();
  db.changeLog.registerKind('embedding-space.changed', {
    spaceId: 'id',
    status: ['serving', 'retired'],
  });
  registerLocalTargetValidator({
    version: 'fixture',
    check: () => ({ status: 'valid', reason: null }),
  });
  // The default clock keeps the real Date.now, which would hold debounced jobs.
  const jobs = new Jobs(db, {
    clock: {
      now: () => Date.now(),
      timer(delay, fn) {
        const handle = setTimeout(fn, delay);
        return () => clearTimeout(handle);
      },
    },
  });
  const serving = (reader: Parameters<typeof activeSpaces>[0]) =>
    activeSpaces(reader).find(({ status }) => status === 'serving')?.id;
  // The input announced, or null for the whole space, and the space that serves
  // by then.
  const announced: [string | null, string | undefined][] = [];
  const waiting = new Map<string, () => void>();
  const embeddings = new Embeddings(db, jobs, {
    vectorEnabled: true,
    checkSupport: () => true,
    published: (tx, ref) => {
      announced.push([ref?.id ?? null, serving(tx.db)]);
      if (refuse) throw new Error('Refused announcement');
    },
    compute: (_ctx, _revision, _text, _guards, { id }) =>
      new Promise((resolve) =>
        waiting.set(id, () =>
          resolve(Float32Array.from({ length: 1024 }, (_, i) => +(i === 0))),
        ),
      ),
  });
  const versions = new Map<string, number>();
  const topic = (id: string): InputRef => ({ kind: 'topic', id });
  embeddings.inputs.register({
    kind: 'topic',
    changes: { upsert: 'fixture.upsert', remove: 'fixture.remove' },
    page: () => ({
      inputs: [...versions].map(([id, version]) => ({ ...topic(id), version })),
      next: null,
    }),
    versionAt: (_db, id) => versions.get(id) ?? null,
    read: (_db, id) => ({
      status: 'permitted',
      version: versions.get(id)!,
      support: [],
      fields: { kind: 'topic', ...(named && { name: 'Title' }) },
    }),
  });
  const settle = () => vi.advanceTimersByTimeAsync(1000);
  return {
    db,
    jobs,
    embeddings,
    announced,
    settle,
    serving: () => db.readCommitted(serving),
    rebuild: () => db.readCommitted((r) => embeddings.status(r)).rebuild,
    change: (id: string) =>
      db.transaction((tx) => {
        versions.set(id, embeddings.changed(tx, topic(id), 'upsert'));
      }),
    /** Accept the model without a log entry, so nothing wakes by itself. */
    enable: () =>
      db.transaction((tx) =>
        tx.db.run(
          sql`UPDATE ai_target_checks SET status = 'valid', reason = NULL, validator_version = 'fixture' WHERE revision_id = 'local:normalized-v2:local:2'`,
        ),
      ),
    land: async (id: string) => {
      const release = waiting.get(id);
      if (!release) throw new Error('No vector is being computed for ' + id);
      waiting.delete(id);
      release();
      await settle();
    },
    async close() {
      embeddings.close();
      for (const release of waiting.values()) release();
      const stopped = jobs.stop();
      await vi.advanceTimersByTimeAsync(10);
      await stopped;
      db.close();
    },
  };
}

test.each([
  ['the first serving space', undefined],
  ['a replacement serving space', 'space:old'],
])('the last vector announces %s once', async (_name, old) => {
  const f = announcements(true);
  try {
    if (old)
      f.db.transaction(({ db }) => {
        db.run(sql`INSERT INTO ai_profile_revisions (id, profile_id, revision_number, name, model, target, settings, created_at_ms)
          SELECT 'local:fixture-old', profile_id, 4, name, 'old-model', target, settings, 0 FROM ai_profile_revisions WHERE id = 'local:normalized-v2:local:2'`);
        db.run(sql`INSERT INTO embedding_spaces (id, identity_key, defining_revision_id, status, created_at_ms)
          VALUES (${old}, 'older-space', 'local:fixture-old', 'serving', 0)`);
        db.run(
          sql`INSERT INTO ai_embedding_space_members (revision_id, space_id) VALUES ('local:fixture-old', ${old})`,
        );
      });
    f.enable();
    f.change('a');
    f.change('b');
    f.embeddings.start();
    f.jobs.start();
    await f.settle();
    // The rebuild has caught up and now waits only for these two vectors.
    expect(f.rebuild()).toMatchObject({ phase: 'catching-up', remaining: 2 });

    await f.land('a');
    expect(f.serving()).toBe(old);
    expect(f.announced).toEqual([]);

    await f.land('b');
    expect(f.serving()).toBe(building);
    expect(f.announced).toEqual([[null, building]]);

    f.change('a');
    await f.settle();
    await f.land('a');
    expect(f.announced).toEqual([
      [null, building],
      ['a', building],
    ]);
  } finally {
    await f.close();
  }
});

test('a space does not serve when its announcement fails', async () => {
  const f = announcements(true, true);
  try {
    f.enable();
    f.change('a');
    f.embeddings.start();
    f.jobs.start();
    await f.settle();
    await f.land('a');
    expect(f.announced).toEqual([[null, building]]);
    expect(f.serving()).toBeUndefined();
  } finally {
    await f.close();
  }
});

test.each(['rebuild job', 'embed job for a covered input'])(
  'a covered space promoted by its %s is announced once',
  async (by) => {
    // Inputs with no text are covered before any model is usable.
    const f = announcements(false);
    try {
      f.change('a');
      f.embeddings.start();
      f.jobs.start();
      await f.settle();
      expect(f.rebuild()).toMatchObject({ phase: 'catching-up', remaining: 0 });
      expect(f.announced).toEqual([]);

      f.enable();
      if (by === 'rebuild job') f.embeddings.wake();
      else
        f.db.transaction((tx) =>
          f.jobs.enqueue(tx, {
            type: 'embed',
            key: 'embed:' + building + ':topic:a',
            payload: { spaceId: building, kind: 'topic', id: 'a' },
          }),
        );
      await f.settle();
      expect(f.serving()).toBe(building);
      expect(f.announced).toEqual([[null, building]]);
    } finally {
      await f.close();
    }
  },
);
