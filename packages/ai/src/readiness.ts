import { reasons, type Reason, type Target, type Settings } from './config.js';
import type { aiTargetChecks } from './schema.js';

export const readinessReasons = [...reasons, 'credential-unavailable'] as const;
/** `off` means setup is complete and the owner has AI switched off. */
export const readinessStatuses = [
  'ready',
  'needs-setup',
  'off',
  'invalid',
  'pending-download',
] as const;
export type Readiness = {
  status: (typeof readinessStatuses)[number];
  reason: (typeof readinessReasons)[number] | null;
};
type TargetCheck = typeof aiTargetChecks.$inferSelect;
/** Readiness of the embedding model on this Mac. */
export function localReadiness(
  check: TargetCheck | undefined,
  validatorVersion = localValidators['node-llama-cpp'].version,
): Readiness {
  if (check?.validatorVersion !== validatorVersion)
    return { status: 'needs-setup', reason: 'unchecked' };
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
