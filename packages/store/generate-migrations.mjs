// drizzle-kit exits 0 when it cannot load a schema file, and then writes
// nothing. A caller comparing the migrations directory would read that as "no
// drift". Fail unless generation reports one of its two real outcomes.
// Run from the repository root, including when invoked by the store's Nx target.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const out = process.env.ACCOMPLICE_MIGRATIONS_OUT;
if (
  out !== undefined &&
  (!isAbsolute(out) || !existsSync(join(out, 'meta/_journal.json')))
) {
  throw new Error(
    'Verification migrations require an absolute copy of the seeded migration directory',
  );
}

const result = spawnSync(
  process.execPath,
  [
    'packages/store/node_modules/drizzle-kit/bin.cjs',
    'generate',
    '--config',
    'packages/store/drizzle.config.ts',
  ],
  { encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'] },
);
if (result.error) throw result.error;
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);

const output = result.stdout + result.stderr;
const finished =
  output.includes('nothing to migrate') ||
  output.includes('Your SQL migration file');
if (result.status !== 0 || !finished) {
  process.stderr.write(
    '\nMigration generation did not finish. Schema files import built ' +
      'workspace packages; build them first (the Nx target does).\n',
  );
  process.exit(result.status || 1);
}
