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
  'packages/embeddings/package.json',
  'packages/store/package.json',
  'packages/store/build-keychain.mjs',
  'packages/store/src/keychain-helper.m',
]);

export function affectsPackage(paths) {
  return paths.some(
    (path) =>
      files.has(path) ||
      /^(?:tools\/(?:mac|service)|apps\/mac\/src-tauri|packages\/store\/migrations)\//.test(
        path,
      ) ||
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
