import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Jobs,
  blocked,
  noDomainGuards,
  type JobContext,
  type WorkerClock,
} from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { checkSteps, resolveCheck, type Recipe } from '@accomplice/ai';
import { ApplicationDatabase } from '@accomplice/store';
import { expect, test } from 'vitest';
import { AiCheckRetries } from './ai-check-retry.js';
import { callBasis } from './ai-runtime.js';
import { chooseModel } from './ai-setup.test-support.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import type { CallRequest } from './ai-jobs.js';
import { pruneAiState } from './ai-recover-dead.js';

test('a restart at each unanswered phase preserves the capped deadline without counting missed slots', () => {
  const directory = mkdtempSync(join(tmpdir(), 'accomplice-ai-retry-'));
  const filename = join(directory, 'fixture.sqlite');
  const hour = 3_600_000;
  let time = 1000;
  const inference = {
    kind: 'language',
    prompt: 'Synthetic input',
    jsonSchema: {},
  } as const;
  const owner = {
    id: 1,
    key: 'fixture:bot',
    attemptId: 'first',
    lastTriggerSeq: 7,
  };
  try {
    for (const [phase, expectedHours] of [
      0, 1, 2, 4, 8, 16, 24, 24,
    ].entries()) {
      const db = new ApplicationDatabase(filename);
      try {
        db.migrate();
        const retries = new AiCheckRetries(new Jobs(db), () => time);
        retries.register();
        const revisionId = phase < 2 ? 'original' : 'other-route';
        const job = { ...owner, attemptId: 'attempt-' + phase };
        const work: CallRequest = {
          id: 'send-' + phase,
          job,
          revisionId,
          task: 'attention',
          inference,
          basis: callBasis(job, 'attention', revisionId, inference),
        };
        const sentAt = time;
        db.transaction((tx) => {
          // Model a due release; there is one admitted send even after missing
          // multiple previous retry times while the process was stopped.
          const admitted = retries.start(
            tx,
            work,
            'fixture-endpoint',
            'generation',
            1,
          );
          expect(admitted?.phase).toBe(Math.min(phase, 6));
          time += 1200;
          retries.finish(tx, work, {
            kind: 'unanswered',
            reason: 'connection',
          });
        });
        const row = db.read((snapshot) =>
          snapshot.select().from(aiCheckRetry).all(),
        );
        expect(row).toMatchObject([
          {
            phase: Math.min(phase + 1, 6),
            sentAt,
            dueAt: sentAt + hour * expectedHours,
            state: 'waiting',
            callId: null,
            attempt: null,
          },
        ]);
        time = sentAt + hour * (expectedHours + 30);
      } finally {
        db.close();
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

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

const carrierCases: Array<[Recipe, string, number]> = [
  ['ask-reply', 'attention.asks.check:fixture', 4],
  ['ask-generation', 'attention.asks.generate:fixture', 4],
  ['unstructured-rules', 'attention.unstructured:fixture', 4],
  ['grouping-pair', 'grouping:fixture', 4],
  ['topic-assignment', 'topics.assign:fixture', 5],
  ['properties', 'generated:details', 3],
  ['properties', 'generated:summary', 3],
  ['outcome-evidence', 'lifecycle:fixture', 4],
];

test.each(carrierCases)(
  '%s resumes one same-key carrier after %s exhausts its lease attempts',
  async (recipe, key, maxAttempts) => {
    const directory = mkdtempSync(join(tmpdir(), 'accomplice-retry-carrier-'));
    const clock = new Clock();
    const db = new ApplicationDatabase(
      join(directory, 'fixture.sqlite'),
      clock.now,
    );
    try {
      db.migrate();
      chooseModel(db);
      const { task } = checkSteps[recipe];
      const { revision, connection } = db.read(
        (read) => resolveCheck(read, recipe).selected!,
      );
      const jobs = new Jobs(db, {
        clock,
        random: () => 0,
        syntheticInternalTypes: ['fixture.model'],
        tuning: { leaseMs: 40, renewMs: 10 },
      });
      const retries = new AiCheckRetries(jobs, clock.now);
      retries.register();
      const enqueue = { type: 'fixture.model', key, payload: {} };
      let reissues = 0;
      const sends: { id: number; phase: number; at: number }[] = [];
      const reissue = (
        tx: Parameters<NonNullable<AiCheckRetries['rebindProducer']>>[0],
      ) => {
        reissues++;
        return jobs.enqueue(tx, enqueue);
      };
      retries.rebindReply = (tx, replyKey) => {
        expect(replyKey).toBe(key);
        return reissue(tx);
      };
      retries.rebindProducer = (tx, retired) => {
        expect(retired.jobKey).toBe(key);
        return reissue(tx);
      };
      jobs.defineJobType({
        type: enqueue.type,
        keyFor: () => key,
        payload: z.strictObject({}),
        debounceMs: 0,
        maxWaitMs: 0,
        priorityClass: 'normal',
        retry: { kind: 'safe', maxAttempts, baseDelayMs: 1 },
        onLeaseExpired: 'reclaim',
        async handler(ctx) {
          const inference = {
            kind: 'language' as const,
            prompt: 'Synthetic',
            jsonSchema: {},
          };
          const basis = callBasis(ctx.job, task, revision.id, inference);
          const wait = ctx.read((read) => retries.block(read, basis));
          if (wait) return blocked(wait);
          const request: CallRequest = {
            id: ctx.job.attemptId,
            job: ctx.job,
            task,
            revisionId: revision.id,
            basis,
            inference,
            recipe,
          };
          db.transaction((tx) => {
            const row = retries.start(
              tx,
              request,
              connection.id,
              String(connection.activeBinding),
              1,
            )!;
            sends.push({ id: ctx.job.id, phase: row.phase, at: clock.now() });
          });
          await new Promise<void>((resolve) =>
            ctx.signal.addEventListener('abort', () => resolve(), {
              once: true,
            }),
          );
        },
      });
      const first = db.transaction((tx) => jobs.enqueue(tx, enqueue));
      const row = () =>
        db.read((read) => read.select().from(aiCheckRetry).get()!);
      jobs.start();
      await clock.to();
      const interruptions =
        recipe === 'ask-reply' ? 2 * maxAttempts : maxAttempts;
      const hours = [0, 1, 2, 4, 8, 16, 24, 24];
      for (let i = 0; i < interruptions; i++) {
        const last = sends.at(-1)!;
        expect(last.phase).toBe(Math.min(i, 6));
        clock.time += 40; // Stall exactly through the lease, without a renewal.
        await clock.to();
        // Recovery follows the writer's persisted lease recheck alarm.
        await clock.to(last.at + 10_000);
        if (i === 0) {
          // The prompt retry was released immediately. Leave it in flight so
          // the next loop can expire that specific lease rather than renewing it.
          expect(sends).toHaveLength(2);
          continue;
        }
        const waiting = row();
        expect(waiting).toMatchObject({
          state: 'waiting',
          phase: Math.min(i + 1, 6),
          reason: 'interrupted',
          dueAt: last.at + hours[i]! * 3600_000,
        });
        if ((i + 1) % maxAttempts === 0) {
          expect(
            db.read((read) =>
              jobs.wasLeaseExhausted(read, last.id, waiting.trigger),
            ),
          ).toBe(true);
          expect(reissues).toBe(Math.floor(i / maxAttempts));
        }
        await clock.to(waiting.dueAt! - 1);
        expect(sends).toHaveLength(i + 1);
        await clock.to(waiting.dueAt!);
      }
      expect(reissues).toBe(interruptions / maxAttempts);
      expect(sends).toHaveLength(interruptions + 1);
      expect(sends.at(-1)).toMatchObject({
        phase: Math.min(interruptions, 6),
        id: row().jobId,
      });
      expect(sends.at(-1)!.id).not.toBe(first);
      expect(
        db.read((read) =>
          read.all(sql`SELECT id FROM jobs WHERE key = ${key}`),
        ),
      ).toHaveLength(reissues + 1);
      const stop = jobs.stop();
      await clock.to(clock.now() + jobs.tuning.drainMs + 1);
      await stop;
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('the drain releases the newest two members of a 240-check recovery cohort at a time', async () => {
  const clock = new Clock();
  const db = new ApplicationDatabase(':memory:', clock.now);
  try {
    db.migrate();
    const jobs = new Jobs(db, {
      clock,
      syntheticInternalTypes: ['fixture.batch'],
    });
    const retries = new AiCheckRetries(jobs, clock.now);
    retries.register();
    const releases: Array<() => void> = [];
    jobs.defineJobType({
      type: 'fixture.batch',
      payload: z.strictObject({}),
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'normal',
      retry: { kind: 'never' },
      onLeaseExpired: 'dead',
      async handler(ctx) {
        const request = work(ctx.job);
        const wait = ctx.read((r) => retries.block(r, request.basis!));
        if (wait) return blocked(wait);
        db.transaction((tx) =>
          retries.start(tx, request, 'endpoint', 'binding', 1),
        );
        await new Promise<void>((resolve) => releases.push(resolve));
        ctx.commitIfCurrent(noDomainGuards, (tx) =>
          retries.finish(tx, request, { kind: 'ready' }),
        );
      },
    });
    function work(job: JobContext['job']): CallRequest {
      const inference = {
        kind: 'language',
        prompt: 'Synthetic',
        jsonSchema: {},
      } as const;
      return {
        id: job.attemptId,
        job,
        inference,
        task: 'attention',
        revisionId: 'profile',
        owner: { viewer: 'fixture', source: 'fixture', address: job.key },
        basis: callBasis(job, 'attention', 'profile', inference),
      };
    }
    db.transaction((tx) => {
      for (let i = 0; i < 240; i++) {
        const key = 'fixture.batch:' + i;
        tx.db
          .run(sql`INSERT INTO ai_conversation_order (viewer, address, latest_ms)
          VALUES ('fixture', ${key}, ${i})`);
        const id = jobs.enqueue(tx, {
          type: 'fixture.batch',
          key,
          payload: {},
        });
        const job = tx.db.get<{ seq: number }>(
          sql`SELECT last_trigger_seq AS seq FROM jobs WHERE id = ${id}`,
        )!;
        retries.parkBeforeSend(
          tx,
          work({ id, key, attemptId: 'not-admitted', lastTriggerSeq: job.seq }),
          'endpoint',
          'binding',
          1,
          'connection',
        );
      }
    });
    jobs.start();
    for (let i = 0; i < 120; i++) {
      await clock.to();
      expect(releases).toHaveLength(2);
      const batch = db.read((r) =>
        r.all<{ key: string }>(sql`SELECT job_key AS key FROM ai_check_retry
          WHERE batch = 1 ORDER BY job_id DESC`),
      );
      expect(batch).toEqual([
        { key: 'fixture.batch:' + (239 - i * 2) },
        { key: 'fixture.batch:' + (238 - i * 2) },
      ]);
      for (const release of releases.splice(0)) release();
    }
    await clock.to();
    expect(releases).toHaveLength(0);
    expect(db.read((r) => r.select().from(aiCheckRetry).all())).toEqual([]);
    const stop = jobs.stop();
    await clock.to(clock.now() + jobs.tuning.drainMs + 1);
    await stop;
  } finally {
    db.close();
  }
});

test('restart reconciles a service-stopped send before a lease-exhausted successor becomes due', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'accomplice-startup-carrier-'));
  const path = join(directory, 'fixture.sqlite');
  const clock = new Clock();
  const key = 'fixture.language:new-requests';
  const type = 'fixture.language';
  const task = 'attention' as const;
  const payload = z.strictObject({});
  const inference = {
    kind: 'language',
    prompt: 'Synthetic persisted prompt basis',
    jsonSchema: {},
  } as const;
  const input = { type, key, payload: {} };
  function jobsFor(db: ApplicationDatabase) {
    return new Jobs(db, { clock, syntheticInternalTypes: [type] });
  }
  function setup(jobs: Jobs, handler: (ctx: JobContext) => void) {
    jobs.defineJobType({
      type,
      payload,
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'normal',
      retry: { kind: 'safe', maxAttempts: 1, baseDelayMs: 1 },
      onLeaseExpired: 'reclaim',
      handler,
    });
  }
  let before = new ApplicationDatabase(path, clock.now);
  try {
    before.migrate();
    const original = jobsFor(before);
    setup(original, () => {});
    const first = new AiCheckRetries(original, clock.now);
    first.register();
    const id = before.transaction((tx) => {
      const id = original.enqueue(tx, input);
      const attemptId = 'persisted-attempt';
      const trigger = tx.db.get<{
        seq: number;
      }>(sql`UPDATE jobs SET state = 'running',
        attempts = 1, current_attempt_id = ${attemptId}, lease_expires_at = ${clock.now() + 40}
        WHERE id = ${id} RETURNING last_trigger_seq AS seq`)!;
      tx.db.run(
        sql`INSERT INTO job_attempts (id, job_id, started) VALUES (${attemptId}, ${id}, ${clock.now()})`,
      );
      const job = { id, key, attemptId, lastTriggerSeq: trigger.seq };
      const request = {
        id: attemptId,
        job,
        task,
        inference,
        revisionId: 'fixture',
        basis: callBasis(job, task, 'fixture', inference),
      };
      first.start(tx, request, 'endpoint', 'binding', 1);
      first.finish(tx, request, { kind: 'unanswered', reason: 'timeout' });
      first.start(tx, request, 'endpoint', 'binding', 1);
      return id;
    });
    before.close();
    before = new ApplicationDatabase(path, clock.now);
    const after = jobsFor(before);
    let finished = 0;
    let reissued = 0;
    setup(after, () => {
      finished++;
    });
    const retries = new AiCheckRetries(after, clock.now);
    retries.rebindProducer = (tx, carrier) => {
      expect(carrier.jobId).toBe(id);
      reissued++;
      return after.enqueue(tx, input);
    };
    retries.register();
    clock.time += 41;
    after.start();
    const saved = before.read((read) =>
      read.select().from(aiCheckRetry).get()!,
    );
    expect(saved).toMatchObject({
      jobId: id,
      reason: 'service-stopped',
      state: 'waiting',
      phase: 2,
      dueAt: 1000 + 3600_000,
    });
    await clock.to(saved.dueAt! - 1);
    expect(reissued).toBe(0);
    await clock.to(saved.dueAt!);
    expect(reissued).toBe(1);
    expect(finished).toBe(1);
    const stop = after.stop();
    await clock.to();
    await stop;
  } finally {
    before.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the Jobs attempt limit before an API language send stops the exact basis without reissue', async () => {
  const db = new ApplicationDatabase(':memory:');
  const clock = new Clock();
  try {
    db.migrate();
    const type = 'fixture.language';
    const key = type + ':attempts';
    const jobs = new Jobs(db, {
      clock,
      random: () => 0,
      syntheticInternalTypes: [type],
    });
    const retries = new AiCheckRetries(jobs, clock.now);
    retries.register();
    let attempts = 0;
    retries.rebindProducer = () => {
      throw new Error('Ordinary exhaustion must not reissue');
    };
    const inference = {
      kind: 'language',
      prompt: 'Synthetic language input',
      jsonSchema: {},
    } as const;
    jobs.defineJobType({
      type,
      payload: z.strictObject({}),
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'normal',
      retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 1 },
      onLeaseExpired: 'reclaim',
      handler(ctx) {
        const basis = callBasis(ctx.job, 'attention', 'fixture', inference);
        db.transaction((tx) =>
          retries.observeExecution(
            tx,
            {
              basis,
              id: ctx.job.attemptId,
              job: ctx.job,
              task: 'attention',
              recipe: 'ask-generation',
              revisionId: 'fixture',
            },
            'fixture-endpoint',
          ),
        );
        const wait = ctx.read((r) => retries.block(r, basis));
        if (wait) return blocked(wait);
        attempts++;
        throw new Error('Synthetic pre-admission execution failure');
      },
    });
    const enqueue = () =>
      db.transaction((tx) => jobs.enqueue(tx, { type, key, payload: {} }));
    const first = enqueue();
    jobs.start();
    await clock.to(clock.now() + 100);
    expect(attempts).toBe(3);
    expect(db.read((r) => jobs.status(r, first))).toBe('dead');
    db.transaction((tx) => pruneAiState(tx, 10, jobs));
    expect(db.read((r) => r.select().from(aiCheckRetry).all())).toMatchObject([
      { state: 'stopped', reason: 'attempts-used-up', sentAt: 0, jobId: first },
    ]);
    const repeat = enqueue();
    await clock.to(clock.now() + 100);
    expect(db.read((r) => jobs.status(r, repeat))).toBe('blocked');
    expect(attempts).toBe(3);
    const stop = jobs.stop();
    await clock.to();
    await stop;
  } finally {
    db.close();
  }
});
