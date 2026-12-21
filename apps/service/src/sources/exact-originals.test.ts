import { sql } from 'drizzle-orm';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  placeAccessEvidence,
  registerSourceChanges,
  slackLiveState,
  slackAccessOpen,
  sourceMessageBodies,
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
  mapMessage,
  slackMessage,
  SlackSession,
} from '@accomplice/source-slack';

test.each([
  'open',
  'held',
  'reopened',
  'blocks',
  'empty',
  'bodyless',
  'miss',
  'stale',
  'delete',
  'supersede',
  'revoke',
  'regain',
  'fault',
] as const)(
  'recovers both bodies only while the original is current and visible (%s)',
  async (scenario) => {
    const db = new ApplicationDatabase(':memory:');
    const now = () => 150_000;
    const place = { sourceId: 'fixture', identifier: 'C1' };
    const replyAt = '120.000000';
    const rootAt = '110.000000';
    const target = { place, nativeId: 'C1/' + replyAt };
    const identity = {
      workspaceId: 'T1',
      workspaceName: 'Test',
      workspaceDomain: 'test',
      slackUserId: 'U1',
      slackUserDisplayName: null,
      appId: 'A1',
      grantedScopes: [],
    };
    const structural = {
      ...place,
      identifier: target.nativeId,
      parent: { sourceId: place.sourceId, identifier: 'C1/' + rootAt },
      place,
      sourceTime: 120_000,
      timestamp: replyAt,
      link: null,
    };
    const blocks = [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text: 'Blocks only' }],
          },
        ],
      },
    ];
    const requested = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const racing = (['delete', 'supersede', 'revoke', 'regain'] as const).some(
      (race) => scenario === race,
    );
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
        if (scenario === 'held' || scenario === 'reopened') {
          setGate(true);
          if (scenario === 'reopened') setGate(false);
        }
        requested.resolve();
        if (racing) await release.promise;
        const reply = {
          type: 'message',
          ts: replyAt,
          thread_ts: rootAt,
          user: 'U1',
          ...(racing ? { edited: { ts: '130.000000' } } : {}),
          ...(scenario === 'blocks' || scenario === 'fault'
            ? { blocks, edited: { ts: '125.000000' } }
            : scenario === 'bodyless'
              ? {}
              : { text: scenario === 'empty' ? '' : 'Recovered reply' }),
        };
        return Response.json({
          ok: true,
          messages: [
            {
              type: 'message',
              ts: rootAt,
              text: 'Do not materialize the root',
              user: 'U1',
            },
            ...(scenario === 'miss' ? [] : [reply]),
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
        writeSlackConnection(tx, place.sourceId, identity, now(), false);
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
        records.markOriginalsFetch(tx);
        records.message(
          tx,
          {
            ...structural,
            sourceVersion:
              scenario === 'stale'
                ? { kind: 'edited', edited: '125.000000' }
                : { kind: 'original' },
            originalMissing: true,
          },
          now(),
          'U1',
        );
      });
      const snapshot = () =>
        db.readCommitted((d) => ({
          rows: d.select().from(sourceMessages).all(),
          pairs: d.select().from(sourceMessageBodies).all(),
        }));
      const before = snapshot();
      const version = before.rows[0]!.materialVersion;
      // Model Lifecycle's material-version clause. Slack independently checks the place epoch.
      const recover = () =>
        connector.fetchExactOriginal(target, (d) => {
          const row = d.select().from(sourceMessages).get();
          return !!row?.originalMissing && row.materialVersion === version;
        });
      const setAccess = (visible: boolean, sequence: number) =>
        db.transaction((tx) =>
          records.access(
            tx,
            {
              place,
              viewer: 'U1',
              visible,
              sourceVersion: { kind: 'snapshot', sequence },
            },
            now(),
          ),
        );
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
      if (racing) {
        const exact = recover();
        try {
          await requested.promise;
          if (scenario === 'delete') {
            db.transaction((tx) =>
              records.message(
                tx,
                {
                  ...structural,
                  sourceVersion: { kind: 'deleted' },
                },
                now(),
                'U1',
              ),
            );
            expect(snapshot()).toMatchObject({
              rows: [{ id: before.rows[0]!.id, deleted: true, text: null }],
              pairs: [],
            });
          } else if (scenario === 'supersede') {
            const current = mapMessage(
              { sourceId: place.sourceId, identity, sequence: 10 },
              place.identifier,
              slackMessage.parse({
                ts: replyAt,
                thread_ts: rootAt,
                text: 'Current original',
              }),
            );
            if (current.kind !== 'message')
              throw new Error('Expected a message');
            db.transaction((tx) =>
              records.message(tx, current.message, now(), 'U1'),
            );
            expect(snapshot()).toMatchObject({
              rows: [{ text: 'Current original', originalMissing: false }],
              pairs: [
                {
                  markdown: 'Current original',
                  evidence: { original: { text: 'Current original' } },
                },
              ],
            });
          } else {
            setAccess(false, 2);
            if (scenario === 'regain') setAccess(true, 3);
            expect(
              db.readCommitted((d) => placeAccessEvidence(d, place, 'U1')),
            ).toMatchObject({ visible: scenario === 'regain' });
            expect(snapshot()).toEqual(before);
          }
          const winner = snapshot();
          release.resolve();
          expect(await exact).toMatchObject({
            originals: [
              { status: scenario === 'revoke' ? 'not_visible' : 'unavailable' },
            ],
          });
          expect(snapshot()).toEqual(winner);
        } finally {
          release.resolve();
          await exact;
        }
        return;
      }
      if (scenario === 'fault') {
        const head = db.changeLog.head();
        db.transaction((tx) =>
          tx.db
            .run(sql`CREATE TEMP TRIGGER fail_restore BEFORE INSERT ON source_message_bodies
            WHEN (SELECT original_missing FROM source_messages WHERE id=new.message_id)=0
            BEGIN SELECT raise(ABORT, 'staged restoration'); END`),
        );
        await expect(recover()).resolves.toEqual({ status: 'retryable' });
        expect(snapshot()).toEqual(before);
        expect(db.changeLog.head()).toBe(head);
        db.transaction((tx) => tx.db.run(sql`DROP TRIGGER fail_restore`));
        // Retry with the same provider input after the write fault is removed.
        fetch.mockClear();
      }
      const exact = await recover();
      if (scenario === 'held' || scenario === 'reopened') {
        expect(exact).toEqual({ status: 'held' });
        expect(db.read((db) => slackAccessOpen(db, place.sourceId))).toBe(
          scenario === 'reopened',
        );
        expect(
          db.read((db) => db.select().from(sourceMessages).all()),
        ).toMatchObject([
          { identifier: target.nativeId, originalMissing: true },
        ]);
        expect(fetch).toHaveBeenCalledTimes(1);
        return;
      }
      if (
        scenario === 'bodyless' ||
        scenario === 'miss' ||
        scenario === 'stale'
      ) {
        expect(exact).toMatchObject({
          originals: [{ status: 'unavailable', id: target.nativeId }],
        });
        expect(snapshot()).toMatchObject({
          rows: [{ originalMissing: true, text: null }],
          pairs: [],
        });
        return;
      }
      const blocksOnly = scenario === 'blocks' || scenario === 'fault';
      const text = blocksOnly
        ? null
        : scenario === 'empty'
          ? ''
          : 'Recovered reply';
      expect(exact).toMatchObject({
        status: 'complete',
        originals: [
          {
            status: 'recovered',
            message: { identifier: target.nativeId, text },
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
      const restored = snapshot();
      expect(restored).toMatchObject({
        rows: [
          {
            identifier: target.nativeId,
            text,
            originalMissing: false,
            qualifyingPost: false,
            qualifyingEdit: null,
          },
        ],
        pairs: [
          {
            messageId: before.rows[0]!.id,
            markdown: blocksOnly ? 'Blocks only' : text,
            evidence: {
              revision: restored.rows[0]!.sourceVersion,
              original: blocksOnly ? { blocks } : { text },
            },
          },
        ],
      });
      setAccess(false, 2);
      expect(snapshot()).toEqual(restored);
      expect(
        await connector.fetchExactOriginal(target, () => true),
      ).toMatchObject({
        originals: [{ status: 'not_visible', id: target.nativeId }],
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      if (scenario === 'blocks') {
        setAccess(true, 3);
        db.transaction((tx) =>
          records.message(
            tx,
            { ...structural, sourceVersion: { kind: 'deleted' } },
            now(),
            'U1',
          ),
        );
        expect(snapshot()).toMatchObject({
          rows: [
            {
              id: before.rows[0]!.id,
              deleted: true,
              originalMissing: false,
              text: null,
            },
          ],
          pairs: [],
        });
      }
    } finally {
      db.close();
    }
  },
);
