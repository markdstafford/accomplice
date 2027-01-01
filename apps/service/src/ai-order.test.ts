import {
  Jobs,
  modelInputKey,
  modelInputWait,
  type ModelCandidate,
} from '@accomplice/jobs';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  type DatabaseTransaction,
} from '@accomplice/store';
import { sql } from 'drizzle-orm';
import {
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import type { Recipe } from '@accomplice/ai';
import {
  aiDestination,
  AiDispatchWriter,
  AiJobs,
  type CallPort,
} from './ai-jobs.js';
import { unblockCheck } from './ai-writer.js';
import {
  aiOrderPolicy,
  groupingGrace,
  retryGroupingOrder,
} from './ai-order.js';
import { chooseModel } from './ai-setup.test-support.js';
import { countWaiting } from './ai-incomplete-checks.js';
import { record } from './ai-daily-limit.test-support.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import {
  addMessage,
  referenceFixture,
  now,
  sourceId,
  viewer,
} from './reference-resolution.test-support.js';

const judge = 'conversations.grouping.judge';
const details = 'conversations.conversation-properties';
const asks = 'attention.asks.generate';
const attention = 'attention.unstructured.background';
const outcome = 'lifecycle.evidence';
const unit = (i: number) => 'unit-' + i;
const part = (i: number) => 'part-' + i;
const address = (i: number) => 'conversation-' + i;

function conversation(tx: DatabaseTransaction, i: number, place = 'CROOM') {
  const { db } = tx;
  const { key, at } = addMessage(tx, i, null, { place });
  db.run(
    sql`INSERT INTO conversation_projected_rows VALUES (${viewer}, ${address(i)}, 1, '[]')`,
  );
  db.run(
    sql`UPDATE conversation_projected_members SET address = ${address(i)} WHERE message_id = ${key}`,
  );
  db.run(sql`INSERT INTO conversation_history (id, time, log_position, kind, reason, affected, support, delta)
    VALUES (${'history-' + i}, ${at}, ${i}, 'placement', 'fixture', '[]', '[]', '{}')`);
  db.run(sql`INSERT INTO conversations (id, created, creation, creation_order)
    VALUES (${address(i)}, ${at}, last_insert_rowid(), ${i})`);
  db.run(sql`INSERT INTO conversation_units (id, source_id, place_id, kind, structural_key,
    start, end, start_ms, end_ms)
    VALUES (${unit(i)}, ${sourceId}, ${place}, 'standalone', ${key}, ${key}, ${key}, ${at}, ${at})`);
  db.run(
    sql`INSERT INTO conversation_membership VALUES (${key}, ${unit(i)}, ${address(i)}, NULL)`,
  );
  db.run(
    sql`INSERT INTO conversation_grouping_parts VALUES (${part(i)}, ${unit(i)}, ${key}, ${at}, ${at})`,
  );
  db.run(
    sql`INSERT INTO ai_conversation_order (viewer, address, latest_ms) VALUES (${viewer}, ${address(i)}, ${at})`,
  );
}

function pending(tx: DatabaseTransaction, type: string, payload: unknown) {
  tx.db.run(sql`INSERT INTO jobs
    (type, key, payload, state, priority_class, base_priority, run_after,
     first_triggered_at, max_wait_until, last_trigger_seq, not_before,
     created_at, updated_at, execution_mode)
    VALUES (${type}, ${type + (type === 'topics.assign' ? ':local:' : ':') + (Object.hasOwn(payload as object, 'address') ? (payload as { address: string }).address : tx.db.get<{ id: number }>(sql`SELECT coalesce(max(id), 0) + 1 AS id FROM jobs`)!.id)}, ${JSON.stringify(payload)}, 'pending',
      'background', 0, 0, 0, 0, 1, 0, 0, 0, 'handler')`);
}

function candidates(db: ApplicationDatabase) {
  return db.read((read) =>
    read.all<ModelCandidate>(sql`
    SELECT id, type, key, payload, state, run_after AS runAfter, not_before AS notBefore,
      last_trigger_seq AS lastTriggerSeq FROM jobs WHERE state = 'pending'
  `),
  );
}

const close: (() => void | Promise<void>)[] = [];
function worker(db: ApplicationDatabase, claims: string[] = []) {
  const jobs = new Jobs(db, {
    clock: {
      now: () => Date.now(),
      timer(ms, cb) {
        const timer = setTimeout(cb, ms);
        return () => clearTimeout(timer);
      },
    },
    log: (event) => {
      if (event.event === 'claim' && event.type) claims.push(event.type);
    },
    onFatal: () => {
      throw new Error('test worker failed');
    },
  });
  close.push(async () => {
    const stopped = jobs.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    await stopped;
  });
  return jobs;
}

