import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    maxWorkers: 2,
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: [...configDefaults.exclude, '**/__boundary_fixtures__/**'],
    coverage: {
      exclude: [...configDefaults.exclude, '**/__boundary_fixtures__/**'],
    },
  },
});
