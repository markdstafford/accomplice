import WebSocket from 'ws';
import {
  slackIdentity,
  scopeList,
  type AccessIssue,
  type SlackCheck,
  type SlackIdentity,
} from '@accomplice/contract';
import { requiredUserScopes } from './manifest.js';

export interface CredentialPair {
  userToken: string;
  appToken: string;
}
type Role = NonNullable<AccessIssue['credentialRole']>;
type Method =
  'auth.test' | 'team.info' | 'users.info' | 'apps.connections.open';
export type SlackValidator = (
  tokens: CredentialPair,
  check: { saved?: SlackIdentity; signal: AbortSignal },
) => Promise<SlackCheck>;

const maximum = 64 * 1024;
const documentedHosts = new Set([
  'wss.slack.com',
  'wss-primary.slack.com',
  'wss-backup.slack.com',
]);
export function socketModeUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 8192) return;
  try {
    const url = new URL(value);
    return url.protocol === 'wss:' &&
      documentedHosts.has(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname === '/link/'
      ? url
      : undefined;
  } catch {
    return;
  }
}
const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function probe(url: URL, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, {
      followRedirects: false,
      maxPayload: maximum,
      perMessageDeflate: false,
    });
    let settled = false;
    function finish(value?: unknown) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      socket.terminate();
      if (value === undefined)
        reject(new Error('Slack probe did not complete'));
      else resolve(value);
    }
    const abort = () => finish();
    socket.on('error', abort); // Also absorb the final transport error on termination.
    socket.once('close', abort);
    socket.once('message', (data, binary) => {
      try {
        finish(binary ? undefined : JSON.parse(data.toString()));
      } catch {
        finish();
      }
    });
    signal.addEventListener('abort', abort, { once: true });
  });
}

type Failure = Exclude<SlackCheck, { outcome: 'verified' }>;
class CheckFailed {
  constructor(readonly result: Failure) {}
}
const deferred = (rateLimited = false, retryAt?: number): Failure => ({
  outcome: 'check-deferred',
  notice: {
    code: 'slack-unreachable',
    ...(retryAt === undefined ? {} : { retryAt }),
  },
  ...(rateLimited ? { rateLimited } : {}),
});
function attention(
  code: AccessIssue['code'],
  credentialRole?: Role,
  missingScopes?: string[],
): never {
  throw new CheckFailed({
    outcome: 'needs-attention',
    issue: {
      code,
      ...(credentialRole ? { credentialRole } : {}),
      ...(missingScopes ? { missingScopes } : {}),
    },
  });
}
function inconclusive(): never {
  throw new CheckFailed(deferred());
}

function slackError(
  error: unknown,
  role: Role,
  saved: boolean,
  needed: unknown,
): never {
  switch (error) {
    case 'invalid_auth':
      return attention(saved ? 'token-revoked' : 'invalid-token', role);
    case 'invalid_token':
    case 'not_authed':
      return attention('invalid-token', role);
    case 'account_inactive':
    case 'token_expired':
    case 'token_revoked':
      return attention('token-revoked', role);
    case 'not_allowed_token_type':
    case 'invalid_token_type':
      return attention('wrong-token-type', role);
    case 'socket_mode_disabled':
      return attention('socket-mode-disabled', 'app');
    case 'missing_scope':
      if (role === 'app')
        return attention('missing-scopes', 'app', ['connections:write']);
      if (typeof needed === 'string') {
        const scopes = needed.split(',').map((scope) => scope.trim());
        const known = requiredUserScopes.filter((scope) =>
          scopes.includes(scope),
        );
        if (known.length) return attention('missing-scopes', 'user', known);
      }
      return inconclusive();
    default:
      return inconclusive();
  }
}

async function body(response: Response): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) return inconclusive();
  try {
    let size = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) return inconclusive();
      chunks.push(value);
    }
    return object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function retryDeadline(header: string | null, now: number): number | undefined {
  if (header === null || !/^\d+$/.test(header)) return;
  const result = now + Number(header) * 1000;
  return Number.isSafeInteger(result) && result <= 8.64e15 ? result : undefined;
}

function grants(header: string | null) {
  if (header === null) return inconclusive();
  const values =
    header === '' ? [] : header.split(',').map((scope) => scope.trim());
  const parsed = scopeList.safeParse([...new Set(values)].sort());
  if (!parsed.success) return inconclusive();
  const missing = requiredUserScopes.filter(
    (scope) => !parsed.data.includes(scope),
  );
  if (missing.length) return attention('missing-scopes', 'user', missing);
  return parsed.data;
}

function label(...values: unknown[]) {
  return values.find(
    (value): value is string =>
      typeof value === 'string' &&
      value.length <= 256 &&
      value.trim().length > 0,
  );
}

