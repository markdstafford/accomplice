import {
  aiEndpointRuntime,
  aiCallIntents,
  aiInputBudgets,
  dispatchTarget,
  resolveTask,
  finishCall,
  readConfiguration,
  startCall,
  type FailureClass,
  type FailureDiagnostics,
} from '@accomplice/ai';
import { Jobs, type WorkerClock } from '@accomplice/jobs';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { describe, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { installGroupingRoute } from './grouping.test-support.js';
import { AiRuntime, callBasis, terminalBudget } from './ai-runtime.js';
import { AiSettlements } from './ai-settlements.js';
import type { CallRequest } from './ai-jobs.js';
import { pruneAiState } from './ai-recover-dead.js';

const failure = (
  failureClass: FailureClass,
  httpStatus: number,
  retryAfterMs: number | null = null,
): FailureDiagnostics => ({
  failureClass,
  httpStatus,
  providerErrorCode: null,
  retryAfterMs,
});

function fixture(file = ':memory:', clock?: WorkerClock) {
  const db = new ApplicationDatabase(file);
  db.migrate();
  db.transaction((tx) => installGroupingRoute(tx));
  const revision = db.read((r) => resolveTask(r, 'grouping-judge').revision);
  if (!revision) throw new Error('Missing fixture revision');
  const target = db.read((r) => dispatchTarget(r, revision));
  if (target.kind !== 'remote') throw new Error('Missing fixture target');
  const jobs = new Jobs(db, clock ? { clock } : {});
  const runtime = () => {
    const driver = new AiRuntime(jobs, clock?.now);
    driver.register(async () => {});
    return driver;
  };
  const driver = runtime();
  const request = (i: number, prompt = 'Synthetic ' + i): CallRequest => {
    const job = {
      id: i,
      key: 'fixture:' + i,
      attemptId: 'attempt:' + i,
      lastTriggerSeq: i,
    };
    const inference = { kind: 'language' as const, prompt, jsonSchema: {} };
    const task = 'grouping-judge';
    return {
      id: 'request:' + i,
      job,
      task,
      inference,
      revisionId: revision.id,
      basis: callBasis(job, task, revision.id, inference),
    };
  };
  const admit = (request: CallRequest) =>
    db.transaction((tx) => driver.reserve(tx, request, target));
  const settle = (
    a: ReturnType<typeof admit>,
    request: CallRequest,
    time: number,
    outcome: Parameters<AiRuntime['settle']>[5],
  ) =>
    db.transaction((tx) =>
      driver.settle(tx, a, request, revision, time, outcome),
    );
  const health = () => db.read((r) => r.select().from(aiEndpointRuntime).get());
  const budgets = () => db.read((r) => r.select().from(aiInputBudgets).all());
  function probe(
    valid: boolean,
    time: number,
    observedFailure?: FailureDiagnostics,
  ) {
    const row = health()!;
    const probe = { endpointId: row.endpointId, generation: row.generation };
    db.transaction((tx) => {
      const target = driver.probeTarget(tx.db, probe)!;
      expect(driver.beginProbe(tx, target, time)).toBe(true);
      driver.finishProbe(
        tx,
        probe,
        target.revision.id,
        time + 10,
        valid,
        observedFailure,
      );
    });
  }
  const park = (id: number, reason: string) =>
    db.transaction((tx) =>
      tx.db.run(sql`INSERT INTO jobs (
        id, type, key, payload, state, blocked_reason, priority_class,
        base_priority, run_after, first_triggered_at, max_wait_until,
        last_trigger_seq, not_before, created_at, updated_at, execution_mode
      ) VALUES (${id}, 'fixture.model', ${'fixture.model:' + id}, '{}',
        'blocked', ${reason}, 'background', 0, 0, 0, 0, ${id}, 0, 0, 0,
        'handler')`),
    );
  const states = () =>
    db.read((r) =>
      r.all<{ id: number; state: string }>(
        sql`SELECT id, state FROM jobs WHERE type = 'fixture.model' ORDER BY id`,
      ),
    );
  return {
    db,
    jobs,
    driver,
    request,
    target,
    revision,
    admit,
    settle,
    health,
    budgets,
    probe,
    park,
    states,
  };
}

describe('writer-owned model spending', () => {
  test.each([false, true])(
    'a restarted settlement expires without inference or reading a late result (obsolete = %s)',
    async (obsolete) => {
      const dir = mkdtempSync(join(tmpdir(), 'settlements-'));
      const file = join(dir, 'test.db');
      let now = Date.now();
      const clock: WorkerClock = {
        now: () => now,
        timer(ms, run) {
          const id = setTimeout(run, ms);
          return () => clearTimeout(id);
        },
      };
      const f = fixture(file, clock);
      const calls = new AiSettlements(f.db, f.jobs, f.driver, clock.now);
      calls.register();
      const request = f.request(1);
      const admission = f.db.transaction((tx) => {
        const value = f.driver.reserve(tx, request, f.target);
        startCall(
          tx.db,
          {
            id: request.id,
            attemptId: request.job.attemptId,
            attemptKind: 'probe',
            jobId: null,
            task: request.task,
            revision: f.revision,
          },
          now,
        );
        calls.begin(tx, request, value);
        if (obsolete)
          tx.db.run(
            sql`UPDATE ai_endpoints SET version = version + 1 WHERE id = ${f.target.endpoint.id}`,
          );
        return value;
      });
      f.db.close();
      const db = new ApplicationDatabase(file);
      const jobs = new Jobs(db, { clock });
      const inference = vi.fn();
      const driver = new AiRuntime(jobs, clock.now);
      driver.register(inference);
      const resumed = new AiSettlements(db, jobs, driver, clock.now);
      resumed.register();
      try {
        expect(
          db.read((reader) => resumed.block(reader, admission.binding)),
        ).toMatch(/^ai-settlement-unconfirmed:/);
        now += 65_000;
        jobs.start();
        await vi.waitFor(() =>
          expect(
            db.read((reader) => reader.select().from(aiCallIntents).all()),
          ).toEqual([]),
        );
        expect(
          db.read((reader) =>
            reader.get(
              sql`SELECT outcome FROM ai_usage WHERE id = ${request.id}`,
            ),
          ),
        ).toEqual({ outcome: 'indeterminate' });
        expect(
          db.read((reader) => reader.select().from(aiInputBudgets).get()),
        ).toMatchObject({ reservations: 1, ambiguousFailures: 1 });
        const runtime = db.read((reader) =>
          reader.select().from(aiEndpointRuntime).get(),
        );
        if (obsolete) expect(runtime).toBeUndefined();
        else
          expect(runtime).toMatchObject({
            state: 'paused',
            failureClass: 'settlement-unconfirmed',
          });
        const late = vi.fn();
        expect(
          await resumed.settle(
            request.id,
            admission,
            new AbortController().signal,
            late,
          ),
        ).toBe(false);
        expect(late).not.toHaveBeenCalled();
        expect(inference).not.toHaveBeenCalled();
      } finally {
        await jobs.stop();
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  test('two unsent periods do not spend either reservation', () => {
    const f = fixture();
    try {
      const req = f.request(1);
      for (const noSend of ['dns', 'connect-refused'] as const) {
        f.settle(f.admit(req), req, 100, {
          usable: false,
          failure: {
            failureClass: 'network',
            httpStatus: null,
            providerErrorCode: null,
            retryAfterMs: null,
            noSend,
          },
        });
        expect(f.budgets()).toEqual([]);
        f.probe(true, f.health()!.nextCheckAtMs!);
        expect(
          f.db.read((db) => f.driver.block(db, f.target, req.basis)),
        ).toBeUndefined();
      }
    } finally {
      f.db.close();
    }
  });

  test('a matching probe releases only one extra attempt on an exact ambiguous basis', async () => {
    const f = fixture();
    try {
      const req = f.request(1);
      const bad = failure('server-error', 503);
      f.settle(f.admit(req), req, 100, { usable: false, failure: bad });
      f.probe(true, f.health()!.nextCheckAtMs!);
      const held = f.settle(f.admit(req), req, 20_000, {
        usable: false,
        failure: bad,
      });
      expect(held.reason).toBe('ai-ambiguous-input:' + req.basis!.id);
      expect(f.budgets()).toMatchObject([
        { ambiguity: 'waiting', reservations: 2 },
      ]);
      expect(
        f.db.read((db) => readConfiguration(db, { kind: 'routes' })),
      ).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            task: req.task,
            ambiguousInputs: { waiting: 1, stopped: 0 },
          }),
        ]),
      });
      f.probe(true, f.health()!.nextCheckAtMs!);
      f.jobs.start();
      await vi.waitFor(() =>
        expect(f.budgets()).toMatchObject([
          { ambiguity: 'allowed', reservations: 2 },
        ]),
      );
      expect(
        f.db.read((db) => f.driver.block(db, f.target, req.basis)),
      ).toBeUndefined();
      const third = f.admit(req);
      expect(third.recoveryAllowance).toBe(true);
      expect(
        f.settle(third, req, 100_000, { usable: false, failure: bad }).reason,
      ).toBe(terminalBudget);
      expect(f.budgets()).toMatchObject([
        { ambiguity: 'terminal', reservations: 3 },
      ]);
      expect(
        f.db.read((db) => readConfiguration(db, { kind: 'readiness' })),
      ).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            task: req.task,
            ambiguousInputs: { waiting: 0, stopped: 1 },
          }),
        ]),
      });
      f.probe(true, f.health()!.nextCheckAtMs!);
      expect(f.db.read((db) => f.driver.block(db, f.target, req.basis))).toBe(
        terminalBudget,
      );
    } finally {
      await f.jobs.stop();
      f.db.close();
    }
  });

  test('settlement recheck rolls back usage and wakes together without a second admission', async () => {
    const f = fixture();
    try {
      const settlements = new AiSettlements(f.db, f.jobs, f.driver, Date.now);
      settlements.register();
      const request = f.request(1);
      const call = {
        id: request.id,
        attemptId: request.job.attemptId,
        attemptKind: 'probe' as const,
        jobId: null,
        task: request.task,
        revision: f.revision,
      };
      const admission = f.db.transaction((tx) => {
        const value = f.driver.reserve(tx, request, f.target);
        startCall(tx.db, call, 1);
        settlements.begin(tx, request, value);
        return value;
      });
      const reason = f.db.transaction((tx) => {
        const [owner] = settlements.headroomOwners(
          tx.db,
          admission.binding,
          'language',
        );
        return settlements.park(tx, owner!);
      });
      f.park(101, reason);
      f.park(102, 'ai-call-in-flight:unrelated');
      const retire = f.jobs.retireWake.bind(f.jobs);
      vi.spyOn(f.jobs, 'retireWake').mockImplementationOnce((tx, reason) => {
        retire(tx, reason);
        throw new Error('Synthetic rollback after writing wake');
      });
      const write = vi.fn(() => {});
      const result = settlements.settle(
        request.id,
        admission,
        new AbortController().signal,
        (tx) => {
          write();
          finishCall(tx.db, call, 2, 'success');
        },
      );
      expect(f.states()).toEqual([
        { id: 101, state: 'blocked' },
        { id: 102, state: 'blocked' },
      ]);
      expect(
        f.db.read((db) => readConfiguration(db, { kind: 'endpoints' })),
      ).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            id: f.target.endpoint.id,
            runtime: {
              state: 'paused',
              failureClass: 'settlement-unconfirmed',
              sinceMs: expect.any(Number),
              nextCheckAtMs: expect.any(Number),
            },
          }),
        ]),
      });
      expect(await result).toBe(true);
      expect(write).toHaveBeenCalledTimes(2);
      expect(f.db.read((db) => db.select().from(aiCallIntents).all())).toEqual(
        [],
      );
      expect(
        f.db.read((db) =>
          db.get(sql`SELECT outcome FROM ai_usage WHERE id = ${request.id}`),
        ),
      ).toEqual({ outcome: 'success' });
      expect(f.states()).toEqual([
        { id: 101, state: 'pending' },
        { id: 102, state: 'blocked' },
      ]);
      expect(
        await settlements.settle(
          request.id,
          admission,
          new AbortController().signal,
          write,
        ),
      ).toBe(false);
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      f.db.close();
    }
  });
  test('settles usage dependencies against the first pause and retains the floor across failures and flap', () => {
    const f = fixture();
    try {
      const bad = f.request(1),
        sibling = f.request(2);
      const first = f.admit(bad),
        late = f.admit(sibling);
      expect(
        f.settle(first, bad, 1_000, {
          usable: false,
          failure: failure('quota', 402, 31_000),
        }).reason,
      ).toBe('ai-endpoint-paused:scripted-grouping');
      expect(f.health()).toMatchObject({
        state: 'paused',
        failureClass: 'quota',
        nextCheckAtMs: 32_000,
      });
      f.settle(late, sibling, 1_100, { usable: true });
      expect(f.health()).toMatchObject({
        state: 'paused',
        nextCheckAtMs: 32_000,
      });
      expect(
        f.db.read((db) => f.driver.block(db, f.target, bad.basis)),
      ).toBeTruthy();
      f.probe(false, 32_000, failure('rate-limited', 429, 180_000));
      expect(f.health()).toMatchObject({
        state: 'paused',
        nextCheckAtMs: 212_010,
      });
      f.probe(true, 212_010);
      expect(f.health()).toMatchObject({
        state: 'ready',
        recoveredAtMs: 212_020,
      });
      expect(
        f.db.read((db) => f.driver.block(db, f.target, bad.basis)),
      ).toBeUndefined();
      f.settle(f.admit(bad), bad, 213_000, {
        usable: false,
        failure: failure('quota', 402),
      });
      expect(f.health()).toMatchObject({
        state: 'paused',
        delayMs: 60_000,
        nextCheckAtMs: 273_000,
      });
      expect(f.budgets()).toHaveLength(1); // Only the successful sibling may be billed.
    } finally {
      f.db.close();
    }
  });

  test('an ambiguous bad input gets only one recovery retry after matching inference', () => {
    const f = fixture();
    try {
      const bad = f.request(1),
        other = f.request(2);
      f.settle(f.admit(bad), bad, 100, {
        usable: false,
        failure: failure('provider-rejected', 413),
      });
      f.probe(true, 15_100);
      const repeat = f.settle(f.admit(bad), bad, 20_000, {
        usable: false,
        failure: failure('provider-rejected', 413),
      });
      expect(repeat).toMatchObject({
        repeat: true,
        failure: { failureClass: 'request-rejected', httpStatus: 413 },
      });
      expect(f.health()?.state).toBe('ready');
      expect(
        f.db.read((db) => f.driver.block(db, f.target, bad.basis)),
      ).toMatch(/^ai-failed-input:/);
      expect(
        f.db.read((db) => f.driver.block(db, f.target, other.basis)),
      ).toBeUndefined();
    } finally {
      f.db.close();
    }
  });

  test('a resetting success isolates one input, while five distinct consecutive rejections escalate', () => {
    const f = fixture();
    try {
      const isolated = f.request(1),
        other = f.request(2);
      f.settle(f.admit(isolated), isolated, 100, {
        usable: false,
        failure: failure('request-rejected', 422),
      });
      f.settle(f.admit(other), other, 100, { usable: true });
      const streak = Array.from({ length: 5 }, (_, n) => f.request(n + 3));
      for (const work of streak)
        f.settle(f.admit(work), work, 200, {
          usable: false,
          failure: failure('request-rejected', 400),
        });
      expect(f.health()).toMatchObject({
        state: 'paused',
        failureClass: 'provider-rejected',
        nextCheckAtMs: 15_200,
      });
      f.probe(true, 15_200);
      expect(
        f.db.read((db) => f.driver.block(db, f.target, isolated.basis)),
      ).toMatch(/^ai-failed-input:/);
      for (const work of streak) {
        expect(
          f.db.read((db) => f.driver.block(db, f.target, work.basis)),
        ).toBeUndefined();
        f.settle(f.admit(work), work, 20_000, {
          usable: false,
          failure: failure('request-rejected', 400),
        });
      }
      expect(f.health()?.state).toBe('ready');
      expect(
        f.budgets().filter(({ stop }) => stop === 'request-rejected'),
      ).toHaveLength(6);
    } finally {
      f.db.close();
    }
  });

  test('one truncation or two schema-invalid answers stop an unchanged basis, not changed input', () => {
    const f = fixture();
    try {
      const truncated = f.request(1),
        invalid = f.request(2);
      f.settle(f.admit(truncated), truncated, 100, {
        usable: false,
        invalid: 'truncated',
      });
      f.settle(f.admit(invalid), invalid, 100, {
        usable: false,
        invalid: 'schema-mismatch',
      });
      expect(
        f.db.read((db) => f.driver.block(db, f.target, invalid.basis)),
      ).toBeUndefined();
      f.settle(f.admit(invalid), invalid, 200, {
        usable: false,
        invalid: 'schema-mismatch',
      });
      expect(
        f.budgets().map(({ reservations, stop }) => [reservations, stop]),
      ).toEqual([
        [1, 'truncated'],
        [2, 'schema-mismatch'],
      ]);
      const changed = f.request(2, 'Changed synthetic text');
      expect(
        f.db.read((db) => f.driver.block(db, f.target, changed.basis)),
      ).toBeUndefined();
    } finally {
      f.db.close();
    }
  });

  test('a material route change releases only matching known legacy holds', async () => {
    const f = fixture();
    try {
      f.park(101, 'ai-failed-input:legacy-matching');
      f.park(102, 'ai-failed-input:legacy-other-task');
      f.park(103, 'unrelated-dependency');
      f.jobs.defineJobType({
        type: 'fixture.model',
        payload: z.strictObject({}),
        handler: () => {},
        onLeaseExpired: 'reclaim',
        retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 100 },
        priorityClass: 'background',
        debounceMs: 0,
        maxWaitMs: 0,
      });
      f.db.transaction((tx) => {
        tx.db
          .run(sql`INSERT INTO ai_legacy_holds (logical_key, job_key, job_id, task, revision_id)
          VALUES ('legacy-matching', 'fixture.model:101', 1, 'grouping-judge', ${f.revision.id}),
                 ('legacy-other-task', 'fixture.model:102', 2, 'attention', ${f.revision.id})`);
        f.driver.routeChanged(tx, 'grouping-judge', f.revision.id);
        expect(f.states().every(({ state }) => state === 'blocked')).toBe(true);
        tx.db.run(
          sql`UPDATE ai_routes SET profile_id = 'stronger' WHERE task = 'grouping-judge'`,
        );
        f.driver.routeChanged(tx, 'grouping-judge', f.revision.id);
      });
      f.jobs.start();
      await vi.waitFor(() => expect(f.states()[0]?.state).not.toBe('blocked'));
      expect(f.states().slice(1)).toEqual([
        { id: 102, state: 'blocked' },
        { id: 103, state: 'blocked' },
      ]);
    } finally {
      await f.jobs.stop();
      f.db.close();
    }
  });

  test('restart releases endpoint waits that no committed pause will wake', async () => {
    const f = fixture();
    try {
      const bad = f.request(1);
      f.settle(f.admit(bad), bad, 10, {
        usable: false,
        failure: failure('server-error', 503),
      });
      const paused = f.health()!;
      expect(paused.state).toBe('paused');
      f.park(101, 'ai-endpoint-paused:' + paused.endpointId);
      f.park(102, 'ai-endpoint-paused:never-paused');
      f.jobs.defineJobType({
        type: 'fixture.model',
        payload: z.strictObject({}),
        handler: () => {},
        onLeaseExpired: 'reclaim',
        retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 100 },
        priorityClass: 'background',
        debounceMs: 0,
        maxWaitMs: 0,
      });
      f.jobs.start();
      const [held, released] = f.states();
      expect(held).toEqual({ id: 101, state: 'blocked' });
      expect(released?.state).not.toBe('blocked');
    } finally {
      await f.jobs.stop();
      f.db.close();
    }
  });

  test('prunes exact retired spaces in bounded batches without forgetting a replayable exhausted basis', () => {
    const f = fixture();
    try {
      const work = f.request(1);
      f.settle(f.admit(work), work, 10, {
        usable: false,
        invalid: 'truncated',
      });
      f.db.transaction((tx) => {
        tx.db.run(
          sql`UPDATE embedding_spaces SET status = 'retired' WHERE id = 'space:default-f16'`,
        );
        for (let i = 0; i < 1000; i++)
          tx.db
            .insert(aiInputBudgets)
            .values({
              id: 'retired-' + i,
              logicalKey: 'retired-' + i,
              jobKey: 'embed:' + i,
              spaceId: 'space:default-f16',
              task: 'embedding',
              revisionId: 'local:2',
              reservations: 2,
              stop: 'schema-mismatch',
            })
            .run();
      });
      for (let i = 0; i < 10; i++)
        expect(f.db.transaction((tx) => pruneAiState(tx, 100))).toBe(true);
      expect(f.db.transaction((tx) => pruneAiState(tx, 100))).toBe(false);
      expect(f.budgets()).toMatchObject([
        { id: work.basis!.id, stop: 'truncated' },
      ]);
    } finally {
      f.db.close();
    }
  });
});
