import { languageSettingsRow } from '@accomplice/ai';
import type { JobEvent, WorkerClock } from '@accomplice/jobs';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { localDay } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { viewTimeZone } from './view-reads.js';

/** Finding the edges of a day is slow, and nearly every caller asks about one. */
type Day = ReturnType<typeof localDay> & { zone: string };
let latest: Day | undefined;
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

/** What a conversation takes on average, until there is enough to go by. */
export const usualChecksPerConversation = 6;
const enough = { days: 7, conversations: 50 };
const detailsJob = 'conversations.conversation-properties:';
/**
 * The checks that a conversation took lately. Every one that is finished gets
 * a details check, so those say how many there were.
 */
export function checksPerConversation(db: ReadDatabase, now: number) {
  const recent = countedSends(now - enough.days * 86_400_000, now);
  const { sends, conversations } = db.get<{
    sends: number;
    conversations: number;
  }>(sql`SELECT
    (SELECT count(*) FROM ${recent}) AS sends,
    (SELECT count(DISTINCT (SELECT j.key FROM jobs j WHERE j.id = u.job_id
        AND j.key LIKE ${detailsJob + '%'})) FROM ${recent}
      AND u.task = 'conversation-properties' AND u.outcome = 'success'
    ) AS conversations`)!;
  return conversations < enough.conversations
    ? usualChecksPerConversation
    : sends / conversations;
}

export type DailyCheckStatus = ReturnType<typeof dailyCheckStatus>;

/** Work waits here until the day has room again. No attempt is spent. */
export const dailyLimitWait = 'ai-daily-limit';

/** While work waits, the clock is read this often. It can jump or stand still. */
const recheckMs = 30_000;

export type Timer = WorkerClock['timer'];
const systemTimer: Timer = (delay, fn) => {
  const handle = setTimeout(fn, delay);
  handle.unref();
  return () => clearTimeout(handle);
};

/**
 * Decides whether today takes another check, and wakes the work that waited
 * once it does. A refusal marks work as held. Everything that can make room
 * calls `reconcile`: an edit, a new time zone, a send that never left, a new
 * day and a start. Nothing here is saved, because the sends say it all.
 */
export class DailyChecks {
  /** Work may be waiting for room. A new process has to assume so. */
  #held = true;
  /** The day last seen full. Only what calls `reconcile` can make room in it. */
  #full: { day: Day; limit: number } | undefined;
  #day: Day | undefined;
  #running = false;
  #reported = false;
  #cancel: (() => void) | undefined;
  constructor(
    private readonly now: () => number,
    private readonly port: {
      database: ApplicationDatabase;
      /** Wake every check that waits for the day. */
      wake(tx: DatabaseTransaction): void;
      timer?: Timer | undefined;
    },
    private log: (event: JobEvent) => void = () => {},
  ) {}

  /** False means that the caller's check waits on `dailyLimitWait`. */
  hasRoom(db: ReadDatabase, now = this.now()) {
    const day = dayAt(now, viewTimeZone(db));
    // Thousands of checks may ask in a row. Once is enough to count.
    if (
      this.#full?.day !== day ||
      this.#full.limit !== languageSettingsRow(db).dailyCheckLimit
    ) {
      const status = dailyCheckStatus(db, now);
      if (!status.reached) return true;
      this.#fill(day, status);
    }
    this.#held = true;
    this.#arm();
    return false;
  }

  #fill(day: Day, status: DailyCheckStatus) {
    this.#full = { day, limit: status.limit };
    this.#day = day;
    if (this.#reported) return;
    this.#reported = true;
    this.#report('reached', status);
  }
  #report(
    outcome: string,
    { used, limit, resetAtMs }: Omit<DailyCheckStatus, 'enabled'>,
  ) {
    const counts = { used, limit, resetAtMs };
    this.log({ event: 'worker', type: 'ai.daily-limit', outcome, counts });
  }

  /** Wake what waits if there is room for it now. */
  reconcile(tx: DatabaseTransaction) {
    if (!this.#held) return;
    this.#full = undefined;
    const now = this.now();
    const status = dailyCheckStatus(tx.db, now);
    const day = dayAt(now, viewTimeZone(tx.db));
    const open = status.enabled && !status.reached;
    if (open) this.port.wake(tx);
    this.port.database.afterCommit(tx, () => {
      this.#stopTimer();
      if (open) {
        this.#held = false;
        if (this.#reported) this.#report('open', status);
        this.#reported = false;
        return;
      }
      if (status.reached) this.#fill(day, status);
      this.#day = day;
      // Turning AI on looks again, so there is nothing to wait for before.
      if (status.enabled) this.#arm();
    });
  }

  #arm(wait = Math.min(recheckMs, this.#day!.end - this.now())) {
    if (!this.#running || this.#cancel) return;
    const { timer = systemTimer } = this.port;
    this.#cancel = timer(Math.max(0, wait), () => {
      this.#cancel = undefined;
      this.#look();
    });
  }
  #look() {
    const now = this.now();
    const { start, end } = this.#day!;
    if (now >= start && now < end) return this.#arm();
    try {
      this.port.database.transaction((tx) => this.reconcile(tx));
    } catch {
      // The database could not be written, and nothing was woken. Try again.
      this.#arm(recheckMs);
    }
  }
  #stopTimer() {
    this.#cancel?.();
    this.#cancel = undefined;
  }

  /** Once the sends of the last process are settled. */
  start(tx: DatabaseTransaction, log?: (event: JobEvent) => void) {
    if (log) this.log = log;
    this.#running = true;
    this.reconcile(tx);
  }
  stop() {
    this.#running = false;
    this.#stopTimer();
  }
}
