import { eq } from 'drizzle-orm';
import { aiSubscription } from './schema/subscription.js';
import type { AiReader, AiWriter, Revision } from './configuration.js';
import { languageOutputNeeds, type Task } from './tasks.js';

export const subscriptionId = 'claude-team';
export const claudeRuntime = { code: '2.1.328', sdk: '0.3.346' } as const;
export const claudeCandidate = 'claude-haiku-5-5';
export type LanguageTask = Exclude<Task, 'embedding'>;
export type Selection = {
  task: LanguageTask;
  revisionId: string;
  routeVersion: number;
};
export type Billing = 'included' | 'charged' | 'unknown';
export type Recipe =
  | 'grouping-pair'
  | 'grouping-split'
  | 'grouping-cut-recheck'
  | 'properties'
  | 'summary'
  | 'outcome-evidence'
  | 'topic-assignment'
  | 'ask-generation'
  | 'ask-reply'
  | 'unstructured-rules';

export const subscriptionRecipes: Record<LanguageTask, readonly Recipe[]> = {
  'grouping-judge': ['grouping-pair', 'grouping-split', 'grouping-cut-recheck'],
  'conversation-properties': ['properties'],
  'conversation-summary': ['summary'],
  'outcome-evidence': ['outcome-evidence'],
  'topic-assignment': ['topic-assignment'],
  attention: ['ask-generation', 'ask-reply', 'unstructured-rules'],
};
export function teamOutputLimit(task: LanguageTask, recipe: Recipe) {
  return recipe === 'grouping-split' ? 16_384 : languageOutputNeeds[task];
}

export type RuntimeCheck = {
  identity: string;
  label: string;
  models: string[];
  code: string;
  sdk: string;
  isolation: boolean;
  sameContext: boolean;
  recipes: Partial<Record<Recipe, { completion: number; context: number }>>;
};
export type Binding = {
  plan: 'team';
  revision: number;
  identity: string;
  label: string;
  model: string;
  code: string;
  sdk: string;
};
export type Policy = {
  owner: 'owner';
  binding: number;
  expiresAt: number;
  permissionSource: 'workspace-admin' | 'workspace-policy';
  permissionObservedAt: number;
  observedAt: number;
  source: 'workspace-admin' | 'quota-settings';
  permission: boolean;
  allowance: 'available' | 'unavailable' | 'unknown';
  extraUsage: 'disabled' | 'enabled' | 'unknown';
  usesCredits: boolean | null;
};
export type Pause = {
  reason:
    | 'permission'
    | 'runtime'
    | 'quota'
    | 'billing'
    | 'pre-send'
    | 'ambiguous'
    | 'restart';
  generation: number;
  at: number;
  independentReview: boolean;
};
type Scope = {
  binding: number;
  evidence: number;
  selections: Selection[];
};
export type Authorization = Scope & {
  category: Exclude<Billing, 'included'>;
  expiresAt: number;
};
export type SubscriptionState = {
  version: number;
  generation: number;
  evidence: number;
  binding: Binding | null;
  check: { at: number; value: RuntimeCheck | null } | null;
  policy: Policy | null;
  authorization: Authorization | null;
  grant: Scope | null;
  disabled: boolean;
  previouslyEnabled: Selection[];
  pause: Pause | null;
  incident: Binding | null;
  recovery: {
    generation: number;
    at: number;
    source: Policy['source'];
    observation: 'reset' | 'available';
  } | null;
  /** Transient availability never replaces the last authenticated observation. */
  availability?: {
    binding: number;
    stage: 'inspect' | 'trial';
    reason: 'session' | 'quota';
    delay: number;
    nextCheckAt: number;
    trialCall: string | null;
    suspects?: string[];
  } | null;
  recovered?: { binding: number; at: number } | null;
  dispatchSuspect?: { binding: number; owner: string; at: number } | null;
};
export function subscription(db: AiReader): SubscriptionState {
  return (
    db
      .select()
      .from(aiSubscription)
      .where(eq(aiSubscription.id, subscriptionId))
      .get()?.state ?? {
      version: 0,
      generation: 0,
      evidence: 0,
      binding: null,
      check: null,
      policy: null,
      authorization: null,
      grant: null,
      disabled: false,
      previouslyEnabled: [],
      pause: null,
      incident: null,
      recovery: null,
    }
  );
}
export function saveSubscription(db: AiWriter, state: SubscriptionState) {
  db.insert(aiSubscription)
    .values({ id: subscriptionId, state })
    .onConflictDoUpdate({
      target: aiSubscription.id,
      set: { state },
    })
    .run();
}
export const policyValidityMs = 30 * 24 * 60 * 60 * 1_000;

