import { configDefaults, defineConfig } from 'vitest/config';

import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { basename, resolve } from 'node:path';
import { existsSync } from 'node:fs';

// Approximate seconds from Linux run 49570808331. These only guide placement.
// New files start at the typical cost and are always included.
const weights: Record<string, number> = {
  'source-prefix-rebuild': 101,
  'source-history-import': 99,
  'browse-join-heavy-recovery': 97,
  'ai-process': 89,
  'view-read-populated': 81,
  'browse-large-closure': 69,
  main: 54,
  'source-generated': 53,
  'source-topic-reconciliation': 42,
  'source-history': 41,
  'source-history-originals': 38,
  'source-directory': 31,
  'source-live-gap': 30,
  sources: 25,
  onboarding: 24,
};

class IntegrationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    const bins = Array.from({ length: count }, () => ({
      cost: 0,
      files: [] as TestSpecification[],
    }));
    const ranked = files
      .map((file) => {
        const name = basename(file.moduleId, '.int.test.ts');
        return { file, name, cost: weights[name] ?? 13 };
      })
      .sort(
        (a, b) =>
          b.cost - a.cost || a.file.moduleId.localeCompare(b.file.moduleId),
      );
    for (const { file, name, cost } of ranked) {
      // Keep the two Browse scale cases apart from each other and both imports.
      const reserved = [
        'browse-join-heavy-recovery',
        'browse-large-closure',
        'source-history-import',
        'sources',
      ].indexOf(name);
      const bin =
        count === 4 && reserved >= 0
          ? bins[reserved]!
          : bins.reduce((a, b) => (a.cost <= b.cost ? a : b));
      bin.files.push(file);
      bin.cost += cost;
    }
    return bins[index - 1]!.files;
  }
}

const integration = 'src/**/*.int.test.{ts,tsx}';
const local = 'src/**/*.local.test.{ts,tsx}';
const exclude = [...configDefaults.exclude, '**/__boundary_fixtures__/**'];
const shard = process.env.ACCOMPLICE_VERIFY_SHARD;

export default defineConfig(({ mode }) => ({
  test: {
    maxWorkers: 2,
    ...(mode !== 'quarantine' && existsSync('quarantine.json')
      ? {
          setupFiles: [
            resolve(import.meta.dirname, 'tools/quarantine/setup.mjs'),
          ],
        }
      : {}),
    ...(shard ? { shard, sequence: { sequencer: IntegrationSequencer } } : {}),
    projects:
      mode === 'local-model'
        ? [
            {
              extends: true,
              test: { name: 'local-model', include: [local], exclude },
            },
          ]
        : [
            {
              extends: true,
              test: {
                name: 'unit',
                include: ['src/**/*.test.{ts,tsx}'],
                exclude: [...exclude, integration, local],
                // A hang guard, not a speed limit: hosted runners vary widely.
                testTimeout: 30_000,
                hookTimeout: 30_000,
              },
            },
            {
              extends: true,
              test: {
                name: 'integration',
                include: [integration],
                exclude,
                fileParallelism: false,
                testTimeout: 30_000,
                hookTimeout: 30_000,
              },
            },
          ],
    coverage: {
      exclude,
    },
  },
}));
