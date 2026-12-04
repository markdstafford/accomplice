import { cpSync } from 'node:fs';
import { basename } from 'node:path';

// Workspace filenames (including coverage.js and fixtures.js) are not
// third-party folder names. Exclude only known non-runtime artifacts.
export function isOwnRuntimeFile(path) {
  const name = basename(path);
  return (
    name !== 'node_modules' &&
    !/\.(?:map|d\.ts|gguf|metar)$/.test(name) &&
    !/\.test-support\./.test(name)
  );
}

export function copyWorkspaceDist(from, to) {
  cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (path) =>
      isOwnRuntimeFile(path) &&
      !/^(?:development|(?:ai|job|participant)-fixture)\.(?:js|json)$/.test(
        basename(path),
      ),
  });
}
