import Fastify from 'fastify';
import { requiredUserScopes } from '../../src/manifest.js';
import { createSlackValidator } from '../../src/validation.js';

export const pair = {
  userToken: 'xoxp-invented-Priya-user',
  appToken: 'xapp-invented-Acme-connection',
};

export function fakeSlack(now?: () => number) {
  const app = Fastify({ logger: false });
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_req, form, done) => done(null, new URLSearchParams(String(form))),
  );
  const calls: string[] = [];
  const state = {
    workspaceId: 'TACME',
    teamId: undefined as string | undefined,
    userId: 'UPRIYA',
    appId: 'AAPPCOMP',
    userName: 'Priya',
    workspaceName: 'Acme',
    domain: 'acme',
    scopes: requiredUserScopes.join(',') as string | undefined,
    userError: undefined as string | undefined,
    appError: undefined as string | undefined,
    limited: false,
    retryAfter: '30' as string | undefined,
    down: false,
    url: 'wss-primary.slack.com/link/?ticket=fake-ephemeral-ticket',
    hello: undefined as unknown,
    userInfoError: undefined as string | undefined,
    beforeAuth: undefined as
      ((signal: AbortSignal) => Promise<void>) | undefined,
    probes: 0,
    closed: 0,
  };
  app.post('/api/auth.test', (request, reply) => {
    if (!request.headers.authorization?.startsWith('Bearer xoxp-'))
      return { ok: false, error: 'not_allowed_token_type' };
    if (state.limited) {
      if (state.retryAfter !== undefined)
        reply.header('retry-after', state.retryAfter);
      return reply.code(429).send({ ok: false, error: 'ratelimited' });
    }
    if (state.down) return reply.code(502).send({ ok: false });
    if (state.userError) return { ok: false, error: state.userError };
    if (state.scopes !== undefined)
      reply.header('x-oauth-scopes', state.scopes);
    return { ok: true, team_id: state.workspaceId, user_id: state.userId };
  });
  app.post('/api/team.info', () => ({
    ok: true,
    team: {
      id: state.teamId ?? state.workspaceId,
      name: state.workspaceName,
      domain: state.domain,
    },
  }));
  app.post('/api/users.info', () =>
    state.userInfoError
      ? { ok: false, error: state.userInfoError }
      : {
          ok: true,
          user: { id: state.userId, profile: { display_name: state.userName } },
        },
  );
  app.post('/api/apps.connections.open', (request) => {
    if (!request.headers.authorization?.startsWith('Bearer xapp-'))
      return { ok: false, error: 'not_allowed_token_type' };
    return state.appError
      ? { ok: false, error: state.appError }
      : { ok: true, url: 'wss://' + state.url };
  });

  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://slack.com' || init?.redirect !== 'error')
      throw new Error('Unsafe Slack request');
    calls.push(url.pathname);
    if (url.pathname === '/api/auth.test' && state.beforeAuth)
      await state.beforeAuth(init.signal!);
    init.signal!.throwIfAborted();
    const result = await app.inject({
      method: 'POST',
      url: url.pathname,
      headers: Object.fromEntries(new Headers(init?.headers)),
      ...(init?.body ? { payload: String(init.body) } : {}),
    });
    return new Response(result.body, {
      status: result.statusCode,
      headers: new Headers(result.headers as Record<string, string>),
    });
  };
  const probe = async (url: URL, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (url.pathname !== '/link/')
      throw new Error('Unexpected probe destination');
    state.probes++;
    try {
      return (
        state.hello ?? {
          type: 'hello',
          connection_info: { app_id: state.appId },
        }
      );
    } finally {
      state.closed++;
    }
  };

  return {
    state,
    calls,
    send,
    probe,
    validate: createSlackValidator({
      fetch: send,
      probe,
      ...(now ? { now } : {}),
    }),
    close: () => app.close(),
  };
}