function fakeChecks(
  db: ApplicationDatabase,
  jobs: Jobs,
  onSend: (request: Parameters<CallPort>[0]) => void,
  before?: (recipe: Recipe) => Promise<void> | undefined,
) {
  const dispatch = new AiDispatchWriter(
    db,
    jobs,
    unblockCheck(jobs),
    undefined,
    () => Date.now(),
  );
  const model: CallPort = async (request) => {
    const choice = dispatch.inspect(request);
    if (choice.status !== 'inspect') {
      if (choice.status === 'dispatch') throw new Error('unexpected inspect');
      return choice;
    }
    const { connection } = choice.value;
    const ready = dispatch.begin({
      request,
      observed: {
        binding: connection.binding,
        generation: connection.generation,
        keyPresent: true,
      },
    });
    if (ready.status !== 'dispatch') {
      if (ready.status === 'inspect') throw new Error('unexpected begin');
      return ready;
    }
    onSend(request);
    return {
      status: 'response',
      body: '{"ok":true}',
      finishedAtMs: Date.now(),
      tokens: { input: 1, output: 1, cacheRead: null, cacheWrite: null },
      delivery: { handoff: 'confirmed' },
    };
  };
  const ai = new AiJobs(db, jobs, model, dispatch);
  jobs.orderModelWork(
    aiOrderPolicy(db, dispatch.runtime, (id) => aiDestination(jobs, id)),
  );
  const current = {
    accessIntact: () => true,
    notSuperseded: () => true,
    inputsUnchanged: () => true,
  };
  const payload = z.object({
    address: z.string().optional(),
    kind: z.string().optional(),
    parts: z.array(z.string()).optional(),
  });
  function register(type: string, recipe: Recipe) {
    jobs.defineJobType({
      type,
      payload,
      priorityClass: 'background',
      retry: { kind: 'never' },
      onLeaseExpired: 'dead',
      debounceMs: 0,
      maxWaitMs: 0,
      async handler(ctx, input) {
        const preparation = before?.(recipe);
        if (preparation) await preparation;
        const result = await ai.generateStructured(
          ctx,
          recipe,
          'Fixture command.',
          z.strictObject({ ok: z.literal(true) }),
          current,
          input,
        );
        if (result.kind === 'blocked' || result.kind === 'deferred')
          return result;
        if (result.kind === 'result') ctx.commitIfCurrent(current, () => {});
      },
    });
  }
  return { dispatch, register };
}

function fixture() {
  const db = new ApplicationDatabase(':memory:');
  close.push(() => db.close());
  db.migrate();
  referenceFixture(db);
  const setup = chooseModel(db);
  return { db, setup };
}
afterEach(async () => {
  for (const clean of close.reverse().splice(0)) await clean();
  vi.useRealTimers();
});

test.each(['judge', 'vector'] as const)(
  '100 %s holds release at one installation threshold and return on progress',
  (kind) => {
    const { db, setup } = fixture();
    setup.connect('grouping', 'other-model', {
      baseAddress: 'http://127.0.0.1:9998/v1',
    });
    setup.configure({ checks: { 'grouping-pair': 'grouping' } });
    db.transaction((tx) => {
      for (let i = 1; i <= 101; i++) {
        conversation(tx, i, i === 101 ? 'CSECOND' : 'CROOM');
        pending(tx, details, { address: address(i) });
      }
      if (kind === 'judge')
        pending(tx, judge, { kind: 'pair', parts: [part(1), part(101)] });
      else {
        tx.db.run(sql`INSERT OR REPLACE INTO embedding_spaces
        (id, identity_key, defining_revision_id, created_at_ms, status) VALUES ('serving', 'fixture',
        (SELECT id FROM ai_profile_revisions LIMIT 1), 0, 'serving')`);
        tx.db.run(sql`INSERT INTO conversation_grouping_work
        (work_key, kind, operands, generation, state, raw, admitted, guards)
        VALUES ('vector', 'pair', ${JSON.stringify({ kind: 'pair', parts: [part(1), part(101)] })},
          0, 'pending_vectors', '[]', '[]', '[]')`);
      }
    });
    const rows = candidates(db);
    const policy = aiOrderPolicy(db, undefined, () => {});
    const pass = (at: number) => {
      const snap = db.read((read) => policy.snapshot(read, rows, at));
      snap.checkpoint?.();
      return snap.ranks;
    };
    const waiting = (at: number) => db.read((read) => countWaiting(read, at));
    pass(now);
    expect(waiting(now)).toMatchObject({
      conversations: 101,
      waitingForGrouping: true,
    });
    for (let ms = 60_000; ms < groupingGrace; ms += 60_000)
      expect(
        [...pass(now + ms).values()].filter((r) => r === null),
      ).toHaveLength(101);
    const released = pass(now + groupingGrace);
    expect([...released.values()].filter((r) => r === null)).toHaveLength(0);
    expect(waiting(now + groupingGrace)).toMatchObject({
      conversations: 0,
      waitingForGrouping: false,
    });
    db.transaction((tx) =>
      tx.db.run(
        kind === 'judge'
          ? sql`UPDATE ai_order_clock SET judge_ms = 0, judge_progress = judge_progress + 1`
          : sql`UPDATE ai_order_clock SET vector_ms = 0, vector_progress = vector_progress + 1`,
      ),
    );
    expect(
      [...pass(now + groupingGrace).values()].filter((r) => r === null),
    ).toHaveLength(100);
    expect(waiting(now + groupingGrace)).toMatchObject({
      conversations: 100,
      waitingForGrouping: true,
    });
  },
);

