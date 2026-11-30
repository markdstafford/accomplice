import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { ApplicationDatabase } from '@accomplice/store';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  readSlackSource,
  registerSourceChanges,
  slackEventReceipts,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { SlackIntake, SlackSession } from '@accomplice/source-slack';

const retention = 30 * 86_400_000;

test('detects sleep with no disconnect, survives replay across restart, and rejects unseen expired events', () => {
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
    expect(db.read((d) => d.select().from(slackEventReceipts).all())).toEqual([
      {
        sourceId,
        eventId: 'EvAccepted',
        committedAt: wall,
        expiresAt: wall + retention,
      },
    ]);
    const heldAt = db.changeLog.head();
    wall += 60 * 60_000;
    mono += 60 * 60_000;
    expect(intake.execute({ ...admitted, kind: 'tick' })).toEqual({
      kind: 'gap',
    });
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
    ).toHaveLength(1);
    expect(
      intake.execute({ ...admitted, kind: 'event', event: account }),
    ).toEqual({ kind: 'obsolete' });
  } finally {
    db.close();
  }
});
