import {
  eq,
  desc,
  and,
  lt,
  sql,
  count,
  countDistinct,
  inArray,
} from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import {
  ConfigError,
  normalizeEndpoint,
  sameDestination,
  supportsEmbeddingSettings,
  requireKind,
  endpointInput,
  profileInput,
  targetSnapshot,
  targetSettings,
  unchecked,
  type Check,
  type EndpointInput,
  type ProfileInput,
  type Target,
} from './config.js';
import {
  aiCredentials,
  aiEndpoints,
  aiProfiles,
  aiProfileRevisions,
  aiRoutes,
  aiTargetChecks,
  aiUsage,
  aiCallIntents,
  aiInputBudgets,
  aiLegacyHolds,
  aiEndpointRuntime,
  embeddingSpaces,
} from './schema.js';
import {
  activeSpaces,
  classifySpace,
  selectSpace,
  spaceMembership,
} from './embedding-space.js';
import { blockedRoute, deriveReadiness, localValidators } from './readiness.js';
import { validateOperation } from './models.js';
import { tasks, languageOutputNeeds, type Task } from './tasks.js';
import { isPendingModel } from './defaults.js';

export type AiReader = Pick<BetterSQLite3Database, 'select'>;
export type AiWriter = Omit<BetterSQLite3Database, 'transaction'>;
export type AiTransaction = {
  db: AiWriter;
  recordChange(input: {
    kind: string;
    subjectKind: string;
    subjectId: string;
    data: Record<string, unknown>;
  }): number;
};
export type Endpoint = typeof aiEndpoints.$inferSelect;
export type Credential = typeof aiCredentials.$inferSelect;
export type Profile = typeof aiProfiles.$inferSelect;
export type Revision = typeof aiProfileRevisions.$inferSelect;
type Route = typeof aiRoutes.$inferSelect;
export type Edit =
  | {
      kind: 'credential';
      id: string;
      name: string;
      expectedVersion?: number;
      stage: boolean;
    }
  | {
      kind: 'endpoint';
      id: string;
      value: EndpointInput;
      expectedVersion?: number;
    }
  | { kind: 'test'; id: string }
  | {
      kind: 'profile';
      id: string;
      value: ProfileInput;
      expectedRevisionId?: string;
    }
  | { kind: 'route'; task: Task; profileId: string; expectedVersion: number };
export type Connection = Check & {
  auth: 'unverified' | 'verified' | 'not-applicable' | 'rejected';
};
export type ModelCheck = Check & {
  revisionId: string;
  modelVerified: boolean;
  nativeSchema: boolean | null;
};
export type CheckRequest = {
  endpoint: Endpoint;
  credential?: Credential;
  profiles: Revision[];
};
export type CheckResult = {
  endpointId: string;
  checkedAt: number;
  connection: Connection;
  profiles: ModelCheck[];
};

export function snapshot(db: AiReader) {
  return {
    credentials: db
      .select()
      .from(aiCredentials)
      .orderBy(aiCredentials.id)
      .all(),
    endpoints: db.select().from(aiEndpoints).orderBy(aiEndpoints.id).all(),
    profiles: db.select().from(aiProfiles).orderBy(aiProfiles.id).all(),
    revisions: db
      .select({ revision: aiProfileRevisions })
      .from(aiProfiles)
      .innerJoin(
        aiProfileRevisions,
        eq(aiProfiles.currentRevisionId, aiProfileRevisions.id),
      )
      .orderBy(aiProfiles.id)
      .all()
      .map(({ revision }) => parseRevision(revision)),
    checks: db
      .select({ check: aiTargetChecks })
      .from(aiProfiles)
      .innerJoin(
        aiTargetChecks,
        eq(aiProfiles.currentRevisionId, aiTargetChecks.revisionId),
      )
      .orderBy(aiProfiles.id)
      .all()
      .map(({ check }) => check),
    routes: db.select().from(aiRoutes).orderBy(aiRoutes.task).all(),
    spaces: activeSpaces(db),
  };
}
type Snapshot = ReturnType<typeof snapshot>;
export function parseRevision(revision: Revision): Revision {
  return {
    ...revision,
    target: targetSnapshot.parse(revision.target),
    settings: targetSettings.parse(revision.settings),
  };
}
export function revisionById(db: AiReader, id: string) {
  const row = db
    .select()
    .from(aiProfileRevisions)
    .where(eq(aiProfileRevisions.id, id))
    .get();
  return row && parseRevision(row);
}
export const effectiveAiRequest = (revision: Revision) =>
  JSON.stringify([
    revision.model,
    revision.settings,
    revision.target.kind === 'remote'
      ? [revision.target.protocol, revision.target.baseAddress]
      : revision.target,
  ]);

