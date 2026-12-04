import { defineConfig } from 'drizzle-kit';
import { relative } from 'node:path';

// Run from the repository root, including when invoked by the store's Nx target.
const copy = process.env.ACCOMPLICE_MIGRATIONS_OUT;
export default defineConfig({
  schema: './{packages,apps}/*/src/schema/*.ts',
  // drizzle-kit prepends "./" when it opens snapshot files.
  out: copy ? relative(process.cwd(), copy) : './packages/store/migrations',
  dialect: 'sqlite',
});
