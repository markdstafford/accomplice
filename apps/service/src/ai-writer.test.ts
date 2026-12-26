import {
  aiSubscriptionBindings,
  aiEndpointRuntime,
  claudeCandidate,
  claudeRuntime,
  saveSubscription,
  subscription,
  localValidator,
  refreshLocalChecks,
  registerLocalTargetValidator,
  revisionById,
  snapshot,
  type LocalTargetValidator,
} from '@accomplice/ai';
import { ApplicationDatabase, SecretMetadata } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { Jobs, blocked } from '@accomplice/jobs';
import { z } from 'zod';
import { AiDispatchWriter, AiJobs, type CallPort } from './ai-jobs.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import { AiCheckRetries, teamDestination } from './ai-check-retry.js';
import { callBasis } from './ai-runtime.js';
import { installGroupingRoute } from './grouping.test-support.js';
import { actionIdentity } from './actions.js';
import { AiWriter, type AiEditRequest } from './ai-writer.js';
import { composeJobs } from './jobs.js';
import {
  currentSubscription,
  markSubscriptionTrial,
  recordTeamDispatch,
  reserveSubscription,
  settleSubscription,
  SubscriptionWriter,
  type SubscriptionMutation,
} from './ai-subscription.js';

test('local model rechecks do not conflict with an in-flight remote edit', () => {
  const db = new ApplicationDatabase(':memory:');
  let evidence: ReturnType<LocalTargetValidator['check']> = {
    status: 'pending-download',
    reason: 'model-file-missing',
  };
  registerLocalTargetValidator({
    version: 'fixture',
    check: () => evidence,
  });
  try {
    db.migrate();
    const writer = new AiWriter(
      db,
      new SecretMetadata(db),
      composeJobs(db, () => undefined),
      () => null,
    );
    const local = db.readCommitted((read) =>
      revisionById(read, 'local:normalized-v2:local:2')!,
    );
    const localCheck = () =>
      db.readCommitted((read) =>
        snapshot(read).checks.find((check) => check.revisionId === local.id),
      );
    const startedAt = localCheck()!.checkedAt!;
    const value = {
      name: 'Local provider',
      protocol: 'openai-compatible',
      baseAddress: 'http://127.0.0.1:7777/v1',
      credentialId: null,
      allowInsecureLoopback: true,
    } as const;
    const request: AiEditRequest = {
      action: actionIdentity('fixture-edit', 'createAiEndpoint', {}, value),
      edit: { kind: 'endpoint', id: 'fixture-endpoint', value },
      nonce: 'fixture-edit',
      at: startedAt,
    };
    const prepared = writer.prepare(request);
    if ('reply' in prepared) throw new Error('Expected a prepared edit');
    expect(prepared.checks).toHaveLength(1);
    const refresh = (at: number) =>
      db.transaction((tx) =>
        refreshLocalChecks(tx, [local], at, writer.unblock(tx)),
      );

    // The async startup poll first reports the same missing file as recovery.
    refresh(startedAt + 1);
    expect.soft(localCheck()?.checkedAt).toBe(startedAt);
    expect
      .soft(writer.prepare(request))
      .toMatchObject({ stamp: prepared.stamp });

    // A real readiness change between prepare and commit is independent too.
    evidence = { status: 'valid', reason: null };
    refresh(startedAt + 2);
    expect(localCheck()).toMatchObject({
      status: 'valid',
      checkedAt: startedAt + 2,
    });
    // Simulate the registry update from a promotion while the probe is in flight.
    db.transaction((tx) =>
      tx.db.run(sql`UPDATE embedding_spaces SET status = 'serving'
        WHERE id = 'space:normalized-v2:local'`),
    );
    expect(
      writer.commit({
        request,
        stamp: prepared.stamp,
        slot: null,
        results: [
          {
            endpointId: 'fixture-endpoint',
            checkedAt: startedAt + 3,
            connection: {
              status: 'valid',
              reason: null,
              auth: 'not-applicable',
              checkedAt: startedAt + 3,
            },
            profiles: [],
          },
        ],
      }),
    ).toMatchObject({ status: 201, body: { id: 'fixture-endpoint' } });
  } finally {
    db.close();
    registerLocalTargetValidator(localValidator);
  }
});

