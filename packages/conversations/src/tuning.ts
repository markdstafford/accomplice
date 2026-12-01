import type {
  ConfigurationStore,
  NamespaceRegistry,
  ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';

export const generatedTuning = { pauseMs: 60_000, maxWaitMs: 600_000 };

const gap = z.int().positive();
export const defaultGaps = {
  runGapMs: 45 * 60_000,
  dmSegmentGapMs: 4 * 60 * 60_000,
};
export type Gaps = typeof defaultGaps;
export function registerConversationTuning(registry: NamespaceRegistry): void {
  registry.register('conversations', gap, 'runGapMs');
  registry.registerKey('conversations', 'dmSegmentGapMs', gap);
  for (const [key, schema] of Object.entries(groupingSettings))
    registry.registerKey('conversations', key, schema);
}

export function readTuning(config: ConfigurationStore, db: ReadDatabase): Gaps {
  const read = (key: keyof Gaps) =>
    gap.parse(config.get(db, 'conversations', key)?.value ?? defaultGaps[key]);
  return { runGapMs: read('runGapMs'), dmSegmentGapMs: read('dmSegmentGapMs') };
}

const cosine = z.number().min(-1).max(1);
const groupingSettings = {
  referenceWindowMs: gap,
  referenceUnitLimit: gap,
  similarityWindowMs: gap,
  similarityCosine: cosine,
  recurrenceCount: gap,
  recurrenceCosine: cosine,
  hubTargetCount: gap,
  promptSideChars: gap,
  splitMessageCount: gap,
  groupingQuietMs: gap,
  groupingMaxWaitMs: gap,
};
export const defaultGrouping = {
  referenceWindowMs: 7 * 24 * 60 * 60_000,
  referenceUnitLimit: 6,
  similarityWindowMs: 72 * 60 * 60_000,
  similarityCosine: 0.65,
  recurrenceCount: 3,
  recurrenceCosine: 0.9,
  hubTargetCount: 5,
  promptSideChars: 12_000,
  splitMessageCount: 5,
  groupingQuietMs: 2_000,
  groupingMaxWaitMs: 30_000,
};
export type GroupingTuning = typeof defaultGrouping;
export function readGroupingTuning(
  config: ConfigurationStore,
  db: ReadDatabase,
) {
  return Object.fromEntries(
    Object.entries(groupingSettings).map(([key, schema]) => [
      key,
      schema.parse(
        config.get(db, 'conversations', key)?.value ??
          defaultGrouping[key as keyof GroupingTuning],
      ),
    ]),
  ) as GroupingTuning;
}