test('a readiness recheck and its coordinator do not create vector or channel holds', () => {
  const db = new ApplicationDatabase(':memory:');
  close.push(() => db.close());
  db.migrate();
  const { records, properties } = referenceFixture(db);
  const setup = chooseModel(db);
  setup.connect('grouping', 'other-model', {
    baseAddress: 'http://127.0.0.1:9998/v1',
  });
  setup.configure({ checks: { 'grouping-pair': 'grouping' } });
  const namespaces = new NamespaceRegistry();
  registerConversationTuning(namespaces);
  const { grouping } = new Conversations(
    db,
    new Jobs(db),
    records,
    properties,
    new ConfigurationStore(db, namespaces),
    () => undefined,
    () => now,
    { judge: async () => ({ kind: 'finished' }) },
  );
  const clock = () =>
    db.read((r) =>
      r.get<Record<string, number>>(sql`SELECT * FROM ai_order_clock`)!,
    );
  const putPair = (
    tx: DatabaseTransaction,
    key: string,
    state: string,
    a: number,
    b: number,
  ) =>
    tx.db.run(sql`INSERT INTO conversation_grouping_work
      (work_key, kind, operands, generation, state, raw, admitted, guards)
      VALUES (${key}, 'pair', ${JSON.stringify({ kind: 'pair', parts: [part(a), part(b)] })},
      0, ${state}, '[]', '[]', '[]')`);
  db.transaction((tx) => {
    for (const i of [1, 2, 3, 4]) {
      conversation(tx, i, i <= 2 ? 'CROOM' : 'CSECOND');
      pending(tx, details, { address: address(i) });
    }
    tx.db.run(sql`INSERT OR REPLACE INTO embedding_spaces
      (id, identity_key, defining_revision_id, created_at_ms, status) VALUES ('serving', 'fixture',
      (SELECT id FROM ai_profile_revisions LIMIT 1), 0, 'serving')`);
    tx.db.run(
      sql`UPDATE ai_order_clock SET seeded = 1, vector_ms = ${groupingGrace}, judge_ms = 7000`,
    );
    putPair(tx, 'settled', 'judged', 3, 4);
    tx.db.run(sql`INSERT INTO conversation_grouping_support
      (work_key, role, material_ref) VALUES ('settled', 'input', 'grouping:similarity-readiness-recheck')`);
  });
  const spent = clock();
  db.transaction((tx) => grouping!.similarityReady(tx));
  expect(clock()).toEqual(spent);
  expect(
    db.read((r) =>
      r.get(
        sql`SELECT 1 FROM jobs WHERE type = 'conversations.grouping.scope'`,
      ),
    ),
  ).toBeDefined();
  const policy = aiOrderPolicy(db, undefined, () => {});
  const holds = () => {
    const rows = candidates(db);
    return [
      ...db.read((r) => policy.snapshot(r, rows, now)).ranks.values(),
    ].filter((rank) => rank === null).length;
  };
  expect(holds()).toBe(0);
  db.transaction((tx) => {
    putPair(tx, 'waiting', 'pending_vectors', 1, 2);
    grouping!.similarityReady(tx);
  });
  expect(clock()).toEqual({ ...spent, vector_ms: 0, vector_progress: 1 });
  expect(holds()).toBe(2);
});

test('the front alone ages local work; preemption and restart do not charge the back or downtime', () => {
  const { db, setup } = fixture();
  db.transaction((tx) => {
    conversation(tx, 1, 'CSECOND');
    conversation(tx, 2);
    pending(tx, details, { address: address(1) });
    pending(tx, details, { address: address(2) });
    pending(tx, 'conversations.grouping.scope', { source: sourceId });
  });
  const rows = candidates(db);
  let policy = aiOrderPolicy(db, undefined, () => {});
  const pass = (at: number) => {
    const s = db.read((read) => policy.snapshot(read, rows, at));
    s.checkpoint?.();
    return s;
  };
  pass(now);
  pass(now + 60_000);
  db.transaction((tx) =>
    tx.db.run(
      sql`UPDATE ai_conversation_order SET live_message = 'message-1', live_sequence = 8 WHERE address = ${address(1)}`,
    ),
  );
  pass(now + 90_000);
  setup.configure({ enabled: false });
  pass(now + 100_000);
  policy = aiOrderPolicy(db, undefined, () => {});
  setup.configure({ enabled: true });
  const resumed = now + 3_600_000;
  pass(resumed);
  expect(
    db.read((r) =>
      r.all(
        sql`SELECT address, front_ms AS elapsed FROM ai_conversation_order ORDER BY address`,
      ),
    ),
  ).toEqual([
    { address: address(1), elapsed: 10_000 },
    { address: address(2), elapsed: 90_000 },
  ]);
  for (let ms = 60_000; ms <= groupingGrace; ms += 60_000) pass(resumed + ms);
  expect(
    db.read((r) => countWaiting(r, resumed + groupingGrace)),
  ).toMatchObject({ conversations: 1, waitingForGrouping: true });
});

