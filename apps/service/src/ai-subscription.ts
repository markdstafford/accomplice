import { eq, and, inArray, isNotNull, like, sql } from 'drizzle-orm';
import {
  aiInputBudgets,
  aiSubscriptionBindings,
  aiSubscriptionCalls,
  allowedBilling,
  billing,
  blockedRoute,
  compatible,
  ConfigError,
  enabled,
  hasSelection,
  matchesBinding,
  policyStatus,
  policyValidityMs,
  sameRuntime,
  saveSubscription,
  snapshot,
  subscription,
  subscriptionRecipes,
  type Recipe,
  type Revision,
  type RuntimeCheck,
  type Selection,
  type SubscriptionState,
} from '@accomplice/ai';
import {
  routes,
  validateReply,
  type AiSubscriptionAction,
  type AiSubscriptionState,
  type ContractReply,
} from '@accomplice/contract';
import { modelInputKey, modelInputWait, type Jobs } from '@accomplice/jobs';
import {
  executeAction,
  lookupAction,
  type ActionIdentity,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
  type SecretMetadata,
} from '@accomplice/store';
import { errorReply } from './actions.js';

export type SubscriptionMutation = {
  identity: ActionIdentity;
  action: AiSubscriptionAction;
  checked?: RuntimeCheck | null;
  incompatible?: true;
};

function selected(db: ReadDatabase) {
  const catalog = snapshot(db);
  return catalog.routes.flatMap((r) => {
    if (r.task === 'embedding') return [];
    const revision = catalog.revisions.find(
      (item) => item.profileId === r.profileId,
    );
    if (
      revision?.target.kind !== 'subscription' ||
      catalog.profiles.find((profile) => profile.id === r.profileId)?.kind !==
        'language'
    )
      return [];
    return [
      {
        selection: {
          task: r.task,
          revisionId: revision.id,
          routeVersion: r.version,
        },
        revision,
      },
    ];
  });
}
function validSelections(
  db: ReadDatabase,
  state: SubscriptionState,
  list: Selection[],
) {
  const current = selected(db);
  return (
    list.length > 0 &&
    list.every((s) => {
      const row = current.find((item) => hasSelection([item.selection], s));
      return (
        row &&
        subscriptionRecipes[s.task].some((recipe) =>
          compatible(state, s.task, row.revision, recipe),
        )
      );
    })
  );
}
function permissionPause(state: SubscriptionState, now: number) {
  if (!state.binding || !state.grant) return null;
  if (policyStatus(state, now) !== 'current')
    return {
      reason: 'permission' as const,
      at: state.policy?.expiresAt ?? now,
    };
  if (!allowedBilling(state, state.grant.selections, now))
    return {
      reason: 'billing' as const,
      at: state.authorization?.expiresAt ?? now,
    };
  return null;
}

function effectiveSubscriptionPause(state: SubscriptionState, now: number) {
  const expired = permissionPause(state, now);
  return (
    state.pause ??
    (expired && {
      ...expired,
      generation: state.generation,
      independentReview: false,
    })
  );
}

export function subscriptionOwnerBlock(state: SubscriptionState, now: number) {
  const pause = effectiveSubscriptionPause(state, now);
  if (pause?.reason === 'restart') return;
  if (pause)
    return pause.reason === 'billing' || pause.reason === 'permission'
      ? 'team-permission'
      : 'team-review';
  if (!state.grant) return 'team-permission';
}

export function holdExpiredTeamPermission(
  tx: DatabaseTransaction,
  now: number,
) {
  const state = subscription(tx.db);
  const expired = permissionPause(state, now);
  if (!expired || state.pause) return;
  pauseState(state, expired.reason, now);
  state.version++;
  saveSubscription(tx.db, state);
}

