import { cpSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Blocked, CheckFailed, git } from './comparison.mjs';

const migrations = 'packages/store/migrations';
const baseline = 'packages/contract/openapi/baseline/v1.json';

export function checkMigrations(root, rt) {
  const copy = join(mkdtempSync(join(rt.phase, 'migration-')), 'migrations');
  cpSync(join(root, migrations), copy, { recursive: true, dereference: true });
  rt.nx(
    'Generate migrations in a private copy',
    ['run', '@accomplice/store:generate-migrations'],
    {
      extraEnv: { ACCOMPLICE_MIGRATIONS_OUT: copy },
    },
  );
  try {
    rt.command('Compare the working migration baseline', 'git', [
      'diff',
      '--no-index',
      '--name-status',
      '--',
      migrations,
      copy,
    ]);
  } catch (error) {
    if (!(error instanceof CheckFailed) || error.code !== 1) throw error;
    throw new CheckFailed(
      'Drizzle migration baseline is out of date; run pnpm nx run @accomplice/store:generate-migrations and review the result',
      error.code,
      error.diagnostics,
    );
  }
}

export function priorBaseline(root, base, directory) {
  if (!base) return undefined;
  const entry = git(root, ['ls-tree', '-z', base, '--', baseline]);
  if (!entry) return undefined;
  const blob = /^[0-7]+ blob ([a-f0-9]+)\t/.exec(entry)?.[1];
  if (!blob) throw new Blocked('prior OpenAPI baseline is not a Git blob');
  const path = join(directory, 'prior.json');
  writeFileSync(path, git(root, ['cat-file', 'blob', blob]), {
    flag: 'wx',
    mode: 0o600,
  });
  return path;
}

export function checkOpenAPI(root, base, rt) {
  rt.nx('Build the OpenAPI contract', ['run', '@accomplice/contract:build']);
  const directory = mkdtempSync(join(rt.phase, 'openapi-'));
  const prior = priorBaseline(root, base, directory);
  if (prior && !existsSync(join(root, baseline))) {
    const output = join(directory, 'missing-baseline');
    writeFileSync(
      output,
      'Released OpenAPI baseline was removed: ' + baseline + '\n',
    );
    throw new CheckFailed(
      'Verify OpenAPI drift and released compatibility',
      1,
      output,
    );
  }
  rt.node('Verify OpenAPI drift and released compatibility', [
    'packages/contract/scripts/openapi.mjs',
    '--check',
    ...(prior ? [prior] : []),
  ]);
}
