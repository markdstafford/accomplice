import {
  aiEndpointRuntime,
  localValidator,
  refreshLocalChecks,
  registerLocalTargetValidator,
  resolveCheck,
  revisionById,
  type LocalTargetValidator,
} from '@accomplice/ai';
import {
  ApplicationDatabase,
  SecretMetadata,
  WriterGateContention,
} from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { Jobs } from '@accomplice/jobs';
import { z } from 'zod';
import {
  AiDispatchWriter,
  AiJobs,
  type CallPort,
  type CallRequest,
} from './ai-jobs.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import { chooseModel } from './ai-setup.test-support.js';
import { actionIdentity } from './actions.js';
import { AiWriter, unblockCheck, type AiEditRequest } from './ai-writer.js';
import { composeJobs } from './jobs.js';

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
        read.get<{ status: string; checkedAt: number }>(
          sql`SELECT status, checked_at_ms AS checkedAt FROM ai_target_checks
              WHERE revision_id = ${local.id}`,
        ),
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
            models: [],
          },
        ],
      }),
    ).toMatchObject({ status: 201, body: { id: 'fixture-endpoint' } });
  } finally {
    db.close();
    registerLocalTargetValidator(localValidator);
  }
});

test.each(['contended', 'failed'] as const)(
  'a %s AI settlement recovers without restarting Jobs',
  verifyAiSettlement,
);

