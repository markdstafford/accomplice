import { and, count, desc, eq, lt, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import {
  ConfigError,
  endpointInput,
  languageSettings,
  normalizeEndpoint,
  profileInput,
  supportsEmbeddingSettings,
  targetSettings,
  targetSnapshot,
  unchecked,
  type Check,
  type EndpointInput,
  type ProfileInput,
} from './config.js';
import {
  activeBinding,
  bindEndpoint,
  checkModels,
  checkRoutes,
  connectionById,
  connectionForEndpoint,
  connectionLimit,
  connectionsInUse,
  createConnection,
  disconnect,
  languageSettingsRow,
  loginOf,
  readModels,
  saveCatalog,
  saveChoices,
  saveTypedModels,
  saveUnlisted,
  type Choice,
  type Connection,
  type ListedModel,
} from './connections.js';
import {
  endReview,
  observeSession,
  type SessionObservation,
} from './sessions.js';
import {
  abandonSignIns,
  cancelSignIn,
  clearEndedSignIn,
  confirmSignIn,
  startSignIn,
} from './sign-ins.js';
import { requiredVersions } from './claude.js';
import { validateSettings } from './models.js';
import { omit } from './omit.js';
import {
  localReadiness,
  localValidators,
  readinessReasons,
  readinessStatuses,
  type Readiness,
} from './readiness.js';
import {
  modelCheck,
  modelReadiness,
  resolveCheck,
  selectModel,
  type ResolvedCheck,
} from './routing.js';
import {
  aiCredentials,
  aiEndpointRuntime,
  aiEndpoints,
  aiProfileRevisions,
  aiProfiles,
  aiRoutes,
  aiTargetChecks,
  aiUsage,
  embeddingSpaces,
} from './schema.js';
import { aiConnections } from './schema/connections.js';
import { checkSteps, recipes, type Recipe } from './tasks.js';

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
export type Edit =
  | {
      kind: 'credential';
      id: string;
      name: string;
      expectedVersion?: number;
      stage: boolean;
      keyEnding?: string;
    }
  | {
      kind: 'endpoint';
      id: string;
      value: EndpointInput;
      expectedVersion?: number;
    }
  /** A provider in one step, with a new key when `stage` is set. */
  | {
      kind: 'api';
      id: string;
      value: EndpointInput;
      credentialId: string;
      stage: boolean;
      keyEnding?: string;
    }
  | {
      kind: 'replace-key';
      id: string;
      expectedVersion: number;
      /** Names the new key if another provider still uses the old one. */
      credentialId: string;
      stage: true;
      keyEnding?: string;
    }
  | { kind: 'test'; id: string }
  | {
      kind: 'profile';
      id: string;
      value: ProfileInput;
      expectedRevisionId?: string;
    }
  | {
      kind: 'typed-models';
      id: string;
      models: string[];
      expectedVersion: number;
    }
  | { kind: 'disconnect'; id: string; expectedVersion: number }
  /** A place for an account. It sends nothing until an account is verified. */
  | { kind: 'subscription'; id: string; provider: string; label: string }
  | {
      /** Signing in happens afterwards, in a browser. */
      kind:
        | 'start-sign-in'
        | 'sign-in-again'
        | 'confirm-account'
        | 'cancel-sign-in';
      id: string;
      expectedVersion: number;
      attempt: string;
    }
  | { kind: 'recheck'; id: string; expectedVersion: number }
  | { kind: 'review-hold'; id: string; expectedVersion: number; call: string }
  | {
      kind: 'configuration';
      expectedVersion: number;
      main?: string | null;
      enabled?: boolean;
      /** Checks that all connections together may send in one local day. */
      dailyCheckLimit?: number;
      /** Profile for each named step. Null follows the main model. */
      checks?: Partial<Record<Recipe, string | null>>;
    };
/** This edit saves a new key, which the owner sent with it. */
export const stagesKey = (edit: Edit) => 'stage' in edit && edit.stage;
export type ConnectionCheck = Check & {
  auth: 'unverified' | 'verified' | 'not-applicable' | 'rejected';
};
export type CheckRequest = { endpoint: Endpoint; credential?: Credential };
export type CheckResult = {
  endpointId: string;
  checkedAt: number;
  connection: ConnectionCheck;
  /** The complete list, `unlisted` when the provider has none, else null. */
  models: ListedModel[] | 'unlisted' | null;
};

/** Health and model lists change on their own, and must not refuse an edit. */
function editable(connection: Connection) {
  return omit(
    connection,
    'generation',
    'pause',
    'availability',
    'nextCheckAtMs',
    'trialCall',
    'signIn',
    'catalogVersion',
    'catalogCheckedAtMs',
  );
}
/** Everything an edit can depend on. An edit commits only if it is unchanged. */
export function snapshot(db: AiReader) {
  return {
    credentials: db
      .select()
      .from(aiCredentials)
      .orderBy(aiCredentials.id)
      .all(),
    connections: connectionsInUse(db).map(editable),
    endpoints: endpointsInUse(db),
    revisions: activeProfiles(db),
    settings: languageSettingsRow(db),
    routes: checkRoutes(db),
  };
}
/** Endpoints left over from before connections existed are history. */
const endpointsInUse = (db: AiReader) => {
  const used = new Set(connectionsInUse(db).map((c) => c.endpointId));
  return db
    .select()
    .from(aiEndpoints)
    .orderBy(aiEndpoints.id)
    .all()
    .filter(({ id }) => used.has(id));
};
const currentRevisions = (db: AiReader, kind: Profile['kind']) =>
  db
    .select({ revision: aiProfileRevisions })
    .from(aiProfiles)
    .innerJoin(
      aiProfileRevisions,
      eq(aiProfiles.currentRevisionId, aiProfileRevisions.id),
    )
    .where(eq(aiProfiles.kind, kind))
    .orderBy(aiProfiles.id)
    .all()
    .map(({ revision }) => parseRevision(revision));
/** Language profiles whose connection the owner still uses. */
const activeProfiles = (db: AiReader) =>
  currentRevisions(db, 'language').filter((r) => selectModel(db, r));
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
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new ConfigError('not_found');
  return value;
}
function agree<T>(actual: T, expected: T) {
  if (actual !== expected) throw new ConfigError('ai_edit_conflict');
}
const find = <T extends { id: string }>(rows: T[], id: string) =>
  rows.find((row) => row.id === id);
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
/** Enough of a key to tell two apart. Nothing for one too short to hint at. */
export const keyEnding = (key: string) =>
  key.length >= 12 ? /[\w-]{4}$/.exec(key)?.[0] : undefined;