export function safeSubscription(
  db: ReadDatabase,
  now = Date.now(),
  storage = false,
): AiSubscriptionState {
  const s = subscription(db);
  const candidate = s.check?.value;
  const { binding } = s;
  const pause = effectiveSubscriptionPause(s, now);
  const availability =
    !pause && s.grant && binding && s.availability?.binding === binding.revision
      ? s.availability
      : null;
  const status = policyStatus(s, now);
  const policy = status === 'missing' ? null : s.policy;
  const choices = selected(db).map(({ selection, revision }) => {
    const recipes = subscriptionRecipes[selection.task];
    const available = recipes.filter((recipe) =>
      compatible(s, selection.task, revision, recipe),
    );
    return {
      ...selection,
      profileName: revision.name,
      compatible: available,
      unavailable: recipes.filter((r) => !available.includes(r)),
      reason:
        available.length === recipes.length
          ? null
          : !matchesBinding(s, revision) ||
              !binding ||
              !sameRuntime(binding, candidate)
            ? ('binding' as const)
            : !candidate?.isolation || !candidate.sameContext
              ? ('isolation' as const)
              : 'effort' in revision.settings || 'thinking' in revision.settings
                ? ('settings' as const)
                : ('controls' as const),
    };
  });
  const active =
    availability || storage
      ? []
      : choices.filter((r) => r.compatible.length > 0 && enabled(s, r, now));
  const risk = s.authorization;
  const authorized =
    status === 'current' &&
    risk &&
    policy &&
    risk.expiresAt <= policy.expiresAt &&
    risk.expiresAt > now &&
    risk.binding === binding?.revision &&
    risk.evidence === s.evidence
      ? {
          category: risk.category,
          selections: risk.selections,
          expiresAt: risk.expiresAt,
        }
      : null;
  const catchingUp =
    !storage &&
    !pause &&
    !availability &&
    !!s.grant &&
    !!s.recovered &&
    s.recovered.binding === binding?.revision &&
    !!db.get(sql`SELECT 1 FROM ai_check_retry
      WHERE destination = 'subscription:claude-team' AND binding = ${String(binding.revision)}
        AND state IN ('waiting', 'released') AND (changed_at <= ${s.recovered.at} OR batch = 1)
      LIMIT 1`);
  return {
    version: s.version,
    evidence: s.evidence,
    ...(catchingUp ? { catchingUp: true } : {}),
    ...(storage
      ? {
          availability: { reason: 'storage' as const, nextCheckAt: null },
        }
      : availability && {
          availability: {
            reason: availability.reason,
            nextCheckAt:
              availability.stage === 'inspect'
                ? availability.nextCheckAt
                : null,
          },
        }),
    status:
      pause || availability || storage
        ? 'paused'
        : !binding
          ? 'not-connected'
          : active.length
            ? 'enabled'
            : !s.disabled &&
                policy?.permission &&
                choices.some(
                  (r) => r.compatible.length && allowedBilling(s, [r], now),
                )
              ? 'ready-to-enable'
              : 'dispatch-off',
    candidate: candidate
      ? {
          label: candidate.label,
          models: candidate.models,
          code: candidate.code,
          sdk: candidate.sdk,
        }
      : null,
    checkedAt: s.check?.at ?? null,
    binding: binding
      ? {
          revision: binding.revision,
          label: binding.label,
          model: binding.model,
          code: binding.code,
          sdk: binding.sdk,
        }
      : null,
    billing:
      status === 'current' || status === 'denied' ? billing(policy) : 'unknown',
    policyStatus: status,
    policy,
    pause,
    authorized,
    enabled: active.map(({ task, revisionId, routeVersion }) => ({
      task,
      revisionId,
      routeVersion,
    })),
    routes: choices,
  };
}
const conflict = (): never => {
  throw new ConfigError('ai_edit_conflict');
};
function pauseState(
  s: SubscriptionState,
  reason: NonNullable<SubscriptionState['pause']>['reason'],
  now: number,
  independentReview = false,
) {
  // Durable ambiguity is never erased by a weaker or later observation.
  if (s.pause?.reason === 'ambiguous') {
    if (independentReview && !s.pause.independentReview) {
      s.pause = {
        ...s.pause,
        independentReview: true,
        generation: ++s.generation,
        at: now,
      };
    }
    return;
  }
  if (reason === 'ambiguous') s.incident ??= s.binding;
  s.pause = { reason, generation: ++s.generation, at: now, independentReview };
  s.recovery = null;
}
function wake(tx: DatabaseTransaction, jobs: Jobs, selections: Selection[]) {
  for (const { task } of selections) jobs.unblock(tx, blockedRoute(task));
}
export class SubscriptionWriter {
  constructor(
    private readonly db: ApplicationDatabase,
    private readonly metadata: SecretMetadata,
    private readonly jobs: Jobs,
    private readonly changed?: (tx: DatabaseTransaction) => void,
    private readonly sessionRestored?: (tx: DatabaseTransaction) => void,
  ) {}
  prepare(input: SubscriptionMutation): ContractReply | null {
    return this.db.readCommitted((db) => {
      const prior = lookupAction(
        db,
        input.identity,
        this.metadata.installationReceipts.active,
      );
      if (prior.state === 'replay') return prior.reply;
      if (prior.state === 'conflict')
        return errorReply('idempotency_key_reused');
      if (subscription(db).version !== input.action.expectedVersion)
        return errorReply('ai_edit_conflict');
      return null;
    });
  }
  commit({
    identity,
    action,
    checked,
    incompatible,
  }: SubscriptionMutation): ContractReply {
    try {
      return (
        executeAction(
          this.db,
          identity,
          Date.now,
          (tx) => {
            const s = subscription(tx.db);
            const now = Date.now();
            if (s.version !== action.expectedVersion) conflict();
            let wakes: Selection[] = [];
            const pending = possiblySent(tx.db);
            if (
              pending &&
              ['select', 'enable', 'resume'].includes(action.action)
            )
              conflict();
            switch (action.action) {
              case 'check': {
                if (checked === undefined) conflict();
                if (incompatible && s.binding) {
                  pauseState(s, 'runtime', now);
                  s.grant = s.authorization = null;
                  s.availability = null;
                  s.evidence++;
                  break;
                }
                if (!checked) {
                  if (
                    s.binding &&
                    s.grant &&
                    (!s.pause || s.pause.reason === 'restart')
                  ) {
                    if (!allowedBilling(s, s.grant.selections, now)) {
                      pauseState(
                        s,
                        permissionPause(s, now)?.reason ?? 'billing',
                        now,
                      );
                      s.grant = null;
                    } else {
                      if (s.pause?.reason === 'restart') s.pause = null;
                      parkAvailability(s, 'session', now);
                    }
                  } else if (!s.binding) s.check = { at: now, value: null };
                  break;
                }
                s.check = { at: now, value: checked ?? null };
                if (s.binding && !sameRuntime(s.binding, checked)) {
                  if (!s.pause || s.pause.reason === 'restart')
                    pauseState(s, 'runtime', now);
                  s.grant = null;
                  s.authorization = null;
                  s.evidence++;
                  s.availability = null;
                } else if (s.pause?.reason === 'restart') {
                  const g = s.grant;
                  if (
                    g &&
                    s.policy?.permission &&
                    g.binding === s.binding?.revision &&
                    g.evidence === s.evidence &&
                    validSelections(tx.db, s, g.selections) &&
                    allowedBilling(s, g.selections, now)
                  ) {
                    s.pause = null;
                    wakes = g.selections;
                  } else {
                    pauseState(s, 'runtime', now);
                    s.grant = null;
                  }
                } else if (
                  !s.pause &&
                  s.grant &&
                  !allowedBilling(s, s.grant.selections, now)
                ) {
                  pauseState(
                    s,
                    permissionPause(s, now)?.reason ?? 'billing',
                    now,
                  );
                  s.grant = null;
                } else if (
                  !s.pause &&
                  s.grant &&
                  !validSelections(tx.db, s, s.grant.selections)
                ) {
                  pauseState(s, 'runtime', now);
                  s.grant = null;
                } else if (
                  s.availability?.stage === 'inspect' &&
                  s.grant &&
                  s.availability.binding === s.binding?.revision &&
                  !s.pause
                ) {
                  s.availability.stage = 'trial';
                  wakes = s.grant.selections;
                  this.sessionRestored?.(tx);
                }
                break;
              }
              case 'select': {
                const candidate = s.check?.value;
                if (!candidate || !candidate.models.includes(action.model))
                  return conflict();
                if (
                  s.pause?.reason === 'ambiguous' &&
                  (!s.incident ||
                    !sameRuntime(s.incident, candidate) ||
                    action.model !== s.incident.model)
                )
                  return conflict();
                s.binding = {
                  plan: 'team',
                  revision: s.version + 1,
                  identity: candidate.identity,
                  label: candidate.label,
                  model: action.model,
                  code: candidate.code,
                  sdk: candidate.sdk,
                };
                s.disabled = false;
                tx.db
                  .insert(aiSubscriptionBindings)
                  .values({ revision: s.binding.revision, binding: s.binding })
                  .run();
                s.grant = s.policy = s.authorization = s.recovery = null;
                if (s.pause?.reason !== 'ambiguous') s.pause = null;
                s.evidence++;
                s.generation++;
                break;
              }
              case 'attest': {
                const prior = s.policy;
                const p = action.policy;
                const expiresAt =
                  Math.min(p.observedAt, p.permissionObservedAt) +
                  policyValidityMs;
                if (
                  !s.binding ||
                  action.binding !== s.binding.revision ||
                  !sameRuntime(s.binding, s.check?.value) ||
                  p.observedAt > now ||
                  p.permissionObservedAt > now ||
                  p.observedAt < (prior?.observedAt ?? 0) ||
                  p.permissionObservedAt < (prior?.permissionObservedAt ?? 0) ||
                  expiresAt <= now
                )
                  return conflict();
                if (
                  prior?.binding === action.binding &&
                  (p.observedAt === prior.observedAt ||
                    p.permissionObservedAt === prior.permissionObservedAt)
                ) {
                  // Reusing one observation is fine only if the associated claim
                  // is identical. Withdrawal never has to wait for a later tick.
                  if (
                    (p.observedAt === prior.observedAt &&
                      (p.source !== prior.source ||
                        p.allowance !== prior.allowance ||
                        p.extraUsage !== prior.extraUsage ||
                        p.usesCredits !== prior.usesCredits)) ||
                    (p.permissionObservedAt === prior.permissionObservedAt &&
                      (p.permissionSource !== prior.permissionSource ||
                        (p.permission && !prior.permission)))
                  )
                    return conflict();
                  if (
                    p.observedAt === prior.observedAt &&
                    p.permissionObservedAt === prior.permissionObservedAt &&
                    p.permission === prior.permission
                  )
                    break;
                }
                if (s.grant && !s.pause)
                  pauseState(s, p.permission ? 'billing' : 'permission', now);
                s.policy = {
                  ...p,
                  binding: action.binding,
                  expiresAt,
                  owner: 'owner',
                };
                s.grant = s.authorization = null;
                s.evidence++;
                s.generation++;
                break;
              }
              case 'authorize':
              case 'enable':
              case 'resume': {
                const { binding, evidence, selections } = action;
                if (
                  binding !== s.binding?.revision ||
                  evidence !== s.evidence ||
                  policyStatus(s, now) !== 'current' ||
                  !validSelections(tx.db, s, selections)
                )
                  conflict();
                if (action.action === 'authorize') {
                  if (
                    billing(s.policy) !== action.category ||
                    action.expiresAt <= now ||
                    action.expiresAt > s.policy!.expiresAt
                  )
                    conflict();
                  if (
                    !s.pause &&
                    s.grant &&
                    !allowedBilling(s, s.grant.selections, now)
                  ) {
                    pauseState(s, 'billing', now);
                    s.grant = null;
                  }
                  // A replacement authorization is not a new dispatch grant.
                  // Fence the prior selection before recording the new exposure.
                  s.grant = null;
                  s.generation++;
                  s.authorization = {
                    binding,
                    evidence,
                    selections,
                    category: action.category,
                    expiresAt: action.expiresAt,
                  };
                } else {
                  if (!allowedBilling(s, selections, now)) conflict();
                  if (action.action === 'resume') {
                    const pause = effectiveSubscriptionPause(s, now);
                    if (
                      !pause ||
                      pause.generation !== action.pauseGeneration ||
                      !s.check ||
                      !s.binding ||
                      !sameRuntime(s.binding, s.check.value) ||
                      s.check.at <= pause.at ||
                      (pause.reason === 'permission' &&
                        (s.policy?.permissionObservedAt ?? 0) <= pause.at) ||
                      (pause.reason === 'quota' &&
                        s.recovery?.generation !== pause.generation) ||
                      (pause.reason === 'ambiguous' && !action.acknowledgeHold)
                    )
                      conflict();
                    if (pause?.reason === 'ambiguous')
                      for (const { logicalKey } of heldLogicalInputs(
                        tx.db,
                      ).all()) {
                        this.jobs.unblock(tx, incidentWait(logicalKey));
                        this.jobs.unblock(tx, modelInputWait(logicalKey));
                      }
                    if (pause?.reason === 'ambiguous')
                      for (const { id } of tx.db
                        .select({ id: aiSubscriptionCalls.id })
                        .from(aiSubscriptionCalls)
                        .where(eq(aiSubscriptionCalls.status, 'held'))
                        .all())
                        settleSubscription(
                          tx,
                          id,
                          now,
                          'ambiguous',
                          undefined,
                          { handoff: 'indeterminate' },
                        );
                    if (pause?.reason === 'ambiguous') {
                      s.availability = null;
                      s.dispatchSuspect = null;
                    }
                    s.pause = null;
                    s.incident = null;
                    s.recovery = null;
                  } else if (s.pause) conflict();
                  s.disabled = false;
                  s.grant = { binding, evidence, selections };
                  s.previouslyEnabled = [
                    ...s.previouslyEnabled.filter(
                      (prior) => !selections.some((r) => r.task === prior.task),
                    ),
                    ...selections,
                  ];
                  s.generation++;
                  wakes = selections;
                  this.sessionRestored?.(tx);
                }
                break;
              }
              case 'record-quota-recovery':
                if (
                  s.pause?.reason !== 'quota' ||
                  s.pause.generation !== action.pauseGeneration ||
                  s.binding?.revision !== action.binding ||
                  action.observedAt <= s.pause.at ||
                  action.observedAt > now
                )
                  conflict();
                s.recovery = {
                  generation: action.pauseGeneration,
                  at: action.observedAt,
                  source: action.source,
                  observation: action.observation,
                };
                break;
              case 'disable':
              case 'disconnect': {
                s.grant = s.authorization = null;
                s.disabled = true;
                s.generation++;
                if (s.pause?.reason === 'restart') s.pause = null;
                if (action.action === 'disconnect') {
                  const pending = tx.db
                    .select()
                    .from(aiSubscriptionCalls)
                    .where(eq(aiSubscriptionCalls.status, 'possible'))
                    .all();
                  if (pending.length) {
                    tx.db
                      .update(aiSubscriptionCalls)
                      .set({ status: 'held' })
                      .where(eq(aiSubscriptionCalls.status, 'possible'))
                      .run();
                    pauseState(s, 'ambiguous', now);
                  }
                  if (s.pause?.reason !== 'ambiguous') s.pause = null;
                  s.binding = s.policy = s.check = s.recovery = null;
                  s.evidence++;
                }
                break;
              }
            }
            s.version++;
            saveSubscription(tx.db, s);
            wake(tx, this.jobs, wakes);
            this.changed?.(tx);
            return { status: 200, body: safeSubscription(tx.db, now) };
          },
          (reply) => validateReply(routes.updateAiSubscription, reply),
          this.metadata.installationReceipts,
        ) ?? errorReply('idempotency_key_reused')
      );
    } catch (e) {
      if (e instanceof ConfigError) return errorReply(e.code);
      throw e;
    }
  }
  recover(tx: DatabaseTransaction, now: number) {
    const s = subscription(tx.db);
    const savedPossible = tx.db.get(sql`
      SELECT 1 FROM ai_check_retry WHERE destination = 'subscription:claude-team' AND state = 'sending'
    `);
    const pending = tx.db
      .update(aiSubscriptionCalls)
      .set({ status: 'held' })
      .where(
        and(
          eq(aiSubscriptionCalls.status, 'possible'),
          sql`
        NOT EXISTS (SELECT 1 FROM ai_check_retry WHERE call_id = ${aiSubscriptionCalls.id})
      `,
        ),
      )
      .returning({ id: aiSubscriptionCalls.id })
      .all();
    if (pending.length) pauseState(s, 'ambiguous', now);
    else if (!s.pause && s.grant) {
      if (s.availability) {
        if (s.availability.stage === 'trial')
          parkAvailability(s, 'session', now);
      } else if (savedPossible) {
        if (s.binding)
          s.availability = {
            stage: 'inspect',
            binding: s.binding.revision,
            reason: 'session',
            delay: 15_000,
            nextCheckAt: now,
            trialCall: null,
          };
      } else pauseState(s, 'restart', now);
    } else return;
    s.version++;
    saveSubscription(tx.db, s);
  }
  configurationChanged(
    tx: DatabaseTransaction,
    before: ReturnType<typeof snapshot>,
  ) {
    const s = subscription(tx.db);
    const after = snapshot(tx.db);
    const ids = new Set<Selection['task']>();
    for (const row of after.routes) {
      if (row.task === 'embedding') continue;
      const prior = before.routes.find((r) => r.task === row.task);
      if (
        prior?.version !== row.version ||
        before.revisions.find((r) => r.profileId === prior.profileId)?.id !==
          after.revisions.find((r) => r.profileId === row.profileId)?.id
      ) {
        ids.add(row.task);
        const teamEdit =
          before.revisions.find((r) => r.profileId === prior?.profileId)?.target
            .kind === 'subscription' ||
          after.revisions.find((r) => r.profileId === row.profileId)?.target
            .kind === 'subscription';
        if (teamEdit) {
          this.jobs.unblock(tx, blockedRoute(row.task));
          if (
            row.task === 'grouping-judge' &&
            after.revisions.find((r) => r.profileId === row.profileId)?.target
              .kind === 'remote'
          ) {
            const stopped = tx.db
              .selectDistinct({ logicalKey: aiInputBudgets.logicalKey })
              .from(aiInputBudgets)
              .innerJoin(
                aiSubscriptionCalls,
                eq(aiSubscriptionCalls.basis, aiInputBudgets.id),
              )
              .where(
                and(
                  eq(aiInputBudgets.task, row.task),
                  isNotNull(aiInputBudgets.stop),
                  eq(aiSubscriptionCalls.recipe, 'grouping-split'),
                  eq(aiSubscriptionCalls.status, 'settled'),
                ),
              )
              .all();
            for (const { logicalKey } of stopped)
              this.jobs.wakeChangedModelRoute(tx, modelInputWait(logicalKey));
          }
        }
      }
    }
    const affected = [s.grant, s.authorization].filter((scope) =>
      scope?.selections.some((r) => ids.has(r.task)),
    );
    const history = s.previouslyEnabled.filter((r) => !ids.has(r.task));
    if (!affected.length && history.length === s.previouslyEnabled.length)
      return;
    s.previouslyEnabled = history;
    for (const scope of affected)
      if (scope)
        scope.selections = scope.selections.filter((r) => !ids.has(r.task));
    if (!s.grant?.selections.length) s.grant = null;
    if (!s.authorization?.selections.length) s.authorization = null;
    s.version++;
    saveSubscription(tx.db, s);
  }
}

