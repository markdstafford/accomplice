import { and, count, eq, gte, lt, sql, sum } from 'drizzle-orm';
import type {
  AiReader,
  AiWriter,
  Endpoint,
  Revision,
} from './configuration.js';
import { aiProfileRevisions, aiUsage } from './schema.js';
import { aiSubscriptionCalls } from './schema/connections.js';
import { cost, emptyTokens, type Charge, type Tokens } from './rates.js';
import type { Task } from './tasks.js';
import type { FailureDiagnostics, OutputDiagnostics } from './outcomes.js';

export type UsageQuery = {
  from: string;
  to: string;
  groupBy: 'task' | 'profileRevision';
};
export type UsageCall = {
  id: string;
  attemptId: string;
  task: Task;
  revision: Revision;
  /** The API provider that takes the call. A subscription call has none. */
  endpoint?: Endpoint | undefined;
} & (
  | { attemptKind?: 'job'; jobId: number }
  | { attemptKind: 'maintenance' | 'probe'; jobId: null }
);

export function startCall(db: AiWriter, call: UsageCall, startedAtMs: number) {
  const { revision, endpoint, ...details } = call;
  db.insert(aiUsage)
    .values({
      ...details,
      revisionId: revision.id,
      endpointId: endpoint?.id ?? null,
      startedAtMs,
      outcome: 'started',
      costKind: 'unknown',
    })
    .run();
}
export function finishCall(
  db: AiWriter,
  call: UsageCall,
  finishedAtMs: number,
  outcome: 'success' | 'invalid-output' | 'failed' | 'indeterminate',
  tokens: Tokens = emptyTokens,
  reported?: Charge,
  diagnostics?: Partial<FailureDiagnostics & OutputDiagnostics> & {
    failureDetail?: 'repeat-after-healthy-probe';
  },
  listPriceEligible = false,
) {
  db.update(aiUsage)
    .set({
      finishedAtMs,
      outcome,
      ...diagnostics,
      ...tokens,
      ...cost(
        call.revision.target.kind === 'local'
          ? 'local'
          : (call.endpoint ?? 'subscription'),
        call.revision.model,
        tokens,
        reported,
        listPriceEligible,
      ),
    })
    .where(and(eq(aiUsage.id, call.id), eq(aiUsage.outcome, 'started')))
    .run();
}
/** Called only from the producer's guarded placement transaction. */
export function rejectCallPlacement(db: AiWriter, id: string) {
  db.update(aiUsage)
    .set({ outcome: 'invalid-output', invalidOutputReason: 'schema-mismatch' })
    .where(and(eq(aiUsage.id, id), eq(aiUsage.outcome, 'success')))
    .run();
}
const tokenKeys = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
function group(id: string) {
  return {
    id,
    calls: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    missing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reported: new Map<string, number>(),
    estimated: new Map<string, number>(),
    unknownCost: 0,
    localZero: 0,
  };
}
export function readUsage(db: AiReader, { from, to, groupBy }: UsageQuery) {
  const subscription = sql<number>`(${aiSubscriptionCalls.id} IS NOT NULL)`;
  const subscriptionBuckets = new Map<
    string,
    {
      reservations: number;
      submissions: number;
      indeterminate: number;
      continued: number;
      unknownContinuation: number;
      missingEstimate: number;
      listPrice: Map<string, number>;
    }
  >();
  const groups = new Map<string, ReturnType<typeof group>>();
  const dimension = groupBy === 'task' ? aiUsage.task : aiUsage.revisionId;
  const rows = db
    .select({
      id: dimension,
      subscription,
      handoff: aiSubscriptionCalls.handoff,
      continuation: aiSubscriptionCalls.continuation,
      costKind: aiUsage.costKind,
      currency: aiUsage.currency,
      calls: count(),
      priced: count(aiUsage.amount),
      amount: sum(aiUsage.amount),
      input: sum(aiUsage.input),
      output: sum(aiUsage.output),
      cacheRead: sum(aiUsage.cacheRead),
      cacheWrite: sum(aiUsage.cacheWrite),
      inputCount: count(aiUsage.input),
      outputCount: count(aiUsage.output),
      cacheReadCount: count(aiUsage.cacheRead),
      cacheWriteCount: count(aiUsage.cacheWrite),
    })
    .from(aiUsage)
    .leftJoin(aiSubscriptionCalls, eq(aiUsage.id, aiSubscriptionCalls.id))
    .where(
      and(
        gte(aiUsage.startedAtMs, Date.parse(from)),
        lt(aiUsage.startedAtMs, Date.parse(to)),
      ),
    )
    .groupBy(
      dimension,
      aiUsage.costKind,
      aiUsage.currency,
      subscription,
      aiSubscriptionCalls.handoff,
      aiSubscriptionCalls.continuation,
    )
    .all();
  for (const row of rows) {
    const bucket = groups.get(row.id) ?? group(row.id);
    groups.set(row.id, bucket);
    bucket.calls += row.calls;
    for (const token of tokenKeys) {
      bucket.tokens[token] += Number(row[token] ?? 0);
      bucket.missing[token] += row.calls - row[`${token}Count`];
    }
    if (row.subscription) {
      const stats = subscriptionBuckets.get(row.id) ?? {
        reservations: 0,
        submissions: 0,
        indeterminate: 0,
        continued: 0,
        unknownContinuation: 0,
        missingEstimate: 0,
        listPrice: new Map(),
      };
      subscriptionBuckets.set(row.id, stats);
      stats.reservations += row.calls;
      bucket.unknownCost += row.calls;
      if (row.handoff === 'confirmed') stats.submissions += row.calls;
      else if (row.handoff !== 'not-sent') stats.indeterminate += row.calls;
      if (row.continuation === true) stats.continued += row.calls;
      else if (row.continuation === null && row.handoff !== 'not-sent')
        stats.unknownContinuation += row.calls;
      if (
        row.costKind === 'estimate' &&
        row.currency !== null &&
        row.amount !== null
      ) {
        stats.listPrice.set(
          row.currency,
          (stats.listPrice.get(row.currency) ?? 0) + Number(row.amount),
        );
        stats.missingEstimate += row.calls - row.priced;
      } else stats.missingEstimate += row.calls;
    } else if (row.costKind === 'local-zero') bucket.localZero += row.calls;
    else if (row.costKind === 'unknown' || row.currency === null)
      bucket.unknownCost += row.calls;
    else {
      bucket.unknownCost += row.calls - row.priced;
      const prices =
        row.costKind === 'reported' ? bucket.reported : bucket.estimated;
      if (row.amount !== null)
        prices.set(
          row.currency,
          (prices.get(row.currency) ?? 0) + Number(row.amount),
        );
    }
  }
  const totals = (map: Map<string, number>) =>
    [...map.entries()]
      .sort()
      .map(([currency, amount]) => ({ currency, amount }));
  return {
    items: [...groups.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((bucket) => {
        const profileRevision =
          groupBy === 'profileRevision'
            ? db
                .select({
                  profileId: aiProfileRevisions.profileId,
                  name: aiProfileRevisions.name,
                  model: aiProfileRevisions.model,
                  revisionNumber: aiProfileRevisions.revisionNumber,
                })
                .from(aiProfileRevisions)
                .where(eq(aiProfileRevisions.id, bucket.id))
                .get()
            : undefined;
        const stats = subscriptionBuckets.get(bucket.id);
        return {
          ...bucket,
          ...(stats && {
            subscription: { ...stats, listPrice: totals(stats.listPrice) },
          }),
          ...(profileRevision && { profileRevision }),
          reported: totals(bucket.reported),
          estimated: totals(bucket.estimated),
        };
      }),
  };
}

export function recoverMaintenanceCalls(db: AiWriter) {
  db.update(aiUsage)
    .set({
      outcome: 'indeterminate',
      costKind: 'unknown',
      amount: null,
      currency: null,
    })
    .where(
      and(
        eq(aiUsage.attemptKind, 'maintenance'),
        eq(aiUsage.outcome, 'started'),
      ),
    )
    .run();
}
