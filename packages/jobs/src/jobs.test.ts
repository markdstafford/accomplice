import { AsyncLocalStorage } from 'node:async_hooks';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationDatabase, WriterGateContention } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  Jobs,
  DestinationWaitElapsed,
  ProviderRetryAfter,
  blocked,
  continueWith,
  defer,
  noDomainGuards,
} from './index.js';
import type {
  DomainGuards,
  JobContext,
  JobEvent,
  JobType,
  WorkerClock,
} from './index.js';

type Payload = { version: number };
const payload = z.strictObject({ version: z.number().int() });

class Clock implements WorkerClock {
  time = 1000;
  readonly alarms = new Map<number, { at: number; run: () => void }>();
  #id = 0;
  now = () => this.time;
  timer(delay: number, run: () => void) {
    const id = ++this.#id;
    this.alarms.set(id, { at: this.time + delay, run });
    return () => {
      this.alarms.delete(id);
    };
  }
  async to(target = this.time): Promise<void> {
    for (let iteration = 0; iteration < 20_000; iteration++) {
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      const next = [...this.alarms].sort(
        (a, b) => a[1].at - b[1].at || a[0] - b[0],
      )[0];
      if (next && next[1].at <= target) {
        this.alarms.delete(next[0]);
        this.time = Math.max(this.time, next[1].at);
        next[1].run();
      } else if (this.time < target) this.time = target;
      else return;
    }
    throw new Error('Worker timer spun');
  }
}

test('relative maintenance wakes use the worker clock and keep the earlier deadline', async () => {
  const { jobs, db, clock, define } = harness();
  const runs: number[] = [];
  define(
    (ctx) => {
      ctx.commitIfCurrent(noDomainGuards, () => {
        runs.push(clock.now());
      });
    },
    { debounceMs: 0, maxWaitMs: 0 },
  );
  const input = {
    type: 'fixture',
    key: 'fixture:expiry',
    payload: { version: 1 },
  };
  db.transaction((tx) => {
    jobs.enqueueAfter(tx, input, 600);
    jobs.enqueueAfter(tx, input, 1200);
  });
  jobs.start();
  await clock.to(1599);
  expect(runs).toEqual([]);
  await clock.to(1600);
  expect(runs).toEqual([1600]);
  const stopped = jobs.stop();
  await clock.to();
  await stopped;
});