export function currentSubscription(
  db: ReadDatabase,
  task: Selection['task'],
  revision: Revision,
  recipe: Recipe,
  now: number,
  admission = false,
) {
  const row = selected(db).find(
    (r) => r.selection.task === task && r.revision.id === revision.id,
  );
  const state = subscription(db);
  if (
    !row ||
    !state.binding ||
    (admission &&
      state.availability?.binding === state.binding.revision &&
      (state.availability.stage === 'inspect' ||
        !!state.availability.trialCall)) ||
    !compatible(state, task, revision, recipe) ||
    !enabled(state, row.selection, now)
  )
    return;
  const frozen = db
    .select()
    .from(aiSubscriptionBindings)
    .where(eq(aiSubscriptionBindings.revision, state.binding.revision))
    .get()?.binding;
  if (!frozen || JSON.stringify(frozen) !== JSON.stringify(state.binding))
    return;
  return {
    binding: frozen,
    generation: state.generation,
    expiresAt:
      billing(state.policy) === 'included'
        ? state.policy!.expiresAt
        : Math.min(state.policy!.expiresAt, state.authorization!.expiresAt),
    recipe,
    check: state.check!.value!,
  };
}

/** A possible send is allowed to coexist with unrelated work only while the
 * writer still owns its in-memory request. Orphans close admission. */
