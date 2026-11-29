import { defineConfig } from 'drizzle-kit';

// Run from the repository root, including when invoked by the store's Nx target.
export default defineConfig({
  schema: './{packages,apps}/*/src/schema/*.ts',
  out: './packages/store/migrations',
  dialect: 'sqlite',
});
