// Worker tuning: correctness does not depend on these particular defaults.
export const priorityClasses = [
  'background',
  'normal',
  'user-visible',
  'live',
] as const;
export type PriorityClass = (typeof priorityClasses)[number];
export const tuningDefaults = Object.freeze({
  sharedSlots: 3,
  liveSlots: 1,
  sharedAdmission: 16,
  liveAdmission: 4,
  minBasePriority: 0,
  maxBasePriority: 9,
  bandWidth: 10,
  agingStepMs: 1000,
  leaseMs: 30_000,
  renewMs: 10_000,
  handlerMs: 5 * 60_000,
  destinationMs: 60_000,
  drainMs: 3_000,
  abortGraceMs: 2_000,
  maxRetryDelayMs: 60 * 60_000,
  retentionMs: 14 * 86_400_000,
  maintenanceMs: 86_400_000,
  retentionBatch: 1000,
});
export type Tuning = { [K in keyof typeof tuningDefaults]: number };
export function workerTuning(
  overrides: Partial<Tuning> = {},
): Readonly<Tuning> {
  const t = { ...tuningDefaults, ...overrides };
  if (
    !Object.values(t).every(Number.isSafeInteger) ||
    t.sharedSlots < 1 ||
    t.liveSlots < 1 ||
    t.sharedAdmission <= t.sharedSlots ||
    t.liveAdmission <= t.liveSlots ||
    t.maxBasePriority < t.minBasePriority ||
    t.bandWidth <= t.maxBasePriority - t.minBasePriority ||
    t.agingStepMs < 1 ||
    t.renewMs < 1 ||
    t.leaseMs <= t.renewMs ||
    t.handlerMs < 1 ||
    t.destinationMs < 1 ||
    t.abortGraceMs < 1 ||
    t.drainMs < 0 ||
    t.maxRetryDelayMs < 1 ||
    t.retentionMs < 1 ||
    t.maintenanceMs < 1 ||
    t.retentionBatch < 1
  )
    throw new RangeError('Invalid worker tuning');
  return Object.freeze(t);
}