export function possiblySent(
  db: ReadDatabase,
  active?: { has(id: string): boolean },
) {
  return db
    .select({ id: aiSubscriptionCalls.id })
    .from(aiSubscriptionCalls)
    .where(eq(aiSubscriptionCalls.status, 'possible'))
    .all()
    .some(({ id }) => !active?.has(id));
}

const incidentWait = (logicalKey: string) =>
  'ai-subscription-hold:' + logicalKey;
function heldLogicalInputs(db: ReadDatabase, logicalKey?: string) {
  return db
    .select({ logicalKey: aiInputBudgets.logicalKey })
    .from(aiSubscriptionCalls)
    .innerJoin(aiInputBudgets, eq(aiInputBudgets.id, aiSubscriptionCalls.basis))
    .where(
      and(
        eq(aiSubscriptionCalls.status, 'held'),
        logicalKey ? eq(aiInputBudgets.logicalKey, logicalKey) : undefined,
      ),
    );
}
export function subscriptionInputWait(
  db: ReadDatabase,
  basis: { input?: string; logicalKey: string },
) {
  if (
    basis.input &&
    db
      .select({ id: aiSubscriptionCalls.id })
      .from(aiSubscriptionCalls)
      .where(
        and(
          eq(aiSubscriptionCalls.input, basis.input),
          inArray(aiSubscriptionCalls.status, ['possible', 'held']),
        ),
      )
      .get()
  )
    return modelInputWait(basis.logicalKey);
  if (
    subscription(db).pause?.reason === 'ambiguous' &&
    heldLogicalInputs(db, basis.logicalKey).get()
  )
    return incidentWait(basis.logicalKey);
}

