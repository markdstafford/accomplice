import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import { ApplicationDatabase, ConfigurationStore } from '@accomplice/store';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  readSlackSource,
  registerSourceChanges,
  slackEventReceipts,
  slackLiveState,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  createLiveSocket,
  liveBindingKey,
  SlackIntake,
  SlackSession,
} from '@accomplice/source-slack';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Shared synthetic wire fixture.
import { fakeSocketMode } from '../../../../packages/source-slack/test/fake-slack/socket.js';
import { composeNamespaces } from '../namespaces.js';
import { logSlackHistory } from './history-log.js';
import { SlackLiveCoordinator } from './live.js';
import type { SourceState } from './state.js';

const secret = 'Invented private wording';
const ts = '1796000000.000100';
const copy = { type: 'message', user: 'UOTHER', ts, text: secret };
// A thread root whose reply count fell, as after a deleted reply.
const unreadable = {
  type: 'message',
  subtype: 'message_changed',
  channel: 'CONE',
  channel_type: 'channel',
  event_ts: '1796000100.000100',
  message: { ...copy, thread_ts: ts, reply_count: 1 },
  previous_message: { ...copy, thread_ts: ts, reply_count: 2 },
};

async function liveFixture() {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const records = new CommonRecords(db, new Properties(db, jobs), jobs);
  const logs: string[] = [];
  const app = Fastify({
    logger: { stream: { write: (line: string) => logs.push(line) } },
  });
  const slots = ['synthetic-user', 'synthetic-app'] as const;
  const binding = liveBindingKey(slots);
  const sourceId = randomUUID();
  const identity = {
    appId: 'AAPPCOMP',
    workspaceId: 'TACME',
    workspaceName: 'Acme',
    workspaceDomain: 'acme',
    slackUserId: 'UPRIYA',
    slackUserDisplayName: null,
    grantedScopes: [],
  };
  const session = new SlackSession(
    db,
    () => slots[0],
    async () => ({ kind: 'retry' }),
    Date.now,
    (event) => logSlackHistory(app.log, event),
  );
  const intake = new SlackIntake(session, jobs, records, () => binding);
  db.transaction((tx) => {
    writeSlackConnection(tx, sourceId, identity, Date.now(), false);
    writeSourceHealth(tx, sourceId, initialHealth(Date.now()), Date.now());
    intake.changed(tx, readSlackSource(tx.db)!, 'connected');
  });
  const mode = fakeSocketMode();
  let ahead = 0;
  const coordinator = new SlackLiveCoordinator(
    {
      slackState: async () =>
        ({
          source: {
            ...identity,
            id: sourceId,
            status: 'connected',
            health: initialHealth(Date.now()),
          },
          version: slots,
          readable: slots,
        }) as unknown as SourceState,
      slackLive: async (command) => intake.execute(command),
    },
    async () => 'xapp-synthetic',
    createLiveSocket(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            url: 'wss://wss-primary.slack.com/link/?ticket=fake',
          }),
        ),
      mode.connect,
    ),
    () => {},
    () => Date.now() + ahead,
  );
  const state = () => db.read((d) => d.select().from(slackLiveState).get())!;
  return {
    db,
    logs,
    state,
    sockets: mode.sockets,
    receipts: () => db.read((d) => d.select().from(slackEventReceipts).all()),
    record: (code: string) =>
      logs
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line.code === code),
    setLogging: (value: boolean) =>
      new ConfigurationStore(db, composeNamespaces('standard')).put(
        'ui',
        'logRejectedEvents',
        value,
        Date.now(),
      ),
    // Reconnect backoff is controlled; only the coordinator's clock moves.
    connect: async (index: number) => {
      ahead += 60_000;
      await vi.waitFor(() => {
        coordinator.refresh();
        expect(mode.sockets).toHaveLength(index + 1);
      });
      const socket = mode.sockets[index]!;
      socket.hello();
      await vi.waitFor(() => expect(state().opening).not.toBeNull());
      return socket;
    },
    close: async () => {
      await coordinator.close();
      db.close();
      await app.close();
    },
  };
}

