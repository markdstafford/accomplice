import { afterEach, expect, test } from 'vitest';
import { createSlackValidator } from './validation.js';
import { requiredUserScopes, requestedUserScopes, setup } from './manifest.js';
import { fakeSlack, pair } from '../test/fake-slack/index.js';

const slack = () => {
  const fixture = fakeSlack(() => 1000);
  cleanup.push(fixture.close);
  return fixture;
};
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
});
const signal = new AbortController().signal;

test('ships the exact manifest and one explanation for each grant', () => {
  const guide = setup();
  expect(guide.manifest).toContain('socket_mode_enabled: true');
  expect(guide.manifest).toContain('token_rotation_enabled: false');
  expect(guide.manifest).not.toContain('    bot:');
  expect(guide.scopeExplanations.map(({ scope }) => scope)).toEqual(
    requestedUserScopes,
  );
  expect(requiredUserScopes).toContain('search:read');
});

test('verifies workspace, user and Socket Mode app with invented credentials', async () => {
  const f = slack();
  const result = await f.validate(pair, { signal });
  expect(result).toMatchObject({
    outcome: 'verified',
    identity: {
      workspaceId: 'TACME',
      workspaceName: 'Acme',
      slackUserId: 'UPRIYA',
      slackUserDisplayName: 'Priya',
      appId: 'AAPPCOMP',
    },
  });
  expect(f.calls).toEqual([
    '/api/auth.test',
    '/api/team.info',
    '/api/users.info',
    '/api/apps.connections.open',
  ]);
  expect(f.state.closed).toBe(1);
  if (result.outcome !== 'verified')
    throw new Error('Expected verified fixture');
  f.state.appId = 'ADIFFERENT';
  expect(await f.validate(pair, { signal, saved: result.identity })).toEqual({
    outcome: 'needs-attention',
    issue: { code: 'workspace-mismatch' },
  });
  expect(f.state.closed).toBe(2);
});

test('checks prefixes before network; distinguishes empty, missing, malformed and insufficient scope headers', async () => {
  const f = slack();
  expect(
    await f.validate(
      { userToken: pair.appToken, appToken: pair.userToken },
      { signal },
    ),
  ).toEqual({
    outcome: 'needs-attention',
    issue: { code: 'wrong-token-type', credentialRole: 'user' },
  });
  expect(f.calls).toEqual([]);
  f.state.scopes = '';
  expect(await f.validate(pair, { signal })).toMatchObject({
    issue: { code: 'missing-scopes', missingScopes: requiredUserScopes },
  });
  for (const header of [undefined, 'team:read,,users:read']) {
    f.state.scopes = header;
    expect(await f.validate(pair, { signal })).toEqual({
      outcome: 'check-deferred',
      notice: { code: 'slack-unreachable' },
    });
  }
  f.state.scopes = requiredUserScopes
    .filter((scope) => scope !== 'search:read')
    .join(',');
  expect(await f.validate(pair, { signal })).toMatchObject({
    issue: { code: 'missing-scopes', missingScopes: ['search:read'] },
  });
  expect(f.state.probes).toBe(0);
});

test('classifies missing app grant, network limit and malformed hello without reflecting raw data', async () => {
  const f = slack();
  f.state.limited = true;
  expect(await f.validate(pair, { signal })).toEqual({
    outcome: 'check-deferred',
    notice: { code: 'slack-unreachable', retryAt: 31000 },
    rateLimited: true,
  });
  f.state.limited = false;
  f.state.appError = 'missing_scope';
  expect(await f.validate(pair, { signal })).toMatchObject({
    outcome: 'needs-attention',
    issue: {
      code: 'missing-scopes',
      credentialRole: 'app',
      missingScopes: ['connections:write'],
    },
  });
  f.state.appError = undefined;
  f.state.hello = { type: 'hello', connection_info: { app_id: pair.appToken } };
  expect(await f.validate(pair, { signal })).toMatchObject({
    outcome: 'check-deferred',
  });
  expect(f.state.closed).toBe(1);
  f.state.hello = undefined;
  f.state.workspaceName = pair.userToken;
  expect(await f.validate(pair, { signal })).toMatchObject({
    outcome: 'check-deferred',
  });
  f.state.url = 'wss-primary.slack.com.evil.invalid/link/?ticket=fixture';
  expect(await f.validate(pair, { signal })).toMatchObject({
    outcome: 'check-deferred',
  });
  expect(f.state.probes).toBe(2);
});

test('keeps the network check bounded and cancels the active transport', async () => {
  const f = slack();
  let canceled = false;
  f.state.beforeAuth = (signal) =>
    new Promise((_, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          canceled = true;
          reject(signal.reason);
        },
        { once: true },
      );
    });
  const validate = createSlackValidator({
    fetch: f.send,
    probe: f.probe,
    timeoutMs: 10,
  });
  expect(await validate(pair, { signal })).toMatchObject({
    outcome: 'check-deferred',
  });
  expect(canceled).toBe(true);
});

test('an observed emoji grant is preserved but omitting it still verifies', async () => {
  const f = slack();
  f.state.scopes = requestedUserScopes.join(',');
  const granted = await f.validate(pair, { signal });
  expect(granted).toMatchObject({
    outcome: 'verified',
    identity: { grantedScopes: requestedUserScopes },
  });
  f.state.scopes = requiredUserScopes.join(',');
  expect(await f.validate(pair, { signal })).toMatchObject({
    outcome: 'verified',
    identity: { grantedScopes: requiredUserScopes },
  });
  expect(requiredUserScopes).not.toContain('emoji:read');
});
