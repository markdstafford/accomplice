import Fastify from 'fastify';
import type { ReadMethod } from '../../src/read.js';
import type { syntheticHistory } from '../fixtures/history.js';
type Override = { status?: number; retryAfter?: string; body: unknown };
const readMethods: ReadMethod[] = [
  'team.profile.get',
  'users.profile.get',
  'users.conversations',
  'users.list',
  'search.messages',
  'bots.info',
  'conversations.history',
  'conversations.replies',
];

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
  const historyCalls: { method: ReadMethod; params: Record<string, string> }[] =
    [];
  const history: {
    workspace?: ReturnType<typeof syntheticHistory>;
    search?: readonly unknown[];
    override?: (
      method: ReadMethod,
      form: URLSearchParams,
    ) => Override | undefined;
  } = {};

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

  for (const method of readMethods)
    app.post('/api/' + method, (request, reply) => {
      if (!request.headers.authorization?.startsWith('Bearer xoxp-'))
        return { ok: false, error: 'not_allowed_token_type' };
      const form = request.body as URLSearchParams;
      historyCalls.push({ method, params: Object.fromEntries(form) });
      const override = history.override?.(method, form);
      if (override) {
        if (override.retryAfter !== undefined)
          reply.header('retry-after', override.retryAfter);
        return reply.code(override.status ?? 200).send(override.body);
      }
      const fixture = history.workspace;
      const cursor = form.get('cursor') ?? '';
      const offset = cursor === '' ? 0 : Number(cursor.replace(/^P/, ''));
      if (!/^(?:P[1-9][0-9]*)?$/.test(cursor) || !Number.isSafeInteger(offset))
        return { ok: false, error: 'invalid_cursor' };
      function paginate(key: string, rows: readonly unknown[], limit: number) {
        const page = rows.slice(offset, offset + limit);
        const next = offset + limit < rows.length ? 'P' + (offset + limit) : '';
        return {
          ok: true,
          [key]: page,
          has_more: !!next,
          response_metadata: { next_cursor: next },
        };
      }
      switch (method) {
        case 'team.profile.get':
          return { ok: true, profile: { fields: [] } };
        case 'users.profile.get':
          return { ok: true, profile: {} };

        case 'users.conversations': {
          const types = form.get('types')?.split(',') ?? [];
          if (
            form.get('user') !== state.userId ||
            !types.length ||
            types.some(
              (type) =>
                !['im', 'mpim', 'private_channel', 'public_channel'].includes(
                  type,
                ),
            ) ||
            form.get('exclude_archived') !== 'false'
          )
            return { ok: false, error: 'invalid_arguments' };
          return paginate(
            'channels',
            (fixture?.places ?? []).filter((raw) =>
              types.includes(
                raw.is_im
                  ? 'im'
                  : raw.is_mpim
                    ? 'mpim'
                    : raw.is_private
                      ? 'private_channel'
                      : 'public_channel',
              ),
            ),
            4,
          );
        }
        case 'search.messages': {
          const page = Number(form.get('page'));
          const matches = history.search ?? [];
          return {
            ok: true,
            messages: {
              matches: matches.slice((page - 1) * 2, page * 2),
              pagination: { page, page_count: Math.ceil(matches.length / 2) },
            },
          };
        }
        case 'users.list':
          return paginate('members', fixture?.members ?? [], 2);
        case 'bots.info': {
          const bot = fixture?.bots.find((bot) => bot.id === form.get('bot'));
          return bot
            ? { ok: true, bot }
            : { ok: false, error: 'bot_not_found' };
        }
        case 'conversations.history': {
          const rows = fixture?.messages.get(form.get('channel')!);
          if (!rows) return { ok: false, error: 'channel_not_found' };
          const oldest = Number(form.get('oldest'));
          const latest = Number(form.get('latest'));
          return paginate(
            'messages',
            rows.filter(
              ({ ts }) => Number(ts) >= oldest && Number(ts) <= latest,
            ),
            3,
          );
        }
        case 'conversations.replies': {
          const rows = fixture?.threads.get(
            form.get('channel') + '/' + form.get('ts'),
          );
          return rows
            ? paginate(
                'messages',
                rows.filter(
                  (row) =>
                    row.ts === form.get('ts') ||
                    !form.has('oldest') ||
                    (Number(row.ts) >= Number(form.get('oldest')) &&
                      Number(row.ts) <= Number(form.get('latest'))),
                ),
                2,
              )
            : { ok: false, error: 'thread_not_found' };
        }
      }
    });
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://slack.com' || init?.redirect !== 'error')
      throw new Error('Unsafe Slack request');
    if (!readMethods.some((method) => url.pathname === '/api/' + method))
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
    history,
    historyCalls,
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