export function equivalentAiRevisions(db: AiReader, revision: Revision) {
  const material = effectiveAiRequest(revision);
  return db
    .select()
    .from(aiProfileRevisions)
    .where(eq(aiProfileRevisions.model, revision.model))
    .orderBy(aiProfileRevisions.createdAtMs, aiProfileRevisions.id)
    .all()
    .filter((row) => effectiveAiRequest(parseRevision(row)) === material);
}
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new ConfigError('not_found');
  return value;
}
function agree<T>(actual: T, expected: T) {
  if (actual !== expected) throw new ConfigError('ai_edit_conflict');
}
const find = <T extends { id: string }>(rows: T[], id: string) =>
  rows.find((row) => row.id === id);
const replace = <T extends { id: string }>(rows: T[], row: T) => [
  ...rows.filter((item) => item.id !== row.id),
  row,
];
function routeFor(state: Snapshot, task: Task) {
  const row = required(state.routes.find((row) => row.task === task));
  const revision = required(requiredRevision(state, row.profileId));
  return {
    ...row,
    revisionId: revision.id,
    ...profileReadiness(state, revision),
  };
}
function requiredRevision(state: Snapshot, profileId: string) {
  const profile = required(find(state.profiles, profileId));
  return required(find(state.revisions, profile.currentRevisionId));
}
function profileReadiness(state: Snapshot, revision: Revision) {
  const profile = state.profiles.find(
    (profile) => profile.id === revision.profileId,
  );
  if (
    profile?.kind === 'embedding' &&
    !supportsEmbeddingSettings(revision.settings)
  )
    return { status: 'invalid', reason: 'invalid-settings' } as const;
  const endpoint = find(state.endpoints, revision.endpointId ?? '');
  return deriveReadiness(
    revision.target,
    revision.model,
    state.checks.find((check) => check.revisionId === revision.id),
    endpoint,
    find(state.credentials, endpoint?.credentialId ?? ''),
  );
}
export function safeCredential(row: Credential) {
  const { id, name, version, keyPresent, status, lastValidatedAtMs } = row;
  return {
    id,
    name,
    version,
    keyPresent,
    check: { status, checkedAt: lastValidatedAtMs },
  };
}
export function safeEndpoint(row: Endpoint) {
  const {
    id,
    name,
    protocol,
    baseAddress,
    credentialId,
    allowInsecureLoopback,
    version,
    status,
    reason,
    lastValidatedAtMs,
  } = row;
  return {
    id,
    name,
    protocol,
    baseAddress,
    credentialId,
    allowInsecureLoopback,
    version,
    check: { status, reason, checkedAt: lastValidatedAtMs },
  };
}
export function safeRevision(row: Revision) {
  const {
    id,
    profileId,
    revisionNumber,
    name,
    createdAtMs,
    model,
    settings,
    target,
  } = row;
  return {
    id,
    profileId,
    revisionNumber,
    name,
    createdAtMs,
    model,
    settings,
    target,
  };
}
function safeProfile(state: Snapshot, row: Profile) {
  const revision = requiredRevision(state, row.id);
  const rowCheck = state.checks.find((c) => c.revisionId === revision.id);
  return {
    id: row.id,
    kind: row.kind,
    current: safeRevision(revision),
    check: {
      ...profileReadiness(state, revision),
      checkedAt: rowCheck?.checkedAt ?? null,
      modelVerified: rowCheck?.modelVerified ?? false,
    },
  };
}

export type SettlementStatus = (
  endpointId: string,
  endpointVersion: number,
  credentialVersion: number | null,
) => { sinceMs: number; nextCheckAtMs: number } | undefined;

