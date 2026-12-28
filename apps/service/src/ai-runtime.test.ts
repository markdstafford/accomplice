import {
  aiEndpointRuntime,
  aiInputBudgets,
  resolveCheck,
  type FailureClass,
  type FailureDiagnostics,
} from '@accomplice/ai';
import { Jobs } from '@accomplice/jobs';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { chooseModel } from './ai-setup.test-support.js';
import { connectionWait } from './ai-connection-health.js';
import { AiRuntime, callBasis } from './ai-runtime.js';
import type { CallRequest } from './ai-jobs.js';
import { pruneAiState } from './ai-recover-dead.js';
import { aiCheckRetry, aiTimeoutDiagnostics } from './schema/ai-check-retry.js';
import { nextDayDelayMs } from './ai-check-retry.js';
import { unansweredDeadline } from './ai-send-ledger.js';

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

function fixture() {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  const setup = chooseModel(db);
  const target = db.read((r) => resolveCheck(r, 'grouping-pair').selected);
  if (!target) throw new Error('Missing fixture model');
  const { revision } = target;
  let time = 0;
  const jobs = new Jobs(db);
  const runtime = () => {
    const driver = new AiRuntime(jobs, db, () => time);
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
    at: number,
    outcome: Parameters<AiRuntime['settle']>[5],
  ) => {
    time = at;
    return db.transaction((tx) =>
      driver.settle(tx, a, request, revision, at, outcome),
    );
  };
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
      const target = driver.endpoints.dueProbe(tx.db, probe, time)!;
      driver.endpoints.beginProbe(tx, target, time, { id: 'probe', probe });
      driver.endpoints.finishProbe(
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
    setup,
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
      ).toBe(connectionWait(f.setup.connection('scripted').id));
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
      expect(f.db.read((db) => f.driver.block(db, f.target, bad.basis))).toBe(
        'ai-failed-input:' + bad.basis!.logicalKey,
      );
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

  test('truncation stops immediately; unreadable language has one inline and one next-day send', () => {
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
      const saved = () =>
        f.db
          .read((db) => db.select().from(aiCheckRetry).all())
          .find((row) => row.logicalKey === invalid.basis!.logicalKey);
      expect(saved()).toMatchObject({
        mode: 'next-day',
        reason: 'unreadable',
        state: 'waiting',
        dueAt: 200 + nextDayDelayMs,
      });
      f.settle(f.admit(invalid), invalid, 200 + nextDayDelayMs, {
        usable: false,
        invalid: 'schema-mismatch',
      });
      expect(saved()).toMatchObject({ state: 'stopped', dueAt: null });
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

  test('coalesces simultaneous first timeout diagnostics without pausing inference', () => {
    const f = fixture();
    try {
      const timedOut = {
        ...failure('network', 500),
        httpStatus: null,
        inferenceFailure: 'timeout' as const,
      };
      for (const id of [1, 2]) {
        const work = f.request(id);
        f.settle(f.admit(work), work, id * 100, {
          usable: false,
          failure: timedOut,
        });
      }
      expect(f.health()).toBeUndefined();
      expect(f.budgets()).toEqual([]);
      const rounds = f.db.read((db) =>
        db.select().from(aiTimeoutDiagnostics).all(),
      );
      expect(rounds).toHaveLength(1);
      expect(rounds[0]).toMatchObject({ dueAt: 100, state: 'pending' });
      const checks = f.db.read((db) => db.select().from(aiCheckRetry).all());
      expect(checks).toHaveLength(2);
      for (const check of checks)
        expect(check).toMatchObject({
          state: 'waiting',
          phase: 1,
          diagnostic: rounds[0]!.id,
        });
    } finally {
      f.db.close();
    }
  });

  test('a rejected key does not schedule an inference probe', () => {
    const f = fixture();
    try {
      const work = f.request(1);
      f.settle(f.admit(work), work, 500, {
        usable: false,
        failure: failure('unauthorized', 401),
      });
      expect(f.health()).toMatchObject({
        state: 'paused',
        failureClass: 'unauthorized',
        nextCheckAtMs: null,
      });
      expect(
        f.db.read((db) =>
          db.all(sql`SELECT id FROM jobs WHERE type = 'ai.endpoint.probe'`),
        ),
      ).toEqual([]);
    } finally {
      f.db.close();
    }
  });

  test('the no-answer phase advances from actual admission, capping at 24 hours', () => {
    const lastSend = 729_000_000;
    expect(
      [0, 1, 2, 3, 4, 5, 6, 7].map(
        (phase) => (unansweredDeadline(phase, lastSend) - lastSend) / 3_600_000,
      ),
    ).toEqual([0, 1, 2, 4, 8, 16, 24, 24]);
  });

  test('a model change releases work held only by uncertain legacy spend', () => {
    const f = fixture();
    try {
      const stopped = f.request(1);
      f.settle(f.admit(stopped), stopped, 10, {
        usable: false,
        invalid: 'truncated',
      });
      f.park(101, 'ai-failed-input:legacy-without-budget');
      f.park(102, 'ai-failed-input:' + stopped.basis!.logicalKey);
      f.park(103, 'ai-connection-paused:unrelated');
      // Another check's model changed: budget-backed stops stay parked.
      f.setup.connect('other', 'other-model');
      const before = f.db.read((r) => f.driver.choices(r));
      f.setup.configure({ checks: { properties: 'other' } });
      f.db.transaction((tx) => f.driver.choicesChanged(tx, before));
      expect(f.states()).toEqual([
        { id: 101, state: 'pending' },
        { id: 102, state: 'blocked' },
        { id: 103, state: 'blocked' },
      ]);
    } finally {
      f.db.close();
    }
  });

  test('changing the model for one check moves its wait and keeps the due time', () => {
    const f = fixture();
    try {
      const hour = 3_600_000;
      const work: CallRequest = { ...f.request(1), recipe: 'grouping-pair' };
      for (const at of [100, 200])
        f.settle(f.admit(work), work, at, {
          usable: false,
          failure: {
            ...failure('network', 500),
            httpStatus: null,
            inferenceFailure: 'timeout',
          },
        });
      const saved = () =>
        f.db.read((r) => r.select().from(aiCheckRetry).get()!);
      const { dueAt, phase, reason } = saved();
      expect(dueAt).toBeGreaterThanOrEqual(hour);
      f.setup.connect('other', 'other-model');
      const before = f.db.read((r) => f.driver.choices(r));
      f.setup.configure({ checks: { 'grouping-pair': 'other' } });
      f.db.transaction((tx) => f.driver.choicesChanged(tx, before));
      expect(saved()).toMatchObject({
        dueAt,
        phase,
        reason,
        state: 'waiting',
        destination: f.setup.connection('other').id,
      });
    } finally {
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
      f.park(101, connectionWait(f.setup.connection(paused.endpointId).id));
      f.park(102, 'ai-connection-paused:never-paused');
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
          sql`UPDATE embedding_spaces SET status = 'retired' WHERE id = 'space:normalized-v2:local'`,
        );
        for (let i = 0; i < 1000; i++)
          tx.db
            .insert(aiInputBudgets)
            .values({
              id: 'retired-' + i,
              logicalKey: 'retired-' + i,
              jobKey: 'embed:' + i,
              spaceId: 'space:normalized-v2:local',
              task: 'embedding',
              revisionId: 'local:normalized-v2:local:2',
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