type StorageSince = (connectionId: string) => number | undefined;
function safeConnection(
  db: AiReader,
  row: Connection,
  storageSince?: StorageSince,
) {
  const { id, kind, label, endpointId, state, billing, version } = row;
  const { pause, signIn } = row;
  const evidence = activeBinding(db, row)?.evidence;
  const health = connectionStop(db, row, storageSince);
  const requiredVersion = [health?.reason, signIn?.reason].includes(
    'version-unsupported',
  )
    ? requiredVersions[kind]
    : undefined;
  return {
    id,
    kind,
    label,
    endpointId,
    state,
    billing,
    version,
    capabilities: { listsModels: row.listsModels },
    account: evidence && 'identity' in evidence ? evidence.label : null,
    ...(evidence &&
      'keyEnding' in evidence && { keyEnding: evidence.keyEnding }),
    reason: health?.reason ?? null,
    ...(requiredVersion && { requiredVersion }),
    nextCheckAtMs: health?.nextCheckAtMs ?? null,
    health: health && {
      disposition: ownerActs.has(health.reason)
        ? ('owner' as const)
        : ('retrying' as const),
      checking: health.state === 'checking',
      usedByEnabledCheck: usedByEnabledCheck(db, id),
    },
    review:
      pause?.call === undefined
        ? null
        : { call: pause.call, ready: pause.matchedAt !== undefined },
    signIn: signIn && {
      attempt: signIn.attempt,
      state: signIn.state,
      expiresAtMs: signIn.state === 'waiting' ? signIn.expiresAt : null,
      account: signIn.account?.label ?? null,
      reason: signIn.reason ?? null,
    },
  };
}
function safeProfile(db: AiReader, revision: Revision) {
  const check = modelCheck(db, revision.id);
  const selected = required(selectModel(db, revision));
  return {
    id: revision.profileId,
    kind: 'language' as const,
    current: safeRevision(revision),
    check: {
      ...modelReadiness(db, selected),
      checkedAt: check?.checkedAt ?? null,
      modelVerified:
        check?.binding === selected.connection.activeBinding &&
        check.modelVerified,
    },
  };
}
/** The pinned embedding model behind Search, and whether it can run. */
function resolveSearch(db: AiReader): Readiness & {
  revision: Revision;
} {
  const row = db
    .select({ revision: aiProfileRevisions })
    .from(aiRoutes)
    .innerJoin(aiProfiles, eq(aiProfiles.id, aiRoutes.profileId))
    .innerJoin(
      aiProfileRevisions,
      eq(aiProfileRevisions.id, aiProfiles.currentRevisionId),
    )
    .where(eq(aiRoutes.task, 'embedding'))
    .get();
  const revision = parseRevision(required(row).revision);
  return {
    revision,
    ...(revision.target.kind !== 'local' ||
    !supportsEmbeddingSettings(revision.settings)
      ? { status: 'invalid', reason: 'invalid-settings' }
      : localReadiness(modelCheck(db, revision.id))),
  };
}