test.each(['enable', 'raise', 'reset'] as const)(
  'the worker admits nine fake provider handoffs in recent conversation order on %s',
  async (event) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(now);
    const { db, setup } = fixture();
    setup.configure({ enabled: false });
    const jobs = worker(db);
    const destination = setup.connection('scripted').id;
    jobs.defineDestination('ai:' + destination, {
      burst: 1,
      ratePerSecond: 2,
      maxInFlight: 1,
    });
    const sends: string[] = [];
    const types = [judge, asks, attention, details, outcome];
    const recipes: Recipe[] = [
      'grouping-pair',
      'ask-generation',
      'unstructured-rules',
      'properties',
      'outcome-evidence',
    ];
    const { dispatch, register } = fakeChecks(db, jobs, (request) =>
      sends.push(
        request.recipe === 'grouping-pair'
          ? 'judge'
          : request.owner?.address + ':' + recipes.indexOf(request.recipe!),
      ),
    );
    types.forEach((type, i) => register(type, recipes[i]!));
    // The fixture's source records can seed other types; only these synthetic
    // handoff carriers belong to the scheduling trace.
    db.transaction((tx) => {
      tx.db.run(sql`DELETE FROM jobs`);
      conversation(tx, 1);
      conversation(tx, 2, 'CSECOND');
      pending(tx, judge, { kind: 'pair', parts: [part(2), part(2)] });
      for (const type of types.slice(1))
        for (let i = 1; i <= 2; i++) pending(tx, type, { address: address(i) });
    });
    if (event !== 'enable') {
      db.transaction((tx) =>
        tx.db.run(sql`UPDATE ai_language_settings SET daily_check_limit = 9`),
      );
      record({ db }, 9);
    }
    setup.configure({ enabled: true });
    jobs.start();
    if (event !== 'enable') {
      await vi.advanceTimersByTimeAsync(50);
      expect(sends).toEqual([]);
      if (event === 'reset') await vi.advanceTimersByTimeAsync(86_400_000);
      db.transaction((tx) => {
        if (event === 'raise')
          tx.db.run(
            sql`UPDATE ai_language_settings SET daily_check_limit = 18`,
          );
        dispatch.runtime.daily.reconcile(tx);
      });
    }
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sends).toEqual([
      'judge',
      ...[2, 1].flatMap((i) =>
        [1, 2, 3, 4].map((step) => address(i) + ':' + step),
      ),
    ]);
  },
);

test.each([
  [attention, 'unstructured-rules'],
  [asks, 'ask-generation'],
] as const)(
  'details sends once while %s on the same conversation waits for a full destination',
  async (earlier, recipe) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(now);
    const { db, setup } = fixture();
    setup.connect('stalled', 'other-model', {
      baseAddress: 'http://127.0.0.1:9998/v1',
    });
    setup.configure({ checks: { [recipe]: 'stalled' } });
    const claims: string[] = [];
    const checkClaims = () =>
      claims.filter((type) => [asks, attention, details].includes(type));
    const sends: (Recipe | undefined)[] = [];
    const jobs = worker(db, claims);
    const { register } = fakeChecks(db, jobs, ({ recipe }) =>
      sends.push(recipe),
    );
    register(earlier, recipe);
    register(details, 'properties');
    if (earlier === asks) register(attention, 'unstructured-rules');

    const destination = aiDestination(jobs, setup.connection('stalled').id);
    const release = Promise.withResolvers<void>();
    const occupying = 'fixture.occupy-destination';
    let occupied = 0;
    jobs.defineJobType({
      type: occupying,
      payload: z.strictObject({}),
      priorityClass: 'normal',
      retry: { kind: 'never' },
      onLeaseExpired: 'dead',
      debounceMs: 0,
      maxWaitMs: 0,
      async handler(ctx) {
        await ctx.call(destination, async () => {
          occupied++;
          await release.promise;
        });
      },
    });
    db.transaction((tx) => {
      tx.db.run(sql`DELETE FROM jobs`);
      conversation(tx, 1);
      for (let i = 0; i < 2; i++)
        jobs.enqueue(tx, {
          type: occupying,
          key: occupying + ':' + i,
          payload: {},
        });
    });
    jobs.start();
    try {
      await vi.advanceTimersByTimeAsync(50);
      expect(occupied).toBe(2);
      db.transaction((tx) => {
        for (const type of earlier === asks
          ? [asks, attention, details]
          : [attention, details])
          pending(tx, type, { address: address(1) });
        if (earlier === asks)
          tx.db.run(
            sql`UPDATE jobs SET run_after = ${now + 1000} WHERE type = ${asks}`,
          );
        jobs.wakeModelWork(tx);
      });
      if (earlier === asks) {
        await vi.advanceTimersByTimeAsync(500);
        expect(sends).toEqual([]);
        expect(checkClaims()).toEqual([]);
      }
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sends).toEqual(['properties']);
      expect(checkClaims()).toEqual([details]);
    } finally {
      release.resolve();
    }
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sends).toEqual([
      'properties',
      recipe,
      ...(earlier === asks ? ['unstructured-rules'] : []),
    ]);
  },
);

test('terminal judges and unavailable routes do not hold checks; local pages still do', () => {
  const { db, setup } = fixture();
  setup.connect('judge-only', 'other-model', {
    baseAddress: 'http://127.0.0.1:9997/v1',
  });
  setup.configure({ checks: { 'grouping-pair': 'judge-only' } });
  const judgeConnection = setup.connection('judge-only').id;
  db.transaction((tx) => {
    conversation(tx, 1);
    pending(tx, details, { address: address(1) });
    pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
  });
  const waiting = () =>
    db.read((read) => countWaiting(read, now)).waitingForGrouping;
  expect(waiting()).toBe(true);
  db.transaction((tx) =>
    tx.db.run(sql`UPDATE ai_check_routes
    SET follows_main = 1, profile_id = NULL WHERE check_kind = 'grouping' AND step_key = 'pair'`),
  );
  expect(waiting()).toBe(false);
  setup.configure({ checks: { 'grouping-pair': 'judge-only' } });
  expect(waiting()).toBe(true);
  db.transaction((tx) =>
    tx.db.run(sql`UPDATE ai_connections SET pause = '{"reason":"key-rejected"}'
    WHERE id = ${judgeConnection}`),
  );
  expect(waiting()).toBe(false);
  db.transaction((tx) =>
    tx.db.run(
      sql`UPDATE ai_connections SET pause = NULL WHERE id = ${judgeConnection}`,
    ),
  );
  expect(waiting()).toBe(true);
  db.transaction((tx) => {
    tx.db.run(sql`UPDATE jobs SET state = 'dead' WHERE type = ${judge}`);
    tx.db.run(sql`INSERT INTO conversation_grouping_work
      (work_key, kind, operands, generation, state, raw, admitted, guards)
      VALUES ('rejected', 'split', ${JSON.stringify({ kind: 'split', conversation: address(1) })},
        0, 'dirty', '[]', '[]', '[]')`);
  });
  expect(waiting()).toBe(false);
  db.transaction((tx) =>
    pending(tx, 'conversations.grouping.scope', {
      source: sourceId,
      place: 'CROOM',
    }),
  );
  expect(waiting()).toBe(true);
});