export const teamSplitBudgetId = (input: string) => 'team-split:' + input;

export function teamSplitInputWait(
  db: ReadDatabase,
  basis: { input?: string; logicalKey: string },
) {
  if (!basis.input) return;
  const prior = db
    .select()
    .from(aiInputBudgets)
    .where(eq(aiInputBudgets.id, teamSplitBudgetId(basis.input)))
    .get();
  if (prior?.stop || (prior?.reservations ?? 0) >= 1)
    return modelInputWait(basis.logicalKey);
}

export function teamSplitPending(db: ReadDatabase, key: string) {
  return (
    !!db
      .select({ id: aiInputBudgets.id })
      .from(aiInputBudgets)
      .where(
        and(
          eq(aiInputBudgets.logicalKey, modelInputKey(key)),
          like(aiInputBudgets.id, 'team-split:%'),
        ),
      )
      .get() &&
    selected(db).some(({ selection }) => selection.task === 'grouping-judge')
  );
}
export function stopTeamSplitPlacement(tx: DatabaseTransaction, input: string) {
  tx.db
    .update(aiInputBudgets)
    .set({ stop: 'schema-mismatch' })
    .where(eq(aiInputBudgets.id, teamSplitBudgetId(input)))
    .run();
}

export function reserveSubscription(
  tx: DatabaseTransaction,
  call: typeof aiSubscriptionCalls.$inferInsert,
  basis: { id: string; logicalKey: string },
  jobKey: string,
  selection: Selection,
) {
  const prior = tx.db
    .select()
    .from(aiInputBudgets)
    .where(eq(aiInputBudgets.id, basis.id))
    .get();
  if (
    prior?.stop ||
    (prior?.reservations ?? 0) >= (call.recipe === 'grouping-split' ? 1 : 2)
  )
    return modelInputWait(basis.logicalKey);
  const reservations = (prior?.reservations ?? 0) + 1;
  tx.db
    .insert(aiInputBudgets)
    .values({
      ...basis,
      jobKey,
      revisionId: selection.revisionId,
      task: selection.task,
      reservations,
    })
    .onConflictDoUpdate({ target: aiInputBudgets.id, set: { reservations } })
    .run();
  tx.db.insert(aiSubscriptionCalls).values(call).run();
}