async function verifyAiSettlement(scenario: 'contended' | 'failed') {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(100_000);
  let refusals = 0;
  const db = new ApplicationDatabase(':memory:', Date.now, {
    beforeWrite() {
      if (refusals > 0) {
        refusals--;
        throw new WriterGateContention();
      }
      return () => {};
    },
  });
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
    const destination = chooseModel(db).connection('scripted').id;
    const dispatch = new AiDispatchWriter(db, jobs, unblockCheck(jobs));
    const writer = new AiWriter(
      db,
      new SecretMetadata(db),
      jobs,
      () => ({}),
      undefined,
      dispatch.runtime,
    );
    const calls = { real: 0, probe: 0 };
    const transport: CallPort = async (request) => {
      const inspected = dispatch.inspect(request);
      if (inspected.status === 'dispatch')
        throw new Error('Expected credential inspection');
      if (inspected.status !== 'inspect') return inspected;
      const { connection } = inspected.value;
      const begun = dispatch.begin({
        request,
        observed: {
          binding: connection.binding,
          generation: connection.generation,
          keyPresent: true,
        },
      });
      if (begun.status !== 'dispatch') {
        if (begun.status === 'inspect')
          throw new Error('Unexpected repeated inspection');
        return begun;
      }
      if (request.probe) calls.probe++;
      else {
        calls.real++;
        if (scenario === 'contended') refusals = 5;
      }
      return {
        status: 'response',
        body: '{"ok":true}',
        finishedAtMs: Date.now(),
        delivery: { handoff: 'confirmed' },
        tokens: { input: 1, output: 1, cacheWrite: null, cacheRead: null },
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
          'grouping-pair',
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
      if (scenario === 'failed')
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
    if (scenario === 'contended') {
      expect(db.read((r) => jobs.status(r, jobId))).toBe('running');
      expect(writer.read({ kind: 'storage-gates' }).body).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(refusals).toBe(0);
      expect(calls).toEqual({ real: 1, probe: 0 });
      expect(publications).toBe(1);
      expect(db.read((r) => jobs.status(r, jobId))).toBe('done');
      expect(db.read((r) => r.all(sql`SELECT outcome FROM ai_usage`))).toEqual([
        { outcome: 'success' },
      ]);
      return;
    }
    expect(db.read((r) => jobs.status(r, jobId))).toBe('blocked');
    expect(writer.read({ kind: 'storage-gates' }).body).toEqual([destination]);
    expect(db.read((r) => r.select().from(aiCheckRetry).get())).toMatchObject({
      state: 'sending',
    });
    db.transaction((tx) => tx.db.run(sql`DROP TRIGGER fail_ai_settlement`));
    await vi.advanceTimersByTimeAsync(1000);
    expect(writer.read({ kind: 'storage-gates' }).body).toEqual([]);
    expect(db.read((r) => r.select().from(aiCheckRetry).get())).toMatchObject({
      reason: 'storage',
      phase: 1,
      state: 'waiting',
    });
    expect(calls).toEqual({ real: 1, probe: 0 });
    const next = db.read((r) => r.select().from(aiEndpointRuntime).get()!);
    expect(next.state).toBe('paused');
    await vi.advanceTimersByTimeAsync(next.nextCheckAtMs! - Date.now());
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual({ real: 2, probe: 1 });
    expect(publications).toBe(1);
    expect(db.read((r) => r.select().from(aiCheckRetry).all())).toEqual([]);
  } finally {
    const stop = jobs.stop();
    await vi.advanceTimersByTimeAsync(jobs.tuning.drainMs + 1);
    await stop;
    db.close();
    vi.useRealTimers();
  }
}

test('turning AI off after a call is inspected stops it before it is sent', async () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const setup = chooseModel(db);
    const jobs = composeJobs(db, () => undefined);
    vi.spyOn(jobs, 'ownsAttempt').mockReturnValue(true);
    const dispatch = new AiDispatchWriter(db, jobs, unblockCheck(jobs));
    const request: CallRequest = {
      id: 'fixture-call',
      job: {
        id: 1,
        key: 'fixture:one',
        attemptId: 'fixture-attempt',
        lastTriggerSeq: 1,
      },
      task: 'conversation-properties',
      recipe: 'properties',
      revisionId: db.read(
        (read) => resolveCheck(read, 'properties').selected!.revision.id,
      ),
      inference: { kind: 'language', prompt: 'Synthetic', jsonSchema: {} },
    };
    const allowed = () => true;
    const result = await dispatch.dispatch(
      request,
      new AbortController().signal,
      {
        accessIntact: allowed,
        notSuperseded: allowed,
        inputsUnchanged: allowed,
      },
      async () => {
        const inspected = dispatch.inspect(request);
        if (inspected.status !== 'inspect')
          throw new Error('Expected inspection');
        setup.configure({ enabled: false });
        const begun = dispatch.begin({
          request,
          observed: {
            binding: inspected.value.connection.binding,
            generation: inspected.value.connection.generation,
            keyPresent: true,
          },
        });
        if (begun.status === 'dispatch' || begun.status === 'inspect')
          throw new Error('Expected the call to stop');
        return begun;
      },
      () => {},
    );
    expect(result).toEqual({
      status: 'blocked',
      reason: 'needs-setup:check:properties',
    });
    expect(db.read((read) => read.all(sql`SELECT id FROM ai_usage`))).toEqual(
      [],
    );
  } finally {
    db.close();
  }
});

test('testing a connection reports the models that use it', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    chooseModel(db);
    const writer = new AiWriter(
      db,
      new SecretMetadata(db),
      composeJobs(db, () => undefined),
      () => null,
    );
    const request: AiEditRequest = {
      action: actionIdentity(
        'fixture-test',
        'testAiEndpoint',
        { id: 'scripted' },
        undefined,
      ),
      edit: { kind: 'test', id: 'scripted' },
      nonce: 'fixture-test',
      at: 2,
    };
    const prepared = writer.prepare(request);
    if ('reply' in prepared) throw new Error('Expected a prepared edit');
    expect(
      writer.commit({
        request,
        stamp: prepared.stamp,
        slot: null,
        results: [
          {
            endpointId: 'scripted',
            checkedAt: 3,
            connection: {
              status: 'valid',
              reason: null,
              auth: 'not-applicable',
              checkedAt: 3,
            },
            models: [
              { id: 'scripted-model', type: 'language', capabilities: {} },
            ],
          },
        ],
      }),
    ).toMatchObject({
      status: 200,
      body: { endpointId: 'scripted', profiles: [{ status: 'ready' }] },
    });
  } finally {
    db.close();
  }
});