export function policyStatus(state: SubscriptionState, now: number) {
  const policy = state.policy;
  if (!policy || !Number.isSafeInteger(policy.expiresAt) || !policy.binding)
    return 'missing' as const;
  if (policy.binding !== state.binding?.revision) return 'mismatched' as const;
  if (policy.expiresAt <= now) return 'expired' as const;
  return policy.permission ? ('current' as const) : ('denied' as const);
}

export function billing(
  policy: Pick<Policy, 'allowance' | 'extraUsage' | 'usesCredits'> | null,
): Billing {
  if (policy?.usesCredits === true)
    return policy.extraUsage === 'disabled' ? 'unknown' : 'charged';
  return policy?.allowance === 'available' &&
    policy.extraUsage === 'disabled' &&
    policy.usesCredits === false
    ? 'included'
    : 'unknown';
}
export function sameRuntime(
  binding: Binding,
  check: RuntimeCheck | null | undefined,
) {
  return (
    !!check &&
    binding.identity === check.identity &&
    binding.code === check.code &&
    binding.sdk === check.sdk &&
    check.models.includes(binding.model)
  );
}
export function matchesBinding(state: SubscriptionState, revision: Revision) {
  const b = state.binding;
  const target = revision.target;
  return (
    b !== null &&
    target.kind === 'subscription' &&
    revision.endpointId === null &&
    target.connectionId === subscriptionId &&
    target.bindingRevision === b.revision &&
    revision.model === b.model &&
    !('dimension' in revision.settings)
  );
}
export function compatible(
  state: SubscriptionState,
  task: LanguageTask,
  revision: Revision,
  recipe: Recipe,
) {
  const c = state.check?.value;
  const settings = revision.settings;
  if (
    !state.binding ||
    !matchesBinding(state, revision) ||
    !sameRuntime(state.binding, c) ||
    !c?.isolation ||
    !c.sameContext
  )
    return false;
  if (
    'dimension' in settings ||
    settings.effort !== undefined ||
    settings.thinking !== undefined
  )
    return false;
  const limit = teamOutputLimit(task, recipe);
  return (
    subscriptionRecipes[task].includes(recipe) &&
    (settings.maxOutputTokens === undefined ||
      settings.maxOutputTokens === limit) &&
    (c.recipes[recipe]?.completion ?? 0) >= limit &&
    (c.recipes[recipe]?.context ?? 0) > limit
  );
}
export function hasSelection(list: Selection[], selection: Selection) {
  return list.some(
    (item) =>
      item.task === selection.task &&
      item.revisionId === selection.revisionId &&
      item.routeVersion === selection.routeVersion,
  );
}
export function allowedBilling(
  state: SubscriptionState,
  selections: Selection[],
  now: number,
) {
  if (policyStatus(state, now) !== 'current') return false;
  const category = billing(state.policy);
  const risk = state.authorization;
  return (
    category === 'included' ||
    (!!risk &&
      risk.category === category &&
      risk.evidence === state.evidence &&
      risk.binding === state.binding?.revision &&
      risk.expiresAt > now &&
      risk.expiresAt <= state.policy!.expiresAt &&
      selections.every((s) => hasSelection(risk.selections, s)))
  );
}
export function enabled(
  state: SubscriptionState,
  selection: Selection,
  now: number,
) {
  return (
    !!state.grant &&
    !state.pause &&
    state.policy?.permission === true &&
    state.grant.binding === state.binding?.revision &&
    state.grant.evidence === state.evidence &&
    hasSelection(state.grant.selections, selection) &&
    allowedBilling(state, [selection], now)
  );
}