test('a progressing import does not release the backlog after 49 minutes', () => {
  const { db } = fixture();
  db.transaction((tx) => {
    for (let i = 1; i <= 5; i++) {
      conversation(tx, i);
      pending(tx, details, { address: address(i) });
    }
    pending(tx, judge, { kind: 'pair', parts: [part(1), part(2)] });
  });
  const rows = candidates(db);
  const policy = aiOrderPolicy(db, undefined, () => {});
  for (let minute = 0; minute < 50; minute++) {
    if (minute % 10 === 0)
      db.transaction((tx) =>
        tx.db.run(sql`
      UPDATE ai_order_clock SET judge_ms = 0, judge_progress = judge_progress + 1
    `),
      );
    const snapshot = db.read((r) =>
      policy.snapshot(r, rows, now + minute * 60_000),
    );
    snapshot.checkpoint?.();
  }
  expect(
    db.read((r) =>
      r.all(sql`SELECT address FROM ai_conversation_order
    WHERE front_ms >= ${groupingGrace} ORDER BY address`),
    ),
  ).toEqual([5, 4, 3].reverse().map((i) => ({ address: address(i) })));
  expect(db.read((r) => countWaiting(r, now + 49 * 60_000))).toMatchObject({
    conversations: 2,
    waitingForGrouping: true,
  });
});

test('wall time during host sleep does not charge the front', () => {
  const { db } = fixture();
  db.transaction((tx) => {
    conversation(tx, 1);
    pending(tx, details, { address: address(1) });
    pending(tx, 'conversations.grouping.scope', { source: sourceId });
  });
  let awake = 0;
  const rows = candidates(db);
  const policy = aiOrderPolicy(
    db,
    undefined,
    () => {},
    () => awake,
  );
  db.read((r) => policy.snapshot(r, rows, now)).checkpoint?.();
  awake = 5000;
  db.read((r) => policy.snapshot(r, rows, now + 3_600_000)).checkpoint?.();
  expect(
    db.read((r) => r.get(sql`SELECT front_ms FROM ai_conversation_order`)),
  ).toEqual({ front_ms: 5000 });
});

test('a due retry held only by grouping is counted and gets front credit without a release', () => {
  const { db, setup } = fixture();
  const destination = setup.connection('scripted').id;
  db.transaction((tx) => {
    conversation(tx, 1);
    pending(tx, details, { address: address(1) });
    pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
    const carrier = tx.db.get<{ id: number; key: string }>(
      sql`SELECT id, key FROM jobs WHERE type = ${details}`,
    )!;
    const logicalKey = modelInputKey(carrier.key);
    tx.db
      .run(sql`UPDATE jobs SET state = 'blocked', blocked_reason = ${modelInputWait(logicalKey)}
      WHERE id = ${carrier.id}`);
    tx.db
      .insert(aiCheckRetry)
      .values({
        logicalKey,
        input: 'synthetic-input',
        basis: 'synthetic-basis',
        revision: 'synthetic-revision',
        task: 'conversation-properties',
        recipe: 'properties',
        checkKind: 'details',
        source: sourceId,
        viewer,
        address: address(1),
        destination,
        binding: '1',
        generation: 0,
        jobId: carrier.id,
        jobKey: carrier.key,
        trigger: 1,
        dueAt: now,
        sentAt: 1,
        changedAt: 1,
        phase: 1,
        mode: 'initial',
        state: 'waiting',
        reason: 'connection',
      })
      .run();
  });
  const policy = aiOrderPolicy(db, undefined, () => {});
  const rows = candidates(db);
  expect(db.read((r) => countWaiting(r, now))).toMatchObject({
    conversations: 1,
    waitingForGrouping: true,
  });
  const before = db.read((r) => retryGroupingOrder(r, now));
  expect([...before.waits]).toEqual([address(1)]);
  expect([...before.ranks.values()]).toMatchObject([
    { address: address(1), step: 0 },
  ]);
  for (let ms = 0; ms <= groupingGrace; ms += 60_000)
    db.read((r) => policy.snapshot(r, rows, now + ms)).checkpoint?.();
  expect(db.read((r) => countWaiting(r, now + groupingGrace))).toMatchObject({
    conversations: 1,
    waitingForGrouping: false,
  });
  expect(
    db.read((r) => retryGroupingOrder(r, now + groupingGrace)).waits.size,
  ).toBe(0);
  expect(
    db.read((r) =>
      r.get(sql`SELECT state, attempts FROM jobs WHERE type = ${details}`),
    ),
  ).toEqual({ state: 'blocked', attempts: 0 });
});
test('slow ask preparation stays visible without competing for another provider', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(now);
  const { db, setup } = fixture();
  setup.connect('slow', 'other-model', {
    baseAddress: 'http://127.0.0.1:9998/v1',
  });
  setup.configure({ checks: { 'ask-generation': 'slow' } });
  const claims: string[] = [];
  const sends: string[] = [];
  const jobs = worker(db, claims);
  const gate = Promise.withResolvers<void>();
  const { register } = fakeChecks(
    db,
    jobs,
    ({ recipe, owner }) => sends.push(recipe + ':' + owner?.address),
    (recipe) => (recipe === 'ask-generation' ? gate.promise : undefined),
  );
  register(asks, 'ask-generation');
  register(details, 'properties');
  db.transaction((tx) => {
    tx.db.run(sql`DELETE FROM jobs`);
    for (let i = 1; i <= 5; i++) {
      conversation(tx, i);
      pending(tx, details, { address: address(i) });
    }
    pending(tx, asks, { address: address(5) });
  });
  jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(40_000);
    expect(sends).toEqual([4, 3, 2, 1].map((i) => 'properties:' + address(i)));
    expect(claims.filter((type) => type === details)).toHaveLength(4);
  } finally {
    gate.resolve();
  }
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sends.slice(4)).toEqual([
    'ask-generation:' + address(5),
    'properties:' + address(5),
  ]);
});

