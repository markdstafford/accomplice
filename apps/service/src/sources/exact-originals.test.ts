import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  slackLiveState,
  slackAccessOpen,
  sourceMessages,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import { expect, test, vi } from 'vitest';
import {
  SlackBackfill,
  SlackConnector,
  createSlackReadTransport,
  SlackSession,
} from '@accomplice/source-slack';

test.each(['open', 'held', 'reopened'] as const)(
  'exact original lookup is scoped and distinguishes a hold (gate: %s)',
  async (gate) => {
    const db = new ApplicationDatabase(':memory:');
    const now = () => 150_000;
    const place = { sourceId: 'fixture', identifier: 'C1' };
    const replyAt = '120.000000';
    const rootAt = '110.000000';
    const target = { place, nativeId: 'C1/' + replyAt };
    try {
      db.migrate();
      registerSourceChanges(db);
      const jobs = new Jobs(db);
      const properties = new Properties(db, jobs);
      const records = new CommonRecords(db, properties, jobs);
      const setGate = (held: boolean) =>
        db.transaction((tx) => {
          tx.db
            .insert(slackLiveState)
            .values({
              sourceId: place.sourceId,
              binding: 'fixture-binding',
              held,
              accessGeneration: 1,
            })
            .onConflictDoUpdate({
              target: slackLiveState.sourceId,
              set: { held },
            })
            .run();
          records.setSourceGate(tx, place.sourceId, held, null, null);
        });
      const fetch = vi.fn<typeof globalThis.fetch>(async () => {
        if (gate !== 'open') {
          setGate(true);
          if (gate === 'reopened') setGate(false);
        }
        return Response.json({
          ok: true,
          messages: [
            {
              type: 'message',
              ts: rootAt,
              text: 'Do not materialize the root',
              user: 'U1',
            },
            {
              type: 'message',
              ts: replyAt,
              thread_ts: rootAt,
              text: 'Recovered reply',
              user: 'U1',
            },
          ],
        });
      });
      const transport = createSlackReadTransport(
        () => Promise.resolve('xoxp-fixture-only-key'),
        fetch,
        now,
      );
      const slot = 'memory-00000000-0000-4000-8000-000000000001';
      const session = new SlackSession(db, () => slot, transport, now);
      const connector = new SlackConnector(
        new SlackBackfill(session, jobs, records, () => 1),
      );
      properties.seal();
      db.transaction((tx) => {
        writeSlackConnection(
          tx,
          place.sourceId,
          {
            workspaceId: 'T1',
            workspaceName: 'Test',
            workspaceDomain: 'test',
            slackUserId: 'U1',
            slackUserDisplayName: null,
            appId: 'A1',
            grantedScopes: [],
          },
          now(),
          false,
        );
        writeSourceHealth(tx, place.sourceId, initialHealth(now()), now());
        records.access(
          tx,
          {
            place,
            viewer: 'U1',
            visible: true,
            sourceVersion: { kind: 'snapshot', sequence: 1 },
          },
          now(),
        );
        records.message(
          tx,
          {
            ...place,
            identifier: target.nativeId,
            parent: { sourceId: place.sourceId, identifier: 'C1/' + rootAt },
            place,
            sourceTime: 120_000,
            timestamp: replyAt,
            sourceVersion: { kind: 'original' },
            link: null,
            originalMissing: true,
          },
          now(),
          'U1',
        );
      });
      expect(
        await connector.fetchExactOriginal(target, () => false),
      ).toMatchObject({
        originals: [{ status: 'unavailable', id: target.nativeId }],
      });
      const unverified = {
        place: { ...place, identifier: 'C2' },
        nativeId: 'C2/' + rootAt,
      };
      expect(
        await connector.fetchExactOriginal(unverified, () => true),
      ).toMatchObject({
        originals: [{ status: 'unavailable', id: unverified.nativeId }],
      });
      expect(fetch).not.toHaveBeenCalled();
      const exact = await connector.fetchExactOriginal(target, () => true);
      if (gate !== 'open') {
        expect(exact).toEqual({ status: 'held' });
        expect(db.read((db) => slackAccessOpen(db, place.sourceId))).toBe(
          gate === 'reopened',
        );
        expect(
          db.read((db) => db.select().from(sourceMessages).all()),
        ).toMatchObject([
          { identifier: target.nativeId, originalMissing: true },
        ]);
        expect(fetch).toHaveBeenCalledTimes(1);
        return;
      }
      expect(exact).toMatchObject({
        status: 'complete',
        originals: [
          {
            status: 'recovered',
            message: { identifier: target.nativeId, text: 'Recovered reply' },
          },
        ],
      });
      const request = new URL(String(fetch.mock.calls[0]![0]));
      expect(request.pathname).toBe('/api/conversations.replies');
      const parameters = new URLSearchParams(
        String(fetch.mock.calls[0]![1]?.body),
      );
      expect(Object.fromEntries(parameters)).toMatchObject({
        channel: 'C1',
        ts: rootAt,
        oldest: replyAt,
        latest: replyAt,
        inclusive: 'true',
      });
      expect(
        db.read((db) => db.select().from(sourceMessages).all()),
      ).toMatchObject([
        { identifier: target.nativeId, originalMissing: false },
      ]);
      db.transaction((tx) =>
        records.access(
          tx,
          {
            place,
            viewer: 'U1',
            visible: false,
            sourceVersion: { kind: 'snapshot', sequence: 2 },
          },
          now(),
        ),
      );
      expect(
        await connector.fetchExactOriginal(target, () => true),
      ).toMatchObject({
        originals: [{ status: 'not_visible', id: target.nativeId }],
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  },
);
