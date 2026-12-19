import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import Fastify from 'fastify';
import { ApplicationDatabase } from '@accomplice/store';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  readSlackSource,
  registerSourceChanges,
  slackEventReceipts,
  slackLiveState,
  slackModelOpen,
  sourceAccounts,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { SlackIntake, SlackSession } from '@accomplice/source-slack';
import { logSlackHistory } from './history-log.js';
import { gapLogRecords, gapRecord } from './history-log.test-support.js';

const retention = 30 * 86_400_000;

test('records a first partial live member event without defaulting to person and preserves intake fences', async () => {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  let wall = Date.now();
  let mono = 50_000;
  const now = () => wall;
  const clock = () => mono;
  const logs: string[] = [];
  const app = Fastify({
    logger: { stream: { write: (line: string) => logs.push(line) } },
  });
  const diagnostics = () => gapLogRecords(logs.join(''));
  const sourceId = randomUUID();
  const binding = 'synthetic-current-pair';
  const base = { sourceId, binding };
  const identity = {
    appId: 'APP',
    workspaceId: 'TTEAM',
    workspaceName: 'Fixture',
    workspaceDomain: 'fixture',
    slackUserId: 'UUSER',
    slackUserDisplayName: null,
    grantedScopes: [],
  };
  const session = new SlackSession(
    db,
    () => 'synthetic-user-slot',
    async () => ({ kind: 'retry' }),
    now,
    (event) => logSlackHistory(app.log, event),
  );
  const intake = new SlackIntake(session, jobs, records, () => binding, clock);
  try {
    db.transaction((tx) => {
      writeSlackConnection(tx, sourceId, identity, wall, false);
      writeSourceHealth(tx, sourceId, initialHealth(wall), wall);
      intake.changed(tx, readSlackSource(tx.db)!, 'connected');
    });
    const first = intake.execute({ ...base, kind: 'open' });
    if (first.kind !== 'opened') throw new Error('Fixture must be Live');
    const admitted = { ...base, connection: first.connection };
    const account = {
      kind: 'account',
      eventId: 'EvAccepted',
      time: wall,
      revision: '1796000000.000001',
      member: { id: 'UDEMO', real_name: 'Synthetic' },
    } as const;
    expect(
      intake.execute({ ...admitted, kind: 'event', event: account }),
    ).toEqual({ kind: 'ack' });
    expect(
      intake.execute({
        ...admitted,
        kind: 'event',
        event: { ...account, eventId: 'EvExpired', time: wall - retention - 1 },
      }),
    ).toEqual({ kind: 'ignored' });
    const partial = db.read((d) => d.select().from(sourceAccounts).get())!;
    expect(partial).toMatchObject({
      kind: 'unknown',
      name: 'Synthetic',
      kindObservation: null,
    });
    expect(db.read((d) => d.select().from(slackEventReceipts).all())).toEqual([
      {
        sourceId,
        eventId: 'EvAccepted',
        committedAt: wall,
        expiresAt: wall + retention,
      },
    ]);
    expect(
      intake.execute({
        ...admitted,
        kind: 'event',
        event: {
          ...account,
          eventId: 'EvClassified',
          revision: '1796000000.000002',
          member: { ...account.member, is_bot: false },
        },
      }),
    ).toEqual({ kind: 'ack' });
    expect(db.read((d) => d.select().from(sourceAccounts).get())).toMatchObject(
      {
        id: partial.id,
        kind: 'person',
        kindObservation: {
          sourceId,
          observation: 'account-event',
          sourceVersion: { kind: 'revision', revision: '1796000000.000002' },
        },
      },
    );
    const heldAt = db.changeLog.head();
    const before = db.read((d) => d.select().from(slackLiveState).get())!;
    // Writer observes an hour of IPC lag, but the socket still has a known
    // continuous coverage point. The absence of a fresh persisted checkpoint
    // is not evidence of a coverage break.
    wall += 60 * 60_000;
    mono += 60 * 60_000;
    expect(
      intake.execute({ ...admitted, kind: 'tick', point: { wall, mono } }),
    ).toEqual({ kind: 'ok' });
    expect(db.read((d) => d.select().from(slackLiveState).get())).toMatchObject(
      {
        accessGeneration: before.accessGeneration,
        connectionGeneration: before.connectionGeneration,
      },
    );
    expect(db.read((d) => slackModelOpen(d, sourceId))).toBe(true);
    const registration = vi.spyOn(session, 'afterCommit');
    expect(() =>
      db.transaction((tx) => {
        intake.boot(tx);
        throw new Error('Synthetic sentinel: abort after gap initiation');
      }),
    ).toThrow('Synthetic sentinel: abort after gap initiation');
    expect(registration).toHaveBeenCalledWith(expect.anything(), {
      code: 'live-gap-opened',
      reason: 'unknown',
    });
    expect(diagnostics()).toEqual([]);
    expect(db.read((d) => slackModelOpen(d, sourceId))).toBe(true);
    expect(
      intake.execute({
        ...admitted,
        kind: 'gap',
        reason: 'Mac woke',
        diagnostic: { reason: 'transport-loss' },
        boundary: wall,
      }),
    ).toEqual({ kind: 'gap' });
    expect(
      intake.execute({
        ...admitted,
        kind: 'gap',
        reason: 'Mac woke',
        boundary: wall,
      }),
    ).toEqual({ kind: 'obsolete' });
    expect(diagnostics()).toEqual([gapRecord({ reason: 'transport-loss' })]);
    expect(db.read((d) => d.select().from(slackLiveState).get())).toMatchObject(
      {
        accessGeneration: before.accessGeneration + 1,
        connectionGeneration: before.connectionGeneration,
      },
    );
    expect(db.read((d) => readSlackSource(d)!.health)).toMatchObject({
      accessCheckPending: true,
      live: { status: 'behind' },
    });
    expect(db.changeLog.readAfter(heldAt, 10)).toContainEqual(
      expect.objectContaining({ requiresResnapshot: true }),
    );
    db.transaction((tx) => intake.boot(tx));
    const opened = intake.execute({ ...base, kind: 'open' });
    if (opened.kind !== 'opened')
      throw new Error('Could not reopen fixture socket');
    expect(
      intake.execute({
        ...base,
        connection: opened.connection,
        kind: 'event',
        event: account,
      }),
    ).toEqual({ kind: 'duplicate' });
    expect(
      db.read((d) => d.select().from(slackEventReceipts).all()),
    ).toHaveLength(2);
    expect(
      intake.execute({ ...admitted, kind: 'event', event: account }),
    ).toEqual({ kind: 'obsolete' });
    expect(
      intake.execute({
        ...base,
        connection: opened.connection,
        kind: 'gap',
        reason: 'intake interrupted',
        diagnostic: { reason: 'malformed-envelope' },
      }),
    ).toEqual({ kind: 'gap' });
    expect(diagnostics()).toEqual([gapRecord({ reason: 'transport-loss' })]);
  } finally {
    db.close();
    await app.close();
  }
});
