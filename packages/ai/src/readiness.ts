import { isPendingModel } from './defaults.js';
import {
  sameDestination,
  reasons,
  type Reason,
  type Target,
  type Settings,
} from './config.js';
import type { aiCredentials, aiEndpoints, aiTargetChecks } from './schema.js';
import type { Task } from './tasks.js';

export const readinessReasons = [...reasons, 'credential-unavailable'] as const;
export type Readiness = {
  status: 'needs-setup' | 'invalid' | 'pending-download' | 'ready';
  reason: (typeof readinessReasons)[number] | null;
};
export const blockedRoute = (task: Task) => 'needs-setup:route:' + task;
type TargetCheck = typeof aiTargetChecks.$inferSelect;
type Endpoint = typeof aiEndpoints.$inferSelect;
type Credential = typeof aiCredentials.$inferSelect;
export function deriveReadiness(
  target: Target,
  model: string,
  check: TargetCheck | undefined,
  endpoint?: Endpoint,
  credential?: Credential,
  validatorVersion = localValidators['node-llama-cpp'].version,
): Readiness {
  if (target.kind === 'subscription')
    return { status: 'needs-setup', reason: 'unchecked' };
  if (target.kind === 'remote') {
    if (!target.allowInsecureLoopback && !credential?.keyPresent)
      return credential?.status === 'invalid'
        ? { status: 'invalid', reason: 'credential-unavailable' }
        : { status: 'needs-setup', reason: 'missing-credential' };
    if (isPendingModel(model))
      return { status: 'needs-setup', reason: 'choose-model' };
    if (
      !endpoint ||
      !sameDestination(endpoint, target) ||
      check?.endpointVersion !== endpoint.version ||
      check.credentialVersion !== (credential?.version ?? null)
    )
      return { status: 'needs-setup', reason: 'unchecked' };
    if (endpoint.status === 'invalid')
      return { status: 'invalid', reason: endpoint.reason ?? 'unreachable' };
  } else if (check?.validatorVersion !== validatorVersion) {
    return { status: 'needs-setup', reason: 'unchecked' };
  }
  if (check.status === 'missing')
    return {
      status: 'needs-setup',
      reason: check.reason ?? 'missing-credential',
    };
  if (check.status === 'invalid')
    return { status: 'invalid', reason: check.reason ?? 'invalid-settings' };
  if (check.status === 'pending-download')
    return { status: 'pending-download', reason: 'model-file-missing' };
  if (check.status === 'valid') return { status: 'ready', reason: null };
  return { status: 'needs-setup', reason: check.reason ?? 'unchecked' };
}
export interface LocalTargetValidator {
  version: string;
  check(
    target: Extract<Target, { kind: 'local' }>,
    profile: { id?: string; model: string; settings: Settings },
  ): {
    status: 'invalid' | 'pending-download' | 'valid';
    reason: Reason | null;
  };
}
export const localValidator: LocalTargetValidator = {
  version: 'node-llama-cpp:unavailable:v1',
  check: () => ({ status: 'invalid', reason: 'runtime-unavailable' }),
};
export const localValidators = { 'node-llama-cpp': localValidator };
export function registerLocalTargetValidator(
  validator: LocalTargetValidator,
): void {
  localValidators['node-llama-cpp'] = validator;
}
