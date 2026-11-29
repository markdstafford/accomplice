// This composition is selected only by the emitted-service subprocess tests through boot injection.
import { noDomainGuards, type Jobs } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplicationDatabase } from '@accomplice/store';

export type JobFixture = 'seed-pending' | 'seed-running' | 'resume';

export function registerJobFixture(
  database: ApplicationDatabase,
  jobs: Jobs,
  fixture: JobFixture,
): void {
  const kind = 'fixture.input';
  const type = 'fixture.refresh';
  const key = 'fixture.refresh:one';
  database.changeLog.registerKind(kind, {});
  jobs.defineJobType({
    type,
    payload: z.strictObject({ id: z.literal('one') }),
    debounceMs: 0,
    maxWaitMs: 0,
    priorityClass: 'normal',
    retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 0 },
    onLeaseExpired: 'reclaim',
    async handler(ctx, { id }) {
      if (fixture === 'seed-running')
        await new Promise<void>((resolve) =>
          ctx.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
      ctx.commitIfCurrent(noDomainGuards, (tx) => {
        tx.db.run(sql`INSERT INTO fixture_effects (id) VALUES (${id})`);
      });
    },
  });
  if (fixture !== 'resume') {
    jobs.registerRecovery((tx) => {
      tx.db.run(
        sql`CREATE TABLE IF NOT EXISTS fixture_inputs (id TEXT PRIMARY KEY)`,
      );
      tx.db.run(
        sql`CREATE TABLE IF NOT EXISTS fixture_effects (id TEXT PRIMARY KEY)`,
      );
      const inserted = tx.db.run(
        sql`INSERT OR IGNORE INTO fixture_inputs (id) VALUES ('one')`,
      );
      if (inserted.changes) {
        tx.recordChange({
          kind,
          subjectKind: 'fixture',
          subjectId: 'one',
          data: {},
        });
        jobs.enqueue(tx, { key, type, payload: { id: 'one' } });
      }
    });
  }
}