test('an unavailable Team startup check preserves the confirmed seat and grant', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const now = Date.now();
    const binding = {
      ...claudeRuntime,
      revision: 3,
      plan: 'team' as const,
      identity: 'fixture-seat',
      label: 'Invented Team',
      model: claudeCandidate,
    };
    const selections = [
      {
        task: 'conversation-summary' as const,
        revisionId: 'fixture-summary',
        routeVersion: 2,
      },
    ];
    const grant = { binding: binding.revision, evidence: 4, selections };
    const observation = {
      ...claudeRuntime,
      identity: binding.identity,
      label: binding.label,
      models: [binding.model],
      isolation: true,
      sameContext: true,
      recipes: { summary: { context: 65_536, completion: 4096 } },
    };
    const check = { value: observation, at: now - 100 };
    db.transaction((tx) =>
      saveSubscription(tx.db, {
        version: 5,
        generation: 8,
        evidence: grant.evidence,
        binding,
        check,
        grant,
        disabled: false,
        previouslyEnabled: selections,
        incident: null,
        pause: {
          reason: 'restart',
          generation: 8,
          at: now,
          independentReview: false,
        },
      }),
    );
    const driver = new SubscriptionWriter(
      db,
      new SecretMetadata(db),
      composeJobs(db, () => undefined),
    );
    const action = { action: 'check', expectedVersion: 5 } as const;
    const reply = driver.commit({
      action,
      identity: actionIdentity(
        'offline-fixture',
        'updateAiSubscription',
        {},
        action,
      ),
      checked: null,
    });
    expect(reply).toMatchObject({
      status: 200,
      body: {
        status: 'paused',
        pause: null,
        availability: { reason: 'session' },
        enabled: [],
      },
    });
    expect(db.readCommitted(subscription)).toMatchObject({
      generation: 8,
      evidence: grant.evidence,
      grant,
      check,
      availability: { stage: 'inspect', nextCheckAt: expect.any(Number) },
    });
  } finally {
    db.close();
  }
});

function teamFixture(db: ApplicationDatabase, now: number) {
  const binding = {
    ...claudeRuntime,
    revision: 3,
    plan: 'team' as const,
    identity: 'fixture-seat',
    label: 'Invented Team',
    model: claudeCandidate,
  };
  const check = {
    ...claudeRuntime,
    identity: binding.identity,
    label: binding.label,
    models: [binding.model],
    isolation: true,
    sameContext: true,
    recipes: { summary: { context: 65536, completion: 4096 } },
  };
  const task = 'conversation-summary';
  db.transaction((tx) => {
    const target = {
      kind: 'subscription',
      connectionId: 'claude-team',
      bindingRevision: binding.revision,
    };
    tx.db.run(sql`PRAGMA defer_foreign_keys = ON`);
    tx.db.run(sql`INSERT INTO ai_profiles (id, kind, current_revision_id)
      VALUES ('test-team', 'language', 'test-team:1')`);
    tx.db.run(sql`INSERT INTO ai_profile_revisions
      (id, profile_id, revision_number, name, created_at_ms, model, settings, target)
      VALUES ('test-team:1', 'test-team', 1, 'Fixture Team', ${now}, ${binding.model},
        '{}', ${JSON.stringify(target)})`);
    tx.db.run(
      sql`UPDATE ai_profiles SET current_revision_id = 'test-team:1' WHERE id = 'test-team'`,
    );
    const route = tx.db.get<{
      version: number;
    }>(sql`UPDATE ai_routes SET profile_id = 'test-team'
      WHERE task = ${task} RETURNING version`)!;
    const selections = [
      { task, revisionId: 'test-team:1', routeVersion: route.version },
    ] as const;
    tx.db
      .insert(aiSubscriptionBindings)
      .values({ revision: binding.revision, binding })
      .run();
    saveSubscription(tx.db, {
      ...subscription(tx.db),
      version: 5,
      generation: 8,
      evidence: 4,
      binding,
      check: { value: check, at: now },
      disabled: false,
      previouslyEnabled: [...selections],
      grant: {
        binding: binding.revision,
        evidence: 4,
        selections: [...selections],
      },
    });
  });
  return check;
}