function savedRetry(
  tx: DatabaseTransaction,
  type: string,
  destination: string,
  dueAt: number,
  owner?: string,
  released = false,
) {
  const carrier = tx.db.get<{ id: number; key: string }>(sql`
    SELECT id, key FROM jobs WHERE type = ${type}
      AND json_extract(payload, '$.address') IS ${owner ?? null}
    ORDER BY id DESC LIMIT 1`)!;
  const logicalKey = modelInputKey(carrier.key);
  if (!released)
    tx.db.run(sql`UPDATE jobs SET state = 'blocked',
      blocked_reason = ${modelInputWait(logicalKey)} WHERE id = ${carrier.id}`);
  tx.db
    .insert(aiCheckRetry)
    .values({
      logicalKey,
      input: 'input-' + carrier.id,
      basis: 'basis-' + carrier.id,
      revision: 'fixture-revision',
      task: owner ? 'conversation-properties' : 'conversation-grouping',
      recipe: owner ? 'properties' : 'grouping-pair',
      checkKind: owner ? 'details' : 'grouping',
      source: sourceId,
      viewer,
      address: owner ?? null,
      destination,
      binding: '1',
      generation: 0,
      jobId: carrier.id,
      jobKey: carrier.key,
      trigger: 1,
      batch: released,
      dueAt,
      sentAt: 1,
      changedAt: 1,
      phase: 1,
      mode: 'initial',
      state: released ? 'released' : 'waiting',
      reason: 'rejected',
    })
    .run();
}

test.each([86_400_000, 60_000, 0])(
  'a grouping retry due in %i ms holds only within the grace window',
  (delay) => {
    const { db, setup } = fixture();
    db.transaction((tx) => {
      conversation(tx, 1);
      pending(tx, details, { address: address(1) });
      pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
      savedRetry(tx, judge, setup.connection('scripted').id, now + delay);
    });
    const policy = aiOrderPolicy(db, undefined, () => {});
    const rows = candidates(db);
    const held = (at: number) =>
      db.read((r) => {
        const check = rows.find(({ type }) => type === details)!;
        return {
          ranked: policy.snapshot(r, rows, at).ranks.get(check.id) === null,
          counted: countWaiting(r, at).waitingForGrouping,
        };
      });
    expect(held(now)).toEqual({
      ranked: delay < groupingGrace,
      counted: delay < groupingGrace,
    });
    expect(held(now + delay + 1)).toEqual({ ranked: true, counted: true });
  },
);

test.each(['setup', 'failed-input', 'connection-paused'])(
  'a topic blocked on %s does not carry front release or live rank into later work',
  (reason) => {
    const { db } = fixture();
    const policy = aiOrderPolicy(db, undefined, () => {});
    db.transaction((tx) => {
      conversation(tx, 1);
      pending(tx, details, { address: address(1) });
      pending(tx, 'topics.assign', { address: address(1) });
      tx.db
        .run(sql`UPDATE jobs SET state = 'blocked', blocked_reason = ${(reason === 'setup' ? 'needs-' : 'ai-') + reason + ':fixture'}
        WHERE type = 'topics.assign'`);
      tx.db
        .run(sql`UPDATE ai_conversation_order SET front_ms = ${groupingGrace},
        cohort = 1, live_sequence = 3, live_message = 'message-1' WHERE address = ${address(1)}`);
    });
    const finished = candidates(db).find(({ type }) => type === details)!;
    db.transaction((tx) => {
      tx.db.run(sql`UPDATE jobs SET state = 'done' WHERE id = ${finished.id}`);
      policy.retire!(tx, finished);
      pending(tx, details, { address: address(1) });
      pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
    });
    const rows = candidates(db);
    expect(
      db.read((r) =>
        r.get(sql`SELECT front_ms, cohort, live_sequence, live_message
      FROM ai_conversation_order WHERE address = ${address(1)}`),
      ),
    ).toEqual({
      front_ms: 0,
      cohort: null,
      live_sequence: 0,
      live_message: null,
    });
    const snap = db.read((r) => policy.snapshot(r, rows, now));
    expect(
      snap.ranks.get(rows.find(({ type }) => type === details)!.id),
    ).toBeNull();
  },
);