export function recordPreSendFailure(
  tx: DatabaseTransaction,
  generation: number,
  now: number,
) {
  const s = subscription(tx.db);
  if (s.generation !== generation || s.pause || !s.grant) return;
  if (s.availability?.stage === 'inspect') return;
  parkAvailability(s, 'session', now);
  s.version++;
  saveSubscription(tx.db, s);
}

function parkAvailability(
  state: SubscriptionState,
  reason: 'session' | 'quota',
  now: number,
  suspects?: string[],
) {
  const binding = state.binding?.revision;
  if (!binding) return;
  const prior = state.availability;
  const delay =
    prior?.binding === binding ? Math.min(300_000, prior.delay * 2) : 15_000;
  const affected =
    suspects ?? (prior?.binding === binding ? prior.suspects : undefined);
  state.recovered = null;
  state.availability = {
    binding,
    reason,
    stage: 'inspect',
    delay,
    nextCheckAt: now + delay,
    trialCall: null,
    ...(affected && { suspects: affected }),
  };
}

export function retireTeamTrial(
  tx: DatabaseTransaction,
  callId: string,
  now: number,
) {
  const state = subscription(tx.db);
  if (state.availability?.trialCall !== callId) return;
  parkAvailability(state, 'session', now);
  state.version++;
  saveSubscription(tx.db, state);
  return true;
}

