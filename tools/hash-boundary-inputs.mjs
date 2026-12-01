import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.argv[2];
if (!['metadata', 'sources'].includes(mode)) {
  throw new Error('Expected the metadata or sources input group.');
}

const hash = createHash('sha256');

function add(path) {
  if (!existsSync(join(root, path))) return;
  const contentHash = createHash('sha256')
    .update(readFileSync(join(root, path)))
    .digest('hex');
  hash.update(JSON.stringify([path, contentHash]));
}

function entries(path) {
  if (!existsSync(join(root, path))) return [];
  return readdirSync(join(root, path), { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

function addSources(dir) {
  for (const entry of entries(dir)) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) addSources(path);
    else if (entry.isFile() && /\.(ts|tsx|ts\.fixture|css)$/.test(entry.name))
      add(path);
  }
}

// Nx 21 treats {workspaceRoot} globs as non-project files when hashing a
// task. Read cross-project inputs explicitly without adding graph edges.
for (const folder of ['apps', 'packages', 'tools']) {
  for (const entry of entries(folder)) {
    if (!entry.isDirectory()) continue;
    const project = `${folder}/${entry.name}`;
    if (mode === 'metadata') {
      add(`${project}/project.json`);
      add(`${project}/package.json`);
    } else if (folder !== 'tools') {
      addSources(`${project}/src`);
    }
  }
}

if (mode === 'metadata') {
  for (const entry of entries('tools/style-policy')) {
    if (entry.isFile()) add(`tools/style-policy/${entry.name}`);
  }
}

console.log(hash.digest('hex'));
