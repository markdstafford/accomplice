import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const testFile = /\.(?:test|test-support)\.[cm]?tsx?$/;
const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8'));

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__boundary_fixtures__' ? [] : sources(path);
    return /\.[cm]?tsx?$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts') &&
      !testFile.test(entry.name)
      ? [path]
      : [];
  });
}

// Read imports from the emitted JavaScript, so TypeScript decides which ones
// are only types. The workspace builds with the same verbatimModuleSyntax rule.
export function runtimeImports(source, fileName = 'source.ts') {
  const { outputText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      verbatimModuleSyntax: true,
    },
  });
  return [
    ...ts
      .preProcessFile(outputText, true, true)
      .importedFiles.map((file) => file.fileName),
    // The service finds sqlite-vec and the Claude SDK this way.
    ...Array.from(
      outputText.matchAll(
        /(?:\brequire|\bcreateRequire\([^)]*\))\.resolve\(\s*['"]([^'"]+)/g,
      ),
      (match) => match[1],
    ),
  ].filter((name) => !/^[./#]/.test(name) && !isBuiltin(name));
}

const packageName = (specifier) =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');

// The packaged service stages exactly what these manifests declare, starting
// from the app. A development dependency works in the workspace but is absent
// there, so the service stops at startup with ERR_MODULE_NOT_FOUND (#218).
export function undeclaredRuntimeImports(root) {
  const workspace = new Map(
    readdirSync(join(root, 'packages'))
      .map((name) => join(root, 'packages', name))
      .filter((dir) => existsSync(join(dir, 'package.json')))
      .map((dir) => [readJSON(join(dir, 'package.json')).name, dir]),
  );
  const shipped = new Set([join(root, 'apps/service')]);
  const problems = [];
  for (const dir of shipped) {
    const pkg = readJSON(join(dir, 'package.json'));
    // The bundle also installs optional and peer dependencies.
    const declared = new Set(
      Object.keys({
        ...pkg.peerDependencies,
        ...pkg.optionalDependencies,
        ...pkg.dependencies,
      }),
    );
    for (const name of declared)
      if (workspace.has(name)) shipped.add(workspace.get(name));
    const missing = new Map();
    for (const file of sources(join(dir, 'src'))) {
      for (const specifier of runtimeImports(
        readFileSync(file, 'utf8'),
        file,
      )) {
        const name = packageName(specifier);
        if (name === pkg.name || declared.has(name)) continue;
        if (!missing.has(name)) missing.set(name, new Set());
        missing.get(name).add(file.slice(root.length).replace(/^\//, ''));
      }
    }
    for (const [name, files] of missing)
      problems.push(
        `${pkg.name} imports ${name} at runtime but does not list it in dependencies: ${[...files].join(', ')}`,
      );
  }
  return { shipped: [...shipped], problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { shipped, problems } = undeclaredRuntimeImports(
    process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url)),
  );
  for (const problem of problems) console.error(problem);
  console.log(
    `Checked ${shipped.length} shipped packages: ${problems.length} undeclared runtime imports.`,
  );
  if (problems.length) process.exitCode = 1;
}