test.each(['backlog', 'grouping'])(
  'idle released retries behind %s do not keep a due retry parked',
  async (delay) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(now);
    const { db, setup } = fixture();
    const jobs = worker(db);
    const sends: string[] = [];
    const { register, dispatch } = fakeChecks(db, jobs, ({ owner }) => {
      sends.push(owner!.address!);
    });
    register(details, 'properties');
    register(judge, 'grouping-pair');
    const destination = setup.connection('scripted').id;
    jobs.defineDestination('ai:' + destination, {
      burst: 1,
      ratePerSecond: 1,
      maxInFlight: 1,
    });
    const newer = delay === 'grouping' ? 3 : 104;
    db.transaction((tx) => {
      tx.db.run(sql`DELETE FROM jobs`);
      for (const i of [1, 2, newer]) {
        conversation(tx, i, i === newer ? 'CSECOND' : 'CROOM');
        pending(tx, details, { address: address(i) });
        savedRetry(tx, details, destination, now, address(i), i !== newer);
      }
      if (delay === 'grouping') {
        pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
        tx.db.run(
          sql`UPDATE jobs SET run_after = ${now + groupingGrace} WHERE type = ${judge}`,
        );
      } else {
        for (let i = 4; i <= 103; i++) {
          conversation(tx, i);
          pending(tx, details, { address: address(i) });
        }
      }
      dispatch.runtime.retries.wake(tx, destination);
    });
    jobs.start();
    await vi.advanceTimersByTimeAsync(delay === 'grouping' ? 600_000 : 60_000);
    expect(sends[0]).toBe(address(newer));
    expect(sends).not.toContain(address(1));
    expect(sends).not.toContain(address(2));
    if (delay === 'grouping') expect(sends).toEqual([address(newer)]);
  },
);

function orderPasses(db: ApplicationDatabase) {
  const policy = aiOrderPolicy(db, undefined, () => {});
  return (rows: readonly ModelCandidate[], ms: number) => {
    const snap = db.read((r) => policy.snapshot(r, rows, now + ms));
    snap.checkpoint?.();
    return { ...snap, nextMs: (snap.checkpointAt ?? Infinity) - now - ms };
  };
}
const counted = (db: ApplicationDatabase, owner: string) =>
  db.read((r) =>
    r.get(sql`SELECT c.judge_ms AS judge, c.vector_ms AS vector, o.front_ms AS front
      FROM ai_order_clock c JOIN ai_conversation_order o ON o.address = ${owner}`),
  );

test.each(['judge', 'vector', 'local'] as const)(
  '%s waits pause behind newer ready checks, keep their time, and still release',
  (kind) => {
    const { db } = fixture();
    db.transaction((tx) => {
      conversation(tx, 1);
      pending(tx, details, { address: address(1) });
      for (const i of [2, 3]) {
        conversation(tx, i, 'CSECOND');
        pending(tx, details, { address: address(i) });
      }
      if (kind === 'judge')
        pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
      else if (kind === 'local')
        pending(tx, 'conversations.grouping.scope', {
          source: sourceId,
          place: 'CROOM',
        });
      else {
        tx.db.run(sql`INSERT OR REPLACE INTO embedding_spaces
          (id, identity_key, defining_revision_id, created_at_ms, status) VALUES ('serving', 'fixture',
          (SELECT id FROM ai_profile_revisions LIMIT 1), 0, 'serving')`);
        tx.db.run(sql`INSERT INTO conversation_grouping_work
          (work_key, kind, operands, generation, state, raw, admitted, guards)
          VALUES ('vector', 'pair', ${JSON.stringify({ kind: 'pair', parts: [part(1), part(1)] })},
            0, 'pending_vectors', '[]', '[]', '[]')`);
      }
    });
    const busy = candidates(db);
    const idle = busy.filter(
      ({ type, payload }) => type !== details || payload.includes(address(1)),
    );
    const held = busy.find(({ payload }) => payload.includes(address(1)))!;
    const judging = busy.find(({ type }) => type === judge);
    const pass = orderPasses(db);
    const clocks = (ms: number) => ({
      judge: kind === 'judge' ? ms : 0,
      vector: kind === 'vector' ? ms : 0,
      front: ms,
    });
    let at = 0;
    const run = (rows: readonly ModelCandidate[], ms: number) => {
      let last = pass(rows, at);
      for (const end = at + ms; at < end;)
        last = pass(rows, (at = Math.min(end, at + 60_000)));
      return last;
    };

    run(busy, groupingGrace + 60_000);
    expect(counted(db, address(1))).toEqual(clocks(0));

    const beforeRelease = groupingGrace - 30_000;
    run(idle, beforeRelease);
    const paused = run(busy, groupingGrace);
    expect(counted(db, address(1))).toEqual(clocks(beforeRelease));
    expect(paused.ranks.get(held.id)).toBeNull();
    if (judging)
      expect(paused.ranks.get(judging.id)).toMatchObject({
        address: address(1),
      });
    // The remaining 30 seconds must not drive the timer while time is paused.
    expect(paused.nextMs).toBe(60_000);

    expect(run(idle, 29_999).ranks.get(held.id)).toBeNull();
    expect(run(idle, 1).ranks.get(held.id)).not.toBeNull();
    expect(counted(db, address(1))).toEqual(clocks(groupingGrace));
  },
);

