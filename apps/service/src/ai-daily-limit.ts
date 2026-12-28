import { languageSettingsRow } from '@accomplice/ai';
import type { ReadDatabase } from '@accomplice/store';
import { localDay } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { viewTimeZone } from './view-reads.js';

/** Finding the edges of a day is slow, and nearly every caller asks about one. */
let latest: (ReturnType<typeof localDay> & { zone: string }) | undefined;
function dayAt(now: number, zone: string) {
  if (latest?.zone !== zone || now < latest.start || now >= latest.end)
    latest = { ...localDay(now, zone), zone };
  return latest;
}

/** A send that may have left, by the time that permission to send was saved. */
export const countedSends = (from: number, until: number) => sql`
  ai_usage u INDEXED BY ai_usage_time_task
  -- CROSS keeps the day outside. The other way round reads every old send.
  CROSS JOIN ai_subscription_calls c ON c.id = u.id
  WHERE u.started_at_ms >= ${from} AND u.started_at_ms < ${until}
    AND u.task <> 'embedding' AND c.handoff IS NOT 'not-sent'`;

/** Today's checks on all connections together, in the owner's time zone. */
export function dailyCheckStatus(db: ReadDatabase, now: number) {
  const { enabled, dailyCheckLimit: limit } = languageSettingsRow(db);
  const day = dayAt(now, viewTimeZone(db));
  const { used } = db.get<{ used: number }>(
    sql`SELECT count(*) AS used FROM ${countedSends(day.start, day.end)}`,
  )!;
  return {
    enabled,
    used,
    limit,
    reached: used >= limit,
    resetAtMs: day.end,
    localDate: day.date,
    timeZone: day.zone,
  };
}

/** Work waits here until the day has room again. No attempt is spent. */
export const dailyLimitWait = 'ai-daily-limit';

/** The one place that decides whether today still takes another check. */
export class DailyChecks {
  constructor(private readonly now: () => number) {}

  status(db: ReadDatabase) {
    return dailyCheckStatus(db, this.now());
  }
  hasRoom(db: ReadDatabase, now = this.now()) {
    return !dailyCheckStatus(db, now).reached;
  }
}
