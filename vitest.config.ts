import { configDefaults, defineConfig } from 'vitest/config';

const integration = 'src/**/*.int.test.{ts,tsx}';
const local = 'src/**/*.local.test.{ts,tsx}';
const exclude = [...configDefaults.exclude, '**/__boundary_fixtures__/**'];
const shard = process.env.ACCOMPLICE_VERIFY_SHARD;

export default defineConfig(({ mode }) => ({
  test: {
    maxWorkers: 2,
    ...(shard ? { shard } : {}),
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
