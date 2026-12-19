import { configDefaults, defineConfig } from 'vitest/config';

import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { relative, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { planShards } from './tools/verify/shards.mjs';

// Shards follow recorded hosted durations (tools/verify/shards.mjs). Refresh
// them from a nightly run with tools/verify/timings.mjs --write.
class IntegrationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    const path = (file: TestSpecification) =>
      relative(import.meta.dirname, file.moduleId)
        .split('\\')
        .join('/');
    const byPath = new Map(files.map((file) => [path(file), file]));
    const plan = planShards([...byPath.keys()], count);
    return plan[index - 1]!.files.map((file: string) => byPath.get(file)!);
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
