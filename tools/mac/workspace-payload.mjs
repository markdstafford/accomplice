import { cpSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';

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

// Keep platform-independent staging shared with the verification fixture.
// Native compilation and signing still belong to the arm64 bundle worker.
export function stageWorkspacePayload(from, to, pkg) {
  copyWorkspaceDist(join(from, 'dist'), join(to, 'dist'));
  for (const entry of pkg.files ?? []) {
    if (entry !== 'dist' && existsSync(join(from, entry)))
      cpSync(join(from, entry), join(to, entry), {
        recursive: true,
        dereference: true,
        filter: isOwnRuntimeFile,
      });
  }
  if (pkg.name === '@accomplice/store')
    cpSync(join(from, 'migrations'), join(to, 'migrations'), {
      recursive: true,
      dereference: true,
      filter: (file) => !/\/\d+_snapshot\.json$/.test(file),
    });
}