export function teamTrialRank(
  state: SubscriptionState,
  owner: string,
  phase: number,
) {
  if (state.availability?.suspects?.includes(owner)) return 2;
  return phase === 0 ? 0 : 1;
}

export function markSubscriptionTrial(tx: DatabaseTransaction, callId: string) {
  const state = subscription(tx.db);
  if (
    state.availability?.stage === 'trial' &&
    state.availability.binding === state.binding?.revision
  ) {
    state.availability.trialCall = callId;
    state.version++;
    saveSubscription(tx.db, state);
  }
}

export function recordTeamMismatch(
  tx: DatabaseTransaction,
  generation: number,
  now: number,
) {
  const state = subscription(tx.db);
  if (generation !== state.generation) return;
  pauseState(state, 'runtime', now);
  state.availability = null;
  state.grant = null;
  state.authorization = null;
  state.version++;
  saveSubscription(tx.db, state);
}

/** Dispatch evidence is not an outage until independent logical owners fail.
 * Purely local interruptions never call this function. */
export function recordTeamDispatch(
  tx: DatabaseTransaction,
  generation: number,
  owner: string,
  now: number,
  answered: boolean,
) {
  const state = subscription(tx.db);
  if (!state.binding || state.generation !== generation || state.pause) return;
  const prior = state.dispatchSuspect;
  if (answered) {
    if (!prior) return;
    state.dispatchSuspect = null;
  } else if (state.availability) return;
  else if (
    prior?.binding === state.binding.revision &&
    prior.owner !== owner &&
    now - prior.at <= 300_000
  ) {
    parkAvailability(state, 'session', now, [prior.owner, owner]);
    state.dispatchSuspect = null;
  } else
    state.dispatchSuspect = { binding: state.binding.revision, owner, at: now };
  state.version++;
  saveSubscription(tx.db, state);
}