test('Team enables without billing answers, waits out a quota stop, and blocks a changed account', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const checked = teamFixture(db, Date.now());
    const [selection] = db.read(subscription).grant!.selections;
    db.transaction((tx) =>
      saveSubscription(tx.db, {
        ...subscription(tx.db),
        grant: null,
        // An answer saved by an earlier version no longer matters.
        ...{ policy: { permission: false, expiresAt: 1 } },
      }),
    );
    const driver = new SubscriptionWriter(
      db,
      new SecretMetadata(db),
      composeJobs(db, () => undefined),
    );
    const commit = (
      action: SubscriptionMutation['action'],
      observed?: SubscriptionMutation['checked'],
    ) =>
      driver.commit({
        action,
        identity: actionIdentity(
          'fixture-' + action.expectedVersion,
          'updateAiSubscription',
          {},
          action,
        ),
        ...(observed !== undefined && { checked: observed }),
      });
    const check = (observed: SubscriptionMutation['checked']) =>
      commit(
        { action: 'check', expectedVersion: db.read(subscription).version },
        observed,
      );
    const admitted = () =>
      db.read((read) =>
        currentSubscription(
          read,
          'conversation-summary',
          revisionById(read, 'test-team:1')!,
          'summary',
          true,
        ),
      );
    const send = (id: string, outcome: 'quota' | 'settled') =>
      db.transaction((tx) => {
        const { generation } = subscription(tx.db);
        reserveSubscription(
          tx,
          {
            id,
            recipe: 'summary',
            basis: 'basis',
            input: 'input',
            binding: 3,
            generation,
            status: 'possible',
          },
          { id: 'basis', logicalKey: 'logical' },
          'fixture:summary',
          selection!,
        );
        markSubscriptionTrial(tx, id);
        settleSubscription(tx, id, Date.now(), outcome);
      });

    expect(admitted()).toBeUndefined();
    const { version, evidence } = db.read(subscription);
    expect(
      commit({
        action: 'enable',
        expectedVersion: version,
        binding: 3,
        evidence,
        selections: [selection!],
      }),
    ).toMatchObject({ status: 200, body: { status: 'enabled' } });
    expect(admitted()).toBeDefined();

    send('first', 'quota');
    expect(admitted()).toBeUndefined();
    expect(check(checked)).toMatchObject({
      body: { status: 'paused', availability: { reason: 'quota' } },
    });
    expect(admitted()).toBeDefined();
    send('second', 'settled');
    expect(check(checked)).toMatchObject({
      body: { status: 'enabled', pause: null },
    });

    expect(check({ ...checked, identity: 'another-seat' })).toMatchObject({
      body: { status: 'paused', enabled: [], pause: { reason: 'runtime' } },
    });
    expect(admitted()).toBeUndefined();
  } finally {
    db.close();
  }
});