test('one unreadable event opens one gap however often Slack resends it, and a different one still opens another', async () => {
  const f = await liveFixture();
  try {
    const first = await f.connect(0);
    first.deliver('first', 'EvUnreadable', unreadable);
    await vi.waitFor(() => expect(f.state().opening).toBeNull());
    const afterFirst = f.state();
    expect(afterFirst.held).toBe(true);
    // The rejected copy never counts as an accepted event.
    expect(afterFirst.lastAcceptedAt).toBeNull();
    expect(first.acks).toEqual([]);

    const second = await f.connect(1);
    for (const copy of ['resend-1', 'resend-2']) {
      second.deliver(copy, 'EvUnreadable', unreadable);
      await vi.waitFor(() => expect(second.acks).toContain(copy));
    }
    expect(second.readyState).toBe(1);
    expect(f.state().accessGeneration).toBe(afterFirst.accessGeneration);
    expect(f.record('live-gap-opened')).toHaveLength(1);

    second.deliver('other', 'EvAnother', unreadable);
    await vi.waitFor(() => expect(f.state().opening).toBeNull());
    expect(f.state().accessGeneration).toBe(afterFirst.accessGeneration + 1);
    expect(second.acks).not.toContain('other');
    expect(f.receipts().map(({ eventId }) => eventId)).toEqual([
      'EvUnreadable',
      'EvAnother',
    ]);
  } finally {
    await f.close();
  }
});

test('a rejection that cannot be recorded is not acknowledged', async () => {
  const f = await liveFixture();
  try {
    const socket = await f.connect(0);
    f.db.transaction((tx) =>
      tx.db.run(
        `CREATE TRIGGER reject_receipt BEFORE INSERT ON slack_event_receipt
         BEGIN SELECT RAISE(ABORT, 'synthetic'); END`,
      ),
    );
    socket.deliver('first', 'EvUnreadable', unreadable);
    await vi.waitFor(() => expect(f.state().opening).toBeNull());
    expect(socket.acks).toEqual([]);
    expect(f.receipts()).toEqual([]);
    expect(f.record('live-gap-opened')).toMatchObject([
      { reason: 'writer-failure' },
    ]);
  } finally {
    await f.close();
  }
});

test.each([undefined, false, true])(
  'describes a rejected event only when the setting is on (%s), without its contents',
  async (setting) => {
    const f = await liveFixture();
    try {
      if (setting !== undefined)
        expect(f.setLogging(setting)).toMatchObject({ ok: true });
      const socket = await f.connect(0);
      socket.deliver('first', 'EvUnreadable', {
        ...unreadable,
        message: { ...unreadable.message, [secret]: secret },
      });
      await vi.waitFor(() => expect(f.state().opening).toBeNull());
      const second = await f.connect(1);
      second.deliver('resend', 'EvUnreadable', unreadable);
      await vi.waitFor(() => expect(second.acks).toEqual(['resend']));
      // The existing gap record does not depend on the setting.
      expect(f.record('live-gap-opened')).toHaveLength(1);
      const details = f.record('live-event-rejected');
      if (setting !== true) expect(details).toEqual([]);
      else {
        expect(details).toHaveLength(1);
        expect(details[0]).toMatchObject({
          level: 30,
          stage: 'slack-history',
          rejectionSite: 'decoder',
          eventType: 'message',
          subtype: 'message_changed',
          problems: [
            { field: 'message.other', code: 'added' },
            { field: 'message.reply_count', code: 'changed' },
          ],
        });
        const line = JSON.stringify(details);
        for (const value of [secret, ts, 'UOTHER', 'CONE', 'EvUnreadable'])
          expect(line).not.toContain(value);
      }
    } finally {
      await f.close();
    }
  },
);