/** Stops that last until the owner does something. */
const ownerActs: ReadonlySet<string> = new Set([
  'sign-in-required',
  'account-changed',
  'account-unverified',
  'version-unsupported',
  'isolation-unverified',
  'review-required',
  'key-rejected',
  'key-missing',
  'connection-unchecked',
]);
/** Is AI on, with a step set to use this connection? Readiness is not asked. */
const usedByEnabledCheck = (db: AiReader, id: string) =>
  languageSettingsRow(db).enabled &&
  recipes.some(
    (recipe) => resolveCheck(db, recipe).selected?.connection.id === id,
  );

/**
 * What stops a connection from taking calls now, or null. A stop that needs
 * the owner is reported before one that ends by itself.
 */
function connectionHealth(
  db: AiReader,
  connection: Connection,
  storageSince?: StorageSince,
) {
  const { pause, availability, nextCheckAtMs, endpointId } = connection;
  if (pause)
    return {
      state: 'paused' as const,
      failureClass: 'unauthorized' as const,
      sinceMs: pause.at,
      nextCheckAtMs: null,
      reason: pause.reason,
    };
  const saved =
    endpointId === null
      ? undefined
      : db
          .select()
          .from(aiEndpointRuntime)
          .where(eq(aiEndpointRuntime.endpointId, endpointId))
          .get();
  const row =
    saved?.binding === String(connection.activeBinding) &&
    saved.state !== 'ready' &&
    saved.failureClass &&
    saved.sinceMs !== null
      ? {
          state: saved.state,
          failureClass: saved.failureClass,
          sinceMs: saved.sinceMs,
          nextCheckAtMs:
            saved.state === 'checking' ? null : saved.nextCheckAtMs,
          reason: endpointReasons[saved.failureClass] ?? 'not-responding',
        }
      : undefined;
  if (row?.reason === 'key-rejected') return row;
  const storage = storageStop(connection, storageSince);
  if (storage) return storage;
  if (availability && availability.stage !== 'ready') {
    const quota = availability.reason === 'quota';
    return {
      state:
        // A trial is only the next call that a check has reason to make.
        connection.trialCall !== null
          ? ('checking' as const)
          : ('paused' as const),
      failureClass: quota ? ('quota' as const) : ('network' as const),
      sinceMs: availability.since,
      nextCheckAtMs,
      reason: quota
        ? ('allowance-reached' as const)
        : ('not-responding' as const),
    };
  }
  return row ?? null;
}
function storageStop({ id }: Connection, storageSince?: StorageSince) {
  const sinceMs = storageSince?.(id);
  return sinceMs === undefined
    ? null
    : {
        state: 'paused' as const,
        failureClass: 'storage' as const,
        sinceMs,
        nextCheckAtMs: null,
        reason: 'storage-unavailable' as const,
      };
}
const endpointReasons: Partial<Record<string, EndpointReason>> = {
  unauthorized: 'key-rejected',
  quota: 'allowance-reached',
  'rate-limited': 'rate-limited',
  'server-error': 'server-error',
  'provider-rejected': 'provider-rejected',
  storage: 'storage-unavailable',
};
type EndpointReason =
  | 'key-rejected'
  | 'allowance-reached'
  | 'rate-limited'
  | 'server-error'
  | 'provider-rejected'
  | 'storage-unavailable'
  | 'not-responding';

/**
 * The same, with what the last look at a provider's address and key found.
 * Readiness already reports that for each step, so `runtime` leaves it out.
 * A new key that the provider accepted is not a rejected one, although sends
 * stay held until its test passes.
 */