// The newer check uses the main connection. `open` is work on an idle one.
test.each([
  { open: 'check', handedOff: false, judge: 0, front: groupingGrace },
  {
    open: 'check',
    handedOff: true,
    judge: groupingGrace,
    front: groupingGrace,
  },
  { open: 'judge', handedOff: false, judge: groupingGrace, front: 0 },
  { open: 'neither', handedOff: true, judge: groupingGrace, front: 0 },
])(
  'each clock pauses only behind its own connections: open $open, judge handed off $handedOff',
  ({ open, handedOff, ...expected }) => {
    const { db, setup } = fixture();
    setup.connect('idle', 'other-model', {
      baseAddress: 'http://127.0.0.1:9998/v1',
    });
    if (open !== 'neither')
      setup.configure({
        checks: { [open === 'check' ? 'properties' : 'grouping-pair']: 'idle' },
      });
    db.transaction((tx) => {
      conversation(tx, 1);
      conversation(tx, 2, 'CSECOND');
      pending(tx, details, { address: address(1) });
      pending(tx, outcome, { address: address(2) });
      pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
      if (handedOff)
        tx.db
          .run(sql`UPDATE jobs SET state = 'running', current_attempt_id = 'attempt',
            lease_expires_at = ${now + 2 * groupingGrace} WHERE type = ${judge}`);
    });
    const rows = candidates(db);
    const held = rows.find(({ type }) => type === details)!;
    const pass = orderPasses(db);
    for (let ms = 0; ms < groupingGrace; ms += 60_000)
      expect(pass(rows, ms).ranks.get(held.id)).toBeNull();
    expect(pass(rows, groupingGrace).ranks.get(held.id)).not.toBeNull();
    expect(counted(db, address(1))).toEqual({ ...expected, vector: 0 });
  },
);

test('a claimed judge that has not been sent still waits its turn', () => {
  const { db } = fixture();
  db.transaction((tx) => {
    conversation(tx, 1);
    conversation(tx, 2, 'CSECOND');
    pending(tx, details, { address: address(1) });
    pending(tx, details, { address: address(2) });
    pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
    tx.db
      .run(sql`UPDATE jobs SET state = 'running', current_attempt_id = 'attempt',
            lease_expires_at = ${now + 2 * groupingGrace} WHERE type = ${judge}`);
  });
  const rows = db.read((r) =>
    r.all<ModelCandidate>(sql`SELECT id, type, key, payload, state,
      run_after AS runAfter, not_before AS notBefore,
      last_trigger_seq AS lastTriggerSeq FROM jobs`),
  );
  const pass = orderPasses(db);
  pass(rows, 0);
  pass(rows, 60_000);
  expect(counted(db, address(1))).toEqual({ judge: 0, vector: 0, front: 0 });
});

test.each(['debounced', 'parked'])(
  'a newer %s check does not pause grouping time',
  (state) => {
    const { db } = fixture();
    db.transaction((tx) => {
      conversation(tx, 1);
      conversation(tx, 2, 'CSECOND');
      pending(tx, details, { address: address(1) });
      pending(tx, details, { address: address(2) });
      pending(tx, judge, { kind: 'pair', parts: [part(1), part(1)] });
    });
    const rows = candidates(db).map((row) =>
      !row.payload.includes(address(2))
        ? row
        : state === 'parked'
          ? { ...row, state: 'blocked' as const }
          : { ...row, runAfter: now + groupingGrace },
    );
    const pass = orderPasses(db);
    pass(rows, 0);
    pass(rows, 60_000);
    expect(counted(db, address(1))).toMatchObject({
      judge: 60_000,
      front: 60_000,
    });
  },
);

test('a judge near its limit goes right after the newer retries the drain releases', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(now);
  const { db, setup } = fixture();
  const jobs = worker(db);
  const sends: string[] = [];
  const { register, dispatch } = fakeChecks(db, jobs, ({ owner }) =>
    sends.push(owner?.address ?? 'judge'),
  );
  register(details, 'properties');
  register(judge, 'grouping-pair');
  const destination = setup.connection('scripted').id;
  jobs.defineDestination('ai:' + destination, {
    burst: 1,
    ratePerSecond: 1,
    maxInFlight: 1,
  });
  const newer = [10, 9, 8, 7, 6, 5, 4, 3];
  db.transaction((tx) => {
    tx.db.run(sql`DELETE FROM jobs`);
    for (const i of [1, 2, ...newer]) {
      conversation(tx, i, i === 1 ? 'CTHIRD' : i === 2 ? 'CROOM' : 'CSECOND');
      pending(tx, details, { address: address(i) });
      if (i > 2) savedRetry(tx, details, destination, now, address(i));
    }
    pending(tx, judge, { kind: 'pair', parts: [part(2), part(2)] });
  });
  // The first sample records the judge's model. A later change would reset the clock.
  orderPasses(db)(candidates(db), 0);
  db.transaction((tx) => {
    tx.db.run(
      sql`UPDATE ai_order_clock SET judge_ms = ${groupingGrace - 3_000}`,
    );
    dispatch.runtime.retries.wake(tx, destination);
  });
  jobs.start();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sends).toEqual([
    ...newer.map(address),
    'judge',
    address(2),
    address(1),
  ]);
});
