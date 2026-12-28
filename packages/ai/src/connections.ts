import { and, eq, inArray, max, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type {
  AiReader,
  AiWriter,
  Credential,
  Endpoint,
  Revision,
} from './configuration.js';
import {
  ConfigError,
  onConnection,
  sameDestination,
  type Destination,
  type LanguageSettings,
} from './config.js';
import {
  supportsNativeSchema,
  unsupportedLanguageSettings,
  type LanguageCapabilities,
} from './models.js';
import {
  aiCredentials,
  aiEndpoints,
  aiProfileRevisions,
  aiProfiles,
  aiTargetChecks,
} from './schema.js';
import {
  aiCheckRoutes,
  aiConnectionModels,
  aiConnections,
  aiLanguageSettings,
  aiSubscriptionBindings,
  aiSubscriptionCalls,
  type billingModes,
  type ModelCapabilities,
} from './schema/connections.js';

type ApiEvidence = Destination & {
  kind: 'api';
  keyVersion: number;
  /** The last characters of the key, so the owner can tell two apart. */
  keyEnding?: string;
};
export type AccountEvidence = {
  kind: 'account';
  /** Compared privately. Never shown. */
  identity: string;
  label: string;
  /** Names the private sign-in this binding uses. */
  login: string;
};
/** Bindings saved before connections existed. History only. */
type HistoricalEvidence = {
  plan: 'team';
  identity: string;
  label: string;
  model: string;
  code: string;
  sdk: string;
};
export type BindingEvidence =
  ApiEvidence | AccountEvidence | HistoricalEvidence;
export type Connection = typeof aiConnections.$inferSelect;
export type Binding = typeof aiSubscriptionBindings.$inferSelect;

/** Entries a provider reported, or names the owner typed. */
export type ListedModel = {
  id: string;
  type: 'language' | 'embedding';
  capabilities: ModelCapabilities;
};
export const connectionLimit = 32;
const typedModelLimit = 100;
const typedModelBytes = 256;

export const connectionById = (db: AiReader, id: string) =>
  db.select().from(aiConnections).where(eq(aiConnections.id, id)).get();
export const connectionsInUse = (db: AiReader) =>
  db
    .select()
    .from(aiConnections)
    .where(ne(aiConnections.state, 'disconnected'))
    .orderBy(aiConnections.id)
    .all();
const bindingById = (db: AiReader, id: number) =>
  db
    .select()
    .from(aiSubscriptionBindings)
    .where(eq(aiSubscriptionBindings.id, id))
    .get();
export const activeBinding = (
  db: AiReader,
  { activeBinding: id }: Connection,
) => (id === null ? undefined : bindingById(db, id));
/** Still the account this binding was for, however often it signed in since. */
export function onSameAccount(
  db: AiReader,
  connection: Connection,
  binding: number,
) {
  const [now, then] = [activeBinding(db, connection), bindingById(db, binding)];
  return !!now && !!then && sameAccount(now.evidence, then.evidence);
}
/** The private sign-in a connection uses. One in setup has none. */
export function loginOf(db: AiReader, connection: Connection) {
  const evidence = activeBinding(db, connection)?.evidence;
  return evidence && 'login' in evidence ? evidence.login : undefined;
}
export const connectionModels = (db: AiReader, connectionId: string) =>
  db
    .select()
    .from(aiConnectionModels)
    .where(eq(aiConnectionModels.connectionId, connectionId))
    .orderBy(aiConnectionModels.type, aiConnectionModels.modelId)
    .all();

/** A page of saved models, and when each connection's list was read. */
export function readModels(
  db: AiReader,
  {
    connection,
    after,
    limit = 100,
  }: {
    connection?: string | undefined;
    after?: string | undefined;
    limit?: number | undefined;
  },
) {
  const connections = connectionsInUse(db).filter(
    ({ id, state }) =>
      state === 'active' && (connection === undefined || id === connection),
  );
  const key = [
    aiConnectionModels.connectionId,
    aiConnectionModels.type,
    aiConnectionModels.modelId,
  ] as const;
  const [c, t, m] = key;
  const place = after === undefined ? undefined : modelPlace(after);
  const rows = db
    .select()
    .from(aiConnectionModels)
    .where(
      and(
        inArray(
          c,
          connections.map(({ id }) => id),
        ),
        place &&
          sql`(${c}, ${t}, ${m}) > (${place[0]}, ${place[1]}, ${place[2]})`,
      ),
    )
    .orderBy(...key)
    .limit(limit + 1)
    .all();
  const items = rows.slice(0, limit);
  const last = rows.length > limit ? items.at(-1) : undefined;
  return {
    items: items.map(({ connectionId, modelId, type, source }) => ({
      connectionId,
      id: modelId,
      type,
      source,
    })),
    next:
      last === undefined
        ? null
        : Buffer.from(
            JSON.stringify([last.connectionId, last.type, last.modelId]),
          ).toString('base64url'),
    lists: connections.map(({ id, catalogCheckedAtMs }) => ({
      connectionId: id,
      checkedAtMs: catalogCheckedAtMs,
    })),
  };
}
const placeInModels = z.tuple([z.string(), z.string(), z.string()]);
function modelPlace(cursor: string) {
  try {
    return placeInModels.parse(
      JSON.parse(Buffer.from(cursor, 'base64url').toString()),
    );
  } catch {
    throw new ConfigError('invalid_config');
  }
}

export function createConnection(
  db: AiWriter,
  value: {
    id: string;
    kind: string;
    label: string;
    endpointId: string | null;
    billing: (typeof billingModes)[number];
  },
) {
  if (connectionsInUse(db).length >= connectionLimit)
    throw new ConfigError('invalid_config');
  db.insert(aiConnections)
    .values({ ...value, state: 'setup' })
    .run();
}

function sameEvidence(a: BindingEvidence, b: BindingEvidence) {
  if (!('kind' in a) || !('kind' in b)) return false;
  return a.kind === 'api'
    ? b.kind === 'api' && a.keyVersion === b.keyVersion && sameDestination(a, b)
    : b.kind === 'account' && a.identity === b.identity && a.login === b.login;
}
const sameAccount = (a: BindingEvidence, b: BindingEvidence) =>
  'kind' in a &&
  'kind' in b &&
  a.kind === 'account' &&
  b.kind === 'account' &&
  a.identity === b.identity;

/**
 * Record what the owner just approved for a connection. Choices name the
 * connection, so a new binding changes no choice. A repeated sign-in to the
 * same account also keeps the saved models and their checks.
 */
export function activateBinding(
  db: AiWriter,
  connectionId: string,
  evidence: ApiEvidence | AccountEvidence,
): Binding {
  const connection = connectionById(db, connectionId);
  if (!connection || connection.state === 'disconnected')
    throw new ConfigError('not_found');
  const previous = activeBinding(db, connection);
  if (previous && sameEvidence(previous.evidence, evidence)) return previous;
  const used = db
    .select({ id: max(aiSubscriptionBindings.id) })
    .from(aiSubscriptionBindings)
    .get()?.id;
  const ordinal = db
    .select({ ordinal: max(aiSubscriptionBindings.ordinal) })
    .from(aiSubscriptionBindings)
    .where(eq(aiSubscriptionBindings.connectionId, connectionId))
    .get()?.ordinal;
  const binding: Binding = {
    id: (used ?? 0) + 1,
    connectionId,
    ordinal: (ordinal ?? 0) + 1,
    evidence,
  };
  db.insert(aiSubscriptionBindings).values(binding).run();
  const keepsModels = !!previous && sameAccount(previous.evidence, evidence);
  db.update(aiConnections)
    .set({
      state: 'active',
      activeBinding: binding.id,
      ...(!keepsModels && { catalogCheckedAtMs: null }),
      version: connection.version + 1,
      generation: connection.generation + 1,
      pause: null,
      availability: null,
      nextCheckAtMs: null,
      trialCall: null,
      signIn: null,
    })
    .where(eq(aiConnections.id, connectionId))
    .run();
  if (keepsModels) {
    db.update(aiConnectionModels)
      .set({ binding: binding.id })
      .where(
        and(
          eq(aiConnectionModels.connectionId, connectionId),
          eq(aiConnectionModels.binding, previous.id),
        ),
      )
      .run();
    db.update(aiTargetChecks)
      .set({ binding: binding.id })
      .where(eq(aiTargetChecks.binding, previous.id))
      .run();
  }
  return binding;
}

/** Bring an API connection in line with its saved address and key. */
export function bindEndpoint(
  db: AiWriter,
  endpoint: Endpoint,
  credential: Credential | undefined,
  keyEnding?: string,
) {
  const connection = connectionForEndpoint(db, endpoint.id);
  if (!connection || (!credential && !endpoint.allowInsecureLoopback)) return;
  const { protocol, baseAddress, credentialId, allowInsecureLoopback } =
    endpoint;
  activateBinding(db, connection.id, {
    kind: 'api',
    protocol,
    baseAddress,
    credentialId,
    allowInsecureLoopback,
    keyVersion: credential?.keyVersion ?? 0,
    ...(keyEnding && { keyEnding }),
  });
}
export const connectionForEndpoint = (db: AiReader, endpointId: string) =>
  db
    .select()
    .from(aiConnections)
    .where(
      and(
        eq(aiConnections.endpointId, endpointId),
        ne(aiConnections.state, 'disconnected'),
      ),
    )
    .get();

/** Current language profiles on a connection. */
function profilesOn(db: AiReader, connectionId: string): Revision[] {
  return db
    .select({ revision: aiProfileRevisions })
    .from(aiProfiles)
    .innerJoin(
      aiProfileRevisions,
      eq(aiProfileRevisions.id, aiProfiles.currentRevisionId),
    )
    .where(eq(aiProfiles.kind, 'language'))
    .orderBy(aiProfiles.id)
    .all()
    .map(({ revision }) => revision)
    .filter(
      ({ target }) =>
        onConnection(target) && target.connectionId === connectionId,
    );
}

/**
 * Replace the saved model list. Only a complete list read under the current
 * binding may do this, so a failed or late refresh keeps the earlier list.
 */
export function saveCatalog(
  db: AiWriter,
  connectionId: string,
  binding: number,
  models: readonly ListedModel[],
  now: number,
): boolean {
  return replaceModels(db, connectionId, binding, models, 'listed', now);
}
/** Names for a provider that cannot list its models. */
export function saveTypedModels(
  db: AiWriter,
  connectionId: string,
  names: readonly string[],
  now: number,
) {
  const connection = connectionById(db, connectionId);
  const ids = names.map((name) => name.trim());
  if (
    !connection ||
    connection.activeBinding === null ||
    connection.listsModels
  )
    throw new ConfigError('ai_action_unsupported');
  if (
    ids.length > typedModelLimit ||
    ids.some((id) => !id || Buffer.byteLength(id) > typedModelBytes)
  )
    throw new ConfigError('invalid_config');
  replaceModels(
    db,
    connectionId,
    connection.activeBinding,
    ids.map((id) => ({ id, type: 'language', capabilities: {} })),
    'typed',
    now,
  );
  // An edit made from the earlier names must not replace these. A background
  // refresh is not an edit, so it leaves the version alone.
  db.update(aiConnections)
    .set({ version: connection.version + 1 })
    .where(eq(aiConnections.id, connectionId))
    .run();
}
/** The provider has no model list. Keep the names the owner typed. */
export function saveUnlisted(
  db: AiWriter,
  connection: Connection,
  now: number,
) {
  if (connection.activeBinding === null) return;
  replaceModels(
    db,
    connection.id,
    connection.activeBinding,
    connectionModels(db, connection.id)
      .filter(({ source }) => source === 'typed')
      .map(({ modelId, type, capabilities }) => ({
        id: modelId,
        type,
        capabilities,
      })),
    'typed',
    now,
  );
}
function replaceModels(
  db: AiWriter,
  connectionId: string,
  binding: number,
  models: readonly ListedModel[],
  source: 'listed' | 'typed',
  now: number,
) {
  const connection = connectionById(db, connectionId);
  if (connection?.state !== 'active' || connection.activeBinding !== binding)
    return false;
  const catalogVersion = connection.catalogVersion + 1;
  db.delete(aiConnectionModels)
    .where(eq(aiConnectionModels.connectionId, connectionId))
    .run();
  const rows = new Map(
    models.map(({ id, type, capabilities }) => [
      type + ':' + id,
      {
        connectionId,
        type,
        modelId: id,
        source,
        capabilities,
        binding,
        catalogVersion,
      },
    ]),
  );
  for (const row of rows.values())
    db.insert(aiConnectionModels).values(row).run();
  db.update(aiConnections)
    .set({
      catalogVersion,
      catalogCheckedAtMs: now,
      listsModels: source === 'listed',
    })
    .where(eq(aiConnections.id, connectionId))
    .run();
  checkModels(db, connectionId, now);
  return true;
}

/** Check the chosen models against the saved list. Sends nothing. */
export function checkModels(db: AiWriter, connectionId: string, now: number) {
  const connection = connectionById(db, connectionId);
  // A list read under an earlier account or key proves nothing about this one.
  if (!connection || connection.catalogCheckedAtMs === null) return;
  const endpoint =
    connection.endpointId === null
      ? undefined
      : db
          .select()
          .from(aiEndpoints)
          .where(eq(aiEndpoints.id, connection.endpointId))
          .get();
  for (const revision of profilesOn(db, connectionId)) {
    const model = db
      .select()
      .from(aiConnectionModels)
      .where(
        and(
          eq(aiConnectionModels.connectionId, connectionId),
          eq(aiConnectionModels.type, 'language'),
          eq(aiConnectionModels.modelId, revision.model),
        ),
      )
      .get();
    const reason = !model
      ? ('model-unavailable' as const)
      : endpoint &&
          unsupportedLanguageSettings(
            endpoint,
            revision.model,
            revision.settings as LanguageSettings,
            model.capabilities,
          )
        ? ('invalid-settings' as const)
        : null;
    const row = {
      revisionId: revision.id,
      binding: connection.activeBinding,
      checkedAt: now,
      status: reason ? ('invalid' as const) : ('valid' as const),
      reason,
      modelVerified: model?.source === 'listed',
      nativeSchema:
        model?.capabilities.nativeSchema ??
        (endpoint ? supportsNativeSchema(endpoint, revision.model) : null),
    };
    db.insert(aiTargetChecks)
      .values(row)
      .onConflictDoUpdate({ target: aiTargetChecks.revisionId, set: row })
      .run();
  }
}
/**
 * Stop using a connection. Choices that named it go back to following the main
 * model. If it supplied the main model, that is cleared and AI turns off.
 */
export function disconnect(db: AiWriter, connectionId: string) {
  const connection = connectionById(db, connectionId);
  if (!connection || connection.state === 'disconnected')
    throw new ConfigError('not_found');
  const profiles = new Set(
    profilesOn(db, connectionId).map(({ profileId }) => profileId),
  );
  const settings = languageSettingsRow(db);
  const lostMain =
    settings.mainProfileId !== null && profiles.has(settings.mainProfileId);
  const main = lostMain ? null : settings.mainProfileId;
  const overrides = checkRoutes(db).filter(
    ({ followsMain, profileId }) =>
      !followsMain && profileId !== null && profiles.has(profileId),
  );
  db.update(aiConnections)
    .set({
      state: 'disconnected',
      version: connection.version + 1,
      generation: connection.generation + 1,
      pause: null,
      availability: null,
      nextCheckAtMs: null,
      trialCall: null,
      signIn: null,
    })
    .where(eq(aiConnections.id, connectionId))
    .run();
  db.delete(aiConnectionModels)
    .where(eq(aiConnectionModels.connectionId, connectionId))
    .run();
  settleOpenCalls(db, connectionId);
  if (lostMain || overrides.length)
    saveChoices(db, {
      main,
      enabled: settings.enabled && !lostMain,
      choices: overrides.map(({ check, step }) => ({
        check,
        step,
        profileId: null,
      })),
    });
}

/** Sends no one can finish any more. The saved answer to each is unknown. */
function settleOpenCalls(db: AiWriter, connectionId: string) {
  return db
    .update(aiSubscriptionCalls)
    .set({ status: 'settled', handoff: 'indeterminate' })
    .where(
      and(
        eq(aiSubscriptionCalls.connectionId, connectionId),
        ne(aiSubscriptionCalls.status, 'settled'),
      ),
    )
    .returning({ id: aiSubscriptionCalls.id })
    .all();
}

export function languageSettingsRow(db: AiReader) {
  const row = db.select().from(aiLanguageSettings).get();
  if (!row) throw new Error('Missing language settings');
  return row;
}
export const checkRoutes = (db: AiReader) =>
  db
    .select()
    .from(aiCheckRoutes)
    .orderBy(aiCheckRoutes.check, aiCheckRoutes.step)
    .all();
/** `profileId: null` makes a step follow the main model. */
export type Choice = { check: string; step: string; profileId: string | null };
export function saveChoices(
  db: AiWriter,
  value: {
    main: string | null;
    enabled: boolean;
    dailyCheckLimit?: number;
    choices: readonly Choice[];
  },
) {
  const settings = languageSettingsRow(db);
  db.update(aiLanguageSettings)
    .set({
      mainProfileId: value.main,
      enabled: value.enabled,
      ...(value.dailyCheckLimit && {
        dailyCheckLimit: value.dailyCheckLimit,
      }),
      version: settings.version + 1,
    })
    .run();
  for (const route of checkRoutes(db)) {
    const choice = value.choices.find(
      ({ check, step }) => check === route.check && step === route.step,
    );
    const followsMain = choice ? choice.profileId === null : route.followsMain;
    const profileId = followsMain
      ? value.main
      : (choice?.profileId ?? route.profileId);
    if (followsMain === route.followsMain && profileId === route.profileId)
      continue;
    db.update(aiCheckRoutes)
      .set({ followsMain, profileId, version: route.version + 1 })
      .where(
        and(
          eq(aiCheckRoutes.check, route.check),
          eq(aiCheckRoutes.step, route.step),
        ),
      )
      .run();
  }
}
export function credentialOf(db: AiReader, endpoint: Endpoint) {
  return endpoint.credentialId === null
    ? undefined
    : db
        .select()
        .from(aiCredentials)
        .where(eq(aiCredentials.id, endpoint.credentialId))
        .get();
}
export type { LanguageCapabilities };
