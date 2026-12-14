import type {
  ConfigurationStore,
  NamespaceRegistry,
  ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';

export const firstEvidenceTiming = Object.freeze({
  initialMs: 120_000,
  maximumMs: 1_800_000,
});

export const day = 86_400_000;
export const lifecycleDefaults = Object.freeze({
  inactivityMs: 7 * day,
  summarizingMs: 30 * day,
  pauseMs: 2_000,
  maxWaitMs: 30_000,
  maxEntries: 32,
  outputTokens: 1200,
  maxExcerpt: 1_200,
  maxInputBytes: 24_000,
});
export function registerLifecycleTuning(registry: NamespaceRegistry) {
  registry.register(
    'lifecycle',
    z
      .int()
      .positive()
      .max(365 * day),
    'inactivityMs',
  );
  registry.registerKey(
    'lifecycle',
    'evidenceQuietMs',
    z.int().nonnegative().max(day),
  );
  registry.registerKey(
    'lifecycle',
    'evidenceMaxWaitMs',
    z.int().positive().max(day),
  );
}

export const inactivityPeriod = (
  config: ConfigurationStore,
  db: ReadDatabase,
) =>
  (config.get(db, 'lifecycle', 'inactivityMs')?.value as number | undefined) ??
  lifecycleDefaults.inactivityMs;

export function evidenceTiming(config: ConfigurationStore, db: ReadDatabase) {
  const debounceMs =
    (config.get(db, 'lifecycle', 'evidenceQuietMs')?.value as
      number | undefined) ?? lifecycleDefaults.pauseMs;
  const maxWaitMs =
    (config.get(db, 'lifecycle', 'evidenceMaxWaitMs')?.value as
      number | undefined) ?? lifecycleDefaults.maxWaitMs;
  return { debounceMs, maxWaitMs };
}
