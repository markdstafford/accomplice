import { and, count, eq, gte, lt, sum } from 'drizzle-orm';
import type { AiReader, AiWriter, Revision } from './configuration.js';
import { aiProfileRevisions, aiUsage } from './schema.js';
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
} & (
  | { attemptKind?: 'job'; jobId: number }
  | { attemptKind: 'maintenance' | 'probe'; jobId: null }
);

export function startCall(db: AiWriter, call: UsageCall, startedAtMs: number) {
  const { revision, ...details } = call;
  db.insert(aiUsage)
    .values({
      ...details,
      revisionId: revision.id,
      endpointId: revision.endpointId,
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
  outcome: 'success' | 'invalid-output' | 'failed',
  tokens: Tokens = emptyTokens,
  reported?: Charge,
  diagnostics?: Partial<FailureDiagnostics & OutputDiagnostics> & {
    failureDetail?: 'repeat-after-healthy-probe';
  },
) {
  db.update(aiUsage)
    .set({
      finishedAtMs,
      outcome,
      ...diagnostics,
      ...tokens,
      ...cost(call.revision.target, call.revision.model, tokens, reported),
    })
    .where(and(eq(aiUsage.id, call.id), eq(aiUsage.outcome, 'started')))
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
  const groups = new Map<string, ReturnType<typeof group>>();
  const dimension = groupBy === 'task' ? aiUsage.task : aiUsage.revisionId;
  const rows = db
    .select({
      id: dimension,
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
    .where(
      and(
        gte(aiUsage.startedAtMs, Date.parse(from)),
        lt(aiUsage.startedAtMs, Date.parse(to)),
      ),
    )
    .groupBy(dimension, aiUsage.costKind, aiUsage.currency)
    .all();
  for (const row of rows) {
    const bucket = groups.get(row.id) ?? group(row.id);
    groups.set(row.id, bucket);
    bucket.calls += row.calls;
    for (const token of tokenKeys) {
      bucket.tokens[token] += Number(row[token] ?? 0);
      bucket.missing[token] += row.calls - row[`${token}Count`];
    }
    if (row.costKind === 'local-zero') bucket.localZero += row.calls;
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
        return {
          ...bucket,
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

export function markCallIndeterminate(
  db: AiWriter,
  callId: string,
  now: number,
) {
  db.update(aiUsage)
    .set({ outcome: 'indeterminate', finishedAtMs: now })
    .where(and(eq(aiUsage.id, callId), eq(aiUsage.outcome, 'started')))
    .run();
}
