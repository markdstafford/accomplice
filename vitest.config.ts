import { configDefaults, defineConfig } from 'vitest/config';

const integration = 'src/**/*.int.test.{ts,tsx}';
const local = 'src/**/*.local.test.{ts,tsx}';
const exclude = [...configDefaults.exclude, '**/__boundary_fixtures__/**'];

export default defineConfig(({ mode }) => ({
  test: {
    maxWorkers: 2,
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
              },
            },
          ],
    coverage: {
      exclude,
    },
  },
}));
