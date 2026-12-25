import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const files = new Set([
  '.github/workflows/ci.yml',
  '.node-version',
  '.npmrc',
  'nx.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tools/build-mac-bundle.mjs',
  'apps/service/package.json',
  'apps/service/src/installed.ts',
  'apps/service/src/boot.ts',
  'apps/service/src/database-client.ts',
  'apps/service/src/database-worker.ts',
  'packages/embeddings/package.json',
  'packages/store/package.json',
  'packages/store/build-keychain.mjs',
  'packages/store/src/installed-keychain-helper.m',
]);

// Static verification exercises the staged store on fresh and upgraded databases.
// Keep unfamiliar migration assets on the signed-image path.
const checkedMigration =
  /^packages\/store\/migrations\/(?:\d+_[\w-]+\.sql|meta\/(?:_journal|\d+_snapshot)\.json)$/;

export function affectsPackage(paths) {
  // Do not rely on a replacement check being edited in the same change.
  if (
    paths.some((path) => checkedMigration.test(path)) &&
    paths.some((path) => path.startsWith('tools/verify/'))
  )
    return true;
  return paths.some(
    (path) =>
      files.has(path) ||
      (path.startsWith('packages/store/migrations/') &&
        !checkedMigration.test(path)) ||
      /^(?:tools\/(?:mac|service)|apps\/mac\/src-tauri)\//.test(path) ||
      /^packages\/(?:store|embeddings)\/.*\.(?:c|cc|cpp|h|hpp|m|mm|rs|gyp|node|dylib|so)$/.test(
        path,
      ),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) throw new Error('Expected package comparison SHAs');
  const paths = execFileSync(
    'git',
    ['diff', '--name-only', '--no-renames', '-z', base, head, '--'],
    { encoding: 'utf8' },
  ).split('\0');
  console.log(affectsPackage(paths));
}
