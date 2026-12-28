import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  connectionById,
  observeSession,
  readUsage,
  resolveCheck,
} from '@accomplice/ai';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { runGroupingMaintenance } from './grouping-maintenance.js';
import { chooseClaude, chooseModel } from './ai-setup.test-support.js';
import { scriptedGrouping } from './grouping.test-support.js';
import type { ClaudeCompletion, ClaudeRuntime } from './claude-runtime.js';
import { acquireLocks } from './lock.js';
import { canonicalDirectory } from './settings.js';

const side = (id: string) => ({
  places: ['synthetic'],
  participants: [],
  start: 0,
  end: 1,
  messages: [{ id, text: 'synthetic request' }],
});
const input = {
  left: side('a'),
  right: side('b'),
  admitted: [
    { code: 'slack_link' as const, left: 'a', right: 'b', marker: 'synthetic' },
  ],
  budget: 12000,
};

const judged = {
  relation: 'same',
  confidence: 'high',
  reason: 'Scripted common outcome',
  supportingMessageIds: ['a', 'b'],
};

test('maintenance refuses a live owner before opening the store or looking up credentials', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grouping-lock-'));
  const account = canonicalDirectory(home);
  const data = join(home, 'configured');
  mkdirSync(account, { recursive: true, mode: 0o700 });
  mkdirSync(data, { mode: 0o700 });
  const release = acquireLocks(account, data);
  const fetch = vi.fn();
  const get = vi.fn();
  try {
    await expect(
      runGroupingMaintenance([input], {
        accountHome: home,
        env: { ACCOMPLICE_DATA_DIR: data },
        fetch,
        slots: { get },
      }),
    ).rejects.toMatchObject({ code: 'service_running' });
    expect(fetch).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  } finally {
    release();
    rmSync(home, { recursive: true, force: true });
  }
});