function runtimeFor(
  db: AiReader,
  state: Snapshot,
  endpointId: string | null,
  settlementStatus?: SettlementStatus,
) {
  const endpoint =
    endpointId === null ? undefined : find(state.endpoints, endpointId);
  if (!endpoint) return null;
  const credential = find(state.credentials, endpoint.credentialId ?? '');
  const pending = settlementStatus?.(
    endpoint.id,
    endpoint.version,
    credential?.version ?? null,
  );
  if (pending)
    return {
      state: 'paused',
      failureClass: 'settlement-unconfirmed',
      ...pending,
    } as const;
  const row = db
    .select()
    .from(aiEndpointRuntime)
    .where(eq(aiEndpointRuntime.endpointId, endpoint.id))
    .get();
  const recheck = db
    .select({ at: aiCallIntents.recheckAtMs })
    .from(aiCallIntents)
    .where(
      and(
        eq(aiCallIntents.endpointId, endpoint.id),
        sql`${aiCallIntents.recheckAtMs} IS NOT NULL`,
        eq(aiCallIntents.endpointVersion, endpoint.version),
        sql`${aiCallIntents.credentialVersion} IS ${credential?.version ?? null}`,
      ),
    )
    .orderBy(aiCallIntents.recheckAtMs)
    .get()?.at;
  if (recheck != null)
    return {
      state: 'paused',
      failureClass: 'settlement-unconfirmed',
      sinceMs: Math.min(recheck, Date.now()),
      nextCheckAtMs: recheck,
    } as const;
  if (
    !row ||
    row.state === 'ready' ||
    row.endpointVersion !== endpoint.version ||
    row.credentialVersion !== (credential?.version ?? null) ||
    !row.failureClass ||
    row.sinceMs === null
  )
    return null;
  return {
    state: row.state,
    failureClass: row.failureClass,
    sinceMs: row.sinceMs,
    nextCheckAtMs: row.state === 'checking' ? null : row.nextCheckAtMs,
  };
}

function ambiguityCounts(db: AiReader, revision: Revision, task: Task) {
  const totals = db
    .select({
      state: aiInputBudgets.ambiguity,
      total: countDistinct(aiInputBudgets.logicalKey),
    })
    .from(aiInputBudgets)
    .where(
      and(
        inArray(
          aiInputBudgets.revisionId,
          equivalentAiRevisions(db, revision).map(({ id }) => id),
        ),
        eq(aiInputBudgets.task, task),
        inArray(aiInputBudgets.ambiguity, ['waiting', 'terminal']),
      ),
    )
    .groupBy(aiInputBudgets.ambiguity)
    .all();
  return {
    waiting: totals.find(({ state }) => state === 'waiting')?.total ?? 0,
    stopped: totals.find(({ state }) => state === 'terminal')?.total ?? 0,
  };
}

function legacyHolds(db: AiReader, revision: Revision) {
  return (
    db
      .select({ total: countDistinct(aiLegacyHolds.logicalKey) })
      .from(aiLegacyHolds)
      .where(
        and(
          inArray(
            aiLegacyHolds.revisionId,
            equivalentAiRevisions(db, revision).map(({ id }) => id),
          ),
          sql`NOT EXISTS (SELECT 1 FROM jobs j WHERE j.key = ${aiLegacyHolds.jobKey}
        AND j.id > ${aiLegacyHolds.jobId} AND j.state = 'done' AND j.last_error IS NULL)`,
        ),
      )
      .get()?.total ?? 0
  );
}

export type Read =
  | {
      kind:
        | 'credentials'
        | 'endpoints'
        | 'profiles'
        | 'routes'
        | 'readiness'
        | 'spaces';
    }
  | { kind: 'history'; id: string; beforeRevision?: number; limit?: number };
