import { sql } from 'drizzle-orm';
import type { Jobs, DomainGuards } from '@accomplice/jobs';
import { z } from 'zod';
import type { AiJobs } from './ai-jobs.js';

const type = 'fixture.grouping-judge';
const guards: DomainGuards = {
  accessIntact: () => true,
  notSuperseded: () => true,
  inputsUnchanged: () => true,
};
export function registerAiFixture(jobs: Jobs, ai: AiJobs, count: number) {
  const keyFor = (id: string) => type + ':' + id;
  if (!Number.isInteger(count) || count < 0 || count > 1000)
    throw new RangeError('Invalid synthetic AI fixture count');
  jobs.defineJobType({
    type,
    payload: z.strictObject({ id: z.string() }),
    keyFor: ({ id }) => keyFor(id),
    debounceMs: 0,
    maxWaitMs: 0,
    priorityClass: 'normal',
    retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 1500 },
    onLeaseExpired: 'reclaim',
    async handler(ctx, payload) {
      const result = await ai.generateStructured(
        ctx,
        'grouping-judge',
        'Synthetic fixture: do these two items belong together?',
        z.strictObject({ same: z.boolean() }),
        guards,
        payload,
      );
      if (result.kind === 'blocked') return result;
      if (result.kind === 'result')
        ctx.commitIfCurrent(guards, (tx) => {
          tx.db.run(
            sql`INSERT INTO fixture_ai_results VALUES (${payload.id}, ${JSON.stringify(result.value)}, ${JSON.stringify(result.provenance)})`,
          );
        });
    },
  });
  jobs.registerRecovery((tx) => {
    tx.db.run(
      sql`CREATE TABLE IF NOT EXISTS fixture_ai_results (id TEXT PRIMARY KEY, value TEXT NOT NULL, provenance TEXT NOT NULL)`,
    );
    tx.db.run(
      sql`CREATE TABLE IF NOT EXISTS fixture_ai_triggers (id TEXT PRIMARY KEY)`,
    );
    for (let index = 0; index < count; index++) {
      const id = index === 0 ? 'one' : String(index + 1);
      if (
        tx.db.run(
          sql`INSERT INTO fixture_ai_triggers VALUES (${id}) ON CONFLICT DO NOTHING`,
        ).changes
      )
        jobs.enqueue(tx, { type, key: keyFor(id), payload: { id } });
    }
  });
}
