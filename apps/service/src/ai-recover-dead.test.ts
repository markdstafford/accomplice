import { Jobs } from '@accomplice/jobs';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  legacyModelSpendUncertain,
  registerDeadAudit,
} from './ai-recover-dead.js';
import { aiDeadAudit, aiDeadDispositions } from './schema/ai-recovery.js';

test('the audit checkpoints every historical row without replaying unsafe input', async () => {
  const db = new ApplicationDatabase(':memory:');
  const jobs = new Jobs(db);
  const projection = vi.fn();
  const executed = vi.fn();
  try {
    db.migrate();
    for (const type of ['conversations.refresh', 'fixture.model'])
      jobs.defineJobType({
        type,
        payload: z.strictObject({}),
        handler: executed,
        onLeaseExpired: 'reclaim',
        retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 100 },
        priorityClass: 'background',
        debounceMs: 0,
        maxWaitMs: 0,
      });
    db.transaction((tx) => {
      for (let id = 1; id <= 205; id++) {
        const type =
          id === 1
            ? 'conversations.refresh'
            : id < 5
              ? 'fixture.model'
              : 'removed.obligation';
        const payload = id === 4 ? '{"private":"never copy"}' : '{}';
        tx.db.run(sql`INSERT INTO jobs (
          id, type, key, payload, state, priority_class, base_priority,
          run_after, first_triggered_at, max_wait_until, last_trigger_seq,
          not_before, created_at, updated_at, execution_mode
        ) VALUES (${id}, ${type}, ${type + ':' + id}, ${payload}, 'dead',
          'background', 0, 0, 0, 0, ${id}, 0, 0, 0, 'handler')`);
      }
      tx.db
        .run(sql`INSERT INTO ai_usage (id, job_id, attempt_id, task, profile_revision_id,
        started_at_ms, outcome, cost_kind) VALUES ('prior', 2, 'attempt', 'grouping-judge',
        'fast:1', 1, 'failed', 'unknown')`);
      tx.db.update(aiDeadAudit).set({ through: 204, complete: false }).run();
    });
    expect(
      db.read((reader) =>
        legacyModelSpendUncertain(reader, 'fixture.model:2', 'fast:1'),
      ),
    ).toBe(true);
    registerDeadAudit(db, jobs, projection);
    jobs.start();
    await vi.waitFor(() =>
      expect(
        db.read((reader) => reader.select().from(aiDeadAudit).get()),
      ).toMatchObject({
        complete: true,
        through: 204,
        cursor: 204,
        population: 204,
      }),
    );
    const dispositions = db.read((reader) =>
      reader
        .select()
        .from(aiDeadDispositions)
        .orderBy(aiDeadDispositions.jobId)
        .all(),
    );
    expect(dispositions).toHaveLength(204);
    expect(dispositions.slice(0, 5)).toEqual([
      {
        jobId: 1,
        type: 'conversations.refresh',
        outcome: 'domain-recovery',
        reason: 'projection-recovery',
      },
      {
        jobId: 2,
        type: 'fixture.model',
        outcome: 'budget-held',
        reason: 'unproven-model-billing',
      },
      {
        jobId: 3,
        type: 'fixture.model',
        outcome: 'review-needed',
        reason: 'unproven-replay',
      },
      {
        jobId: 4,
        type: 'fixture.model',
        outcome: 'review-needed',
        reason: 'invalid-payload',
      },
      {
        jobId: 5,
        type: 'unknown',
        outcome: 'review-needed',
        reason: 'unknown-type',
      },
    ]);
    expect(projection).toHaveBeenCalledOnce();
    expect(executed).not.toHaveBeenCalled();
    expect(JSON.stringify(dispositions)).not.toContain('never copy');
  } finally {
    await jobs.stop();
    db.close();
  }
});