// Injection is composition-only; no URL or timeout is configurable by service settings.
export function createSlackValidator(
  options: {
    fetch?: typeof fetch;
    probe?: typeof probe;
    now?: () => number;
    timeoutMs?: number;
  } = {},
): SlackValidator {
  const send = options.fetch ?? fetch;
  const open = options.probe ?? probe;
  const now = options.now ?? Date.now;
  return async (tokens, { saved, signal: stop }) => {
    const signal = AbortSignal.any([
      stop,
      AbortSignal.timeout(options.timeoutMs ?? 12_000),
    ]);
    async function call(
      method: Method,
      role: Role,
      form?: Record<string, string>,
      allowMissingUser = false,
    ) {
      const response = await send('https://slack.com/api/' + method, {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: {
          authorization:
            'Bearer ' + (role === 'user' ? tokens.userToken : tokens.appToken),
          'content-type': 'application/x-www-form-urlencoded',
        },
        ...(form ? { body: new URLSearchParams(form) } : {}),
      });
      if (response.status === 429) {
        void response.body?.cancel().catch(() => {});
        throw new CheckFailed(
          deferred(
            true,
            retryDeadline(response.headers.get('retry-after'), now()),
          ),
        );
      }
      if (response.status >= 500) {
        void response.body?.cancel().catch(() => {});
        return inconclusive();
      }
      const data = await body(response);
      if (data.ok !== true) {
        if (data.ok !== false) return inconclusive();
        if (data.error === 'ratelimited')
          throw new CheckFailed(
            deferred(
              true,
              retryDeadline(response.headers.get('retry-after'), now()),
            ),
          );
        if (allowMissingUser && data.error === 'user_not_found')
          return { data: {}, headers: response.headers };
        return slackError(data.error, role, saved !== undefined, data.needed);
      }
      if (!response.ok) return inconclusive();
      return { data, headers: response.headers };
    }
    try {
      if (!tokens.userToken.startsWith('xoxp-'))
        attention('wrong-token-type', 'user');
      if (!tokens.appToken.startsWith('xapp-'))
        attention('wrong-token-type', 'app');
      // Invalid header bytes must not turn into raw exceptions or reflected upstream data.
      for (const [role, token] of [
        ['user', tokens.userToken],
        ['app', tokens.appToken],
      ] as const)
        if (!/^[\x21-\x7e]+$/.test(token)) attention('invalid-token', role);
      const auth = await call('auth.test', 'user');
      const { team_id: workspaceId, user_id: slackUserId } = auth.data;
      if (
        typeof workspaceId !== 'string' ||
        !/^T[A-Z0-9]+$/.test(workspaceId) ||
        typeof slackUserId !== 'string' ||
        !/^[UW][A-Z0-9]+$/.test(slackUserId)
      )
        return inconclusive();
      if (
        saved &&
        (saved.workspaceId !== workspaceId || saved.slackUserId !== slackUserId)
      )
        attention('workspace-mismatch');
      const grantedScopes = grants(auth.headers.get('x-oauth-scopes'));
      const team = object(
        (await call('team.info', 'user', { team: workspaceId })).data.team,
      );
      if (typeof team.id !== 'string') return inconclusive();
      if (team.id !== workspaceId) attention('workspace-mismatch');
      let slackUserDisplayName = saved?.slackUserDisplayName ?? null;
      if (!saved) {
        const user = object(
          (await call('users.info', 'user', { user: slackUserId }, true)).data
            .user,
        );
        if (user.id !== undefined && user.id !== slackUserId)
          attention('workspace-mismatch');
        const profile = object(user.profile);
        slackUserDisplayName =
          label(
            profile.display_name,
            profile.real_name,
            user.real_name,
            user.name,
            auth.data.user,
          ) ?? null;
      }
      const connect = (await call('apps.connections.open', 'app')).data;
      const url = socketModeUrl(connect.url);
      if (!url) return inconclusive();
      const hello = object(await open(url, signal));
      signal.throwIfAborted();
      const info = object(hello.connection_info);
      const appId = info.app_id;
      if (
        hello.type !== 'hello' ||
        typeof appId !== 'string' ||
        !/^A[A-Z0-9]+$/.test(appId)
      )
        return inconclusive();
      if (
        (saved && appId !== saved.appId) ||
        (typeof auth.data.app_id === 'string' && auth.data.app_id !== appId) ||
        (typeof connect.app_id === 'string' && connect.app_id !== appId) ||
        (typeof connect.team_id === 'string' &&
          connect.team_id !== workspaceId) ||
        (typeof info.team_id === 'string' && info.team_id !== workspaceId)
      )
        attention('workspace-mismatch');
      const identity = slackIdentity.safeParse({
        workspaceId,
        workspaceName: team.name,
        workspaceDomain: team.domain,
        slackUserId,
        slackUserDisplayName,
        appId,
        grantedScopes,
      });
      if (!identity.success) return inconclusive();
      // The upstream can echo bytes (even in labels and scopes); never publish them.
      const serialized = JSON.stringify(identity.data);
      if (
        /xoxp-|xapp-|wss:\/\//i.test(serialized) ||
        Object.values(identity.data)
          .flat()
          .some(
            (value) =>
              typeof value === 'string' &&
              (value.includes(tokens.userToken) ||
                value.includes(tokens.appToken)),
          )
      )
        return inconclusive();
      return { outcome: 'verified', identity: identity.data };
    } catch (error) {
      return error instanceof CheckFailed ? error.result : deferred();
    }
  };
}