function connectionStop(
  db: AiReader,
  connection: Connection,
  storageSince?: StorageSince,
) {
  const health = connectionHealth(db, connection, storageSince);
  const retesting =
    health?.reason === 'key-rejected' &&
    (health.nextCheckAtMs !== null || health.state === 'checking');
  const found = retesting ? storageStop(connection, storageSince) : health;
  if (found && ownerActs.has(found.reason)) return found;
  const endpoint =
    connection.state === 'active' && connection.endpointId !== null
      ? db
          .select()
          .from(aiEndpoints)
          .where(eq(aiEndpoints.id, connection.endpointId))
          .get()
      : undefined;
  const reason =
    endpoint?.status === 'missing'
      ? ('key-missing' as const)
      : endpoint?.status !== 'invalid'
        ? undefined
        : endpoint.reason === 'unauthorized'
          ? ('key-rejected' as const)
          : ('connection-unchecked' as const);
  return reason
    ? { state: 'paused' as const, nextCheckAtMs: null, reason }
    : found;
}

export type Read =
  | {
      kind:
        | 'configuration'
        | 'connections'
        | 'credentials'
        | 'endpoints'
        | 'profiles'
        | 'readiness'
        | 'spaces';
    }
  | {
      kind: 'models';
      connection?: string;
      after?: string;
      limit?: number;
    }
  | {
      kind: 'history';
      id: string;
      beforeRevision?: number;
      limit?: number;
    };
