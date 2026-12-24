import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  runtimeImports,
  undeclaredRuntimeImports,
} from './runtime-dependencies.mjs';

test('shipped packages declare everything they import at runtime', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const { shipped, problems } = undeclaredRuntimeImports(root);
  assert.deepEqual(problems, []);
  assert.ok(shipped.includes(join(root, 'packages/attention')));
});

test('type-only, relative and built-in imports are not runtime imports', () => {
  assert.deepEqual(
    runtimeImports(`
      import type { A } from 'type-only';
      export type { B } from 'type-only-export';
      import { readFile } from 'node:fs/promises';
      import { local } from './local.js';
      type C = import('type-query').C;
      // import 'commented';
    `),
    [],
  );
  assert.deepEqual(
    runtimeImports(`
      import { a, type A } from 'named';
      import 'side-effect';
      export { b } from 'exported';
      const c = async () => await import('dynamic');
      const d = require.resolve('resolved');
      const e = createRequire(import.meta.url).resolve('also-resolved');
    `).sort(),
    [
      'also-resolved',
      'dynamic',
      'exported',
      'named',
      'resolved',
      'side-effect',
    ],
  );
});

test('a development dependency does not satisfy a runtime import', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-dependencies-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof content === 'string' ? content : JSON.stringify(content),
    );
  };
  write('apps/service/package.json', {
    name: '@x/service',
    dependencies: { '@x/a': '*' },
  });
  write('apps/service/src/index.ts', `import '@x/a/part';`);
  write('packages/b/package.json', { name: '@x/b' });
  write('packages/b/src/index.ts', 'export const b = 1;');
  write('packages/unshipped/package.json', { name: '@x/unshipped' });
  write('packages/unshipped/src/index.ts', `import 'undeclared';`);
  const a = (dependencies) =>
    write('packages/a/package.json', { name: '@x/a', ...dependencies });
  write('packages/a/src/index.ts', `import { b } from '@x/b'; void b;`);
  write('packages/a/src/index.test.ts', `import 'test-only';`);
  write('packages/a/src/helper.test-support.ts', `import 'test-only';`);

  a({ devDependencies: { '@x/b': '*' } });
  assert.deepEqual(undeclaredRuntimeImports(root).problems, [
    '@x/a imports @x/b at runtime but does not list it in dependencies: packages/a/src/index.ts',
  ]);
  a({ dependencies: { '@x/b': '*' } });
  assert.deepEqual(undeclaredRuntimeImports(root).problems, []);
});