export function settleSubscription(
  tx: DatabaseTransaction,
  id: string,
  now: number,
  outcome:
    | 'settled'
    | 'pre-send'
    | 'withdrawn-before-send'
    | 'quota'
    | 'ambiguous'
    | 'identity-or-billing',
  stop?: (typeof aiInputBudgets.$inferInsert)['stop'],
  measurement?: Pick<
    typeof aiSubscriptionCalls.$inferInsert,
    'handoff' | 'continuation'
  >,
) {
  const call = tx.db
    .select()
    .from(aiSubscriptionCalls)
    .where(eq(aiSubscriptionCalls.id, id))
    .get();
  if (!call || call.status === 'settled') return;
  if (measurement)
    tx.db
      .update(aiSubscriptionCalls)
      .set({
        ...measurement,
        ...(outcome === 'identity-or-billing' &&
          measurement.handoff !== 'not-sent' && {
            handoff: 'indeterminate' as const,
          }),
      })
      .where(eq(aiSubscriptionCalls.id, id))
      .run();
  const state = subscription(tx.db);
  const ambiguous = outcome === 'identity-or-billing';
  const nonConsumption =
    ambiguous ||
    outcome === 'ambiguous' ||
    outcome === 'pre-send' ||
    outcome === 'withdrawn-before-send' ||
    outcome === 'quota';
  const current =
    state.generation === call.generation &&
    state.binding?.revision === call.binding;
  if (
    call.status === 'possible' ||
    (call.status === 'held' && nonConsumption)
  ) {
    tx.db
      .update(aiSubscriptionCalls)
      .set({ status: 'settled' })
      .where(eq(aiSubscriptionCalls.id, id))
      .run();
    const budget = tx.db
      .select()
      .from(aiInputBudgets)
      .where(eq(aiInputBudgets.id, call.basis))
      .get();
    if (budget && (stop || nonConsumption))
      tx.db
        .update(aiInputBudgets)
        .set({
          ...(stop && { stop }),
          ...(nonConsumption && {
            reservations: Math.max(0, budget.reservations - 1),
          }),
        })
        .where(eq(aiInputBudgets.id, call.basis))
        .run();
  }
  if (ambiguous && current) {
    state.availability = null;
    pauseState(state, 'ambiguous', now, outcome === 'identity-or-billing');
    state.version++;
    saveSubscription(tx.db, state);
  } else if (current) {
    const trial = state.availability?.trialCall === id;
    if (
      outcome === 'quota' ||
      outcome === 'pre-send' ||
      (trial && outcome !== 'settled')
    )
      parkAvailability(state, outcome === 'quota' ? 'quota' : 'session', now);
    else if (trial) {
      state.recovered = { binding: call.binding, at: now };
      state.availability = null;
    } else return;
    state.version++;
    saveSubscription(tx.db, state);
  }
}
