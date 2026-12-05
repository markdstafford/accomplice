import { randomUUID } from 'node:crypto';
import {
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { SlackIntake, SlackSession, slackTime } from '@accomplice/source-slack';
import {
  CommonRecords,
  initialHealth,
  readSlackSource,
  registerSourceChanges,
  slackAccessAt,
  slackLiveState,
  slackModelOpen,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
} from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { broker } from '../ai-broker.js';
import { AiDispatchWriter, AiJobs } from '../ai-jobs.js';
import { installGroupingRoute } from '../grouping.test-support.js';

test.each(['gap', 'endpoint'] as const)(
  'ten stale/fresh Slack checkpoints do not disturb 100 model jobs parked on the %s',
  async (mode) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const db = new ApplicationDatabase(':memory:');
    const jobs = new Jobs(db, {
      clock: {
        now: Date.now,
        timer(delay, run) {
          const timer = setTimeout(run, delay);
          return () => clearTimeout(timer);
        },
      },
    });
    const unblock = vi.spyOn(jobs, 'unblock');
    const accessPage = Promise.withResolvers<void>();
    try {
      db.migrate();
      registerSourceChanges(db);
      const properties = new Properties(db, jobs);
      properties.registerItemKind(
        'participant',
        ({ itemId }) => 'actor:' + itemId,
      );
      const records = new CommonRecords(db, properties, jobs);
      const registry = new NamespaceRegistry();
      registerConversationTuning(registry);
      const sourceId = randomUUID();
      const binding = 'synthetic-binding';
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
      const viewer = identity.slackUserId;
      const place = { sourceId, identifier: 'CFIXTURE' };
      const at = Date.now();
      // Exercise freshness without advancing the independent Job clock past
      // the provider-probe deadline or the held Slack call's lease.
      let slackElapsed = 0;
      const wall = () => Date.now() + slackElapsed;
      const mono = () => wall() - at;
      let accessReads = 0;
      jobs.defineDestination('slack.users.conversations', {
        ratePerSecond: 100,
        burst: 1,
        maxInFlight: 1,
      });
      const session = new SlackSession(
        db,
        () => 'fixture-slot',
        async (request) => {
          expect(request.method).toBe('users.conversations');
          accessReads++;
          await accessPage.promise;
          return {
            kind: 'page',
            page: {
              method: 'users.conversations',
              rows: [
                {
                  id: place.identifier,
                  name: 'fixture',
                  is_channel: true,
                  is_member: true,
                },
              ],
              cursor: '',
              limited: false,
            },
          };
        },
        wall,
      );
      const intake = new SlackIntake(
        session,
        jobs,
        records,
        () => binding,
        mono,
      );
      const dispatch = new AiDispatchWriter(db, jobs);
      let quota = false;
      let calls = 0;
      const ai = new AiJobs(
        db,
        jobs,
        broker(
          {
            aiInspect: async (request) => dispatch.inspect(request),
            aiBegin: async (request) => dispatch.begin(request),
          },
          { readAi: async () => null },
          async (_url, init) => {
            calls++;
            if (quota) return Response.json({ error: {} }, { status: 402 });
            const { messages } = JSON.parse(String(init?.body)) as {
              messages: { role: string; content: string }[];
            };
            const output = messages
              .find(({ role }) => role === 'user')!
              .content.startsWith('Conversation task conversation-summary')
              ? { summary: 'Fixture summary' }
              : {
                  title: 'Fixture',
                  state: 'Open',
                  outcome: null,
                  mover: [],
                  progress: null,
                };
            return Response.json({
              choices: [
                {
                  finish_reason: 'stop',
                  message: { content: JSON.stringify(output) },
                },
              ],
            });
          },
        ),
        dispatch,
      );
      const formation = new Conversations(
        db,
        jobs,
        records,
        properties,
        new ConfigurationStore(db, registry),
        () => undefined,
        Date.now,
        undefined,
        {
          priority: () => 0,
          tuning: { pauseMs: 0, maxWaitMs: 0 },
          async generate(job, task, prompt, schema, guards, payload) {
            const result = await ai.generateStructured(
              job,
              task,
              prompt,
              schema,
              guards,
              payload,
            );
            if (result.kind !== 'result') return result;
            return {
              ...result,
              provenance: {
                task,
                provider: 'openai-compatible',
                model: result.provenance.model,
                profileId: result.provenance.profileId,
                profileRevision: result.provenance.revisionNumber,
              },
            };
          },
        },
      );
      formation.initialize();
      properties.seal();
      db.transaction((tx) => {
        installGroupingRoute(tx);
        tx.db.run(
          sql`UPDATE ai_routes SET profile_id = 'fast' WHERE task = 'conversation-summary'`,
        );
        writeSlackConnection(tx, sourceId, identity, wall(), false);
        writeSourceHealth(tx, sourceId, initialHealth(wall()), wall());
        intake.changed(tx, readSlackSource(tx.db)!, 'connected');
        const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
        records.access(
          tx,
          { place, viewer, visible: true, sourceVersion },
          wall(),
        );
        records.place(
          tx,
          {
            ...place,
            name: 'fixture',
            type: 'channel',
            sourceVersion,
            link: 'https://fixture.slack.com/archives/CFIXTURE',
          },
          wall(),
          viewer,
        );
      });
      function open() {
        const result = intake.execute({
          ...base,
          kind: 'open',
          point: { wall: wall(), mono: mono() },
        });
        if (result.kind !== 'opened')
          throw new Error('Synthetic socket did not open');
        return { ...base, connection: result.connection };
      }
      let messageIndex = 0;
      function post(count: number) {
        db.transaction((tx) => {
          for (let n = 0; n < count; n++) {
            // Separate structural units in the same permitted Slack place.
            const sourceTime = at - 60_000 - messageIndex++ * 3_600_000;
            const timestamp = slackTime(sourceTime);
            records.message(
              tx,
              {
                sourceId,
                place,
                timestamp,
                sourceTime,
                identifier: place.identifier + '/' + timestamp,
                link: null,
                sourceVersion: { kind: 'original', observation: 1 },
                markup: {
                  text: 'Synthetic conversation ' + n,
                  mentions: [],
                  links: [],
                  references: [],
                },
              },
              wall(),
              viewer,
            );
          }
        });
      }
      const live = () => db.read((r) => r.select().from(slackLiveState).get()!);
      const fresh = () =>
        slackAccessAt({ ...live(), held: false }, wall(), mono());
      const state = () =>
        db.read((r) =>
          r.all<{
            key: string;
            state: string;
            reason: string | null;
            claims: number;
          }>(sql`
        SELECT j.key,j.state,j.blocked_reason AS reason,count(a.id) AS claims
        FROM jobs j LEFT JOIN job_attempts a ON a.job_id = j.id
        WHERE j.type IN ('conversations.conversation-properties', 'conversations.conversation-summary')
        GROUP BY j.id ORDER BY j.key
      `),
        );
      const wakes = () =>
        db.read((r) =>
          r.all<{ reason: string; seq: number }>(sql`
        SELECT reason,seq FROM job_wakes WHERE reason NOT LIKE 'slack-%' ORDER BY reason
      `),
        );

      jobs.start();
      let connection = open();
      await vi.advanceTimersByTimeAsync(1_000);
      if (mode === 'endpoint') {
        // Stale Slack RPC admission does not stop otherwise runnable inference.
        slackElapsed += 20_001;
        expect(fresh()).toBe(false);
        post(1);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(state().map(({ state }) => state)).toEqual(['done', 'done']);
        expect(calls).toBe(2);
        expect(
          intake.execute({
            ...connection,
            kind: 'tick',
            point: { wall: wall(), mono: mono() },
          }),
        ).toEqual({ kind: 'ok' });
        quota = true;
      }
      post(50);
      if (mode === 'gap') {
        expect(
          intake.execute({
            ...connection,
            kind: 'gap',
            reason: 'connection interrupted',
          }),
        ).toEqual({ kind: 'gap' });
        connection = open();
      }
      await vi.advanceTimersByTimeAsync(1_000);
      const parkedReason =
        mode === 'gap'
          ? 'conversation-source-held:' + sourceId
          : 'ai-endpoint-paused:scripted-grouping';
      const parked = state().filter(({ state }) => state === 'blocked');
      expect(parked).toHaveLength(100);
      expect(new Set(parked.map(({ key }) => key)).size).toBe(100);
      expect(
        parked.every(
          ({ reason, claims }) => reason === parkedReason && claims === 1,
        ),
      ).toBe(true);
      expect(accessReads).toBe(mode === 'gap' ? 1 : 0);
      if (mode === 'gap') expect(calls).toBe(0);
      const before = { jobs: state(), wakes: wakes(), calls };
      const { held, gapRunId, accessGeneration, connectionGeneration } = live();
      expect(held).toBe(mode === 'gap');
      expect(gapRunId !== null).toBe(mode === 'gap');
      expect(db.read((r) => slackModelOpen(r, sourceId))).toBe(
        mode === 'endpoint',
      );
      for (let cycle = 0; cycle < 10; cycle++) {
        slackElapsed += 20_001;
        expect(intake.execute({ ...connection, kind: 'tick' })).toEqual({
          kind: 'ok',
        });
        expect(fresh()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect({ jobs: state(), wakes: wakes(), calls }).toEqual(before);
        expect(
          intake.execute({
            ...connection,
            kind: 'tick',
            point: { wall: wall(), mono: mono() },
          }),
        ).toEqual({ kind: 'ok' });
        expect(fresh()).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect({ jobs: state(), wakes: wakes(), calls }).toEqual(before);
        expect(live()).toMatchObject({
          held,
          gapRunId,
          accessGeneration,
          connectionGeneration,
        });
      }

      if (mode === 'gap') {
        accessPage.resolve();
        await vi.advanceTimersByTimeAsync(60_000); // Two inference permits per second.
        expect(accessReads).toBe(1);
        expect(live().held).toBe(false);
        expect(wakes().filter(({ reason }) => reason === parkedReason)).toEqual(
          [{ reason: parkedReason, seq: expect.any(Number) }],
        );
        expect(
          unblock.mock.calls.filter(([, reason]) => reason === parkedReason),
        ).toHaveLength(1);
        expect(state()).toEqual(
          parked.map((row) => ({
            ...row,
            state: 'done',
            reason: null,
            claims: 2,
          })),
        );
        expect(calls).toBe(before.calls + 100);
      }
    } finally {
      accessPage.resolve();
      const stopped = jobs.stop();
      await vi.advanceTimersByTimeAsync(jobs.tuning.drainMs + 1);
      await stopped;
      db.close();
      vi.useRealTimers();
    }
  },
);