test.each(['API', 'Team'] as const)(
  '%s recovers a failed AI settlement without restarting Jobs',
  async (provider) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(100_000);
    const db = new ApplicationDatabase(':memory:', Date.now);
    const jobs = new Jobs(db, {
      syntheticInternalTypes: ['fixture.save'],
      clock: {
        now: Date.now,
        timer(delay, fn) {
          const handle = setTimeout(fn, delay);
          return () => clearTimeout(handle);
        },
      },
    });
    try {
      db.migrate();
      const team = provider === 'Team';
      const task = team ? 'conversation-summary' : 'grouping-judge';
      const destination = team ? teamDestination : 'scripted-grouping';
      const dispatch = new AiDispatchWriter(db, jobs);
      const writer = new AiWriter(
        db,
        new SecretMetadata(db),
        jobs,
        () => ({}),
        undefined,
        dispatch.runtime,
      );
      const checked = team ? teamFixture(db, Date.now()) : undefined;
      if (!team) db.transaction((tx) => installGroupingRoute(tx));
      const calls = { real: 0, probe: 0 };
      const transport: CallPort = async (request) => {
        const inspected = dispatch.inspect(request);
        if (inspected.status === 'dispatch')
          throw new Error('Expected credential inspection');
        if (inspected.status !== 'inspect') return inspected;
        const { endpointVersion, subscription: seen } = inspected.value;
        const begun = dispatch.begin({
          request,
          observed: {
            endpointVersion,
            credentialVersion: null,
            keyPresent: true,
            ...(seen && {
              subscription: {
                binding: seen.binding.revision,
                generation: seen.generation,
                check: seen.check,
              },
            }),
          },
        });
        if (begun.status !== 'dispatch') {
          if (begun.status === 'inspect')
            throw new Error('Unexpected repeated inspection');
          return begun;
        }
        if (request.probe) calls.probe++;
        else calls.real++;
        return {
          status: 'response',
          body: '{"ok":true}',
          finishedAtMs: Date.now(),
          tokens: { input: 1, output: 1, cacheWrite: null, cacheRead: null },
          ...(seen && {
            subscriptionGeneration: seen.generation,
            teamHandoff: 'confirmed' as const,
          }),
        };
      };
      const ai = new AiJobs(db, jobs, transport, dispatch);
      const guards = {
        accessIntact: () => true,
        notSuperseded: () => true,
        inputsUnchanged: () => true,
      };
      let publications = 0;
      const type = 'fixture.save';
      jobs.defineJobType({
        type,
        payload: z.strictObject({}),
        debounceMs: 0,
        maxWaitMs: 0,
        priorityClass: 'normal',
        retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 10 },
        onLeaseExpired: 'reclaim',
        async handler(ctx, payload) {
          const result = await ai.generateStructured(
            ctx,
            task,
            'Synthetic',
            z.strictObject({ ok: z.literal(true) }),
            guards,
            payload,
          );
          if (result.kind === 'result')
            ctx.commitIfCurrent(guards, (tx) => {
              db.afterCommit(tx, () => {
                publications++;
              });
            });
          else if (result.kind === 'blocked' || result.kind === 'deferred')
            return result;
        },
      });
      const jobId = db.transaction((tx) => {
        tx.db
          .run(sql`CREATE TEMP TRIGGER fail_ai_settlement BEFORE UPDATE ON main.ai_usage
        WHEN OLD.outcome = 'started'
        BEGIN SELECT RAISE(ABORT, 'synthetic isolated write failure'); END`);
        return jobs.enqueue(tx, { type, key: type + ':one', payload: {} });
      });
      jobs.start();
      await vi.advanceTimersByTimeAsync(25);
      expect(calls).toEqual({ real: 1, probe: 0 });
      expect(publications).toBe(0);
      expect(db.read((r) => jobs.status(r, jobId))).toBe('blocked');
      expect(writer.read({ kind: 'storage-gates' }).body).toEqual([
        destination,
      ]);
      expect(db.read((r) => r.select().from(aiCheckRetry).get())).toMatchObject(
        { state: 'sending' },
      );
      db.transaction((tx) => tx.db.run(sql`DROP TRIGGER fail_ai_settlement`));
      await vi.advanceTimersByTimeAsync(1000);
      expect(writer.read({ kind: 'storage-gates' }).body).toEqual([]);
      expect(db.read((r) => r.select().from(aiCheckRetry).get())).toMatchObject(
        { reason: 'storage', phase: 1, state: 'waiting' },
      );
      expect(calls).toEqual({ real: 1, probe: 0 });
      if (team) {
        const state = db.read(subscription);
        expect(state.availability).toMatchObject({
          stage: 'inspect',
          reason: 'session',
        });
        await vi.advanceTimersByTimeAsync(
          state.availability!.nextCheckAt - Date.now(),
        );
        const check = {
          action: 'check',
          expectedVersion: state.version,
        } as const;
        expect(
          writer.subscription.commit({
            identity: actionIdentity(
              'fixture-session',
              'updateAiSubscription',
              {},
              check,
            ),
            action: check,
            checked: checked!,
          }).status,
        ).toBe(200);
      } else {
        const next = db.read((r) => r.select().from(aiEndpointRuntime).get()!);
        expect(next.state).toBe('paused');
        await vi.advanceTimersByTimeAsync(next.nextCheckAtMs! - Date.now());
      }
      await vi.advanceTimersByTimeAsync(1000);
      expect(calls).toEqual({ real: 2, probe: team ? 0 : 1 });
      expect(publications).toBe(1);
      expect(db.read((r) => r.select().from(aiCheckRetry).all())).toEqual([]);
    } finally {
      const stop = jobs.stop();
      await vi.advanceTimersByTimeAsync(jobs.tuning.drainMs + 1);
      await stop;
      db.close();
      vi.useRealTimers();
    }
  },
);

test('Team availability needs unanswered sends from two conversations, not repeated timeouts on one', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const initial = 100_000;
    teamFixture(db, initial);
    const generation = db.read(subscription).generation;
    const send = (owner: string, at: number, answered = false) =>
      db.transaction((tx) =>
        recordTeamDispatch(tx, generation, owner, at, answered),
      );
    let sentAt = initial;
    for (const hours of [0, 1, 2, 4, 8, 16, 24, 24]) {
      sentAt += hours * 3600_000;
      send('conversation-one', sentAt);
      expect(db.read(subscription).availability).toBeFalsy();
    }
    send('fresh-conversation', sentAt + 1, true);
    expect(db.read(subscription).dispatchSuspect).toBeNull();
    send('conversation-one', sentAt + 2);
    send('conversation-two', sentAt + 3);
    expect(db.read(subscription)).toMatchObject({
      generation,
      pause: null,
      availability: { reason: 'session', stage: 'inspect', trialCall: null },
    });
  } finally {
    db.close();
  }
});

