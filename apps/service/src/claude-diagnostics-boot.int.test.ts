import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { createClient } from '@accomplice/sdk';
import { expect, onTestFailed, test } from 'vitest';
import type { ConversationFixture } from './database-protocol.js';
import {
  configureTeam,
  postTeamMessage,
  seedTeamSource,
} from './claude-team.test-support.js';
import { freePort } from './network.test-support.js';
import { waitFor } from './wait-for.test-support.js';

test('emitted boot logs an injected checked-runtime rejection to its own private log', async () => {
  const port = await freePort();
  const directory = await mkdtemp(join(tmpdir(), 'claude-boot-'));
  const home = join(directory, 'home');
  const data = join(directory, 'data');
  const filename = join(data, 'accomplice.sqlite');
  const logPath = join(data, 'service.log');
  const bearer = Buffer.alloc(32, 18).toString('base64url'); // Invented, disposable credential.
  const sensitive = [
    bearer,
    'invented-session-secret',
    'invented-event-secret',
    'arbitraryProviderField',
    'invented-account-secret',
    'invented-model-secret',
    'invented-prompt-secret',
    'invented-output-secret',
    'invented-sink-exception-secret',
  ];
  await mkdir(home, { mode: 0o700 });
  await mkdir(data, { mode: 0o700 });
  seedTeamSource(filename, { offline: true });

  const child = fork(
    new URL('./claude-diagnostics-boot.test-support.mjs', import.meta.url),
    {
      cwd: directory,
      execPath: process.execPath,
      execArgv: [],
      env: {
        HOME: home,
        TMPDIR: directory,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        ACCOMPLICE_PORT: String(port),
        ACCOMPLICE_SECRET_STORE: 'memory',
        ACCOMPLICE_DATA_DIR: data,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout!.on('data', (chunk) => (stdout += String(chunk)));
  child.stderr!.on('data', (chunk) => (stderr += String(chunk)));
  const safe = (output: string) =>
    sensitive.every((item) => !output.includes(item));
  const closed = once(child, 'close');
  onTestFailed(() => {
    if (stderr && safe(stderr)) console.error(stderr);
  });
  const bootEnded = closed.then(([code, signal]) => {
    throw new Error(
      `Boot fixture exited (code ${code}, signal ${signal}) before replying`,
    );
  });
  // A single bounded request at a time. Ignore other IPC messages by id.
  let sequence = 0;
  async function exchange<T>(
    message: object,
    match: (reply: {
      id?: number;
      ready?: boolean;
      result?: T;
      error?: string;
    }) => boolean,
  ) {
    const reply = Promise.withResolvers<T>();
    const receive = (message: Parameters<typeof match>[0]) => {
      if (match(message)) {
        if (message.error)
          reply.reject(new Error('Boot fixture command failed'));
        else reply.resolve(message.result as T);
      }
    };
    child.on('message', receive);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const sent = new Promise<void>((resolve, reject) => {
        child.send(message, (error) => (error ? reject(error) : resolve()));
      });
      return await Promise.race([
        sent.then(() => reply.promise),
        bootEnded,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Boot fixture reply deadline')),
            10_000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
      child.off('message', receive);
    }
  }
  const request = <T>(message: object) => {
    const id = ++sequence;
    return exchange<T>({ id, ...message }, (reply) => reply.id === id);
  };
  const conversation = <T>(command?: ConversationFixture) =>
    request<T>({ command });
  function read<T>(query: string) {
    const db = new Sqlite(filename, { readonly: true });
    try {
      return db.prepare<[], T>(query).get();
    } finally {
      db.close();
    }
  }
  try {
    await exchange({ bearer }, (reply) => reply.ready === true);
    const client = createClient({
      baseUrl: `http://127.0.0.1:${port}`,
      secret: bearer,
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(6000) }),
    });
    const server = { client, conversation };
    const { attest, scope } = await configureTeam(server, 'included');
    await postTeamMessage(server, 1, 'CPLAN', 'invented-prompt-secret');
    await client.updateAiSubscription({
      body: { ...scope, action: 'enable', expectedVersion: attest.version },
    });
    // Enabling Team seeds the summary asynchronously. Wait for the real job
    // before advancing its clock past the normal generated-work debounce.
    const { due } = await waitFor(
      () =>
        read<{ due: number }>(`
          SELECT max(run_after, not_before) AS due
          FROM jobs
          WHERE type = 'conversations.conversation-summary' AND state = 'pending'
        `),
      {
        description: 'boot fixture summary queued',
        deadlineMs: 6000,
        intervalMs: 50,
      },
    );
    await request({ advanceClockMs: Math.max(0, due - Date.now()) + 1 });
    const settled = await waitFor(
      () =>
        read(`
          SELECT c.status, c.handoff, u.outcome, u.provider_error_code,
            r.state AS retry, r.reason AS blocker
          FROM ai_subscription_calls c JOIN ai_usage u ON u.id = c.id
          JOIN ai_check_retry r ON r.input = c.input
          WHERE c.status <> 'possible' AND c.recipe = 'summary'
        `),
      {
        description: 'boot fixture summary settled',
        deadlineMs: 15_000,
        intervalMs: 50,
      },
    );
    expect(settled).toEqual({
      status: 'settled',
      handoff: 'indeterminate',
      outcome: 'indeterminate',
      provider_error_code: 'claude-team-identity-or-billing',
      retry: 'waiting',
      blocker: 'team-review',
    });
    // The call is accounted for, but only the owner can reopen Team.
    expect(await client.getAiSubscription({})).toMatchObject({
      status: 'paused',
      pause: { reason: 'ambiguous', independentReview: true },
      enabled: [],
    });
    expect(await conversation<number>()).toBe(1);
    const expected = {
      event: 'claude-team-runtime-rejection',
      reasonCode: 'assistant-error',
      stage: 'assistant',
      handoffObserved: true,
      observedStreamStarts: 0,
    };
    const readEntries = async () => {
      const log = await readFile(logPath, 'utf8');
      expect(safe(log)).toBe(true);
      return log
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line) as { event?: string })
        .filter(({ event }) => event === expected.event);
    };
    expect(
      await waitFor(
        async () => {
          const entries = await readEntries();
          return entries.length ? entries : undefined;
        },
        {
          description: 'rejection entry in boot-owned service.log',
          deadlineMs: 4000,
          intervalMs: 40,
        },
      ),
    ).toEqual([expected]);
    child.kill('SIGTERM');
    const stopDeadline = setTimeout(() => child.kill('SIGKILL'), 10_000);
    try {
      expect(await closed).toEqual([0, null]);
    } finally {
      clearTimeout(stopDeadline);
    }
    expect(await readEntries()).toEqual([expected]);
    expect(safe(stdout) && safe(stderr)).toBe(true);
    expect(stdout).toBe('');
    expect(stderr).toBe('');
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL');
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
}, 50_000);
