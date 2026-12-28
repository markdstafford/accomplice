import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  onConnection,
  normalizeEndpoint,
  type Destination,
  type Reason,
} from './config.js';
import {
  parseRevision,
  revisionById,
  type AiReader,
  type Credential,
  type Endpoint,
  type Revision,
} from './configuration.js';
import {
  connectionById,
  credentialOf,
  languageSettingsRow,
  type Connection,
} from './connections.js';
import type { Readiness } from './readiness.js';
import {
  aiEndpoints,
  aiProfileRevisions,
  aiProfiles,
  aiTargetChecks,
} from './schema.js';
import { aiCheckRoutes } from './schema/connections.js';
import { checkSteps, recipes, type Recipe } from './tasks.js';

/** The wait key for work a step cannot start yet. */
export const blockedCheck = (recipe: Recipe) => 'needs-setup:check:' + recipe;

/** A chosen model with everything needed to reach it. */
export type SelectedModel = {
  revision: Revision;
  connection: Connection;
  endpoint: Endpoint | undefined;
  credential: Credential | undefined;
  nativeSchema: boolean | null;
  /** Same provider and model, same identity. Never authorizes sending. */
  identity: string;
};
export type ResolvedCheck = {
  recipe: Recipe;
  profileId: string | null;
  followsMain: boolean;
  version: number;
  blocked: string;
  /** Present whenever a model is chosen, including while AI is off. */
  selected: SelectedModel | undefined;
} & Readiness;

/**
 * Which model runs this step, and may it run now? Everything that needs either
 * answer asks here. A step without a usable choice waits; it never borrows
 * another step's model.
 */
export function resolveCheck(db: AiReader, recipe: Recipe): ResolvedCheck {
  const { check, step } = checkSteps[recipe];
  const route = db
    .select()
    .from(aiCheckRoutes)
    .where(and(eq(aiCheckRoutes.check, check), eq(aiCheckRoutes.step, step)))
    .get();
  if (!route) throw new Error('Missing check route');
  const profile =
    route.profileId === null ? undefined : currentRevision(db, route.profileId);
  const selected = profile && selectModel(db, profile);
  return {
    recipe,
    profileId: route.profileId,
    followsMain: route.followsMain,
    version: route.version,
    blocked: blockedCheck(recipe),
    selected,
    ...(selected
      ? stepReadiness(db, selected)
      : { status: 'needs-setup' as const, reason: 'choose-model' as const }),
  };
}
/** One scheduling/read snapshot may need all routes. Resolve shared profiles once. */
export function resolveChecks(
  db: AiReader,
): ReadonlyMap<Recipe, ResolvedCheck> {
  const rows = new Map(
    db
      .select()
      .from(aiCheckRoutes)
      .all()
      .map((row) => [row.check + ':' + row.step, row]),
  );
  const enabled = languageSettingsRow(db).enabled;
  const profiles = new Map<
    string,
    { selected: SelectedModel | undefined; readiness: Readiness }
  >();
  const needs: Readiness = { status: 'needs-setup', reason: 'choose-model' };
  return new Map(
    recipes.map((recipe) => {
      const { check, step } = checkSteps[recipe];
      const route = rows.get(check + ':' + step);
      if (!route) throw new Error('Missing check route');
      const { profileId, followsMain, version } = route;
      let profile = profileId === null ? undefined : profiles.get(profileId);
      if (!profile && profileId !== null) {
        const revision = currentRevision(db, profileId);
        const selected = revision && selectModel(db, revision);
        const model = selected ? modelReadiness(db, selected) : needs;
        const readiness: Readiness =
          enabled || model.status === 'needs-setup'
            ? model
            : { status: 'off', reason: null };
        profile = { selected, readiness };
        profiles.set(profileId, profile);
      }
      return [
        recipe,
        {
          recipe,
          profileId,
          followsMain,
          version,
          blocked: blockedCheck(recipe),
          selected: profile?.selected,
          ...(profile?.readiness ?? needs),
        },
      ];
    }),
  );
}

/** What a recipe needs to know about its model to decide on reusing results. */
export function recipeRoute(db: AiReader, recipe: Recipe) {
  const { selected } = resolveCheck(db, recipe);
  if (!selected) return;
  const { identity, revision } = selected;
  return {
    profileId: revision.profileId,
    profileRevision: revision.revisionNumber,
    identity,
    made: (saved: {
      profileId: string;
      profileRevision: number;
      identity?: string | undefined;
    }) =>
      identity ===
      (saved.identity ??
        historicalIdentity(db, saved.profileId, saved.profileRevision)),
  };
}
/** Setup is complete enough to schedule work, whether or not AI is on. */
export const checkConfigured = (db: AiReader, recipe: Recipe) => {
  const { selected, status, reason } = resolveCheck(db, recipe);
  return !!selected && (status !== 'needs-setup' || reason === 'unchecked');
};

