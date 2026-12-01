import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const workspace = fileURLToPath(new URL('../../', import.meta.url));
export const clientAppTags = ['type:app', 'scope:client', 'purpose:client-app'];

export function isClientApp(project) {
  if (!project) return false;
  const file = resolve(project, 'project.json');
  if (!existsSync(file)) return false;
  const { tags } = JSON.parse(readFileSync(file, 'utf8'));
  return clientAppTags.every((tag) => tags?.includes(tag));
}

export function clientAppGlobs() {
  return readdirSync(resolve(workspace, 'apps'), { withFileTypes: true })
    .filter(
      (app) =>
        app.isDirectory() && isClientApp(resolve(workspace, 'apps', app.name)),
    )
    .map((app) => `apps/${app.name}/**`);
}
