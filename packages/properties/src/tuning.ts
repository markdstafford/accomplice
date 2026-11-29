export const propertyTuningDefaults = Object.freeze({
  modelDebounceMs: 2_000,
  modelMaxWaitMs: 15_000,
});
export type PropertyTuning = {
  [K in keyof typeof propertyTuningDefaults]: number;
};
