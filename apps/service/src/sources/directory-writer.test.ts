import { randomUUID } from 'node:crypto';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  ensureSourceIdentity,
  initialHealth,
  registerSourceChanges,
  sourceAccounts,
  sourceEvidence,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import { eq, sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import {
  SlackDirectory,
  SlackSession,
  validatePage,
  type SlackReadTransport,
} from '@accomplice/source-slack';
import { waitFor } from '../wait-for.test-support.js';

test('enriches unknown user display facts without a selected manager field or a bot profile lookup', async () => {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  for (const method of ['team.profile.get', 'users.profile.get'])
    jobs.defineDestination('slack.' + method, {
      ratePerSecond: 1000,
      burst: 1,
      maxInFlight: 1,
    });
  properties.seal();
  const sourceId = randomUUID();
  const self = 'USELF';
  let waiting = false;
  const release = Promise.withResolvers<void>();
  const photo = 'https://media.example.test/photo.png';
  const transport = vi.fn<SlackReadTransport>(async (request) => {
    if (request.method === 'team.profile.get')
      return validatePage(request, { ok: true, profile: { fields: [] } });
    if (request.method !== 'users.profile.get')
      throw new Error('Unexpected fixture read');
    if (request.user === 'USTALE') {
      waiting = true;
      await release.promise;
    }
    return validatePage(request, {
      ok: true,
      profile: { display_name: 'Display', image_192: photo },
    });
  });
  const session = new SlackSession(db, () => 'fixture-slot', transport);
  const directory = new SlackDirectory(session, jobs, records, () => null);
  try {
    const read = (identifier: string) =>
      db.readCommitted((r) =>
        r
          .select()
          .from(sourceAccounts)
          .where(eq(sourceAccounts.identifier, identifier))
          .get(),
      );
    const id = db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'TTEST',
          workspaceName: 'Fixture',
          workspaceDomain: 'fixture',
          slackUserId: self,
          slackUserDisplayName: null,
          appId: 'ATEST',
          grantedScopes: [],
        },
        Date.now(),
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(Date.now()), Date.now());
      const anchor = (identifier: string) =>
        ensureSourceIdentity(
          records,
          tx,
          'account',
          { sourceId, identifier },
          Date.now(),
          self,
        );
      const id = anchor('UPROFILE');
      anchor('USTALE');
      anchor('BUNKNOWN');
      records.account(
        tx,
        {
          sourceId,
          identifier: 'UAPP',
          kind: 'app',
          sourceVersion: { kind: 'snapshot', sequence: 1 },
        },
        Date.now(),
      );
      directory.configure(tx);
      return id;
    });
    jobs.start();
    await vi.waitFor(() => expect(waiting).toBe(true));
    expect(read('UPROFILE')).toMatchObject({
      id,
      kind: 'unknown',
      ordered: false,
      name: 'Display',
      photo,
      nameSeed: {
        value: 'Display',
        observation: { sourceId, observation: 'profile' },
      },
      photoSeed: {
        value: photo,
        observation: { sourceId, observation: 'profile' },
      },
    });
    db.transaction((tx) =>
      records.account(
        tx,
        {
          sourceId,
          identifier: 'USTALE',
          kind: 'person',
          name: 'Newer classification',
          sourceVersion: { kind: 'revision', revision: '123.000001' },
        },
        Date.now(),
      ),
    );
    release.resolve();
    await vi.waitFor(() =>
      expect(
        db.readCommitted(
          (r) =>
            r.get<{ phase: string }>(
              sql`SELECT phase FROM slack_directory_cycles`,
            )?.phase,
        ),
      ).toBe('idle'),
    );
    expect(read('USTALE')).toMatchObject({
      kind: 'person',
      name: 'Newer classification',
      photo: null,
    });
    expect(read('BUNKNOWN')).toMatchObject({
      kind: 'unknown',
      name: null,
      photo: null,
    });
    expect(
      transport.mock.calls.flatMap(([request]) =>
        request.method === 'users.profile.get' ? [request.user] : [],
      ),
    ).toEqual(['UPROFILE', 'USTALE']);
    expect(
      db.readCommitted((r) =>
        r
          .select()
          .from(sourceEvidence)
          .where(eq(sourceEvidence.factKey, 'participant-manager'))
          .all(),
      ),
    ).toEqual([]);
  } finally {
    release.resolve();
    await jobs.stop();
    db.close();
  }
});

test('enriches an account anchored after the profile scan and before the directory goes idle', async () => {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
  const phase = () =>
    db.readCommitted(
      (r) =>
        r.get<{ phase: string }>(sql`SELECT phase FROM slack_directory_cycles`)
          ?.phase,
    );
  const vipQueued = Promise.withResolvers<void>();
  const jobs = new Jobs(db, {
    log(event) {
      if (
        event.type === 'slack.participant-directory' &&
        event.event === 'commit' &&
        event.outcome === 'committed-current' &&
        phase() === 'vip'
      )
        vipQueued.resolve();
    },
  });
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  for (const method of ['team.profile.get', 'users.profile.get'])
    jobs.defineDestination('slack.' + method, {
      ratePerSecond: 1000,
      burst: 1,
      maxInFlight: 1,
    });
  properties.seal();
  const sourceId = randomUUID();
  const viewer = 'USELF';
  const session = new SlackSession(
    db,
    () => 'fixture-slot',
    async (request) =>
      validatePage(
        request,
        request.method === 'team.profile.get'
          ? { ok: true, profile: { fields: [] } }
          : { ok: true, profile: { display_name: 'Invented profile' } },
      ),
  );
  const directory = new SlackDirectory(session, jobs, records, () => null);
  try {
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'TTEST',
          workspaceName: 'Fixture',
          workspaceDomain: 'fixture',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'ATEST',
          grantedScopes: [],
        },
        Date.now(),
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(Date.now()), Date.now());
      directory.configure(tx);
    });
    jobs.start();
    await waitFor(() => vipQueued.promise.then(() => true), {
      description:
        'the directory to finish scanning profiles and queue VIP work',
      deadlineMs: 5_000,
      intervalMs: 20,
    });
    // The commit event precedes the next worker timer. Insert the anchor
    // between the two actual directory jobs, without a synthetic VIP reader.
    expect(phase()).toBe('vip');
    const identifier = 'URICH';
    const id = db.transaction((tx) =>
      ensureSourceIdentity(
        records,
        tx,
        'account',
        { sourceId, identifier },
        Date.now(),
        viewer,
      ),
    );
    await vi.waitFor(() => expect(phase()).toBe('idle'));
    expect(
      db.readCommitted((r) =>
        r.select().from(sourceAccounts).where(eq(sourceAccounts.id, id)).get(),
      ),
    ).toMatchObject({ identifier, name: 'Invented profile', kind: 'unknown' });
  } finally {
    await jobs.stop();
    db.close();
  }
});