export function readConfiguration(
  db: AiReader,
  read: Read,
  settlementStatus?: SettlementStatus,
): unknown {
  if (read.kind === 'spaces') {
    return {
      items: db
        .select()
        .from(embeddingSpaces)
        .orderBy(embeddingSpaces.id)
        .all()
        .map(({ id, createdAtMs, definingRevisionId, status }) => ({
          id,
          createdAtMs,
          definingRevisionId,
          status,
        })),
    };
  }
  const state = snapshot(db);
  switch (read.kind) {
    case 'credentials':
      return { items: state.credentials.map(safeCredential) };
    case 'endpoints':
      return {
        items: state.endpoints.map((endpoint) => ({
          ...safeEndpoint(endpoint),
          runtime: runtimeFor(db, state, endpoint.id, settlementStatus),
        })),
      };
    case 'profiles':
      return {
        items: state.profiles.map((row) => ({
          ...safeProfile(state, row),
          legacyBillingHeld: legacyHolds(db, requiredRevision(state, row.id)),
        })),
      };
    case 'routes':
      return {
        items: tasks.map((task) => {
          const route = routeFor(state, task);
          const revision = requiredRevision(state, route.profileId);
          const limit =
            'maxOutputTokens' in revision.settings
              ? revision.settings.maxOutputTokens
              : undefined;
          const needed =
            task === 'embedding' ? undefined : languageOutputNeeds[task];
          const outputWarning =
            limit !== undefined && needed !== undefined && limit < needed
              ? {
                  limit,
                  needed,
                  reasoningCounts:
                    revision.target.kind === 'remote' &&
                    revision.target.protocol === 'openai-compatible',
                  truncatedCalls:
                    db
                      .select({ count: count() })
                      .from(aiUsage)
                      .where(
                        and(
                          eq(aiUsage.revisionId, revision.id),
                          eq(aiUsage.invalidOutputReason, 'truncated'),
                          eq(aiUsage.attemptKind, 'job'),
                        ),
                      )
                      .get()?.count ?? 0,
                }
              : null;
          return {
            ...route,
            runtime: runtimeFor(
              db,
              state,
              revision.endpointId,
              settlementStatus,
            ),
            ambiguousInputs: ambiguityCounts(db, revision, task),
            outputWarning,
          };
        }),
      };
    case 'readiness':
      return {
        items: tasks.map((task) => {
          const { status, reason, profileId } = routeFor(state, task);
          const revision = requiredRevision(state, profileId);
          return {
            task,
            status,
            reason,
            runtime: runtimeFor(
              db,
              state,
              revision.endpointId,
              settlementStatus,
            ),
            ambiguousInputs: ambiguityCounts(db, revision, task),
          };
        }),
      };
    case 'history': {
      required(find(state.profiles, read.id));
      const limit = read.limit ?? 25;
      const revisions = db
        .select()
        .from(aiProfileRevisions)
        .where(
          and(
            eq(aiProfileRevisions.profileId, read.id),
            read.beforeRevision === undefined
              ? undefined
              : lt(aiProfileRevisions.revisionNumber, read.beforeRevision),
          ),
        )
        .orderBy(desc(aiProfileRevisions.revisionNumber))
        .limit(limit + 1)
        .all();
      const items = revisions
        .slice(0, limit)
        .map(parseRevision)
        .map(safeRevision);
      return {
        items,
        nextBeforeRevision:
          revisions.length > limit ? items.at(-1)!.revisionNumber : null,
      };
    }
  }
}
/** Is the remote model configured? Temporary provider failures still queue
 * work for the configured route. Dispatch always rechecks full readiness. */
export function modelConfigured(
  db: AiReader,
  task: Exclude<Task, 'embedding'>,
) {
  const route = db
    .select({
      model: aiProfileRevisions.model,
      loopback: aiEndpoints.allowInsecureLoopback,
      keyPresent: aiCredentials.keyPresent,
      credentialStatus: aiCredentials.status,
    })
    .from(aiRoutes)
    .innerJoin(aiProfiles, eq(aiRoutes.profileId, aiProfiles.id))
    .innerJoin(
      aiProfileRevisions,
      eq(aiProfiles.currentRevisionId, aiProfileRevisions.id),
    )
    .innerJoin(aiEndpoints, eq(aiProfileRevisions.endpointId, aiEndpoints.id))
    .leftJoin(aiCredentials, eq(aiEndpoints.credentialId, aiCredentials.id))
    .where(eq(aiRoutes.task, task))
    .get();
  return (
    !!route &&
    !isPendingModel(route.model) &&
    (route.loopback ||
      route.keyPresent === true ||
      route.credentialStatus === 'invalid')
  );
}

export function resolveTask(db: AiReader, task: Task) {
  const state = snapshot(db),
    route = routeFor(state, task);
  return route.status === 'ready'
    ? {
        status: 'ready' as const,
        revision: requiredRevision(state, route.profileId),
      }
    : {
        status: route.status,
        reason: route.reason,
        blocked: blockedRoute(task),
      };
}