export function readConfiguration(
  db: AiReader,
  read: Read,
  storageSince?: StorageSince,
  recovering?: (connectionId: string) => boolean,
): unknown {
  const health = (connection: Connection | undefined) => {
    const found = connection && connectionHealth(db, connection, storageSince);
    return found ? omit(found, 'reason') : null;
  };
  const recoveryNotice = (connection: Connection | undefined) =>
    connection && !health(connection) && recovering?.(connection.id)
      ? { catchingUp: true }
      : {};
  switch (read.kind) {
    case 'spaces':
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
    case 'configuration': {
      const { enabled, version, mainProfileId, dailyCheckLimit } =
        languageSettingsRow(db);
      return {
        version,
        enabled,
        mainProfileId,
        dailyCheckLimit,
        checks: recipes.map((recipe) => {
          const route = resolveCheck(db, recipe);
          const connection = route.selected?.connection;
          return {
            check: checkSteps[recipe].check,
            step: checkSteps[recipe].step,
            profileId: route.profileId,
            followsMain: route.followsMain,
            status: route.status,
            reason: route.reason,
            runtime: health(connection),
            ...recoveryNotice(connection),
            outputWarning: outputWarning(db, route),
          };
        }),
      };
    }
    case 'connections':
      return {
        items: connectionsInUse(db).map((row) =>
          safeConnection(db, row, storageSince),
        ),
      };
    case 'models':
      return readModels(db, read);
    case 'credentials':
      return {
        items: db
          .select()
          .from(aiCredentials)
          .orderBy(aiCredentials.id)
          .all()
          .map(safeCredential),
      };
    case 'endpoints':
      return {
        items: endpointsInUse(db).map((endpoint) => {
          const connection = connectionForEndpoint(db, endpoint.id);
          return {
            ...safeEndpoint(endpoint),
            runtime: health(connection),
            ...recoveryNotice(connection),
          };
        }),
      };
    case 'profiles':
      return { items: activeProfiles(db).map((row) => safeProfile(db, row)) };
    case 'readiness':
      return {
        items: [
          ...recipes.map((recipe) => {
            const { status, reason, selected } = resolveCheck(db, recipe);
            return {
              check: checkSteps[recipe].check,
              step: checkSteps[recipe].step,
              status,
              reason,
              runtime: health(selected?.connection),
            };
          }),
          {
            check: 'search',
            step: 'embedding',
            status: resolveSearch(db).status,
            reason: resolveSearch(db).reason,
            runtime: null,
          },
        ],
      };
    case 'history': {
      required(
        db.select().from(aiProfiles).where(eq(aiProfiles.id, read.id)).get(),
      );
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
/** The owner capped answers below what this step needs. */
function outputWarning(db: AiReader, { recipe, selected }: ResolvedCheck) {
  if (!selected) return null;
  const { revision, endpoint } = selected;
  const limit = languageSettings.parse(revision.settings).maxOutputTokens;
  const needed = checkSteps[recipe].output;
  if (limit === undefined || limit >= needed) return null;
  return {
    limit,
    needed,
    reasoningCounts: endpoint?.protocol === 'openai-compatible',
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
  };
}

export function planEdit(db: AiReader, raw: Edit, nonce: string, now: number) {
  const current = snapshot(db);
  let edit = raw;
  let credential: Credential | undefined;
  let endpoint: Endpoint | undefined;
  let revision: Revision | undefined;
  let choices: Parameters<typeof saveChoices>[1] | undefined;
  /** Providers whose model list this edit has to read. */
  const listed: Endpoint[] = [];
  /** The sign-in this edit has to look at. */
  let session: { kind: string; login: string } | undefined;
  switch (raw.kind) {
    case 'credential': {
      const previous =
        raw.expectedVersion === undefined
          ? undefined
          : required(find(current.credentials, raw.id));
      if (previous) agree(previous.version, raw.expectedVersion);
      if (!previous && !raw.stage) throw new ConfigError('invalid_config');
      credential = raw.stage
        ? withNewKey(raw.id, raw.name, previous)
        : {
            ...required(previous),
            name: raw.name,
            version: previous!.version + 1,
          };
      if (raw.stage)
        listed.push(
          ...current.endpoints.filter((e) => e.credentialId === raw.id),
        );
      break;
    }
    case 'api':
    case 'endpoint': {
      const previous =
        raw.kind === 'api' || raw.expectedVersion === undefined
          ? undefined
          : required(find(current.endpoints, raw.id));
      if (previous && raw.kind === 'endpoint')
        agree(previous.version, raw.expectedVersion);
      else if (current.connections.length >= connectionLimit)
        throw new ConfigError('invalid_config');
      if (raw.kind === 'api' && raw.stage)
        credential = withNewKey(raw.credentialId, raw.value.name);
      const input = endpointInput.parse({
        ...raw.value,
        ...(credential && { credentialId: credential.id }),
      });
      const destination = normalizeEndpoint(input);
      edit = { ...raw, value: { name: input.name, ...destination } };
      if (
        destination.credentialId !== null &&
        !credential &&
        !find(current.credentials, destination.credentialId)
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
      if (previous)
        for (const { target, settings } of current.revisions)
          if (
            'connectionId' in target &&
            target.connectionId === connectionForEndpoint(db, raw.id)?.id
          )
            validateSettings(endpoint, languageSettings.parse(settings));
      listed.push(endpoint);
      break;
    }
    case 'replace-key': {
      const connection = required(find(current.connections, raw.id));
      agree(connection.version, raw.expectedVersion);
      const provider = find(current.endpoints, connection.endpointId ?? '');
      if (!provider || provider.allowInsecureLoopback)
        throw new ConfigError('ai_action_unsupported');
      const shared = current.endpoints.some(
        ({ id, credentialId }) =>
          id !== provider.id && credentialId === provider.credentialId,
      );
      const previous = shared
        ? undefined
        : find(current.credentials, provider.credentialId ?? '');
      credential = withNewKey(
        previous?.id ?? raw.credentialId,
        previous?.name ?? connection.label,
        previous,
      );
      if (previous) listed.push(provider);
      else {
        endpoint = {
          ...provider,
          credentialId: credential.id,
          version: provider.version + 1,
          status: 'unchecked',
          reason: null,
          lastValidatedAtMs: null,
        };
        listed.push(endpoint);
      }
      break;
    }
    case 'test':
      listed.push(required(find(current.endpoints, raw.id)));
      break;
    case 'profile': {
      const value = profileInput.parse(raw.value);
      edit = { ...raw, value };
      const previous =
        raw.expectedRevisionId === undefined
          ? undefined
          : required(
              current.revisions.find(({ profileId }) => profileId === raw.id),
            );
      if (previous) agree(previous.id, raw.expectedRevisionId);
      const connection = find(current.connections, value.target.connectionId);
      if (!connection) throw new ConfigError('invalid_config');
      const provider = find(current.endpoints, connection.endpointId ?? '');
      validateSettings(provider ?? null, value.settings);
      revision = {
        id: nonce + ':0',
        profileId: raw.id,
        revisionNumber: (previous?.revisionNumber ?? 0) + 1,
        name: value.name,
        createdAtMs: now,
        model: value.model,
        settings: value.settings,
        target: value.target,
        endpointId: null,
      };
      if (
        provider &&
        (provider.status !== 'valid' ||
          connectionById(db, connection.id)?.catalogCheckedAtMs === null)
      )
        listed.push(provider);
      break;
    }
    case 'typed-models':
    case 'disconnect':
    case 'start-sign-in':
    case 'sign-in-again':
    case 'confirm-account':
    case 'cancel-sign-in':
    case 'review-hold':
      agree(
        required(find(current.connections, raw.id)).version,
        raw.expectedVersion,
      );
      break;
    case 'subscription':
      if (current.connections.length >= connectionLimit)
        throw new ConfigError('invalid_config');
      break;
    case 'recheck': {
      const connection = required(find(current.connections, raw.id));
      agree(connection.version, raw.expectedVersion);
      const { endpointId, kind, id } = connection;
      if (endpointId !== null)
        listed.push(required(find(current.endpoints, endpointId)));
      else {
        const login = loginOf(db, required(connectionById(db, id)));
        // Only signing in can add an account.
        if (!login) throw new ConfigError('ai_action_unsupported');
        session = { kind, login };
      }
      break;
    }
    case 'configuration':
      agree(current.settings.version, raw.expectedVersion);
      choices = planChoices(db, current, raw);
      break;
  }
  return {
    edit,
    stamp: JSON.stringify(current),
    credential,
    endpoint,
    revision,
    choices,
    ...(session && { session }),
    checks: listed.map((item): CheckRequest => {
      const key =
        item.credentialId === null
          ? undefined
          : item.credentialId === credential?.id
            ? credential
            : find(current.credentials, item.credentialId);
      return { endpoint: item, ...(key && { credential: key }) };
    }),
  };
}
function withNewKey(
  id: string,
  name: string,
  previous?: Credential,
): Credential {
  return {
    id,
    name,
    secretRef: previous?.secretRef ?? 'ai:' + id,
    version: (previous?.version ?? 0) + 1,
    keyVersion: (previous?.keyVersion ?? 0) + 1,
    keyPresent: true,
    status: 'unchecked',
    lastValidatedAtMs: null,
  };
}
export type EditPlan = ReturnType<typeof planEdit>;

const mostDailyChecks = 999_999_999;
function planChoices(
  db: AiReader,
  { settings, revisions }: ReturnType<typeof snapshot>,
  edit: Extract<Edit, { kind: 'configuration' }>,
) {
  const usable = (profileId: string) => {
    const revision = revisions.find((r) => r.profileId === profileId);
    if (!revision) throw new ConfigError('invalid_config');
    return revision;
  };
  const main = edit.main === undefined ? settings.mainProfileId : edit.main;
  // Without a main model there is nothing for a following check to use.
  if (main === null && edit.enabled) throw new ConfigError('invalid_config');
  const enabled = main !== null && (edit.enabled ?? settings.enabled);
  const { dailyCheckLimit = settings.dailyCheckLimit } = edit;
  if (
    !Number.isInteger(dailyCheckLimit) ||
    dailyCheckLimit < 1 ||
    dailyCheckLimit > mostDailyChecks
  )
    throw new ConfigError('invalid_config');
  if (main !== null && edit.main !== undefined) usable(main);
  if (enabled && !settings.enabled) {
    const selected = selectModel(db, usable(main));
    if (!selected || modelReadiness(db, selected).status !== 'ready')
      throw new ConfigError('invalid_config');
  }
  return {
    main,
    enabled,
    dailyCheckLimit,
    choices: Object.entries(edit.checks ?? {}).map(
      ([recipe, profileId]): Choice => {
        if (!Object.hasOwn(checkSteps, recipe))
          throw new ConfigError('invalid_config');
        if (profileId !== null) usable(profileId);
        const { check, step } = checkSteps[recipe as Recipe];
        return { check, step, profileId };
      },
    ),
  };
}

/** A step or Search, as named in readiness changes. */
export type ReadinessKey = Recipe | 'embedding';
type ReadinessState = Record<ReadinessKey, Readiness>;
type Unblock = (key: ReadinessKey) => void;
export function readinessState(db: AiReader): ReadinessState {
  return Object.fromEntries([
    ...recipes.map((recipe) => [recipe, resolveCheck(db, recipe)]),
    ['embedding', resolveSearch(db)],
  ]) as ReadinessState;
}
/** The change-log entry for a step or Search that started or stopped working. */
export const readinessChange = {
  check: ['embedding', ...recipes],
  status: readinessStatuses,
  reason: ['none', ...readinessReasons],
} as const;
/** Record what changed and wake work that can now run. */
export function notifyReadiness(
  tx: AiTransaction,
  before: ReadinessState,
  unblock: Unblock,
) {
  const after = readinessState(tx.db);
  for (const key of [...recipes, 'embedding'] as const) {
    const { status, reason } = after[key];
    if (before[key].status === status && before[key].reason === reason)
      continue;
    tx.recordChange({
      kind: 'ai.readiness.changed',
      subjectKind: 'ai-check',
      subjectId: key,
      data: { check: key, status, reason: reason ?? 'none' },
    });
    if (status === 'ready') unblock(key);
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
  const before = readinessState(tx.db);
  for (const revision of revisions) saveLocalCheck(tx.db, revision, now);
  notifyReadiness(tx, before, unblock);
}

export function recoverAi(tx: AiTransaction, now: number, unblock: Unblock) {
  const before = readinessState(tx.db);
  abandonSignIns(tx.db);
  for (const r of currentRevisions(tx.db, 'embedding'))
    saveLocalCheck(tx.db, r, now);
  tx.db
    .update(aiUsage)
    .set({
      outcome: 'indeterminate',
      costKind: 'unknown',
      amount: null,
      currency: null,
    })
    .where(eq(aiUsage.outcome, 'started'))
    .run();
  notifyReadiness(tx, before, unblock);
}

export function applyEdit(
  tx: AiTransaction,
  plan: EditPlan,
  results: CheckResult[],
  nonce: string,
  now: number,
  unblock: Unblock,
  observed?: SessionObservation,
) {
  const { db } = tx;
  const { edit, credential, endpoint, revision, choices } = plan;
  const before = readinessState(db);
  if (credential)
    db.insert(aiCredentials)
      .values(credential)
      .onConflictDoUpdate({ target: aiCredentials.id, set: credential })
      .run();
  if (endpoint) {
    db.insert(aiEndpoints)
      .values(endpoint)
      .onConflictDoUpdate({ target: aiEndpoints.id, set: endpoint })
      .run();
    const connection = connectionForEndpoint(db, endpoint.id);
    if (!connection)
      createConnection(db, {
        id: nonce + ':connection',
        kind: 'api',
        label: endpoint.name,
        endpointId: endpoint.id,
        billing: 'pay-as-you-go',
      });
    else if (connection.label !== endpoint.name)
      db.update(aiConnections)
        .set({ label: endpoint.name, version: connection.version + 1 })
        .where(eq(aiConnections.id, connection.id))
        .run();
  }
  if (revision) {
    db.run(sql`PRAGMA defer_foreign_keys = ON`);
    db.insert(aiProfiles)
      .values({
        id: revision.profileId,
        kind: 'language',
        currentRevisionId: revision.id,
      })
      .onConflictDoUpdate({
        target: aiProfiles.id,
        set: { currentRevisionId: revision.id },
      })
      .run();
    db.insert(aiProfileRevisions).values(revision).run();
  }
  if (choices) saveChoices(db, choices);
  if (edit.kind === 'typed-models')
    saveTypedModels(db, edit.id, edit.models, now);
  if (edit.kind === 'disconnect') disconnect(db, edit.id);
  if (edit.kind === 'subscription')
    createConnection(db, {
      id: edit.id,
      kind: edit.provider,
      label: edit.label,
      endpointId: null,
      billing: 'subscription',
    });
  if (edit.kind === 'start-sign-in')
    startSignIn(db, edit.id, edit.attempt, 'setup', now);
  if (edit.kind === 'sign-in-again')
    startSignIn(db, edit.id, edit.attempt, 'active', now);
  if (edit.kind === 'confirm-account')
    confirmSignIn(db, edit.id, edit.attempt, now);
  if (edit.kind === 'cancel-sign-in') cancelSignIn(db, edit.id, edit.attempt);
  if (edit.kind === 'recheck' && plan.session) {
    observeSession(db, edit.id, required(observed), now);
    // How the last sign-in ended no longer matters once the account works.
    if (observed?.kind === 'matching') clearEndedSignIn(db, edit.id);
  }
  if (edit.kind === 'review-hold') endReview(db, edit.id, edit.call);
  for (const request of plan.checks) saveCheck(db, request, results, now, edit);
  if (edit.kind === 'profile')
    checkModels(db, edit.value.target.connectionId, now);
  saveKeyStatus(db, plan.checks, results, now);
  notifyReadiness(tx, before, unblock);
  switch (edit.kind) {
    case 'credential':
      return safeCredential(required(credentialById(db, edit.id)));
    case 'endpoint':
      return safeEndpoint(required(find(endpointsInUse(db), edit.id)));
    case 'profile':
      return safeProfile(db, required(revision));
    case 'typed-models':
    case 'disconnect':
    case 'subscription':
    case 'start-sign-in':
    case 'sign-in-again':
    case 'confirm-account':
    case 'cancel-sign-in':
    case 'recheck':
    case 'review-hold':
    case 'replace-key':
      return safeConnection(db, required(connectionById(db, edit.id)));
    case 'api':
      return safeConnection(db, required(connectionForEndpoint(db, edit.id)));
    case 'configuration':
      return readConfiguration(db, { kind: 'configuration' });
    case 'test': {
      const { endpointId, checkedAt, connection } = required(results[0]);
      const id = connectionForEndpoint(db, endpointId)?.id;
      return {
        endpointId,
        checkedAt,
        connection,
        profiles: activeProfiles(db)
          .filter(
            ({ target }) =>
              'connectionId' in target && target.connectionId === id,
          )
          .map((row) => ({
            revisionId: row.id,
            ...safeProfile(db, row).check,
          })),
      };
    }
  }
}
const credentialById = (db: AiReader, id: string) =>
  db.select().from(aiCredentials).where(eq(aiCredentials.id, id)).get();

/** Save what a provider said about its address, key and models. */
function saveCheck(
  db: AiWriter,
  { endpoint, credential }: CheckRequest,
  results: CheckResult[],
  now: number,
  edit: Edit,
) {
  const { connection, models, checkedAt } = required(
    results.find((result) => result.endpointId === endpoint.id),
  );
  // Looking again during an outage must not undo what was verified before.
  if (
    edit.kind === 'recheck' &&
    endpoint.status === 'valid' &&
    connection.reason === 'unreachable'
  )
    return;
  db.update(aiEndpoints)
    .set({
      status: connection.status,
      reason: connection.reason,
      lastValidatedAtMs: checkedAt,
    })
    .where(eq(aiEndpoints.id, endpoint.id))
    .run();
  if (connection.status !== 'missing')
    bindEndpoint(
      db,
      endpoint,
      credential,
      'keyEnding' in edit ? edit.keyEnding : undefined,
    );
  const row = required(connectionForEndpoint(db, endpoint.id));
  if (row.activeBinding === null || models === null) return;
  if (models === 'unlisted') saveUnlisted(db, row, now);
  else saveCatalog(db, row.id, row.activeBinding, models, now);
}
/** Replace a model list that was read without an edit. A late one is dropped. */
export function saveModelList(
  tx: AiTransaction,
  { id, binding, models }: ModelList,
  now: number,
  unblock: Unblock,
) {
  const connection = connectionById(tx.db, id);
  if (connection?.activeBinding !== binding) return;
  const before = readinessState(tx.db);
  if (models === 'unlisted') saveUnlisted(tx.db, connection, now);
  else saveCatalog(tx.db, id, binding, models, now);
  notifyReadiness(tx, before, unblock);
}
export type ModelList = {
  id: string;
  binding: number;
  models: ListedModel[] | 'unlisted';
};
/** One key can serve several providers, so it is judged on all of them. */
function saveKeyStatus(
  db: AiWriter,
  checks: readonly CheckRequest[],
  results: CheckResult[],
  now: number,
) {
  for (const id of new Set(checks.flatMap((r) => r.credential?.id ?? []))) {
    const connections = checks
      .filter((r) => r.credential?.id === id)
      .map(
        ({ endpoint }) =>
          required(results.find((r) => r.endpointId === endpoint.id))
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
  const before = readinessState(tx.db);
  const credential = credentialById(tx.db, id);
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
  notifyReadiness(tx, before, unblock);
}

export function reconcileMissing(
  tx: AiTransaction,
  id: string,
  version: number,
  now: number,
  unblock: Unblock,
) {
  const before = readinessState(tx.db);
  const credential = credentialById(tx.db, id);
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
  tx.db
    .update(aiEndpoints)
    .set({
      status: 'missing',
      reason: 'missing-credential',
      lastValidatedAtMs: now,
    })
    .where(eq(aiEndpoints.credentialId, id))
    .run();
  notifyReadiness(tx, before, unblock);
}
/** The provider refused this model or its settings on a real call. */
export function rejectModel(
  tx: AiTransaction,
  revisionId: string,
  binding: number,
  check: Check,
  unblock: Unblock,
) {
  const before = readinessState(tx.db);
  tx.db
    .update(aiTargetChecks)
    .set({
      status: check.status,
      reason: check.reason,
      checkedAt: check.checkedAt,
      modelVerified: false,
    })
    .where(
      and(
        eq(aiTargetChecks.revisionId, revisionId),
        eq(aiTargetChecks.binding, binding),
      ),
    )
    .run();
  notifyReadiness(tx, before, unblock);
}
export { unchecked };