test('maintenance sends nothing while AI is off', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grouping-off-'));
  const account = canonicalDirectory(home);
  mkdirSync(account, { recursive: true, mode: 0o700 });
  const db = new ApplicationDatabase(join(account, 'accomplice.sqlite'));
  db.migrate();
  chooseModel(db).configure({ enabled: false });
  db.close();
  const fetch = vi.fn();
  try {
    expect(
      await runGroupingMaintenance([input], {
        accountHome: home,
        env: {},
        fetch,
        wait: async () => {},
      }),
    ).toEqual(['needs_setup']);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('one-shot dispatch records each validation attempt without creating jobs', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grouping-maintenance-'));
  const account = canonicalDirectory(home);
  mkdirSync(account, { recursive: true, mode: 0o700 });
  const filename = join(account, 'accomplice.sqlite');
  const db = new ApplicationDatabase(filename);
  db.migrate();
  chooseModel(db);
  const { id: revision } = db.read(
    (read) => resolveCheck(read, 'grouping-pair').selected!.revision,
  );
  db.close();
  let calls = 0;
  try {
    const result = await runGroupingMaintenance([input], {
      accountHome: home,
      env: {},
      fetch: scriptedGrouping(() => calls++, true),
      wait: async () => {},
    });
    expect(result).toEqual(['same']);
    expect(calls).toBe(2);
    const reader = new ApplicationDatabase(filename, Date.now, {
      readonly: true,
    });
    try {
      expect(
        reader.readCommitted((tx) =>
          tx.all(
            sql`SELECT attempt_kind, job_id, outcome, profile_revision_id FROM ai_usage ORDER BY rowid`,
          ),
        ),
      ).toEqual([
        {
          attempt_kind: 'maintenance',
          job_id: null,
          outcome: 'invalid-output',
          profile_revision_id: revision,
        },
        {
          attempt_kind: 'maintenance',
          job_id: null,
          outcome: 'success',
          profile_revision_id: revision,
        },
      ]);
      expect(
        reader.readCommitted((tx) => tx.all(sql`SELECT id FROM jobs`)),
      ).toEqual([]);
      expect(
        reader.readCommitted((tx) =>
          readUsage(tx, {
            from: '2000-01-01T00:00:00Z',
            to: '2100-01-01T00:00:00Z',
            groupBy: 'task',
          }),
        ).items,
      ).toMatchObject([{ id: 'grouping-judge', calls: 2 }]);
    } finally {
      reader.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a Claude account answers too, and a lost send is not repeated in the next run', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grouping-claude-'));
  const account = canonicalDirectory(home);
  mkdirSync(account, { recursive: true, mode: 0o700 });
  const filename = join(account, 'accomplice.sqlite');
  const db = new ApplicationDatabase(filename);
  db.migrate();
  const seat = chooseClaude(db);
  db.close();
  let answer: ClaudeCompletion = { kind: 'ambiguous' };
  const prompts: string[] = [];
  const claudeRuntime: ClaudeRuntime = {
    inspect: async () => ({ kind: 'matching', value: seat }),
    async prepare(login) {
      expect(login).toBe(seat.login);
      return {
        kind: 'matching',
        value: {
          account: seat,
          submit: async ({ prompt }) => {
            prompts.push(prompt);
            return answer;
          },
          close() {},
        },
      };
    },
  };
  const run = () =>
    runGroupingMaintenance([input], {
      accountHome: home,
      env: {},
      claudeRuntime,
      wait: async () => {},
    });
  try {
    // The installed Claude Code needs the folder of this account.
    expect(
      await runGroupingMaintenance([input], {
        accountHome: home,
        env: {},
        slots: { get: async () => undefined },
        wait: async () => {},
      }),
    ).toEqual(['failed']);
    const after = new ApplicationDatabase(filename);
    after.transaction(({ db: tx }) => {
      const connection = connectionById(tx, 'claude')!;
      expect(connection.pause).toMatchObject({ reason: 'sign-in-required' });
      const value = { ...seat, models: seat.models };
      observeSession(tx, connection.id, { kind: 'matching', value }, 1);
    });
    after.close();

    expect(await run()).toEqual(['failed']);
    expect(prompts).toHaveLength(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    // One prompt retry, as in the service. After that it waits an hour.
    expect(await run()).toEqual(['failed']);
    expect(await run()).toEqual(['failed']);
    expect(prompts).toHaveLength(2);
    vi.setSystemTime(Date.now() + 3_600_000);
    answer = { kind: 'complete', text: JSON.stringify(judged) };
    expect(await run()).toEqual(['same']);
    expect(prompts).toHaveLength(3);
  } finally {
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  }
});

test('the daily limit holds the rest, and a later run with room asks them', async () => {
  const home = mkdtempSync(join(tmpdir(), 'grouping-daily-'));
  const account = canonicalDirectory(home);
  mkdirSync(account, { recursive: true, mode: 0o700 });
  const filename = join(account, 'accomplice.sqlite');
  const limit = (value: number) => {
    const db = new ApplicationDatabase(filename);
    db.migrate();
    if (!db.read((tx) => resolveCheck(tx, 'grouping-pair').selected))
      chooseModel(db);
    db.transaction((tx) =>
      tx.db.run(
        sql`UPDATE ai_language_settings SET daily_check_limit = ${value}`,
      ),
    );
    db.close();
  };
  let calls = 0;
  const run = (repairs: boolean) =>
    runGroupingMaintenance([input, input, { ...input, admitted: [] }], {
      accountHome: home,
      env: {},
      fetch: scriptedGrouping(() => calls++, repairs),
      wait: async () => {},
    });
  const held = 'held_daily_limit';
  try {
    limit(1);
    // The first answer cannot be read, and the second try is refused.
    expect(await run(true)).toEqual([held, held, held]);
    expect(calls).toBe(1);
    limit(2);
    expect(await run(false)).toEqual(['same', held, held]);
    expect(calls).toBe(2);
    expect(await run(false)).toEqual([held, held, held]);
    expect(calls).toBe(2);
    limit(4);
    expect(await run(false)).toEqual(['same', 'same', 'failed']);
    expect(calls).toBe(4);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