function revise(
  previous: Revision | undefined,
  edit: ProfileInput,
  target: Target,
  id: string,
  profileId: string,
  now: number,
): Revision {
  return {
    id,
    profileId,
    revisionNumber: (previous?.revisionNumber ?? 0) + 1,
    name: edit.name,
    createdAtMs: now,
    model: edit.model,
    settings: edit.settings,
    target,
    endpointId: target.kind === 'remote' ? target.endpointId : null,
  };
}
function targetFor(state: Snapshot, value: ProfileInput): Target {
  if (value.target.kind === 'local') return value.target;
  const endpoint = find(state.endpoints, value.target.endpointId);
  if (!endpoint) throw new ConfigError('invalid_config');
  return { ...value.target, ...normalizeEndpoint(endpoint) };
}
function checkRequests(
  state: Snapshot,
  touched: Set<string>,
  subset?: Set<string>,
): CheckRequest[] {
  return state.endpoints
    .filter((e) => touched.has(e.id))
    .map((endpoint) => {
      const credential = find(state.credentials, endpoint.credentialId ?? '');
      const profiles = state.revisions.filter(
        (r) => r.endpointId === endpoint.id && (!subset || subset.has(r.id)),
      );
      return { endpoint, ...(credential && { credential }), profiles };
    });
}

export function planEdit(db: AiReader, raw: Edit, nonce: string, now: number) {
  const current = snapshot(db);
  const state = { ...current };
  let credential: Credential | undefined;
  let endpoint: Endpoint | undefined;
  let route: Route | undefined;
  let selected: Revision | undefined;
  const revisions: Revision[] = [];
  const touched = new Set<string>();
  let subset: Set<string> | undefined;
  function append(revision: Revision, kind: Profile['kind']) {
    state.profiles = replace(state.profiles, {
      id: revision.profileId,
      kind,
      currentRevisionId: revision.id,
    });
    state.revisions = [
      ...state.revisions.filter((r) => r.profileId !== revision.profileId),
      revision,
    ];
    revisions.push(revision);
  }

  let edit = raw;
  switch (raw.kind) {
    case 'credential': {
      const previous =
        raw.expectedVersion === undefined
          ? undefined
          : required(find(state.credentials, raw.id));
      if (previous) agree(previous.version, raw.expectedVersion);
      if (!previous && !raw.stage) throw new ConfigError('invalid_config');
      credential = {
        id: raw.id,
        name: raw.name,
        secretRef: previous?.secretRef ?? 'ai:' + raw.id,
        version: (previous?.version ?? 0) + 1,
        keyPresent: raw.stage || !!previous?.keyPresent,
        status: raw.stage ? 'unchecked' : previous!.status,
        lastValidatedAtMs: raw.stage ? null : previous!.lastValidatedAtMs,
      };
      state.credentials = replace(state.credentials, credential);
      if (raw.stage)
        for (const item of state.endpoints)
          if (item.credentialId === credential.id) touched.add(item.id);
      break;
    }
    case 'endpoint': {
      const previous =
        raw.expectedVersion === undefined
          ? undefined
          : required(find(state.endpoints, raw.id));
      if (previous) agree(previous.version, raw.expectedVersion);
      const input = endpointInput.parse(raw.value);
      const destination = normalizeEndpoint(input);
      edit = { ...raw, value: { name: input.name, ...destination } };
      if (
        destination.credentialId !== null &&
        !find(state.credentials, destination.credentialId)
      )
        throw new ConfigError('invalid_config');
      endpoint = {
        id: raw.id,
        name: input.name,
        ...destination,
        version: (previous?.version ?? 0) + 1,
        status: 'unchecked',
        reason: null,
        lastValidatedAtMs: null,
      };
      state.endpoints = replace(state.endpoints, endpoint);
      if (previous && !sameDestination(previous, endpoint)) {
        for (const r of current.revisions.filter(
          (r) => r.endpointId === endpoint!.id,
        )) {
          if (r.target.kind !== 'remote')
            throw new Error('Remote revision expected');
          const target = { ...r.target, ...destination };
          const kind = required(find(state.profiles, r.profileId)).kind;
          validateOperation(kind, target, r.settings);
          append(
            {
              ...r,
              target,
              id: nonce + ':' + revisions.length,
              revisionNumber: r.revisionNumber + 1,
              createdAtMs: now,
            },
            kind,
          );
        }
      }
      touched.add(endpoint.id);
      break;
    }
    case 'test':
      touched.add(required(find(state.endpoints, raw.id)).id);
      break;
    case 'profile': {
      const value = profileInput.parse(raw.value);
      edit = { ...raw, value };
      const previous =
        raw.expectedRevisionId === undefined
          ? undefined
          : required(find(state.profiles, raw.id));
      if (previous) {
        agree(previous.currentRevisionId, raw.expectedRevisionId);
        if (previous.kind !== value.kind)
          throw new ConfigError('invalid_config');
      }
      const target = targetFor(state, value);
      validateOperation(value.kind, target, value.settings);
      const revision = revise(
        previous && requiredRevision(state, previous.id),
        value,
        target,
        nonce + ':0',
        raw.id,
        now,
      );
      append(revision, value.kind);
      if (revision.endpointId) {
        touched.add(revision.endpointId);
        subset = new Set([revision.id]);
      }
      break;
    }
    case 'route': {
      const previous = required(state.routes.find((r) => r.task === raw.task));
      agree(previous.version, raw.expectedVersion);
      const profile = find(state.profiles, raw.profileId);
      if (!profile) throw new ConfigError('invalid_config');
      requireKind(raw.task, profile.kind);
      route = {
        ...previous,
        profileId: profile.id,
        version: previous.version + 1,
      };
      state.routes = state.routes.map((r) =>
        r.task === route!.task ? route! : r,
      );
      let revision = requiredRevision(state, profile.id);
      if (raw.task === 'embedding') {
        const existing = spaceMembership(db, revision.id);
        if (
          existing?.status === 'discarded' ||
          existing?.status === 'retired'
        ) {
          revision = {
            ...revision,
            id: nonce + ':0',
            revisionNumber: revision.revisionNumber + 1,
            createdAtMs: now,
          };
          append(revision, profile.kind);
        }
      }
      if (revision.endpointId) {
        touched.add(revision.endpointId);
        subset = new Set([revision.id]);
      }
      break;
    }
  }
  const embeddingProfile = required(
    current.routes.find((r) => r.task === 'embedding'),
  ).profileId;
  if (route?.task === 'embedding')
    selected = requiredRevision(state, route.profileId);
  else selected = revisions.find((r) => r.profileId === embeddingProfile);
  const space = selected && classifySpace(current.spaces, selected);
  const localRevisions = new Set(
    current.revisions.filter((r) => r.target.kind === 'local').map((r) => r.id),
  );
  // Commit reads local readiness afresh; it does not apply an out-of-transaction
  // probe to a local target. Only edits selecting a space depend on the registry.
  const stamp = JSON.stringify({
    ...current,
    checks: current.checks.filter(
      (check) => !localRevisions.has(check.revisionId),
    ),
    spaces: selected ? current.spaces : undefined,
  });
  return {
    edit,
    stamp,
    state,
    current,
    revisions,
    credential,
    endpoint,
    route,
    selected,
    impact: space?.impact ?? null,
    spaceIdentity: space?.identity ?? null,
    checks: checkRequests(state, touched, subset),
  };
}
export type EditPlan = ReturnType<typeof planEdit>;

