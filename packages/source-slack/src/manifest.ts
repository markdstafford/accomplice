import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { scopeList, slackCreateAppUrl, slackSetup } from '@accomplice/contract';

// The manifest lives beside src/ and dist/ in the service's workspace dependency.
const manifest = readFileSync(
  new URL('../manifest/slack-app-manifest.yaml', import.meta.url),
  'utf8',
);
const descriptions = JSON.parse(
  readFileSync(
    new URL('../manifest/scope-explanations.json', import.meta.url),
    'utf8',
  ),
) as Record<string, unknown>;
const document = parse(manifest) as {
  oauth_config: { scopes: { user: string[] } };
};
export const emojiScope = 'emoji:read';
export const optionalUserScopes: readonly string[] = Object.freeze([
  emojiScope,
]);
export const requestedUserScopes = Object.freeze(
  scopeList.parse([...document.oauth_config.scopes.user].sort()),
);
export const requiredUserScopes = Object.freeze(
  requestedUserScopes.filter((scope) => !optionalUserScopes.includes(scope)),
);
export const setup = () =>
  slackSetup.parse({
    manifest,
    createAppUrl: slackCreateAppUrl,
    scopeExplanations: requestedUserScopes.map((scope) => ({
      scope,
      description: descriptions[scope],
    })),
  });
