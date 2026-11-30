import { expect, test } from 'vitest';
import { lifecycleAccessIssue } from './lifecycle.js';

test('only attributes lifecycle loss to the matching app, workspace and affected authorization', () => {
  const saved = {
    appId: 'AAPPCOMP',
    workspaceId: 'TACME',
    slackUserId: 'UPRIYA',
  };
  const envelope = {
    type: 'event_callback',
    api_app_id: saved.appId,
    team_id: saved.workspaceId,
  };
  const uninstalled = { ...envelope, event: { type: 'app_uninstalled' } };
  const revoked = {
    ...envelope,
    event: { type: 'tokens_revoked', tokens: { oauth: ['UPRIYA'], bot: [] } },
  };
  expect(lifecycleAccessIssue(uninstalled, saved)).toEqual({
    code: 'token-revoked',
  });
  expect(lifecycleAccessIssue(revoked, saved)).toEqual({
    code: 'token-revoked',
    credentialRole: 'user',
  });
  expect(
    lifecycleAccessIssue({ ...uninstalled, api_app_id: 'AOTHER' }, saved),
  ).toBeNull();
  expect(
    lifecycleAccessIssue({ ...uninstalled, team_id: undefined }, saved),
  ).toBeNull();
  expect(
    lifecycleAccessIssue(
      {
        ...revoked,
        event: {
          ...revoked.event,
          tokens: { bot: ['UPRIYA'], oauth: ['UOTHER'] },
        },
      },
      saved,
    ),
  ).toBeNull();
});
