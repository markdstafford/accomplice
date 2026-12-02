export const asksTiming = {
  pauseMs: 5_000,
  maxWaitMs: 30_000,
  seedBatch: 50,
  outputTokens: 8_192,
} as const;

export const judgmentTiming = {
  debounceMs: 5_000,
  maxWaitMs: 30_000,
  pageSize: 64,
  outputTokens: 8_192,
} as const;
