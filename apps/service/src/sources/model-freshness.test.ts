import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn } from 'node:timers/promises';
import {
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import { Jobs, type JobEvent, type WorkerClock } from '@accomplice/jobs';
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
import { expect, test, type TestContext, vi } from 'vitest';
import { broker } from '../ai-broker.js';
import { AiDispatchWriter, AiJobs, type CallPort } from '../ai-jobs.js';
import { installGroupingRoute } from '../grouping.test-support.js';

const phases = [
  'setup/park',
  'checkpoints',
  'release/drain',
  'cleanup',
] as const;
type Phase = (typeof phases)[number];
type Mode = 'gap' | 'endpoint';

function measureCase(mode: Mode) {
  // Same real monotonic phase boundaries as the hosted timing-only baseline.
  // Report once; the finish hook can snapshot a phase that did not complete.
  const start = process.hrtime.bigint();
  const now = () => Number(process.hrtime.bigint() - start) / 1_000_000;
  const samples = new Map<
    Phase,
    { elapsedMs: number; outcome: 'passed' | 'partial' }
  >();
  let active: { phase: Phase; since: number } | undefined = {
    phase: 'setup/park',
    since: 0,
  };
  function finish(at: number, outcome: 'passed' | 'partial') {
    if (!active) return;
    samples.set(active.phase, { elapsedMs: at - active.since, outcome });
    active = undefined;
  }
  function report(outcome: 'passed' | 'failed') {
    const elapsed = now();
    finish(elapsed, 'partial');
    const log = (
      phase: Phase | 'whole-case',
      elapsedMs: number | null,
      outcome: string,
    ) =>
      console.info(
        'SLACK_MODEL_FRESHNESS_PHASE ' +
          JSON.stringify({
            case: mode,
            phase,
            elapsedMs: elapsedMs === null ? null : Number(elapsedMs.toFixed(3)),
            outcome,
          }),
      );
    for (const phase of phases) {
      const sample = samples.get(phase);
      log(
        phase,
        sample?.elapsedMs ?? null,
        sample?.outcome ??
          (mode === 'endpoint' && phase === 'release/drain'
            ? 'not-applicable'
            : 'unreached'),
      );
    }
    log('whole-case', elapsed, outcome);
  }
  return {
    enter(phase: Phase) {
      const at = now();
      finish(at, 'partial');
      active = { phase, since: at };
    },
    complete() {
      finish(now(), 'passed');
    },
    report,
  };
}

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

function testFreshness(
  name: string,
  run: (mode: Mode, context: TestContext) => Promise<void>,
) {
  for (const mode of ['gap', 'endpoint'] as const) {
    // Hosted Linux hit the default guard during the full gap release window.
    test.for([mode])(name, mode === 'gap' ? { timeout: 7_000 } : {}, run);
  }
}

testFreshness(
  'ten stale/fresh Slack checkpoints do not disturb 100 model jobs parked on the %s',
  async (mode, { signal, onTestFinished, task }) => {
    const timing = measureCase(mode);
    const fixture = ownFixture(mode, signal);
    const advance = (ms: number) => fixture.clock.advance(ms, fixture.signal);
    onTestFinished(async () => {
      timing.enter('cleanup');
      let clean = false;
      try {
        await fixture.shutdown(body);
        timing.complete();
        clean = true;
      } finally {
        timing.report(
          clean && task.result?.state === 'pass' ? 'passed' : 'failed',
        );
      }
    });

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
        undefined,
        fixture.clock.now,
      );
      let quota = false;
      let calls = 0;
      let evidenceCalls = 0;
      const summary = { summary: 'Fixture summary' };
      const generated = {
        title: 'Fixture',
        state: 'Open',
        outcome: null,
        mover: [],
        progress: null,
      };
      const outcome = {
        verdict: 'unsettled',
        witnesses: [],
        reason: 'No confirmation',
      };
      // Gap recovery exercises dispatch and publication, not the HTTP adapter.
      // Skip the SDK round trip and the no-key inspection on this fixed route,
      // but let the real writer admit and record each paced provider call.
      const gapProvider: CallPort = async (request, signal) => {
        signal.throwIfAborted();
        const admission = dispatch.begin({
          request,
          observed: {
            endpointVersion: 1, // The endpoint installed by installGroupingRoute.
            credentialVersion: null,
            keyPresent: false,
          },
        });
        if (admission.status === 'inspect')
          throw new Error('Unexpected fixture admission result');
        if (admission.status !== 'dispatch') return admission;

        let output;
        switch (request.task) {
          case 'conversation-summary':
            calls++;
            output = summary;
            break;
          case 'conversation-properties':
            calls++;
            output = generated;
            break;
          case outcomeEvidenceTask:
            evidenceCalls++;
            output = outcome;
            break;
          default:
            throw new Error(
              `Unexpected gap fixture model task: ${request.task}`,
            );
        }
        return {
          status: 'response',
          finishedAtMs: Date.now(),
          body: JSON.stringify(output),
          tokens: {
            input: null,
            output: null,
            cacheRead: null,
            cacheWrite: null,
          },
        };
      };
      // Keep the endpoint case on the HTTP path: its scripted 402 must cause
      // the real provider failure classification and endpoint pause.
      const endpointProvider = broker(
        {
          aiInspect: async (request) => dispatch.inspect(request),
          aiBegin: async (request) => dispatch.begin(request),
        },
        { readAi: async () => null },
        async (_url, init) => {
          const { messages } = JSON.parse(String(init?.body)) as {
            messages: { role: string; content: string }[];
          };
          const prompt = messages.find(({ role }) => role === 'user')!.content;
          const evidence = prompt.startsWith('Evaluate the latest evidence');
          if (evidence) evidenceCalls++;
          else calls++;
          if (quota) return Response.json({ error: {} }, { status: 402 });
          const output = evidence
            ? outcome
            : prompt.startsWith('Conversation task conversation-summary')
              ? summary
              : generated;
          return Response.json({
            choices: [
              {
                finish_reason: 'stop',
                message: { content: JSON.stringify(output) },
              },
            ],
          });
        },
      );
      const ai = new AiJobs(
        db,
        jobs,
        mode === 'gap' ? gapProvider : endpointProvider,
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
              outcomeEvidenceTask,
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
              },
            };
          },
        });
        formation.observeProjection(lifecycle);
      }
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
      expect(evidenceCalls).toBe(0);
      const before = { jobs: state(), wakes: wakes(), calls, evidenceCalls };
      const { held, gapRunId, accessGeneration, connectionGeneration } = live();
      expect(held).toBe(mode === 'gap');
      expect(gapRunId !== null).toBe(mode === 'gap');
      expect(db.read((r) => slackModelOpen(r, sourceId))).toBe(
        mode === 'endpoint',
      );
      timing.complete();
      timing.enter('checkpoints');
      for (let cycle = 0; cycle < 10; cycle++) {
        slackElapsed += 20_001;
        expect(intake.execute({ ...connection, kind: 'tick' })).toEqual({
          kind: 'ok',
        });
        expect(fresh()).toBe(false);
        await advance(1);
        expect({ jobs: state(), wakes: wakes(), calls, evidenceCalls }).toEqual(
          before,
        );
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
        expect({ jobs: state(), wakes: wakes(), calls, evidenceCalls }).toEqual(
          before,
        );
        expect(live()).toMatchObject({
          held,
          gapRunId,
          accessGeneration,
          connectionGeneration,
        });
      }

      timing.complete();

      if (mode === 'gap') {
        timing.enter('release/drain');
        fixture.accessPage!.resolve();
        // Keep observing after the expected commits: delayed duplicate
        // dispatches can still run in the remainder of this window.
        await advance(95_000);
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
        expect(evidenceCalls).toBe(50);
        expect(evidenceCommitted).toBe(50);
        timing.complete();
      }
    }
    const body = exercise();
    await body;
  },
);
