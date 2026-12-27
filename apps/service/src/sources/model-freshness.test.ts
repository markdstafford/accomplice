import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import {
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import {
  Jobs,
  modelInputKey,
  modelInputWait,
  type JobEvent,
  type WorkerClock,
} from '@accomplice/jobs';
import {
  Lifecycle,
  outcomeEvidenceTask,
  registerLifecycleTuning,
} from '@accomplice/lifecycle';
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
import { chooseModel } from '../ai-setup.test-support.js';
import { unblockCheck } from '../ai-writer.js';

type Mode = 'gap' | 'endpoint';

// Drain the real promise continuations between scheduled worker callbacks;
// only time advances virtually. A case cannot touch its peer's clock.
class FixtureClock implements WorkerClock {
  #at = Date.now();
  #advancing = false;
  #closed = false;
  readonly #alarms = new Set<{ at: number; run: () => void }>();

  now = () => this.#at;

  timer(delay: number, run: () => void) {
    if (this.#closed) throw new Error('Slack fixture clock is closed');
    // A zero-delay timer created during a pump belongs to the next tick.
    const alarm = {
      at: this.#at + Math.max(this.#advancing ? 1 : 0, delay),
      run,
    };
    this.#alarms.add(alarm);
    return () => {
      this.#alarms.delete(alarm);
    };
  }

  async advance(ms: number, signal?: AbortSignal, until?: () => boolean) {
    if (this.#closed || this.#advancing)
      throw new Error('Slack fixture clock cannot advance');
    this.#advancing = true;
    const end = this.#at + ms;
    try {
      for (let turns = 0; turns < 8_192; turns++) {
        signal?.throwIfAborted();
        await nextTurn();
        signal?.throwIfAborted();
        if (until?.()) return;

        let next;
        for (const alarm of this.#alarms)
          if (!next || alarm.at < next.at) next = alarm;
        if (!next || next.at > end) {
          this.#at = end;
          return;
        }
        this.#at = next.at;
        this.#alarms.delete(next);
        next.run();
      }
      throw new Error('Slack fixture exceeded its worker timer turn bound');
    } finally {
      this.#advancing = false;
    }
  }

  dispose() {
    if (this.#advancing)
      throw new Error('Slack fixture clock is still advancing');
    this.#closed = true;
    this.#alarms.clear();
  }
}

function ownFixture(mode: Mode, deadline: AbortSignal) {
  const clock = new FixtureClock();
  const cancel = new AbortController();
  const signal = AbortSignal.any([deadline, cancel.signal]);
  const accessPage = mode === 'gap' ? Promise.withResolvers<void>() : undefined;
  let db: ApplicationDatabase | undefined;
  let jobs: Jobs | undefined;
  let unblock: ReturnType<typeof spyUnblock> | undefined;
  let shutdown: Promise<void> | undefined;

  function spyUnblock(worker: Jobs) {
    return vi.spyOn(worker, 'unblock');
  }

  async function dispose(body: Promise<void>) {
    cancel.abort();
    accessPage?.resolve();
    // The runner owns the original failure. Joining also makes sure no body
    // advancement overlaps with the stop pump, even after a runner timeout.
    await body.catch(() => undefined);

    const failures: Error[] = [];
    async function attempt(
      resource: string,
      release: () => void | Promise<void>,
    ) {
      try {
        await release();
      } catch (cause) {
        failures.push(
          new Error(`Slack ${mode} cleanup: ${resource}`, { cause }),
        );
      }
    }
    let drained = !jobs;
    if (jobs) {
      const worker = jobs;
      await attempt('worker drain', async () => {
        let settled = false;
        const stopped = worker.stop().then(
          () => {
            settled = drained = true;
          },
          (cause: unknown) => {
            settled = true;
            failures.push(
              new Error(`Slack ${mode} cleanup: worker stop`, { cause }),
            );
          },
        );
        await clock.advance(
          worker.tuning.drainMs + worker.tuning.abortGraceMs + 1,
          undefined,
          () => settled,
        );
        if (!settled)
          throw new Error('Worker did not settle within its drain window');
        await stopped;
      });
    }
    // On a worker failure, closing under an unjoined handler is not safe.
    if (drained) await attempt('SQLite close', () => db?.close());
    await attempt('clock disposal', () => clock.dispose());
    await attempt('spy restore', () => {
      unblock?.mockRestore();
    });
    if (failures.length) throw new AggregateError(failures);
  }

  return {
    clock,
    signal,
    accessPage,
    database() {
      return (db = new ApplicationDatabase(':memory:', clock.now));
    },
    worker(database: ApplicationDatabase, log: (event: JobEvent) => void) {
      return (jobs = new Jobs(database, {
        clock,
        log,
        onFatal: () => cancel.abort(new Error(`Slack ${mode} worker failed`)),
      }));
    },
    watchUnblock(worker: Jobs) {
      return (unblock = spyUnblock(worker));
    },
    shutdown(body: Promise<void>) {
      return (shutdown ??= dispose(body));
    },
  };
}

test.for(['gap', 'endpoint'] as const)(
  'ten stale/fresh Slack checkpoints do not disturb 100 model jobs parked on the %s',
  // Catches a hang. The gap case takes 2 to 8 s depending on the runner.
  { timeout: 60_000 },
  async (mode, { signal, onTestFinished }) => {
    const fixture = ownFixture(mode, signal);
    const advance = (ms: number) => fixture.clock.advance(ms, fixture.signal);
    onTestFinished(() => fixture.shutdown(body));

    async function exercise() {
      const db = fixture.database();
      let evidenceCommitted = 0;
      const jobs = fixture.worker(db, ({ event, type, outcome }) => {
        if (
          event === 'commit' &&
          type === 'lifecycle.evidence' &&
          outcome === 'committed-current'
        )
          evidenceCommitted++;
      });
      const unblock = fixture.watchUnblock(jobs);
      db.migrate();
      registerSourceChanges(db);
      const properties = new Properties(db, jobs, { now: fixture.clock.now });
      properties.registerItemKind(
        'participant',
        ({ itemId }) => 'actor:' + itemId,
      );
      const records = new CommonRecords(db, properties, jobs);
      const registry = new NamespaceRegistry();
      registerConversationTuning(registry);
      registerLifecycleTuning(registry);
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
      const at = fixture.clock.now();
      // Exercise freshness without advancing the independent Job clock past
      // the provider-probe deadline or the held Slack call's lease.
      let slackElapsed = 0;
      const wall = () => fixture.clock.now() + slackElapsed;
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
          await fixture.accessPage?.promise;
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
      const dispatch = new AiDispatchWriter(
        db,
        jobs,
        unblockCheck(jobs),
        undefined,
        fixture.clock.now,
      );
      let quota = false;
      let calls = 0;
      let evidenceCalls = 0;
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
            const { messages } = JSON.parse(String(init?.body)) as {
              messages: { role: string; content: string }[];
            };
            const prompt = messages.find(
              ({ role }) => role === 'user',
            )!.content;
            const evidence = prompt.startsWith('Evaluate the latest evidence');
            if (evidence) evidenceCalls++;
            else calls++;
            if (quota) return Response.json({ error: {} }, { status: 402 });
            const output = evidence
              ? {
                  verdict: 'unsettled',
                  witnesses: [],
                  reason: 'No confirmation',
                }
              : prompt.startsWith('Conversation task conversation-summary')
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
      const config = new ConfigurationStore(db, registry);
      const formation = new Conversations(
        db,
        jobs,
        records,
        properties,
        config,
        () => undefined,
        fixture.clock.now,
        undefined,
        {
          priority: () => 0,
          tuning: { pauseMs: 0, maxWaitMs: 0 },
          async generate(job, task, prompt, schema, guards, payload) {
            const result = await ai.generateStructured(
              job,
              task === 'conversation-summary' ? 'summary' : 'properties',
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
                identity: result.provenance.identity,
              },
            };
          },
        },
      );
      if (mode === 'gap') {
        const lifecycle = new Lifecycle(db, properties, jobs, config, records, {
          now: fixture.clock.now,
          priority: () => 0,
          generatedOutcome: true,
          propertiesOutstanding: (tx, address) =>
            formation.hasGeneratedPropertiesObligation(tx, address),
          prepareProjection: (tx, viewer) =>
            formation.prepareProjection(tx, viewer),
          author: () => undefined,
          fetchOriginal: async () => ({ status: 'retryable' }),
          reconsider: () => {},
          async generate(job, prompt, schema, guards, payload, validate) {
            const result = await ai.generateStructured(
              job,
              'outcome-evidence',
              prompt,
              schema,
              guards,
              payload,
              validate,
            );
            if (result.kind !== 'result') return result;
            return {
              ...result,
              provenance: {
                task: outcomeEvidenceTask,
                provider: 'openai-compatible',
                model: result.provenance.model,
                profileId: result.provenance.profileId,
                profileRevision: result.provenance.revisionNumber,
                identity: result.provenance.identity,
              },
            };
          },
        });
        formation.observeProjection(lifecycle);
      }
      formation.initialize();
      properties.seal();
      const provider = chooseModel(db).connection('scripted').id;
      db.transaction((tx) => {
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
                body: {
                  original: {},
                  normalize: (original) => ({
                    markdown: original.text ?? '',
                    translation: { occurrences: [] },
                    context: {},
                  }),
                },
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
      const endpointSlots = () =>
        db.read((r) =>
          r.all(sql`
        SELECT j.key, r.state, r.reason, r.due_at AS dueAt
        FROM ai_check_retry r JOIN jobs j ON j.id = r.job_id
        WHERE r.destination = ${provider} ORDER BY j.key
      `),
        );

      jobs.start();
      let connection = open();
      await advance(1_000);
      if (mode === 'endpoint') {
        // Stale Slack RPC admission does not stop otherwise runnable inference.
        slackElapsed += 20_001;
        expect(fresh()).toBe(false);
        post(1);
        await advance(1_000);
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
        // Keep the real Slack gap closed past the soft wait before starting
        // its access barrier. An enqueue-time deadline would already expire.
        await advance(121_000);
        expect(evidenceCalls).toBe(0);
        expect(
          db.read((db) =>
            db.all(
              sql`SELECT address FROM lifecycle_rows WHERE evidence_gate IS NOT NULL`,
            ),
          ),
        ).toEqual([]);
        connection = open();
      }
      await advance(1_000);
      const sourceHold = 'conversation-source-held:' + sourceId;
      const parked = state().filter(({ state }) => state === 'blocked');
      expect(parked).toHaveLength(100);
      expect(new Set(parked.map(({ key }) => key)).size).toBe(100);
      for (const { key, reason, claims } of parked) {
        expect(claims, key).toBe(1);
        expect(reason, key).toBe(
          mode === 'gap' ? sourceHold : modelInputWait(modelInputKey(key)),
        );
      }
      if (mode === 'endpoint')
        expect(endpointSlots()).toEqual(
          parked.map(({ key }) => ({
            key,
            state: 'waiting',
            reason: 'quota',
            dueAt: expect.any(Number),
          })),
        );
      expect(accessReads).toBe(mode === 'gap' ? 1 : 0);
      if (mode === 'gap') expect(calls).toBe(0);
      expect(evidenceCalls).toBe(0);
      const snapshot = () => ({
        jobs: state(),
        wakes: wakes(),
        calls,
        evidenceCalls,
        ...(mode === 'endpoint' && { slots: endpointSlots() }),
      });
      const before = snapshot();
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
        await advance(1);
        expect(snapshot()).toEqual(before);
        expect(live()).toMatchObject({
          held,
          gapRunId,
          accessGeneration,
          connectionGeneration,
        });
        expect(
          intake.execute({
            ...connection,
            kind: 'tick',
            point: { wall: wall(), mono: mono() },
          }),
        ).toEqual({ kind: 'ok' });
        expect(fresh()).toBe(true);
        await advance(1);
        expect(snapshot()).toEqual(before);
        expect(live()).toMatchObject({
          held,
          gapRunId,
          accessGeneration,
          connectionGeneration,
        });
      }

      if (mode === 'gap') {
        fixture.accessPage!.resolve();
        // Keep observing after the expected commits: delayed duplicate
        // dispatches can still run in the remainder of this window.
        await advance(95_000);
        expect(accessReads).toBe(1);
        expect(live().held).toBe(false);
        expect(wakes().filter(({ reason }) => reason === sourceHold)).toEqual([
          { reason: sourceHold, seq: expect.any(Number) },
        ]);
        expect(
          unblock.mock.calls.filter(([, reason]) => reason === sourceHold),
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
        expect(evidenceCalls).toBe(50);
        expect(evidenceCommitted).toBe(50);
      }
    }
    const body = exercise();
    await body;
  },
);