type Unblock = (task: Task) => void;
export function notifyReadiness(
  tx: AiTransaction,
  before: Snapshot,
  after: Snapshot,
  unblock: Unblock,
) {
  for (const task of tasks) {
    const a = routeFor(before, task),
      b = routeFor(after, task);
    if (a.status === b.status && a.reason === b.reason) continue;
    tx.recordChange({
      kind: 'ai.readiness.changed',
      subjectKind: 'ai-task',
      subjectId: task,
      data: { task, status: b.status, reason: b.reason ?? 'none' },
    });
    if (b.status === 'ready') unblock(task);
  }
}
function saveLocalCheck(db: AiWriter, r: Revision, now: number) {
  if (r.target.kind !== 'local') return;
  const validator = localValidators[r.target.runtime];
  const values = {
    revisionId: r.id,
    ...validator.check(r.target, r),
    validatorVersion: validator.version,
    checkedAt: now,
  };
  db.insert(aiTargetChecks)
    .values(values)
    .onConflictDoUpdate({
      target: aiTargetChecks.revisionId,
      set: values,
      // A first background poll can repeat the check seeded by recovery.
      setWhere: sql`${aiTargetChecks.validatorVersion} IS NOT ${values.validatorVersion}
        OR ${aiTargetChecks.status} IS NOT ${values.status}
        OR ${aiTargetChecks.reason} IS NOT ${values.reason}`,
    })
    .run();
}
export function refreshLocalChecks(
  tx: AiTransaction,
  revisions: readonly Revision[],
  now: number,
  unblock: Unblock,
) {
  const before = snapshot(tx.db);
  for (const revision of revisions) saveLocalCheck(tx.db, revision, now);
  notifyReadiness(tx, before, snapshot(tx.db), unblock);
}