function currentRevision(db: AiReader, profileId: string) {
  const row = db
    .select({ revision: aiProfileRevisions })
    .from(aiProfiles)
    .innerJoin(
      aiProfileRevisions,
      eq(aiProfileRevisions.id, aiProfiles.currentRevisionId),
    )
    .where(eq(aiProfiles.id, profileId))
    .get();
  return row && parseRevision(row.revision);
}

/** Follow a saved model to its connection. Undefined once disconnected. */
export function selectModel(
  db: AiReader,
  revision: Revision,
): SelectedModel | undefined {
  if (!onConnection(revision.target)) return;
  const connection = connectionById(db, revision.target.connectionId);
  if (!connection || connection.state === 'disconnected') return;
  const endpoint =
    connection.endpointId === null
      ? undefined
      : db
          .select()
          .from(aiEndpoints)
          .where(eq(aiEndpoints.id, connection.endpointId))
          .get();
  const check = modelCheck(db, revision.id);
  return {
    revision,
    connection,
    endpoint,
    credential: endpoint && credentialOf(db, endpoint),
    nativeSchema:
      check?.binding === connection.activeBinding ? check.nativeSchema : null,
    identity: resultIdentity(endpoint ?? connection.kind, revision.model),
  };
}
export const modelCheck = (db: AiReader, revisionId: string) =>
  db
    .select()
    .from(aiTargetChecks)
    .where(eq(aiTargetChecks.revisionId, revisionId))
    .get();

function stepReadiness(db: AiReader, selected: SelectedModel): Readiness {
  const model = modelReadiness(db, selected);
  // Missing setup explains more than the switch does, so it is reported first.
  if (model.status === 'needs-setup') return model;
  return languageSettingsRow(db).enabled
    ? model
    : { status: 'off', reason: null };
}
/** Can this model be used, leaving the switch aside? */
export function modelReadiness(
  db: AiReader,
  { revision, connection, endpoint, credential }: SelectedModel,
): Readiness {
  const needs = (reason: Reason): Readiness => ({
    status: 'needs-setup',
    reason,
  });
  if (endpoint && !endpoint.allowInsecureLoopback && !credential?.keyPresent)
    return credential?.status === 'invalid'
      ? { status: 'invalid', reason: 'credential-unavailable' }
      : needs('missing-credential');
  if (connection.state !== 'active') return needs('unchecked');
  if (endpoint?.status === 'invalid')
    return { status: 'invalid', reason: endpoint.reason ?? 'unreachable' };
  const check = modelCheck(db, revision.id);
  if (!check || check.binding !== connection.activeBinding)
    return needs('unchecked');
  return check.status === 'valid'
    ? { status: 'ready', reason: null }
    : { status: 'invalid', reason: check.reason ?? 'invalid-settings' };
}

/**
 * Names the provider and model that produced a result. Two accounts of one
 * subscription, or two keys at one address, count as the same producer.
 */
export function resultIdentity(
  provider: string | Pick<Destination, 'protocol' | 'baseAddress'>,
  model: string,
) {
  const key =
    typeof provider === 'string'
      ? provider
      : `api:${provider.protocol}:${provider.baseAddress}`;
  return createHash('sha256')
    .update(JSON.stringify(['route-model-v1', key, 'language', model]))
    .digest('hex');
}
/**
 * The producer of a result saved before connections existed, proved only by
 * its own immutable revision. Undefined when that revision proves nothing.
 */
export function historicalIdentity(
  db: AiReader,
  profileId: string,
  revisionNumber: number,
): string | undefined {
  const row = db
    .select({ id: aiProfileRevisions.id })
    .from(aiProfileRevisions)
    .where(
      and(
        eq(aiProfileRevisions.profileId, profileId),
        eq(aiProfileRevisions.revisionNumber, revisionNumber),
      ),
    )
    .get();
  const revision = row && revisionById(db, row.id);
  if (!revision || 'dimension' in revision.settings) return;
  const { target, model } = revision;
  if (target.kind === 'subscription')
    return resultIdentity('claude-subscription', model);
  if (target.kind !== 'remote' || 'connectionId' in target) return;
  return resultIdentity(normalizeEndpoint({ name: 'saved', ...target }), model);
}
