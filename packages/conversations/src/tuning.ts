import type {
  ConfigurationStore,
  NamespaceRegistry,
  ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';

const gap = z.int().positive();
export const defaultGaps = {
  runGapMs: 45 * 60_000,
  dmSegmentGapMs: 4 * 60 * 60_000,
};
export type Gaps = typeof defaultGaps;
export function registerConversationTuning(registry: NamespaceRegistry): void {
  registry.register('conversations', gap, 'runGapMs');
  registry.registerKey('conversations', 'dmSegmentGapMs', gap);
}

export function readTuning(config: ConfigurationStore, db: ReadDatabase): Gaps {
  const read = (key: keyof Gaps) =>
    gap.parse(config.get(db, 'conversations', key)?.value ?? defaultGaps[key]);
  return { runGapMs: read('runGapMs'), dmSegmentGapMs: read('dmSegmentGapMs') };
}