test('reserved background turn admits replay before its bounded batch without skipping visible work', async () => {
  const fixture = harness({ tuning: { sharedSlots: 1 } });
  const { jobs, queue, clock, define, events } = fixture;
  const finish: JobType<Payload>['handler'] = (ctx) => {
    ctx.commitIfCurrent(noDomainGuards, () => undefined);
  };
  define(finish, {
    type: 'fixture',
    priorityClass: 'background',
    debounceMs: 0,
    maxWaitMs: 0,
  });
  define(finish, {
    type: 'other',
    priorityClass: 'background',
    debounceMs: 0,
    maxWaitMs: 0,
  });
  define(finish, {
    type: 'backfill',
    priorityClass: 'background',
    debounceMs: 0,
    maxWaitMs: 0,
  });
  define(finish, {
    type: 'normal',
    priorityClass: 'user-visible',
    debounceMs: 0,
    maxWaitMs: 0,
  });
  jobs.reserveBackground(
    ({ type }) =>
      type === 'other' ? 'replay' : type === 'backfill' ? 'work' : undefined,
    2,
  );
  for (let i = 0; i < 6; i++) queue(i, 'fixture', 'regular-' + i);
  queue(1, 'other', 'replay');
  for (let i = 0; i < 3; i++) queue(i, 'backfill', 'building-' + i);
  queue(1, 'normal', 'visible');
  jobs.start();
  await clock.to();
  expect(events.filter((e) => e.event === 'claim').map((e) => e.key)).toEqual([
    'normal:visible',
    'fixture:regular-0',
    'fixture:regular-1',
    'fixture:regular-2',
    'other:replay',
    'backfill:building-0',
    'backfill:building-1',
    'fixture:regular-3',
    'fixture:regular-4',
    'fixture:regular-5',
    'backfill:building-2',
  ]);
  const stopped = jobs.stop();
  await clock.to();
  await stopped;
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const databases: ApplicationDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function harness(options: ConstructorParameters<typeof Jobs>[1] = {}) {
  const clock = new Clock();
  const db = new ApplicationDatabase(':memory:', clock.now);
  databases.push(db);
  db.migrate();
  db.changeLog.registerKind('fixture.changed', {});
  const events: JobEvent[] = [];
  const fatal = { count: 0 };
  const jobs = new Jobs(db, {
    clock,
    random: () => 0,
    log: (event) => {
      events.push(event);
    },
    onFatal: () => {
      fatal.count++;
    },
    syntheticInternalTypes: [
      'fixture',
      'live',
      'slow',
      'other',
      'normal',
      'backfill',
    ],
    ...options,
  });
  const queue = (
    version: number,
    type = 'fixture',
    suffix = 'one',
    priority?: number,
  ) =>
    db.transaction((tx) =>
      jobs.enqueue(tx, {
        type,
        key: type + ':' + suffix,
        payload: { version },
        ...(priority === undefined ? {} : { priority }),
      }),
    );
  const rows = () =>
    db.read((read) =>
      read.all<{
        id: number;
        key: string;
        state: string;
        payload: string;
        run_after: number;
        first_triggered_at: number;
        max_wait_until: number;
        last_trigger_seq: number;
        base_priority: number;
        attempts: number;
        not_before: number;
        last_error: string | null;
        execution_mode: string;
        blocked_reason: string | null;
        current_attempt_id: string | null;
      }>(sql`SELECT * FROM jobs ORDER BY id`),
    );
  const history = () =>
    db.read((read) =>
      read.all<{ outcome: string | null; id: string; error: string | null }>(
        sql`SELECT * FROM job_attempts ORDER BY rowid`,
      ),
    );
  return {
    db,
    jobs,
    clock,
    queue,
    events,
    rows,
    history,
    fatal,
    define: (
      handler: JobType<Payload>['handler'],
      overrides: Partial<JobType<Payload>> = {},
    ) => definition(jobs, handler, overrides),
  };
}

test.each(['SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT'])(
  'retries a claim after %s without spending a job attempt',
  async (code) => {
    const { db, jobs, clock, queue, define, rows, history, fatal } = harness();
    const handled = vi.fn();
    define((ctx) => {
      handled();
      ctx.commitIfCurrent(noDomainGuards, () => {});
    });
    queue(1);
    jobs.start();
    const tx = vi.spyOn(db, 'transaction').mockImplementationOnce(() => {
      throw Object.assign(new Error('database is locked'), { code });
    });
    await clock.to();
    expect(tx).toHaveBeenCalledTimes(1);
    expect(rows()[0]).toMatchObject({ state: 'pending', attempts: 0 });
    expect(history()).toEqual([]);
    expect(handled).not.toHaveBeenCalled();
    await clock.to(clock.time + 9);
    expect(tx).toHaveBeenCalledTimes(1);
    await clock.to(clock.time + 1);
    expect(handled).toHaveBeenCalledOnce();
    expect(rows()[0]).toMatchObject({ state: 'done', attempts: 1 });
    expect(history()).toEqual([
      expect.objectContaining({ outcome: 'committed-current' }),
    ]);
    expect(fatal.count).toBe(0);
    const stopped = jobs.stop();
    await clock.to();
    await stopped;
  },
);

test('bounds retries when every claim is busy', async () => {
  const { db, jobs, clock, queue, define, rows, fatal } = harness();
  const handler = vi.fn();
  define(handler);
  queue(1);
  jobs.start();
  const tx = vi.spyOn(db, 'transaction').mockImplementation(() => {
    throw Object.assign(new Error('database is locked'), {
      code: 'SQLITE_BUSY',
    });
  });
  await clock.to(clock.time + 69);
  expect(tx).toHaveBeenCalledTimes(3);
  expect(fatal.count).toBe(0);
  await clock.to(clock.time + 1);
  expect(tx).toHaveBeenCalledTimes(4);
  expect(fatal.count).toBe(1);
  expect(handler).not.toHaveBeenCalled();
  expect(rows()[0]).toMatchObject({ state: 'pending', attempts: 0 });
});

test('retries a busy finalization without replaying the handler', async () => {
  const { db, jobs, clock, queue, define, rows, history, fatal } = harness();
  const handler = vi.fn(() => {
    vi.spyOn(db, 'transaction').mockImplementationOnce(() => {
      throw Object.assign(new Error('database is locked'), {
        code: 'SQLITE_BUSY',
      });
    });
    return blocked('fixture-access-check');
  });
  define(handler);
  queue(1);
  jobs.start();
  await clock.to();
  expect(rows()[0]).toMatchObject({ state: 'running' });
  await clock.to(clock.time + 10);
  expect(handler).toHaveBeenCalledOnce();
  expect(rows()[0]).toMatchObject({ state: 'blocked', attempts: 0 });
  expect(history()).toEqual([expect.objectContaining({ outcome: 'blocked' })]);
  expect(fatal.count).toBe(0);
  const stopped = jobs.stop();
  await clock.to();
  await stopped;
});

function definition(
  jobs: Jobs,
  handler: JobType<Payload>['handler'],
  overrides: Partial<JobType<Payload>> = {},
) {
  jobs.defineJobType({
    type: 'fixture',
    payload,
    handler,
    debounceMs: 0,
    maxWaitMs: 0,
    priorityClass: 'normal',
    retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 0 },
    onLeaseExpired: 'reclaim',
    ...overrides,
  });
}

const done = (ctx: JobContext) => ctx.commitIfCurrent(noDomainGuards, () => {});
const changed = {
  kind: 'fixture.changed',
  subjectKind: 'fixture',
  subjectId: 'one',
  data: {},
};

test('enqueue validates types, payloads, scoped ownership, and rolls back the producer and wake', async () => {
  const h = harness();
  let called = 0;
  h.define((ctx) => {
    called++;
    done(ctx);
  });
  expect(() => h.define(() => {})).toThrow();
  expect(() =>
    h.define(() => {}, {
      type: 'unregistered',
      onLeaseExpired: 'reconcile-only',
    }),
  ).toThrow();
  expect(() =>
    h.define(() => {}, { type: 'unregistered', debounceMs: -1 }),
  ).toThrow();
  const input = {
    type: 'fixture',
    key: 'fixture:one',
    payload: { version: 1 },
  };
  const other = harness();
  other.db.transaction((tx) =>
    expect(() => h.jobs.enqueue(tx, input)).toThrow('live transaction'),
  );
  h.jobs.start();
  await h.clock.to();
  expect(h.clock.alarms.size).toBe(0);
  expect(() =>
    h.db.transaction((tx) => {
      expect(() => h.jobs.enqueue(tx, { ...input, type: 'unknown' })).toThrow();
      expect(() =>
        h.jobs.enqueue(tx, {
          ...input,
          payload: { version: 1, text: 'invalid' },
        }),
      ).toThrow();
      expect(() => h.jobs.enqueue(tx, { ...input, priority: 99 })).toThrow();
      tx.recordChange(changed);
      h.jobs.enqueue(tx, input);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(h.clock.alarms.size).toBe(0);
  expect(h.db.changeLog.head()).toBe(0);
  expect(h.rows()).toEqual([]);
  expect(called).toBe(0);
});

test.each([
  { triggers: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], times: [14] },
  { triggers: [0, 1, 2, 3, 4, 10, 11, 12, 13, 14], times: [9, 19] },
])('debounce: $times', async ({ triggers, times }) => {
  const h = harness();
  const started: number[] = [];
  h.define(
    (ctx) => {
      started.push(h.clock.now());
      done(ctx);
    },
    { debounceMs: 5000, maxWaitMs: 60_000 },
  );
  h.jobs.start();
  const t0 = h.clock.now();
  for (const i of triggers) {
    await h.clock.to(t0 + i * 1000);
    h.queue(i, 'fixture', 'one', i === 0 ? 5 : 1);
  }
  await h.clock.to(t0 + 125_000);
  expect(started).toEqual(times.map((t) => t0 + 1000 * t));
  expect(h.rows()[0]).toMatchObject({
    first_triggered_at: t0,
    max_wait_until: t0 + 60_000,
    base_priority: 5,
  });
});

test('continuous triggers during slow runs open new deadlines without overlapping the key', async () => {
  const h = harness({ tuning: { sharedSlots: 2 } });
  const first = gate();
  const second = gate();
  const t0 = h.clock.now();
  const at = (seconds: number) => t0 + seconds * 1000;
  const started: [number, number][] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  h.define(
    async (ctx, { version }) => {
      started.push([h.clock.now(), version]);
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      try {
        if (version === 59) await first.promise;
        done(ctx);
        // Hold the handler past its publication. Only the local gate remains.
        if (version === 119) await second.promise;
      } finally {
        inFlight--;
      }
    },
    { debounceMs: 5000, maxWaitMs: 60_000 },
  );
  async function trigger(from: number, through: number) {
    for (let second = from; second <= through; second++) {
      await h.clock.to(at(second));
      h.queue(second);
    }
    await h.clock.to();
  }

  h.jobs.start();
  await trigger(0, 90);
  expect(started).toEqual([[at(60), 59]]);
  expect(h.rows()[1]).toMatchObject({
    state: 'pending',
    first_triggered_at: at(60),
    max_wait_until: at(120),
    run_after: at(95),
  });
  first.release();
  await trigger(91, 119);
  expect(started).toEqual([[at(60), 59]]);
  expect(h.rows()[1]).toMatchObject({ run_after: at(120) });

  await trigger(120, 190);
  expect(started).toEqual([
    [at(60), 59],
    [at(120), 119],
  ]);
  expect(h.rows()[1]).toMatchObject({ state: 'done' });
  expect(h.rows()[2]).toMatchObject({
    state: 'pending',
    first_triggered_at: at(120),
    max_wait_until: at(180),
    run_after: at(180),
    payload: '{"version":190}',
  });
  expect(inFlight).toBe(1);

  second.release();
  await h.clock.to();
  expect(started).toEqual([
    [at(60), 59],
    [at(120), 119],
    [at(190), 190],
  ]);
  expect(maxInFlight).toBe(1);
  expect(inFlight).toBe(0);
  expect(h.history().map(({ outcome }) => outcome)).toEqual(
    Array.from({ length: 3 }, () => 'committed-current'),
  );
});

test('renewal never revives an expired lease; the gate outlives old I/O', async () => {
  const h = harness({ tuning: { leaseMs: 40, renewMs: 10, abortGraceMs: 50 } });
  const wait = gate();
  const started: string[] = [];
  const outcomes: string[] = [];
  let oldSignal!: AbortSignal;
  h.jobs.defineDestination('provider', {
    ratePerSecond: 1000,
    burst: 1,
    maxInFlight: 1,
  });
  h.define(async (ctx, { version }) => {
    started.push(ctx.job.attemptId);
    if (version === 1) {
      oldSignal = ctx.signal;
      try {
        await ctx.call('provider', () => wait.promise);
      } catch {
        /* canceled */
      }
    }
    outcomes.push(
      ctx.commitIfCurrent(noDomainGuards, () => {
        expect(version).toBe(2);
      }),
    );
  });
  h.jobs.start();
  h.queue(1);
  await h.clock.to(1020);
  expect(
    h.db.read((read) => read.get(sql`SELECT lease_expires_at FROM jobs`)),
  ).toEqual({ lease_expires_at: 1060 });
  h.queue(2);
  h.clock.time = 1060;
  await h.clock.to();
  expect(started).toHaveLength(1);
  expect(oldSignal.aborted).toBe(true);
  wait.release();
  await h.clock.to();
  expect(started).toHaveLength(2);
  expect(new Set(started).size).toBe(2);
  expect(outcomes).toEqual(['rejected-lease', 'committed-current']);
  expect(h.history().map((x) => x.outcome)).toEqual([
    'lease-expired-retry',
    'committed-current',
  ]);
  expect(h.rows()[0]).toMatchObject({ state: 'done', last_error: 'coalesced' });
  expect(h.rows()[1]).toMatchObject({ attempts: 1, state: 'done' });
});

test('safe retry backs off with bounded jitter and never policy dies once', async () => {
  const h = harness({ random: () => 1 });
  const starts: number[] = [];
  h.define(
    () => {
      starts.push(h.clock.now());
      throw new Error('private provider text');
    },
    { retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 10 } },
  );
  h.define(
    () => {
      throw new Error('another private error');
    },
    { type: 'other', retry: { kind: 'never' } },
  );
  h.jobs.start();
  h.queue(1);
  h.queue(1, 'other');
  await h.clock.to(1100);
  expect(starts).toEqual([1000, 1012, 1037]);
  expect(
    h
      .rows()
      .map(({ state, attempts, last_error }) => [state, attempts, last_error]),
  ).toEqual([
    ['dead', 3, 'handler-failed'],
    ['dead', 1, 'handler-failed'],
  ]);
  expect(JSON.stringify([h.history(), h.events])).not.toContain('private');
});

test('reclaim marks a never-retry job dead on lease expiry without replay', async () => {
  const h = harness({ tuning: { leaseMs: 40, renewMs: 10 } });
  const wait = gate();
  let calls = 0;
  h.define(
    async (ctx) => {
      calls++;
      await wait.promise;
      done(ctx);
    },
    { retry: { kind: 'never' }, onLeaseExpired: 'reclaim' },
  );
  h.jobs.start();
  h.queue(1);
  await h.clock.to();
  expect(calls).toBe(1);
  expect(h.rows()[0]).toMatchObject({ state: 'running', attempts: 1 });

  h.clock.time += 40; // Stall the worker past renewal, exactly to expiry.
  await h.clock.to();
  expect(h.rows()[0]).toMatchObject({
    state: 'dead',
    attempts: 1,
    current_attempt_id: null,
    last_error: 'lease-expired',
  });
  wait.release();
  await h.clock.to(h.clock.now() + 1000);
  expect(calls).toBe(1);
  expect(h.history().map(({ outcome }) => outcome)).toEqual([
    'lease-expired-dead',
  ]);
});

test('reconcile-only survives another crash without merging the fresh successor', async () => {
  const h = harness();
  function interrupted(id: number, attempt: string) {
    h.db.transaction(({ db }) => {
      db.run(sql`UPDATE jobs SET state='running', blocked_reason=NULL, attempts=1,
        current_attempt_id=${attempt}, lease_expires_at=900000 WHERE id=${id}`);
      db.run(
        sql`INSERT INTO job_attempts(id, job_id, started) VALUES (${attempt}, ${id}, 0)`,
      );
    });
  }
  const executions: string[] = [];
  const reconcile = (ctx: JobContext, { version }: Payload) => {
    executions.push('reconcile-' + version);
    done(ctx);
  };
  h.define(() => {}, {
    retry: { kind: 'never' },
    onLeaseExpired: 'reconcile-only',
    reconcile,
  });
  const id = h.queue(1);
  interrupted(id, 'first');
  h.queue(2);
  h.jobs.start();
  expect(h.rows()[0]).toMatchObject({ execution_mode: 'reconcile' });
  interrupted(id, 'second');
  const replacement = new Jobs(h.db, {
    clock: h.clock,
    syntheticInternalTypes: ['fixture'],
  });
  definition(
    replacement,
    (ctx, { version }) => {
      executions.push('handler-' + version);
      done(ctx);
    },
    { retry: { kind: 'never' }, onLeaseExpired: 'reconcile-only', reconcile },
  );
  const stopped = h.jobs.stop();
  await h.clock.to();
  await stopped;
  replacement.start();
  await h.clock.to();
  expect(executions).toEqual(['reconcile-1', 'handler-2']);
  expect(h.history().map((x) => x.outcome)).toEqual([
    'lease-expired-reconcile',
    'lease-expired-reconcile',
    'committed-current',
    'committed-current',
  ]);
});

test('domain guards reject access or supersession, and stale publication creates a fresh window', async () => {
  const h = harness();
  h.db.transaction(({ db }) => {
    db.run(
      sql`CREATE TABLE fixture_state (access INTEGER, version INTEGER, latest INTEGER)`,
    );
    db.run(sql`INSERT INTO fixture_state VALUES (1, 1, 0)`);
    db.run(sql`CREATE TABLE fixture_results (version INTEGER, stale INTEGER)`);
  });
  const wait = gate();
  const checks: string[] = [];
  const outcomes: string[] = [];
  h.define(
    async (ctx, { version }) => {
      const evidence = ctx.read((read) =>
        read.get<{ version: number }>(sql`SELECT version FROM fixture_state`),
      )!;
      if (version <= 3) await wait.promise;
      const guards: DomainGuards = {
        accessIntact(read) {
          checks.push('access-' + version);
          return (
            version !== 1 ||
            !!read.get<{ access: number }>(
              sql`SELECT access FROM fixture_state`,
            )!.access
          );
        },
        notSuperseded(read) {
          checks.push('newer-' + version);
          return (
            version !== 2 ||
            read.get<{ latest: number }>(sql`SELECT latest FROM fixture_state`)!
              .latest <= version
          );
        },
        inputsUnchanged(read) {
          checks.push('input-' + version);
          return (
            version !== 3 ||
            read.get<{ version: number }>(
              sql`SELECT version FROM fixture_state`,
            )!.version === evidence.version
          );
        },
      };
      outcomes.push(
        ctx.commitIfCurrent(guards, (tx, { stale }) => {
          tx.db.run(
            sql`INSERT INTO fixture_results VALUES (${version}, ${Number(stale)})`,
          );
          tx.recordChange(changed);
        }),
      );
      if (version === 4) throw new Error('after completion');
    },
    { type: 'guarded', debounceMs: 5, maxWaitMs: 50 },
  );
  h.jobs.start();
  for (const version of [1, 2, 3, 4])
    h.queue(version, 'guarded', String(version));
  await h.clock.to(1005);
  h.db.transaction(({ db }) =>
    db.run(sql`UPDATE fixture_state SET access=0, version=2, latest=3`),
  );
  wait.release();
  await h.clock.to(1005);
  expect(outcomes).toEqual([
    'rejected-access',
    'rejected-superseded',
    'committed-stale',
    'committed-current',
  ]);
  expect(checks).toEqual([
    'access-1',
    'access-2',
    'newer-2',
    'access-3',
    'newer-3',
    'input-3',
    'access-4',
    'newer-4',
    'input-4',
  ]);
  expect(h.rows().at(-1)).toMatchObject({
    key: 'guarded:3',
    payload: '{"version":3}',
    attempts: 0,
    state: 'pending',
    first_triggered_at: 1005,
    run_after: 1010,
    max_wait_until: 1055,
    not_before: 0,
  });
  expect(
    h.db.read((read) =>
      read.all(sql`SELECT * FROM fixture_results ORDER BY version`),
    ),
  ).toEqual([
    { version: 3, stale: 1 },
    { version: 4, stale: 0 },
  ]);
  expect(h.db.changeLog.head()).toBe(2);
  await h.clock.to(1010);
  expect(outcomes.at(-1)).toBe('committed-current');
  expect(h.rows().filter(({ state }) => state !== 'done')).toEqual([]);
});

test('publication rollback and the internal no-guards allowlist', async () => {
  const h = harness();
  h.define(
    (ctx) => {
      ctx.commitIfCurrent(noDomainGuards, (tx) => {
        tx.recordChange(changed);
        h.jobs.enqueue(tx, {
          type: 'fixture',
          key: 'fixture:other',
          payload: { version: 2 },
        });
        return continueWith({ invalid: true });
      });
    },
    { retry: { kind: 'never' } },
  );
  h.define(
    (ctx) => {
      ctx.commitIfCurrent(noDomainGuards, (tx) => {
        tx.recordChange(changed);
      });
    },
    { type: 'guarded', retry: { kind: 'never' } },
  );
  h.jobs.start();
  h.queue(1);
  h.queue(1, 'guarded');
  await h.clock.to();
  expect(h.rows().map((x) => x.state)).toEqual(['dead', 'dead']);
  expect(h.history().map((x) => x.outcome)).toEqual(['dead', 'dead']);
  expect(h.db.changeLog.head()).toBe(0);
});

test('stale publication preserves a successor written in the callback instead of continuing', async () => {
  const h = harness();
  const guards = {
    accessIntact: () => true,
    notSuperseded: () => true,
    inputsUnchanged: () => false,
  };
  h.define(
    (ctx) => {
      ctx.commitIfCurrent(guards, (tx, { stale }) => {
        expect(stale).toBe(true);
        h.jobs.enqueue(tx, {
          type: 'fixture',
          key: 'fixture:one',
          payload: { version: 2 },
          priority: 7,
        });
        return continueWith({ version: 5 });
      });
    },
    { debounceMs: 5, maxWaitMs: 50 },
  );
  h.jobs.start();
  h.queue(1);
  await h.clock.to(1005);
  expect(h.rows().at(-1)).toMatchObject({
    payload: '{"version":2}',
    base_priority: 7,
    first_triggered_at: 1005,
    run_after: 1010,
    last_trigger_seq: 2,
  });
});

test('targeted unblock is atomic, coalesces newer payloads, and does not miss a concurrent block', async () => {
  const h = harness();
  const racing = gate();
  let setup = false;
  const reason = 'needs-setup:route:summary';
  h.define(
    async (ctx, { version }) => {
      if (version === 4) return blocked('needs-setup:other');
      if (version === 3 && !setup) {
        await racing.promise;
        return blocked(reason);
      }
      if (!setup) return blocked(reason);
      done(ctx);
    },
    { retry: { kind: 'never' } },
  );
  h.jobs.start();
  h.queue(1, 'fixture', 'one', 8);
  h.queue(2, 'fixture', 'two');
  h.queue(3, 'fixture', 'race');
  h.queue(4, 'fixture', 'other');
  await h.clock.to();
  expect(h.rows().map(({ state }) => state)).toEqual([
    'blocked',
    'blocked',
    'running',
    'blocked',
  ]);
  expect(() =>
    h.db.transaction((tx) => {
      h.jobs.unblock(tx, reason);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(
    h
      .rows()
      .slice(0, 2)
      .map(({ state }) => state),
  ).toEqual(['blocked', 'blocked']);
  h.db.transaction((tx) => {
    h.jobs.enqueue(tx, {
      type: 'fixture',
      key: 'fixture:one',
      payload: { version: 9 },
    });
    h.jobs.unblock(tx, reason);
  });
  setup = true;
  racing.release();
  await h.clock.to();
  expect(h.rows().map(({ state, attempts }) => [state, attempts])).toEqual([
    ['done', 1],
    ['done', 1],
    ['done', 1],
    ['blocked', 0],
  ]);
  expect(h.rows()[0]).toMatchObject({
    payload: '{"version":9}',
    base_priority: 8,
  });
  expect(
    h.history().filter(({ outcome }) => outcome === 'blocked'),
  ).toHaveLength(3);
  expect(h.events).toContainEqual(
    expect.objectContaining({
      event: 'block',
      outcome: 'recheck',
      reason,
    }),
  );
});

test('a racing successor and unrelated wake park once until the matching transition', async () => {
  const h = harness();
  const beforePark = gate();
  const started: number[] = [];
  let ready = false;
  const reason = 'fixture:source-held';
  h.define(
    async (ctx, { version }) => {
      started.push(version);
      if (version === 1) await beforePark.promise;
      if (!ready) return blocked(reason);
      done(ctx);
    },
    { retry: { kind: 'never' } },
  );
  h.jobs.start();
  const first = h.queue(1);
  await h.clock.to();
  const latest = h.queue(2);
  expect(latest).not.toBe(first);
  h.db.transaction((tx) => h.jobs.unblock(tx, 'fixture:unrelated'));
  beforePark.release();
  await h.clock.to();
  expect(started).toEqual([1]);
  expect(h.rows()[1]).toMatchObject({
    state: 'blocked',
    blocked_reason: reason,
  });
  expect(h.events).toContainEqual(
    expect.objectContaining({
      event: 'block',
      outcome: 'parked',
      reason,
    }),
  );
  const frozen = h.rows();
  expect(h.queue(2)).toBe(latest);
  expect(h.rows()).toEqual(frozen);
  expect(h.queue(3)).toBe(latest);
  await h.clock.to(50_000);
  expect(started).toEqual([1]);
  ready = true;
  h.db.transaction((tx) => {
    h.jobs.unblock(tx, reason, 500);
    h.jobs.unblock(tx, reason, 500);
  });
  await h.clock.to(50_499);
  expect(started).toEqual([1]);
  await h.clock.to(50_500);
  expect(started).toEqual([1, 3]);
  expect(h.rows().map(({ state }) => state)).toEqual(['done', 'done']);
});

test.each([false, true])(
  'deferral survives later triggers (successor=%s)',
  async (successor) => {
    const h = harness();
    const wait = gate();
    const starts: number[] = [];
    h.define(
      async (ctx, { version }) => {
        starts.push(h.clock.now());
        if (version === 1) {
          await wait.promise;
          return defer(1030);
        }
        done(ctx);
      },
      { retry: { kind: 'never' } },
    );
    h.jobs.start();
    h.queue(1);
    await h.clock.to();
    if (successor) h.queue(2);
    wait.release();
    await h.clock.to();
    expect(h.rows().at(-1)).toMatchObject({
      state: 'pending',
      attempts: 0,
      not_before: 1030,
    });
    h.queue(3);
    await h.clock.to(1029);
    expect(starts).toEqual([1000]);
    await h.clock.to(1030);
    expect(starts).toEqual([1000, 1030]);
    expect(h.history().map(({ outcome }) => outcome)).toEqual([
      'deferred',
      'committed-current',
    ]);
  },
);

test('reserved live admission and slots work under shared admission pressure', async () => {
  const h = harness({ tuning: { sharedSlots: 1, sharedAdmission: 2 } });
  const call = gate();
  const slot = gate();
  const started: string[] = [];
  h.jobs.defineDestination('slow', {
    ratePerSecond: 1,
    burst: 1,
    maxInFlight: 1,
  });
  h.define(
    async (ctx, { version }) => {
      started.push('background-' + version);
      if (version === 1) await ctx.call('slow', () => call.promise);
      else if (version === 2) await slot.promise;
      done(ctx);
    },
    { priorityClass: 'background' },
  );
  h.define(
    (ctx) => {
      started.push('live');
      done(ctx);
    },
    { type: 'live', priorityClass: 'live' },
  );
  h.jobs.start();
  h.queue(1, 'fixture', 'one');
  await h.clock.to();
  h.queue(2, 'fixture', 'two');
  await h.clock.to();
  h.queue(3, 'fixture', 'three', 9);
  h.queue(1, 'live');
  await h.clock.to();
  expect(started).toEqual(['background-1', 'background-2', 'live']);
  expect(h.rows().find((row) => row.key === 'live:one')?.state).toBe('done');
  slot.release();
  call.release();
  await h.clock.to();
  expect(started).toEqual([
    'background-1',
    'background-2',
    'live',
    'background-3',
  ]);
});

test.each(['live', 'normal'] as const)(
  'uncapped aging bounds eligible background under fresh %s load',
  async (load) => {
    const h = harness({ tuning: { sharedSlots: 1, agingStepMs: 2 } });
    let occupied = gate();
    const reserve = gate();
    const maxUnitMs = 3;
    const t0 = 1000;
    let backgroundAt = Infinity;
    const contenders: number[] = [];
    h.define(
      async (ctx) => {
        await occupied.promise;
        done(ctx);
      },
      { type: 'slow' },
    );
    h.define(
      async (ctx) => {
        await reserve.promise;
        done(ctx);
      },
      { type: 'live', priorityClass: 'live' },
    );
    h.define(
      async (ctx) => {
        contenders.push(h.clock.now());
        await occupied.promise;
        done(ctx);
      },
      { type: 'normal', priorityClass: load },
    );
    h.define(
      (ctx) => {
        backgroundAt = h.clock.now();
        done(ctx);
      },
      { priorityClass: 'background' },
    );
    h.jobs.start();
    h.queue(1, 'slow');
    await h.clock.to(t0);
    h.queue(1, 'live'); // Occupies the reserve so live load contends in shared capacity.
    await h.clock.to(t0);
    h.queue(1);
    const { bandWidth, minBasePriority, maxBasePriority, agingStepMs } =
      h.jobs.tuning;
    const bound =
      ((load === 'live' ? 3 : 1) * bandWidth +
        maxBasePriority -
        minBasePriority +
        1) *
        agingStepMs +
      maxUnitMs;
    for (
      let time = t0 + maxUnitMs;
      time <= t0 + bound && !Number.isFinite(backgroundAt);
      time += maxUnitMs
    ) {
      await h.clock.to(time);
      h.queue(1, 'normal', String(time), maxBasePriority);
      const old = occupied;
      occupied = gate();
      old.release();
      await h.clock.to(time);
    }
    expect(contenders.length).toBeGreaterThan(1);
    expect(backgroundAt).toBeLessThanOrEqual(t0 + bound);
    occupied.release();
    reserve.release();
    await h.clock.to();
  },
);

test('destinations space calls with independent token buckets, caps and retryAfter', async () => {
  const h = harness({ tuning: { sharedSlots: 1 } });
  const head = gate();
  const calls: [string, number, number][] = [];
  const completions: number[] = [];
  h.jobs.defineDestination('provider', {
    ratePerSecond: 100,
    burst: 2,
    maxInFlight: 1,
  });
  h.jobs.defineDestination('other', {
    ratePerSecond: 1,
    burst: 1,
    maxInFlight: 1,
  });
  h.define(async (ctx, { version }) => {
    const dest = version === 4 ? 'other' : 'provider';
    try {
      await ctx.call(dest, async () => {
        calls.push([dest, version, h.clock.now()]);
        if (version === 1) {
          await head.promise;
          throw new ProviderRetryAfter(20);
        }
      });
    } catch {
      /* This fixture deliberately does not retry. */
    }
    done(ctx);
    completions.push(version);
  });
  h.jobs.start();
  for (const version of [1, 2, 3, 4])
    h.queue(version, 'fixture', String(version));
  await h.clock.to(1005);
  expect(calls).toEqual([
    ['provider', 1, 1000],
    ['other', 4, 1000],
  ]);
  expect(completions).toEqual([4]);
  head.release();
  await h.clock.to(1024);
  expect(calls).toHaveLength(2);
  await h.clock.to(1025);
  expect(calls.slice(2)).toEqual([
    ['provider', 2, 1025],
    ['provider', 3, 1025],
  ]);
  expect(completions).toEqual([4, 1, 2, 3]);
  h.queue(5, 'fixture', '5');
  await h.clock.to(1034);
  expect(calls).toHaveLength(4);
  await h.clock.to(1035);
  expect(calls.at(-1)).toEqual(['provider', 5, 1035]);
});

test('opt-in pre-grant timeout defers only that claim without starting its guard', async () => {
  const h = harness();
  const occupying = gate();
  const granted: number[] = [];
  h.jobs.defineDestination('limited', {
    ratePerSecond: 1000,
    burst: 1,
    maxInFlight: 1,
  });
  h.define(
    async (ctx, { version }) => {
      try {
        await ctx.call(
          'limited',
          () => {
            granted.push(version);
            return version === 1 ? occupying.promise : undefined;
          },
          { waitMs: version === 2 ? 50 : 75, headroomMs: 210, guardMs: 200 },
        );
      } catch (error) {
        if (!(error instanceof DestinationWaitElapsed)) throw error;
        return defer(error.until);
      }
      done(ctx);
    },
    { debounceMs: 0, maxWaitMs: 0 },
  );
  h.jobs.start();
  h.queue(1, 'fixture', 'occupying');
  await h.clock.to();
  const second = h.queue(2, 'fixture', 'times-out');
  h.queue(3, 'fixture', 'next');
  await h.clock.to(1050);
  expect(granted).toEqual([1]);
  expect(h.rows().find(({ id }) => id === second)).toMatchObject({
    state: 'pending',
    attempts: 0,
    not_before: 2050,
  });
  occupying.release();
  await h.clock.to();
  expect(granted).toEqual([1, 3]);
  await h.clock.to(2050);
  expect(granted).toEqual([1, 3, 2]);
  const stopped = h.jobs.stop();
  await h.clock.to();
  await stopped;
});

test('a destination wait releases the shared slot and handlers only write through publication', async () => {
  const h = harness({ tuning: { sharedSlots: 1 } });
  const call = gate();
  const handler = new AsyncLocalStorage<{
    version: number;
    publishing: boolean;
  }>();
  const transaction = h.db.transaction.bind(h.db);
  const handlerWrites: [number, boolean][] = [];
  let openWrites = 0;
  let destinationWrites: number | undefined;
  vi.spyOn(h.db, 'transaction').mockImplementation((fn) => {
    const scope = handler.getStore();
    if (scope) handlerWrites.push([scope.version, scope.publishing]);
    openWrites++;
    try {
      return transaction(fn);
    } finally {
      openWrites--;
    }
  });

  h.jobs.defineDestination('slow', {
    ratePerSecond: 1,
    burst: 1,
    maxInFlight: 1,
  });
  h.define((ctx, { version }) => {
    const scope = { version, publishing: false };
    return handler.run(scope, async () => {
      expect(ctx).not.toHaveProperty('transaction');
      expect(ctx.read((db) => db.get(sql`SELECT 1 AS readable`))).toEqual({
        readable: 1,
      });
      if (version === 1) {
        await ctx.call('slow', () => {
          destinationWrites = openWrites;
          return call.promise;
        });
      }
      scope.publishing = true;
      try {
        expect(done(ctx)).toBe('committed-current');
      } finally {
        scope.publishing = false;
      }
    });
  });
  h.jobs.start();
  h.queue(1, 'fixture', 'waiting');
  await h.clock.to();
  expect(destinationWrites).toBe(0);
  expect(openWrites).toBe(0);
  expect(handlerWrites).toEqual([]);

  h.queue(2, 'fixture', 'unrelated');
  await h.clock.to();
  expect(h.rows().map(({ state }) => state)).toEqual(['running', 'done']);
  expect(openWrites).toBe(0);
  expect(handlerWrites).toEqual([[2, true]]);

  call.release();
  await h.clock.to();
  expect(h.rows().map(({ state }) => state)).toEqual(['done', 'done']);
  expect(handlerWrites).toEqual([
    [2, true],
    [1, true],
  ]);
  expect(openWrites).toBe(0);
});

test('100 durable backfill units yield and a newer trigger resumes from the saved checkpoint', async () => {
  const h = harness({ tuning: { sharedSlots: 1 } });
  h.db.transaction(({ db }) => {
    db.run(sql`CREATE TABLE batches (unit INTEGER PRIMARY KEY)`);
    db.run(sql`CREATE TABLE checkpoint (last_unit INTEGER NOT NULL)`);
    db.run(sql`INSERT INTO checkpoint VALUES (0)`);
  });
  const fifth = gate();
  const request = z.enum(['initial', 'continuation', 'refresh']);
  const starts: { request: z.infer<typeof request>; after: number }[] = [];
  const liveAt: number[] = [];
  const checkpoint = sql`SELECT last_unit FROM checkpoint`;
  h.jobs.defineJobType({
    type: 'backfill',
    payload: z.strictObject({ request }),
    debounceMs: 0,
    maxWaitMs: 0,
    priorityClass: 'background',
    retry: { kind: 'never' },
    onLeaseExpired: 'reclaim',
    async handler(ctx, { request }) {
      const { last_unit: after } = ctx.read((db) =>
        db.get<{ last_unit: number }>(checkpoint),
      )!;
      starts.push({ request, after });
      const unit = after + 1;
      if (unit === 5) await fifth.promise;
      ctx.commitIfCurrent(noDomainGuards, (tx) => {
        tx.db.run(sql`INSERT INTO batches VALUES (${unit})`);
        tx.db.run(sql`UPDATE checkpoint SET last_unit = ${unit}`);
        if (unit < 100) return continueWith({ request: 'continuation' });
      });
    },
  });
  h.define(
    (ctx) => {
      liveAt.push(
        ctx.read((db) => db.get<{ last_unit: number }>(checkpoint))!.last_unit,
      );
      done(ctx);
    },
    { type: 'live', priorityClass: 'live' },
  );
  const trigger = (request: 'initial' | 'refresh') =>
    h.db.transaction((tx) =>
      h.jobs.enqueue(tx, {
        type: 'backfill',
        key: 'backfill:one',
        payload: { request },
      }),
    );

  h.jobs.start();
  trigger('initial');
  await h.clock.to();
  expect(starts).toHaveLength(5);
  expect(h.db.read((db) => db.get(checkpoint))).toEqual({ last_unit: 4 });
  trigger('refresh'); // Independent producer; no next cursor in the payload.
  h.queue(1, 'live');
  await h.clock.to();
  expect(liveAt).toEqual([4]);
  expect(h.rows().find(({ state }) => state === 'pending')).toMatchObject({
    key: 'backfill:one',
    payload: '{"request":"refresh"}',
  });

  fifth.release();
  await h.clock.to();
  expect(starts[5]).toEqual({ request: 'refresh', after: 5 });
  expect(starts.map(({ after }) => after)).toEqual(
    Array.from({ length: 100 }, (_, i) => i),
  );
  expect(
    h.db.read((read) => read.all(sql`SELECT unit FROM batches ORDER BY unit`)),
  ).toEqual(Array.from({ length: 100 }, (_, i) => ({ unit: i + 1 })));
  expect(h.db.read((db) => db.get(checkpoint))).toEqual({ last_unit: 100 });
  expect(
    h.history().filter(({ outcome }) => outcome === 'committed-current'),
  ).toHaveLength(101);
});

test('the installed queue upgrade preserves the newest obligation and attempt history', () => {
  const db = new ApplicationDatabase(':memory:');
  databases.push(db);
  const previous = mkdtempSync(join(tmpdir(), 'previous-job-schema-'));
  try {
    const source = new URL('../../store/migrations/', import.meta.url);
    const journal = JSON.parse(
      readFileSync(new URL('meta/_journal.json', source), 'utf8'),
    ) as {
      entries: { tag: string }[];
    };
    const beforeParking = journal.entries.findIndex(({ tag }) =>
      tag.startsWith('0029_'),
    );
    expect(beforeParking).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, beforeParking);
    mkdirSync(join(previous, 'meta'));
    writeFileSync(
      join(previous, 'meta/_journal.json'),
      JSON.stringify(journal),
    );
    for (const { tag } of journal.entries)
      copyFileSync(new URL(tag + '.sql', source), join(previous, tag + '.sql'));
    db.migrate(previous);
    db.transaction(({ db }) => {
      db.run(sql`INSERT INTO jobs(type, key, payload, state, execution_mode, priority_class,
        base_priority, run_after, first_triggered_at, max_wait_until, last_trigger_seq,
        not_before, created_at, updated_at, blocked_reason)
        VALUES
        ('fixture','fixture:one','{"version":1}','blocked','handler','normal',3,0,0,0,1,2500,0,0,'hold'),
        ('fixture','fixture:one','{"version":2}','blocked','handler','normal',0,0,0,0,2,0,0,0,'hold'),
        ('fixture','fixture:one','{"version":3}','pending','handler','normal',0,0,0,0,3,0,0,0,NULL),
        ('fixture','fixture:one','{"version":4}','blocked','reconcile','normal',0,0,0,0,4,0,0,0,'hold')`);
      db.run(sql`INSERT INTO job_attempts(id, job_id, started, finished, outcome)
        VALUES('earlier-attempt', 1, 0, 1, 'blocked')`);
    });
    db.migrate();
    expect(
      db.read((read) =>
        read.all(
          sql`SELECT id, state, base_priority, not_before FROM jobs ORDER BY id`,
        ),
      ),
    ).toEqual([
      { id: 1, state: 'done', base_priority: 3, not_before: 2500 },
      { id: 2, state: 'done', base_priority: 0, not_before: 0 },
      { id: 3, state: 'pending', base_priority: 3, not_before: 2500 },
      { id: 4, state: 'blocked', base_priority: 0, not_before: 0 },
    ]);
    expect(
      db.read((read) =>
        read.get(sql`SELECT job_id, outcome FROM job_attempts`),
      ),
    ).toEqual({
      job_id: 1,
      outcome: 'blocked',
    });
  } finally {
    rmSync(previous, { force: true, recursive: true });
  }
});

test('compatibility quarantines incompatible obligations but honors a transactional upgrade', async () => {
  const h = harness();
  const seen: number[] = [];
  h.define((ctx, { version }) => {
    seen.push(version);
    done(ctx);
  });
  const migrated = h.queue(1, 'fixture', 'migrated');
  const unknown = h.queue(2, 'fixture', 'unknown');
  const invalidRunning = h.queue(3, 'fixture', 'running');
  const invalidBlocked = h.queue(4, 'fixture', 'blocked');
  h.queue(5, 'fixture', 'healthy');
  const bad = '{"invalid":"synthetic-private"}';
  h.db.transaction(({ db }) => {
    db.run(
      sql`UPDATE jobs SET payload='{"oldVersion":7}', not_before=1100, attempts=1 WHERE id=${migrated}`,
    );
    // Emulate an installed historical type name, not a production identity change.
    db.run(sql`DROP TRIGGER jobs_identity_immutable`);
    db.run(
      sql`UPDATE jobs SET type='removed.unregistered', payload=${bad} WHERE id=${unknown}`,
    );
    db.run(sql`UPDATE jobs SET payload=${bad}, state='running', current_attempt_id='open',
      attempts=1, lease_expires_at=999999 WHERE id=${invalidRunning}`);
    db.run(
      sql`INSERT INTO job_attempts (id, job_id, started) VALUES ('open', ${invalidRunning}, 0)`,
    );
    db.run(
      sql`UPDATE jobs SET payload=${bad}, state='blocked', blocked_reason='needs-setup' WHERE id=${invalidBlocked}`,
    );
  });
  const folder = mkdtempSync(join(tmpdir(), 'job-upgrade-'));
  try {
    mkdirSync(join(folder, 'meta'));
    writeFileSync(
      join(folder, 'meta/_journal.json'),
      JSON.stringify({
        entries: [{ tag: 'upgrade', when: 9_000_000_000_000 }],
      }),
    );
    writeFileSync(
      join(folder, 'upgrade.sql'),
      `UPDATE jobs SET payload = json_object('version', json_extract(payload, '$.oldVersion')) WHERE id = ${migrated}`,
    );
    h.db.migrate(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  let recovered = false;
  h.jobs.registerRecovery(() => {
    recovered = true;
  });
  h.jobs.start();
  expect(recovered).toBe(true);
  const [old, ...rows] = h.rows();
  expect(old).toMatchObject({
    id: migrated,
    payload: '{"version":7}',
    state: 'pending',
    not_before: 1100,
    attempts: 1,
    last_trigger_seq: 1,
  });
  expect(
    rows
      .slice(0, 3)
      .map(
        ({
          payload,
          state,
          last_error,
          blocked_reason,
          current_attempt_id,
        }) => [payload, state, last_error, blocked_reason, current_attempt_id],
      ),
  ).toEqual([
    [bad, 'dead', 'unknown-job-type', null, null],
    [bad, 'dead', 'invalid-job-payload', null, null],
    [bad, 'dead', 'invalid-job-payload', null, null],
  ]);
  expect(h.history()[0]).toMatchObject({
    id: 'open',
    outcome: 'quarantined',
    error: 'invalid-job-payload',
  });
  expect(JSON.stringify(h.events)).not.toMatch(
    /synthetic-private|removed\.unregistered/,
  );
  await h.clock.to(1100);
  expect(seen).toEqual([5, 7]);
});

test('SQLite enforces job state, claims, foreign keys, attempt history, and partial key uniqueness', () => {
  const h = harness();
  h.define(doneAsHandler);
  const id = h.queue(1);
  const run = (
    statement: Parameters<import('@accomplice/store').WriteDatabase['run']>[0],
  ) => h.db.transaction(({ db }) => db.run(statement));
  expect(() => run(sql`UPDATE jobs SET state='invalid'`)).toThrow();
  expect(() => run(sql`UPDATE jobs SET state='running'`)).toThrow();
  expect(() => run(sql`UPDATE jobs SET state='blocked'`)).toThrow();
  expect(() => run(sql`UPDATE jobs SET attempts=-1`)).toThrow();
  expect(() => run(sql`UPDATE jobs SET payload='not JSON'`)).toThrow();
  expect(() =>
    run(
      sql`INSERT INTO job_attempts(id, job_id, started) VALUES ('bad', 4000, 0)`,
    ),
  ).toThrow();
  expect(() =>
    run(
      sql`INSERT INTO job_attempts(id, job_id, started, finished) VALUES ('bad', ${id}, 0, 1)`,
    ),
  ).toThrow();
  const duplicate = h.queue(2, 'fixture', 'other');
  expect(() =>
    run(sql`UPDATE jobs SET key='fixture:unused' WHERE id=${duplicate}`),
  ).toThrow();
  expect(() =>
    run(sql`INSERT INTO jobs(type, key, payload, state, priority_class, base_priority,
    run_after, first_triggered_at, max_wait_until, last_trigger_seq, not_before, created_at, updated_at, execution_mode)
    SELECT type, key, payload, state, priority_class, base_priority, run_after, first_triggered_at,
      max_wait_until, last_trigger_seq, not_before, created_at, updated_at, execution_mode FROM jobs WHERE id=${id}`),
  ).toThrow();
  run(
    sql`UPDATE jobs SET state='running', current_attempt_id='old', lease_expires_at=1 WHERE id=${id}`,
  );
  const successor = h.queue(3);
  expect(() =>
    run(sql`UPDATE jobs SET state='running', current_attempt_id='new', lease_expires_at=2
    WHERE id=${successor}`),
  ).toThrow();
});
function doneAsHandler(ctx: JobContext) {
  done(ctx);
}

test('shutdown leaves an interrupted claim durable for recovery but does not claim its successor', async () => {
  const h = harness({ tuning: { drainMs: 10, abortGraceMs: 20 } });
  let canceled = false;
  h.define(async (ctx) => {
    await new Promise<void>((resolve) =>
      ctx.signal.addEventListener(
        'abort',
        () => {
          canceled = true;
          resolve();
        },
        { once: true },
      ),
    );
    expect(done(ctx)).toBe('rejected-lease');
  });
  h.jobs.start();
  h.queue(1);
  await h.clock.to();
  h.queue(2);
  const stopping = h.jobs.stop();
  await h.clock.to(1010);
  await stopping;
  expect(canceled).toBe(true);
  expect(h.rows().map(({ state }) => state)).toEqual(['running', 'pending']);
  expect(h.history().map(({ outcome }) => outcome)).toEqual([null]);
  expect(h.fatal.count).toBe(0);
});

test('unsettled destination work fails the worker only after bounded abort grace', async () => {
  const h = harness({ tuning: { destinationMs: 10, abortGraceMs: 20 } });
  const provider = gate();
  let signal!: AbortSignal;
  h.jobs.defineDestination('slow', {
    ratePerSecond: 1,
    burst: 1,
    maxInFlight: 1,
  });
  h.define((ctx) => {
    signal = ctx.signal;
    void ctx.call('slow', () => provider.promise);
  });
  h.jobs.start();
  h.queue(1);
  await h.clock.to(1010);
  expect(signal.aborted).toBe(true);
  expect(h.fatal.count).toBe(0);
  await h.clock.to(1029);
  expect(h.fatal.count).toBe(0);
  await h.clock.to(1030);
  expect(h.fatal.count).toBe(1);
  provider.release();
  await h.clock.to();
});

test('still fences a timed-out provider while lease expiration is busy', async () => {
  const h = harness({ tuning: { destinationMs: 10, abortGraceMs: 20 } });
  const provider = gate();
  const publish = vi.fn();
  let signal!: AbortSignal;
  h.jobs.defineDestination('slow', {
    ratePerSecond: 1,
    burst: 1,
    maxInFlight: 1,
  });
  h.define(
    async (ctx) => {
      signal = ctx.signal;
      await ctx.call('slow', () => provider.promise);
      ctx.commitIfCurrent(noDomainGuards, publish);
    },
    { retry: { kind: 'never' }, onLeaseExpired: 'dead' },
  );
  h.queue(1);
  h.jobs.start();
  await h.clock.to(1009);
  vi.spyOn(h.db, 'transaction').mockImplementationOnce(() => {
    throw Object.assign(new Error('database is locked'), {
      code: 'SQLITE_BUSY',
    });
  });
  await h.clock.to(1010);
  expect(signal.aborted).toBe(true);
  expect(h.rows()[0]?.state).toBe('running');
  provider.release();
  await h.clock.to(1020);
  expect(publish).not.toHaveBeenCalled();
  expect(h.rows()[0]?.state).toBe('dead');
  expect(h.history()).toEqual([
    expect.objectContaining({ outcome: 'lease-expired-dead' }),
  ]);
  expect(h.fatal.count).toBe(0);
  const stopped = h.jobs.stop();
  await h.clock.to();
  await stopped;
});

test('exact keys use parsed payloads and recovery quarantines mismatches', async () => {
  const h = harness();
  const type = 'property.widget.summary';
  const key = 'property:widget:one:summary';
  definition(h.jobs, (ctx) => {
    done(ctx);
  });
  const handles: string[] = [];
  h.jobs.defineJobType({
    type,
    payload: z.strictObject({
      id: z.string().transform((raw) => raw.toLowerCase()),
    }),
    keyFor: ({ id }) => 'property:widget:' + id + ':summary',
    priorityClass: 'user-visible',
    retry: { kind: 'never' },
    debounceMs: 0,
    maxWaitMs: 0,
    onLeaseExpired: 'dead',
    handler(ctx) {
      handles.push(ctx.job.key);
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: () => true,
          inputsUnchanged: () => true,
        },
        () => {},
      );
    },
  });
  const put = (input: { type: string; key: string; payload: unknown }) =>
    h.db.transaction((tx) => h.jobs.enqueue(tx, input));
  expect(() => put({ type, key, payload: { id: 'two' } })).toThrow(
    'Invalid job key',
  );
  expect(() =>
    put({ type, key: 'property:widget:one:others', payload: { id: 'one' } }),
  ).toThrow('Invalid job key');
  expect(() => put({ type: 'fixture', key, payload: { version: 1 } })).toThrow(
    'Invalid job key',
  );
  expect(() =>
    put({ type: 'fixture', key: 'fixture:', payload: { version: 1 } }),
  ).toThrow('Invalid job key');
  expect(h.rows()).toEqual([]);
  const good = put({ type, key, payload: { id: 'ONE' } });
  const tampered = put({
    type,
    key: 'property:widget:bad:summary',
    payload: { id: 'bad' },
  });
  h.db.transaction((tx) =>
    tx.db.run(
      sql`UPDATE jobs SET payload = '{"id":"changed"}' WHERE id = ${tampered}`,
    ),
  );
  h.jobs.start();
  expect(h.rows().find(({ id }) => id === tampered)).toMatchObject({
    state: 'dead',
    last_error: 'invalid-job-payload',
  });
  await h.clock.to();
  expect(h.rows().find(({ id }) => id === good)?.state).toBe('done');
  expect(handles).toEqual([key]);
  expect(h.events.find(({ event }) => event === 'quarantine')).toMatchObject({
    jobId: tampered,
    outcome: 'invalid-job-payload',
  });
});

test('shared custom keys cannot merge types and a successor cannot rewrite an active trigger sequence', async () => {
  const h = harness();
  const wait = gate();
  const key = 'fixture:one';
  const observations: number[] = [];
  h.define(async (ctx, { version }) => {
    observations.push(ctx.job.lastTriggerSeq);
    expect(Object.isFrozen(ctx.job)).toBe(true);
    if (version === 1) {
      await wait.promise;
      observations.push(ctx.job.lastTriggerSeq);
    }
    done(ctx);
  });
  h.define(() => {}, { type: 'other', keyFor: () => key });
  const conflictingEnqueue = () =>
    h.db.transaction((tx) =>
      h.jobs.enqueue(tx, { type: 'other', key, payload: { version: 11 } }),
    );
  h.queue(1);
  expect(conflictingEnqueue).toThrow('Job key belongs to another type');
  h.jobs.start();
  await h.clock.to();
  const claimed = h.rows()[0]!;
  expect(claimed.state).toBe('running');
  expect(conflictingEnqueue).toThrow('Job key belongs to another type');
  h.queue(2);
  const successor = h.rows()[1]!;
  expect(successor.last_trigger_seq).toBe(claimed.last_trigger_seq + 1);
  wait.release();
  await h.clock.to();
  expect(observations).toEqual([
    claimed.last_trigger_seq,
    claimed.last_trigger_seq,
    successor.last_trigger_seq,
  ]);
});

test('terminal wake retention preserves a wake racing an older claim and prunes bounded batches', async () => {
  const h = harness();
  let open!: () => void;
  const barrier = new Promise<void>((resolve) => {
    open = resolve;
  });
  let claims = 0;
  h.define(
    async (ctx) => {
      if (++claims === 1) {
        await barrier;
        return blocked('terminal:guarded');
      }
      done(ctx);
    },
    { debounceMs: 0, maxWaitMs: 0 },
  );
  h.queue(1);
  h.jobs.start();
  await h.clock.to();
  expect(claims).toBe(1);
  h.db.transaction((tx) => {
    h.jobs.retireWake(tx, 'terminal:guarded');
    for (let n = 0; n < 1000; n++)
      h.jobs.retireWake(tx, 'terminal:reason-' + n);
    h.jobs.unblock(tx, 'recurring:live');
    expect(h.jobs.pruneRetiredWakes(tx, 100)).toBe(false);
  });
  open();
  await h.clock.to();
  expect(claims).toBe(2);
  const remaining = () =>
    h.db.read(
      (db) =>
        db.get<{ count: number }>(sql`SELECT count(*) AS count FROM job_wakes`)
          ?.count,
    );
  expect(remaining()).toBe(1002);
  for (let n = 0; n < 10; n++)
    expect(h.db.transaction((tx) => h.jobs.pruneRetiredWakes(tx, 100))).toBe(
      true,
    );
  expect(remaining()).toBe(2);
  expect(h.db.transaction((tx) => h.jobs.pruneRetiredWakes(tx, 100))).toBe(
    false,
  );
  expect(remaining()).toBe(1);
  const stopped = h.jobs.stop();
  await h.clock.to();
  await stopped;
});

test('the best ready model age competes with ordinary work but the live model check takes its place', async () => {
  const { jobs, clock, queue, events, define } = harness({
    tuning: { sharedSlots: 1, agingStepMs: 10 },
  });
  const finish: JobType<Payload>['handler'] = (ctx) => {
    ctx.commitIfCurrent(noDomainGuards, () => {});
  };
  define(finish, {
    type: 'fixture',
    priorityClass: 'background',
    debounceMs: 0,
    maxWaitMs: 0,
  });
  define(finish, {
    type: 'other',
    priorityClass: 'normal',
    debounceMs: 0,
    maxWaitMs: 0,
  });
  define(finish, {
    type: 'normal',
    priorityClass: 'live',
    debounceMs: 0,
    maxWaitMs: 0,
  });
  jobs.orderModelWork({
    snapshot: (_db, rows) => ({
      ranks: new Map(
        rows
          .filter(({ type }) => type === 'fixture')
          .map(({ id, key }) => [
            id,
            {
              address: key,
              live: Number(key.endsWith('new')),
              latest: null,
              step: 1,
            },
          ]),
      ),
    }),
  });
  queue(1, 'fixture', 'aged');
  await clock.to(1250);
  queue(1, 'fixture', 'new');
  queue(1, 'other', 'ordinary-1');
  queue(1, 'other', 'ordinary-2');
  queue(1, 'normal', 'urgent');
  jobs.start();
  await clock.to();
  // Legacy scores at this instant: urgent 30, aged AI 25, ordinary
  // 10, new AI 0. Replacing the model head must not weaken that bid.
  expect(events.filter((e) => e.event === 'claim').map((e) => e.key)).toEqual([
    'normal:urgent',
    'fixture:new',
    'fixture:aged',
    'other:ordinary-1',
    'other:ordinary-2',
  ]);
  const stopped = jobs.stop();
  await clock.to();
  await stopped;
});

test('a saturated model destination leaves only its in-flight check admitted', async () => {
  const { jobs, clock, queue, rows, define } = harness({
    tuning: { sharedSlots: 1, sharedAdmission: 2 },
  });
  const limits = { burst: 1, ratePerSecond: 1, maxInFlight: 1 };
  jobs.defineDestination('stalled', limits);
  jobs.defineDestination('healthy', limits);
  const hold = gate();
  const sends: string[] = [];
  define(
    async (ctx, input) => {
      const name = input.version ? 'healthy' : 'stalled';
      await ctx.call(name, () => {
        sends.push(name);
        return name === 'stalled' ? hold.promise : undefined;
      });
      ctx.commitIfCurrent(noDomainGuards, () => {});
    },
    { debounceMs: 0, maxWaitMs: 0 },
  );
  jobs.orderModelWork({
    snapshot: (_db, rows) => ({
      ranks: new Map(
        rows.map(({ id, key }) => [
          id,
          {
            address: key,
            live: 0,
            latest: key.endsWith('healthy') ? 1 : 2,
            step: 1,
            destination: key.endsWith('healthy') ? 'healthy' : 'stalled',
          },
        ]),
      ),
    }),
  });
  for (let i = 0; i < 10; i++) queue(0, 'fixture', 'stalled-' + i);
  queue(1, 'fixture', 'healthy');
  jobs.start();
  await clock.to();
  expect(sends).toEqual(['stalled', 'healthy']);
  expect(rows().filter((row) => row.state === 'pending')).toHaveLength(9);
  expect(rows().filter((row) => row.attempts > 0)).toHaveLength(2);
  hold.release();
  const stopped = jobs.stop();
  await clock.to();
  await stopped;
});

test('writer permit contention defers a claim and recovers an unstarted publication without repeating external work', async () => {
  const { db, jobs, clock, queue, define, rows, history, fatal } = harness();
  const external = vi.fn();
  const published = vi.fn();
  define(
    (ctx) => {
      external();
      const gate = vi.spyOn(db, 'transaction');
      for (let attempt = 0; attempt < 6; attempt++)
        gate.mockImplementationOnce(() => {
          throw new WriterGateContention();
        });
      ctx.commitIfCurrent(noDomainGuards, published);
    },
    { onLeaseExpired: 'reclaim' },
  );
  queue(1);
  jobs.start();
  vi.spyOn(db, 'transaction').mockImplementationOnce(() => {
    throw new WriterGateContention();
  });
  await clock.to();
  expect(rows()[0]).toMatchObject({ state: 'pending', attempts: 0 });
  expect(history()).toEqual([]);
  expect(external).not.toHaveBeenCalled();
  await clock.to(clock.time + 40);
  expect(external).toHaveBeenCalledTimes(1);
  expect(published).not.toHaveBeenCalled();
  await clock.to(clock.time + 200);
  expect(published).toHaveBeenCalledTimes(1);
  expect(fatal.count).toBe(0);
  expect(rows()[0]).toMatchObject({ state: 'done', attempts: 1 });
  const stop = jobs.stop();
  await clock.to();
  await stop;
});

test.each(['rejected-access', 'rejected-superseded'] as const)(
  '%s reconciles a deferred result without needing another writer permit',
  async (rejection) => {
    const { db, jobs, clock, queue, define, rows, history, fatal } = harness();
    db.transaction((tx) =>
      tx.db.run(sql`CREATE TABLE reconciled (id INTEGER)`),
    );
    const transaction = db.transaction.bind(db);
    let refuse = false;
    const reject = () => {
      // This turn has the permit, but a separate reconciliation save would
      // be refused. Both completion and the follow-up must commit now.
      refuse = true;
      return false;
    };
    const publish = vi.fn();
    const handler = vi.fn((ctx: JobContext) => {
      refuse = true;
      ctx.commitIfCurrent(
        {
          accessIntact: rejection === 'rejected-access' ? reject : () => true,
          notSuperseded:
            rejection === 'rejected-superseded' ? reject : () => true,
          inputsUnchanged: () => true,
          onRejected(tx, outcome) {
            expect(outcome).toBe(rejection);
            expect(jobs.status(tx.db, ctx.job.id)).toBe('done');
            tx.db.run(sql`INSERT INTO reconciled VALUES (${ctx.job.id})`);
          },
        },
        publish,
      );
    });
    define(handler);
    const id = queue(1);
    jobs.start();
    vi.spyOn(db, 'transaction').mockImplementation((write) => {
      if (refuse) throw new WriterGateContention();
      return transaction(write);
    });
    await clock.to();
    expect(rows()[0]?.state).toBe('running');

    refuse = false;
    await clock.to(clock.time + 10);
    expect(refuse).toBe(true);
    expect(rows()[0]?.state).toBe('done');
    expect(history()).toEqual([
      expect.objectContaining({ outcome: rejection }),
    ]);
    expect(db.read((read) => read.all(sql`SELECT id FROM reconciled`))).toEqual(
      [{ id }],
    );
    expect(handler).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
    expect(fatal.count).toBe(0);
    const stop = jobs.stop();
    await clock.to();
    await stop;
  },
);

test.each(['finalization', 'destination timeout'] as const)(
  '%s keeps the running key tracked past the first four contended saves',
  async (stage) => {
    const { db, jobs, clock, queue, define, rows, history, fatal } = harness({
      tuning: { destinationMs: 20, abortGraceMs: 50 },
    });
    const reconcile = vi.fn((ctx: JobContext) => {
      done(ctx);
    });
    const rejected = vi.fn(() => {
      throw new WriterGateContention();
    });
    const handler = vi.fn(async (ctx: JobContext) => {
      const gate = vi.spyOn(db, 'transaction');
      for (let attempt = 0; attempt < 6; attempt++)
        gate.mockImplementationOnce(rejected);
      if (stage === 'destination timeout')
        await ctx.call(
          'fixture',
          (signal) =>
            new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true }),
            ),
        );
      return blocked('fixture-hold');
    });
    jobs.defineDestination('fixture', {
      burst: 1,
      maxInFlight: 1,
      ratePerSecond: 1,
    });
    define(handler, { onLeaseExpired: 'reconcile-only', reconcile });
    queue(1);
    jobs.start();
    await clock.to(1100);
    expect(rejected.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(rows()[0]?.state).toBe('running');
    expect(fatal.count).toBe(0);
    await clock.to(1400);
    expect(handler).toHaveBeenCalledOnce();
    if (stage === 'destination timeout') {
      expect(reconcile).toHaveBeenCalledOnce();
      expect(rows()[0]?.state).toBe('done');
      expect(history()[0]).toMatchObject({
        outcome: 'lease-expired-reconcile',
      });
    } else {
      expect(reconcile).not.toHaveBeenCalled();
      expect(rows()[0]?.state).toBe('blocked');
    }
    expect(fatal.count).toBe(0);
    const stop = jobs.stop();
    await clock.to();
    await stop;
  },
);
