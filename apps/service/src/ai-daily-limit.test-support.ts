import type { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

/** What the database says about sends, without making any. */
export function record(
  { db }: { db: ApplicationDatabase },
  count: number,
  {
    at = Date.now(),
    task = 'grouping-judge',
    handoff = 'confirmed',
    ledger = true,
    job = null,
  }: {
    at?: number;
    task?: string;
    handoff?: 'confirmed' | 'not-sent' | 'indeterminate' | null;
    ledger?: boolean;
    job?: number | null;
  } = {},
) {
  db.transaction((tx) => {
    for (let n = 0; n < count; n++) {
      const id = randomUUID();
      tx.db.run(sql`INSERT INTO ai_usage
        (id, job_id, attempt_kind, attempt_id, task, profile_revision_id, started_at_ms, outcome, cost_kind)
        SELECT ${id}, ${job}, ${job === null ? 'maintenance' : 'job'}, 'made-up', ${task}, id, ${at}, 'success', 'unknown'
        FROM ai_profile_revisions LIMIT 1`);
      if (ledger)
        tx.db.run(sql`INSERT INTO ai_subscription_calls
          (id, connection_id, binding, generation, basis, input, recipe, handoff, status)
          SELECT ${id}, id, active_binding, 1, ${id}, ${id}, 'grouping-pair', ${handoff},
            ${handoff === null ? 'possible' : 'settled'}
          FROM ai_connections LIMIT 1`);
    }
  });
}
/** The time zone that the owner chose in Settings. */
export function setZone({ db }: { db: ApplicationDatabase }, zone: string) {
  db.transaction((tx) =>
    tx.db.run(sql`INSERT OR REPLACE INTO config_records
      (namespace, key, value_json, revision, updated_at_ms)
      VALUES ('ui', 'timeZone', ${JSON.stringify(zone)}, 1, 1)`),
  );
}