test('the Team drain releases one fresh trial ahead of older suspects after matching inspection', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(100_000);
  const db = new ApplicationDatabase(':memory:', Date.now);
  const jobs = new Jobs(db, {
    syntheticInternalTypes: ['fixture.trial'],
    clock: {
      now: Date.now,
      timer(delay, fn) {
        const handle = setTimeout(fn, delay);
        return () => clearTimeout(handle);
      },
    },
  });
  const trial = Promise.withResolvers<void>();
  try {
    db.migrate();
    const checked = teamFixture(db, Date.now());
    const driver = new AiCheckRetries(jobs, Date.now);
    driver.register();
    const writer = new SubscriptionWriter(
      db,
      new SecretMetadata(db),
      jobs,
      undefined,
      (tx) => driver.wake(tx, teamDestination),
    );
    const real: string[] = [];
    const type = 'fixture.trial';
    const payload = z.strictObject({ owner: z.string() });
    const inference = {
      kind: 'language',
      prompt: 'Synthetic summary',
      jsonSchema: {},
    } as const;
    const task = 'conversation-summary' as const;
    const revisionId = 'test-team:1';
    jobs.defineJobType({
      type,
      payload,
      debounceMs: 0,
      maxWaitMs: 0,
      priorityClass: 'normal',
      retry: { kind: 'never' },
      onLeaseExpired: 'dead',
      async handler(ctx, { owner }) {
        const basis = callBasis(ctx.job, task, revisionId, inference);
        const held = ctx.read((read) => driver.block(read, basis));
        if (held) return blocked(held);
        db.transaction((tx) => {
          markSubscriptionTrial(tx, ctx.job.attemptId);
          real.push(owner);
        });
        await trial.promise;
      },
    });
    db.transaction((tx) => {
      const { generation } = subscription(tx.db);
      recordTeamDispatch(tx, generation, 'slow', Date.now() - 2, false);
      recordTeamDispatch(tx, generation, 'also-slow', Date.now() - 1, false);
      for (const owner of ['slow', 'also-slow', 'fresh']) {
        const key = type + ':' + owner;
        const id = jobs.enqueue(tx, { type, key, payload: { owner } });
        const trigger = tx.db.get<{ seq: number }>(
          sql`SELECT last_trigger_seq AS seq FROM jobs WHERE id = ${id}`,
        )!;
        const job = { id, key, lastTriggerSeq: trigger.seq, attemptId: key };
        const request = {
          id: key,
          job,
          inference,
          task,
          revisionId,
          basis: callBasis(job, task, revisionId, inference),
          owner: { viewer: 'fixture', source: 'fixture', address: owner },
        };
        if (owner === 'fresh')
          driver.parkBeforeSend(
            tx,
            request,
            teamDestination,
            '3',
            generation,
            'session',
          );
        else {
          driver.start(tx, request, teamDestination, '3', generation);
          driver.finish(tx, request, { kind: 'unanswered', reason: 'timeout' });
        }
      }
    });
    jobs.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(real).toEqual([]);
    const state = db.read(subscription);
    const action = { action: 'check', expectedVersion: state.version } as const;
    expect(
      writer.commit({
        action,
        checked,
        identity: actionIdentity(
          'fixture-trial',
          'updateAiSubscription',
          {},
          action,
        ),
      }).status,
    ).toBe(200);
    await vi.advanceTimersByTimeAsync(1000);
    expect(real).toEqual(['fresh']);
    expect(
      db.read((r) =>
        r.all(
          sql`SELECT address FROM ai_check_retry WHERE state = 'waiting' ORDER BY address`,
        ),
      ),
    ).toEqual([{ address: 'also-slow' }, { address: 'slow' }]);
  } finally {
    trial.resolve();
    const stop = jobs.stop();
    await vi.advanceTimersByTimeAsync(jobs.tuning.drainMs + 1);
    await stop;
    db.close();
    vi.useRealTimers();
  }
});