export function recoverAi(tx: AiTransaction, now: number, unblock: Unblock) {
  const before = snapshot(tx.db);
  for (const r of before.revisions) saveLocalCheck(tx.db, r, now);
  tx.db
    .update(aiUsage)
    .set({
      outcome: 'indeterminate',
      costKind: 'unknown',
      amount: null,
      currency: null,
    })
    .where(
      and(
        eq(aiUsage.outcome, 'started'),
        sql`NOT EXISTS (SELECT 1 FROM ${aiCallIntents} WHERE ${aiCallIntents.callId} = ${aiUsage.id})`,
      ),
    )
    .run();
  notifyReadiness(tx, before, snapshot(tx.db), unblock);
}

export function applyEdit(
  tx: AiTransaction,
  plan: EditPlan,
  results: CheckResult[],
  nonce: string,
  now: number,
  unblock: Unblock,
) {
  const { db } = tx;
  const { edit, credential, endpoint, route, revisions, selected, current } =
    plan;
  if (credential) {
    db.insert(aiCredentials)
      .values(credential)
      .onConflictDoUpdate({ target: aiCredentials.id, set: credential })
      .run();
    if (edit.kind === 'credential' && !edit.stage) {
      for (const e of current.endpoints.filter(
        (e) => e.credentialId === credential.id,
      ))
        for (const r of current.revisions.filter((r) => r.endpointId === e.id))
          db.update(aiTargetChecks)
            .set({ credentialVersion: credential.version })
            .where(
              and(
                eq(aiTargetChecks.revisionId, r.id),
                eq(aiTargetChecks.credentialVersion, credential.version - 1),
              ),
            )
            .run();
    }
  }
  if (endpoint)
    db.insert(aiEndpoints)
      .values(endpoint)
      .onConflictDoUpdate({ target: aiEndpoints.id, set: endpoint })
      .run();
  for (const revision of revisions) {
    const profile = required(find(plan.state.profiles, revision.profileId));
    db.run(sql`PRAGMA defer_foreign_keys = ON`);
    db.insert(aiProfiles)
      .values(profile)
      .onConflictDoUpdate({
        target: aiProfiles.id,
        set: { currentRevisionId: profile.currentRevisionId },
      })
      .run();
    db.insert(aiProfileRevisions).values(revision).run();
    saveLocalCheck(db, revision, now);
  }
  if (route)
    db.update(aiRoutes).set(route).where(eq(aiRoutes.task, route.task)).run();
  if (selected) {
    const changes = selectSpace(db, selected, nonce + ':space', now);
    for (const change of changes)
      tx.recordChange({
        kind: 'embedding-space.changed',
        subjectKind: 'embedding-space',
        subjectId: change.id,
        data: { spaceId: change.id, status: change.status },
      });
  }
  for (const request of plan.checks) {
    const result = required(
      results.find((result) => result.endpointId === request.endpoint.id),
    );
    const { connection } = result;
    const { endpoint, credential } = request;
    db.update(aiEndpoints)
      .set({
        status: connection.status,
        reason: connection.reason,
        lastValidatedAtMs: result.checkedAt,
      })
      .where(eq(aiEndpoints.id, endpoint.id))
      .run();
    for (const revision of request.profiles) {
      const check = required(
        result.profiles.find((check) => check.revisionId === revision.id),
      );
      const row = {
        revisionId: revision.id,
        endpointVersion: endpoint.version,
        credentialVersion: credential?.version ?? null,
        checkedAt: check.checkedAt,
        status: check.status,
        reason: check.reason,
        modelVerified: check.modelVerified,
        nativeSchema: check.nativeSchema,
      };
      db.insert(aiTargetChecks)
        .values(row)
        .onConflictDoUpdate({ target: aiTargetChecks.revisionId, set: row })
        .run();
    }
  }
  const tested = new Set(
    plan.checks.flatMap((r) => (r.credential ? [r.credential.id] : [])),
  );
  for (const id of tested) {
    const connections = plan.checks
      .filter((r) => r.credential?.id === id)
      .map(
        (request) =>
          required(results.find((r) => r.endpointId === request.endpoint.id))
            .connection,
      );
    const status = connections.some((c) => c.status === 'valid')
      ? 'valid'
      : connections.every((c) => c.status === 'missing')
        ? 'missing'
        : connections.some((c) => c.auth === 'rejected')
          ? 'invalid'
          : 'unchecked';
    db.update(aiCredentials)
      .set({ status, lastValidatedAtMs: now, keyPresent: status !== 'missing' })
      .where(eq(aiCredentials.id, id))
      .run();
  }
  const after = snapshot(db);
  notifyReadiness(tx, current, after, unblock);
  switch (edit.kind) {
    case 'credential':
      return safeCredential(required(find(after.credentials, edit.id)));
    case 'endpoint':
      return safeEndpoint(required(find(after.endpoints, edit.id)));
    case 'profile':
      return safeProfile(after, required(find(after.profiles, edit.id)));
    case 'test': {
      const result = required(results[0]);
      return {
        ...result,
        profiles: result.profiles.map(
          ({ revisionId, status, reason, checkedAt, modelVerified }) => ({
            revisionId,
            status,
            reason,
            checkedAt,
            modelVerified,
          }),
        ),
      };
    }
    case 'route':
      return routeFor(after, edit.task);
  }
}
export type CredentialPresence = 'present' | 'absent' | 'unavailable';
export function observeCredentialPresence(
  tx: AiTransaction,
  id: string,
  version: number,
  presence: CredentialPresence,
  now: number,
  unblock: Unblock,
) {
  if (presence === 'absent') {
    reconcileMissing(tx, id, version, now, unblock);
    return;
  }
  const before = snapshot(tx.db);
  const credential = find(before.credentials, id);
  if (!credential || credential.version !== version) return;
  if (presence === 'unavailable' && credential.keyPresent) {
    // Invalid with unknown presence is a Keychain failure, not a provider
    // rejection (invalid with a present key) or a confirmed missing slot.
    tx.db
      .update(aiCredentials)
      .set({ status: 'invalid', keyPresent: false })
      .where(eq(aiCredentials.id, id))
      .run();
  } else if (
    presence === 'present' &&
    credential.status === 'invalid' &&
    !credential.keyPresent
  ) {
    // A presence probe is not an authentication check. Keep the original
    // endpoint/target checks, but do not claim a fresh credential validation.
    tx.db
      .update(aiCredentials)
      .set({ status: 'unchecked', keyPresent: true, lastValidatedAtMs: null })
      .where(eq(aiCredentials.id, id))
      .run();
  } else return;
  notifyReadiness(tx, before, snapshot(tx.db), unblock);
}

