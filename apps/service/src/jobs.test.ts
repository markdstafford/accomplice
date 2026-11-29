import { ApplicationDatabase } from '@accomplice/store';
import { retentionType, tuningDefaults } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { composeJobs } from './jobs.js';

test.each([undefined, 30])(
  'retention cutoff, bounded recurrence and recovery seed (window override=%s)',
  async (override) => {
    vi.useFakeTimers();
    const retentionMs = override ?? tuningDefaults.retentionMs;
    let wall = 0;
    const options = {
      clock: {
        now: () => wall,
        timer(delay: number, run: () => void) {
          const handle = setTimeout(run, delay);
          return () => clearTimeout(handle);
        },
      },
      tuning: {
        retentionBatch: 1,
        ...(override === undefined ? {} : { retentionMs: override }),
      },
    };
    const ts = 2 * retentionMs;
    wall = ts - retentionMs - 1;
    const db = new ApplicationDatabase(':memory:', options.clock.now);
    try {
      db.migrate();
      db.changeLog.registerKind('fixture', {});
      const append = (subjectId: string) =>
        db.transaction((tx) =>
          tx.recordChange({
            kind: 'fixture',
            subjectKind: 'fixture',
            subjectId,
            data: {},
          }),
        );
      append('first');
      append('second');
      wall = ts - retentionMs;
      append('boundary');
      wall = ts;
      const heads: number[] = [];
      db.changeLog.subscribe((head) => heads.push(head));
      const jobs = composeJobs(db, () => undefined, undefined, options);
      jobs.start();
      await vi.advanceTimersByTimeAsync(5);
      expect(
        db.changeLog.readAfter(0, 10).map(({ subjectId }) => subjectId),
      ).toEqual(['boundary']);
      expect(db.changeLog.head()).toBe(3);
      expect(db.changeLog.oldestRetained()).toBe(3);
      expect(heads).toEqual([]);
      const pending = () =>
        db.read((read) =>
          read.all(sql`SELECT id, run_after, last_trigger_seq FROM jobs
      WHERE state='pending' AND type=${retentionType}`),
        );
      const beforeRestart = pending();
      expect(beforeRestart).toMatchObject([
        { run_after: ts + tuningDefaults.maintenanceMs },
      ]);
      const stopped = jobs.stop();
      await vi.advanceTimersByTimeAsync(1);
      await stopped;

      const replacement = composeJobs(db, () => undefined, undefined, options);
      replacement.start();
      expect(pending()).toEqual(beforeRestart);
      const stoppedAgain = replacement.stop();
      await vi.advanceTimersByTimeAsync(1);
      await stoppedAgain;
    } finally {
      db.close();
      vi.useRealTimers();
    }
  },
);

test('prune, recurrence, and attempt completion roll back together', async () => {
  vi.useFakeTimers();
  const now = () => Date.now();
  vi.setSystemTime(10);
  const db = new ApplicationDatabase(':memory:', now);
  try {
    db.migrate();
    db.changeLog.registerKind('fixture', {});
    db.transaction((tx) =>
      tx.recordChange({
        kind: 'fixture',
        subjectKind: 'fixture',
        subjectId: 'one',
        data: {},
      }),
    );
    vi.setSystemTime(20);
    const jobs = composeJobs(db, () => undefined, undefined, {
      clock: {
        now,
        timer(delay, run) {
          const id = setTimeout(run, delay);
          return () => clearTimeout(id);
        },
      },
      tuning: { retentionMs: 1 },
    });
    const schedule = jobs.scheduleRetention.bind(jobs);
    vi.spyOn(jobs, 'scheduleRetention').mockImplementation((tx, at, seed) => {
      if (seed) schedule(tx, at, seed);
      else throw new Error('recurrence failure');
    });
    jobs.start();
    await vi.advanceTimersByTimeAsync(2);
    expect(db.changeLog.readAfter(0, 10)).toHaveLength(1);
    expect(db.changeLog.oldestRetained()).toBe(1);
    expect(
      db.read((read) => read.all(sql`SELECT outcome FROM job_attempts`)),
    ).toEqual([{ outcome: 'retry' }]);
    expect(
      db.read((read) => read.get(sql`SELECT count(*) AS n FROM jobs`)),
    ).toEqual({ n: 1 });
    const stopped = jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
  } finally {
    db.close();
    vi.useRealTimers();
  }
});