export function reconcileMissing(
  tx: AiTransaction,
  id: string,
  version: number,
  now: number,
  unblock: Unblock,
) {
  const before = snapshot(tx.db);
  const credential = find(before.credentials, id);
  if (
    !credential ||
    credential.version !== version ||
    (!credential.keyPresent && credential.status !== 'invalid')
  )
    return;
  tx.db
    .update(aiCredentials)
    .set({ status: 'missing', keyPresent: false, lastValidatedAtMs: now })
    .where(eq(aiCredentials.id, id))
    .run();
  for (const e of before.endpoints.filter((e) => e.credentialId === id))
    tx.db
      .update(aiEndpoints)
      .set({
        status: 'missing',
        reason: 'missing-credential',
        lastValidatedAtMs: now,
      })
      .where(eq(aiEndpoints.id, e.id))
      .run();
  notifyReadiness(tx, before, snapshot(tx.db), unblock);
}
export function rejectGeneration(
  tx: AiTransaction,
  revisionId: string,
  endpointVersion: number,
  credentialVersion: number | null,
  check: Check,
  unblock: Unblock,
) {
  const before = snapshot(tx.db);
  const revision = find(before.revisions, revisionId);
  const endpoint = find(before.endpoints, revision?.endpointId ?? '');
  if (
    !endpoint ||
    endpoint.version !== endpointVersion ||
    (find(before.credentials, endpoint.credentialId ?? '')?.version ?? null) !==
      credentialVersion
  )
    return;
  tx.db
    .update(aiTargetChecks)
    .set({
      status: check.status,
      reason: check.reason,
      checkedAt: check.checkedAt,
      modelVerified: false,
    })
    .where(eq(aiTargetChecks.revisionId, revisionId))
    .run();
  notifyReadiness(tx, before, snapshot(tx.db), unblock);
}
export { unchecked };
