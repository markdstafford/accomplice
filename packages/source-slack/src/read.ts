import { compareTime, exactTime } from '@accomplice/sources';
import { z } from 'zod';
import type { AccessIssue } from '@accomplice/contract';
import { requiredUserScopes } from './manifest.js';
import { parseEmojiReply, emojiMap } from './emoji-catalog.js';
import { slackContentFields, slackFileContent } from './message-content.js';

export const slackId = z.string().regex(/^[A-Z][A-Z0-9]{0,63}$/);
export const domain = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const cursor = z
  .string()
  .max(2048)
  .regex(/^[\x21-\x7e]*$/);
export const memberTypes = [
  'im',
  'mpim',
  'private_channel',
  'public_channel',
] as const;
export type SlackMemberType = (typeof memberTypes)[number];
const reconciliation = { reconciliation: z.literal(true).optional() };
const bounds = { oldest: exactTime, latest: exactTime };
const withCursor = { cursor };
export const slackReadRequest = z
  .discriminatedUnion('method', [
    z.strictObject({
      method: z.literal('users.conversations'),
      user: slackId,
      memberType: z.enum(memberTypes).optional(),
      ...reconciliation,
      ...withCursor,
    }),
    z.strictObject({
      method: z.literal('search.messages'),
      after: z.iso.date(),
      before: z.iso.date(),
      page: z.int().min(1).max(100),
    }),
    z.strictObject({ method: z.literal('emoji.list') }),
    z.strictObject({ method: z.literal('team.profile.get') }),
    z.strictObject({ method: z.literal('users.profile.get'), user: slackId }),
    z.strictObject({ method: z.literal('users.list'), ...withCursor }),
    z.strictObject({ method: z.literal('bots.info'), bot: slackId }),
    z.strictObject({
      method: z.literal('conversations.history'),
      channel: slackId,
      ...bounds,
      ...reconciliation,
      ...withCursor,
    }),
    z.strictObject({
      method: z.literal('conversations.replies'),
      channel: slackId,
      ts: exactTime,
      at: exactTime.optional(),
      interval: z.strictObject(bounds).optional(),
      ...reconciliation,
      ...withCursor,
    }),
  ])
  .refine((r) => {
    const ordered = ({ oldest, latest }: { oldest: string; latest: string }) =>
      exactTime.safeParse(oldest).success &&
      exactTime.safeParse(latest).success &&
      compareTime(oldest, latest) <= 0;
    if (r.method === 'conversations.history') return ordered(r);
    if (r.method === 'conversations.replies' && r.interval)
      return r.at === undefined && ordered(r.interval);
    return true;
  });
export type SlackReadRequest = z.infer<typeof slackReadRequest>;
export type ContentReadRequest = Exclude<
  SlackReadRequest,
  { method: 'emoji.list' }
>;
export type ReadMethod = ContentReadRequest['method'];

const title = z.string().max(65536);
export const slackPlace = z
  .object({
    id: slackId,
    name: title.optional(),
    is_channel: z.boolean().optional(),
    is_group: z.boolean().optional(),
    is_private: z.boolean().optional(),
    is_im: z.boolean().optional(),
    user: slackId.optional(),
    is_mpim: z.boolean().optional(),
    is_member: z.boolean().optional(),
    is_archived: z.boolean().optional(),
    is_ext_shared: z.boolean().optional().catch(undefined),
  })
  .refine(
    (p) =>
      !!(p.is_channel || p.is_group || p.is_private || p.is_im || p.is_mpim),
  );
const profileFields = z
  .record(slackId, z.object({ value: title.nullable().optional() }))
  .refine((fields) => Object.keys(fields).length <= 1000);
const profileDisplay = {
  display_name: title.nullable().optional(),
  real_name: title.nullable().optional(),
  image_192: z.string().max(8192).nullable().optional(),
};
const slackProfile = z.object({
  ...profileDisplay,
  fields: z
    .union([profileFields, z.tuple([])])
    .nullable()
    .optional(),
});
const directoryField = z.object({
  id: slackId,
  label: title,
  type: z.string().max(64),
});
export const slackMember = z.object({
  id: slackId,
  name: title.optional(),
  real_name: title.optional(),
  team_id: slackId.optional(),
  deleted: z.boolean().optional(),
  is_bot: z.boolean().optional(),
  is_app_user: z.boolean().optional(),
  profile: z
    .object({
      ...profileDisplay,
      email: z.string().max(320).optional(),
      team: slackId.optional(),
      bot_id: slackId.optional(),
      app_id: slackId.optional(),
      fields: slackProfile.shape.fields,
    })
    .optional(),
});
export const slackBot = z.object({
  id: slackId,
  name: title.optional(),
  app_id: slackId.optional(),
  user_id: slackId.optional(),
  deleted: z.boolean().optional(),
  team_id: slackId.optional(),
});
const fields = z.object({
  ...slackContentFields,
  type: z.literal('message').optional(),
  channel: slackId.optional(),
  ts: exactTime,
  thread_ts: exactTime.optional(),
  text: title.optional(),
  user: slackId.optional(),
  bot_id: slackId.optional(),
  app_id: slackId.optional(),
  subtype: z.string().max(64).optional(),
  name: title.optional(),
  topic: title.optional(),
  purpose: title.optional(),
  edited: z.object({ ts: exactTime }).optional(),
  reply_count: z.int().nonnegative().optional(),
  latest_reply: exactTime.optional(),
  reactions: z
    .array(
      z.object({
        name: z.string().min(1).max(512),
        count: z.int().nonnegative(),
        users: z.array(slackId).max(2000).optional(),
      }),
    )
    .max(2000)
    .optional(),
  files: z
    .array(z.object({ name: title.optional(), ...slackFileContent }))
    .max(2000)
    .optional(),
  // Only explicit native identifiers on the relay are interpreted; no generic profile or attachment data.
  metadata: z
    .object({
      event_type: z.literal('amp_event'),
      event_payload: z.object({
        thread_id: z.string().min(1).max(128),
        event_id: z
          .string()
          .min(1)
          .max(128)
          .regex(/^[\w.-]+$/),
      }),
    })
    .optional()
    .catch(undefined),
});
export type SlackMessageBody = z.output<typeof fields>;
export const slackMessage = fields
  .extend({
    deleted_ts: exactTime.optional(),
    is_deleted: z.boolean().optional(),
    deleted: z.boolean().optional(),
    hidden: z.boolean().optional(),
    event_ts: exactTime.optional(),
    message: fields.optional(),
    previous_message: fields.optional(),
  })
  .refine((row) => row.subtype !== 'message_changed' || !!row.message?.edited)
  .refine(
    (row) =>
      row.subtype !== 'message_deleted' ||
      !!(row.deleted_ts ?? row.previous_message?.ts),
  )
  .refine(
    (row) =>
      !row.deleted_ts ||
      !row.previous_message ||
      row.deleted_ts === row.previous_message.ts,
  );

// A targeted refresh or a scheduled check can add positive observations.
// Only the separate live and gap paths can establish deletion.
export function positiveSlackRead(
  raw: z.infer<typeof slackMessage>,
  place: string,
  root?: string,
) {
  if (
    raw.deleted_ts ||
    raw.deleted ||
    raw.is_deleted ||
    raw.hidden ||
    (raw.channel !== undefined && raw.channel !== place) ||
    raw.previous_message ||
    raw.message ||
    raw.event_ts ||
    raw.subtype === 'tombstone' ||
    raw.subtype === 'message_deleted' ||
    raw.subtype === 'message_changed' ||
    (raw.edited && compareTime(raw.edited.ts, raw.ts) < 0)
  )
    return false;
  if (root === undefined) return true;
  return raw.thread_ts !== undefined
    ? compareTime(raw.thread_ts, root) === 0
    : compareTime(raw.ts, root) === 0;
}

const paging = z.object({
  response_metadata: z.object({ next_cursor: cursor.optional() }).optional(),
  has_more: z.boolean().optional(),
  is_limited: z.boolean().optional(),
});
const schemas = {
  'team.profile.get': z.object({
    profile: z.object({ fields: z.array(directoryField).max(1000) }),
  }),
  'users.profile.get': z.object({ profile: slackProfile }),
  'users.conversations': paging.extend({
    channels: z.array(slackPlace).max(200),
  }),
  'users.list': paging.extend({ members: z.array(slackMember).max(200) }),
  'bots.info': z.object({ bot: slackBot }),
  'conversations.history': paging.extend({
    messages: z.array(slackMessage).max(200),
  }),
  'conversations.replies': paging.extend({
    messages: z.array(slackMessage).max(200),
  }),
};
const match = z.object({
  ts: exactTime,
  thread_ts: exactTime.optional(),
  permalink: z.string().max(8192).optional(),
  channel: z.object({ id: slackId }),
});
const searchPage = z.object({
  messages: z.object({
    matches: z.array(z.unknown()).max(100),
    pagination: z
      .object({ page: z.int().positive(), page_count: z.int().nonnegative() })
      .optional(),
    paging: z
      .object({ page: z.int().positive(), pages: z.int().nonnegative() })
      .optional(),
  }),
});
export type SlackPage =
  | { method: 'emoji.list'; names: Record<string, string> }
  | { method: 'team.profile.get'; fields: z.infer<typeof directoryField>[] }
  | { method: 'users.profile.get'; profile: z.infer<typeof slackProfile> }
  | {
      method: 'search.messages';
      rows: z.infer<typeof match>[];
      cursor: string;
      limited: boolean;
    }
  | {
      method: 'users.conversations';
      rows: z.infer<typeof slackPlace>[];
      cursor: string;
      limited: boolean;
    }
  | {
      method: 'users.list';
      rows: z.infer<typeof slackMember>[];
      cursor: string;
      limited: boolean;
    }
  | { method: 'bots.info'; row: z.infer<typeof slackBot> }
  | {
      method: 'conversations.history' | 'conversations.replies';
      inconsistent?: true;
      rows: z.infer<typeof slackMessage>[];
      cursor: string;
      limited: boolean;
    };
export type ContentPage = Exclude<SlackPage, { method: 'emoji.list' }>;
export type SlackReadOutcome =
  | { kind: 'page'; page: SlackPage }
  | { kind: 'restricted'; placeUnavailable?: true }
  | { kind: 'optional-unavailable' }
  | { kind: 'invalid-cursor' }
  | { kind: 'retry' }
  | { kind: 'credential'; issue: AccessIssue }
  | { kind: 'rate-limited'; retryAt: number | null };
export type SlackReadTransport = (
  request: SlackReadRequest,
  slot: string,
  signal: AbortSignal,
) => Promise<SlackReadOutcome>;

const replyHead = z.object({
  ok: z.boolean(),
  error: z.string().max(128).optional(),
  needed: z.string().max(1024).optional(),
});
export function validatePage(
  request: SlackReadRequest,
  value: unknown,
): SlackReadOutcome {
  const head = replyHead.safeParse(value);
  if (!head.success) return { kind: 'retry' };
  if (!head.data.ok) {
    if (request.method === 'emoji.list' && head.data.error === 'missing_scope')
      return { kind: 'optional-unavailable' };
    if (
      (request.method === 'team.profile.get' ||
        request.method === 'users.profile.get') &&
      [
        'missing_scope',
        'user_not_found',
        'profile_not_found',
        'access_denied',
      ].includes(head.data.error ?? '')
    )
      return { kind: 'restricted' };
    if (
      'reconciliation' in request &&
      request.reconciliation &&
      head.data.error === 'missing_scope' &&
      request.method === 'conversations.replies'
    )
      return { kind: 'restricted' };
    return errorOutcome(head.data.error, head.data.needed);
  }
  try {
    switch (request.method) {
      case 'emoji.list': {
        const names = emojiMap(value);
        return names
          ? { kind: 'page', page: { method: request.method, names } }
          : { kind: 'retry' };
      }
      case 'team.profile.get':
        return {
          kind: 'page',
          page: {
            method: request.method,
            fields: schemas[request.method].parse(value).profile.fields,
          },
        };
      case 'users.profile.get':
        return {
          kind: 'page',
          page: {
            method: request.method,
            profile: schemas[request.method].parse(value).profile,
          },
        };
      case 'bots.info': {
        const { bot } = schemas[request.method].parse(value);
        return bot.id === request.bot
          ? { kind: 'page', page: { method: request.method, row: bot } }
          : { kind: 'retry' };
      }
      case 'users.conversations': {
        const data = schemas[request.method].parse(value);
        return {
          kind: 'page',
          page: {
            method: request.method,
            rows: data.channels,
            ...pagingFields(
              data,
              'reconciliation' in request && request.reconciliation === true,
            ),
          },
        };
      }
      case 'search.messages': {
        const { messages } = searchPage.parse(value);
        const page = messages.pagination?.page ?? messages.paging?.page;
        const pages = messages.pagination?.page_count ?? messages.paging?.pages;
        if (page !== request.page || pages === undefined)
          return { kind: 'retry' };
        const rows = messages.matches.flatMap((raw) => {
          const parsed = match.safeParse(raw);
          if (!parsed.success) return [];
          const { permalink, ...hit } = parsed.data;
          if (!hit.thread_ts && permalink) {
            try {
              const url = new URL(permalink);
              const id = /^\/archives\/([A-Z0-9]+)\/p([0-9]+)$/.exec(
                url.pathname,
              );
              const thread = exactTime.safeParse(
                url.searchParams.get('thread_ts'),
              );
              if (
                url.protocol === 'https:' &&
                url.hostname.endsWith('.slack.com') &&
                !url.port &&
                !url.username &&
                !url.password &&
                id?.[1] === hit.channel.id &&
                id[2] === hit.ts.replace('.', '') &&
                (!url.searchParams.has('cid') ||
                  url.searchParams.get('cid') === hit.channel.id) &&
                thread.success
              )
                hit.thread_ts = thread.data;
            } catch {
              /* An ambiguous link is not thread evidence. */
            }
          }
          return [hit];
        });
        return {
          kind: 'page',
          page: {
            method: request.method,
            rows,
            cursor: page < Math.min(pages, 100) ? String(page + 1) : '',
            limited: true,
          },
        };
      }
      case 'users.list': {
        const data = schemas[request.method].parse(value);
        return {
          kind: 'page',
          page: {
            method: request.method,
            rows: data.members,
            ...pagingFields(
              data,
              'reconciliation' in request && request.reconciliation === true,
            ),
          },
        };
      }
      default: {
        const data = schemas[request.method].parse(value);
        return {
          kind: 'page',
          page: {
            method: request.method,
            rows: data.messages,
            ...pagingFields(
              data,
              'reconciliation' in request && request.reconciliation === true,
            ),
          },
        };
      }
    }
  } catch {
    return { kind: 'retry' };
  }
}
function pagingFields(data: z.infer<typeof paging>, strict?: boolean) {
  const next = data.response_metadata?.next_cursor ?? '';
  const inconsistent =
    data.has_more !== undefined && data.has_more !== Boolean(next);
  if (strict && inconsistent)
    return { cursor: next, limited: true, inconsistent: true as const };
  if (data.has_more && !next && !data.is_limited)
    throw new Error('Missing Slack continuation');
  return {
    cursor: next,
    limited: data.is_limited ?? false,
    ...(inconsistent ? { inconsistent: true as const } : {}),
  };
}

function errorOutcome(
  code: string | undefined,
  needed: string | undefined,
): SlackReadOutcome {
  switch (code) {
    case 'ratelimited':
      return { kind: 'rate-limited', retryAt: null };
    case 'invalid_cursor':
      return { kind: 'invalid-cursor' };
    case 'not_in_channel':
    case 'channel_not_found':
    case 'access_denied':
      return { kind: 'restricted', placeUnavailable: true };
    case 'thread_not_found':
    case 'message_not_found':
    case 'restricted_action':
    case 'retention_policy':
    case 'bot_not_found':
      return { kind: 'restricted' };
    case 'invalid_auth':
    case 'token_revoked':
    case 'token_expired':
    case 'account_inactive':
      return {
        kind: 'credential',
        issue: { code: 'token-revoked', credentialRole: 'user' },
      };
    case 'not_authed':
    case 'invalid_token':
      return {
        kind: 'credential',
        issue: { code: 'invalid-token', credentialRole: 'user' },
      };
    case 'not_allowed_token_type':
    case 'invalid_token_type':
      return {
        kind: 'credential',
        issue: { code: 'wrong-token-type', credentialRole: 'user' },
      };
    case 'missing_scope': {
      const supplied = needed?.split(',').map((s) => s.trim());
      const scopes = [...requiredUserScopes]
        .filter((s) => supplied?.includes(s))
        .sort();
      if (scopes.length)
        return {
          kind: 'credential',
          issue: {
            code: 'missing-scopes',
            credentialRole: 'user',
            missingScopes: scopes,
          },
        };
      return { kind: 'retry' };
    }
    default:
      return { kind: 'retry' };
  }
}

export function retryAfter(header: string | null, now: number): number | null {
  if (header === null || !/^\d+$/.test(header)) return null;
  const at = now + Number(header) * 1000;
  return Number.isSafeInteger(at) && at <= 8.64e15 ? at : null;
}

function formFor(r: SlackReadRequest): URLSearchParams {
  switch (r.method) {
    case 'emoji.list':
      return new URLSearchParams();
    case 'team.profile.get':
      return new URLSearchParams({ visibility: 'visible' });
    case 'users.profile.get':
      return new URLSearchParams({ user: r.user, include_labels: 'false' });
    case 'bots.info':
      return new URLSearchParams({ bot: r.bot });
    case 'users.conversations':
      return new URLSearchParams({
        user: r.user,
        types: r.memberType ?? 'public_channel,private_channel,im,mpim',
        exclude_archived: 'false',
        limit: '100',
        cursor: r.cursor,
      });
    case 'search.messages':
      return new URLSearchParams({
        query: `after:${r.after} before:${r.before}`,
        page: String(r.page),
        count: '100',
        sort: 'timestamp',
        sort_dir: 'asc',
      });
    case 'users.list':
      return new URLSearchParams({ limit: '100', cursor: r.cursor });
    case 'conversations.history':
      return new URLSearchParams({
        channel: r.channel,
        oldest: r.oldest,
        latest: r.latest,
        inclusive: 'true',
        include_all_metadata: 'true',
        limit: '100',
        cursor: r.cursor,
      });
    case 'conversations.replies':
      return new URLSearchParams({
        channel: r.channel,
        ts: r.ts,
        ...(r.at === undefined
          ? r.interval && { ...r.interval, inclusive: 'true' }
          : { oldest: r.at, latest: r.at, inclusive: 'true' }),
        include_all_metadata: 'true',
        limit: '100',
        cursor: r.cursor,
      });
  }
}
export function createSlackReadTransport(
  getUserToken: (slot: string) => Promise<string | null | undefined>,
  send: typeof fetch = fetch,
  now = Date.now,
): SlackReadTransport {
  return async (input, slot, stop) => {
    const parsed = slackReadRequest.safeParse(input);
    if (!parsed.success) return { kind: 'retry' };
    const request = parsed.data;
    try {
      if (!/^(?:keychain|memory)-[0-9a-f-]{36}$/.test(slot))
        return { kind: 'retry' };
      const token = await getUserToken(slot);
      stop.throwIfAborted();
      if (!token || !/^xoxp-[\x21-\x7e]{1,4091}$/.test(token))
        return {
          kind: 'credential',
          issue: { code: 'invalid-token', credentialRole: 'user' },
        };
      const response = await send('https://slack.com/api/' + request.method, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([stop, AbortSignal.timeout(15000)]),
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: formFor(request),
      });
      const deadline = retryAfter(response.headers.get('retry-after'), now());
      if (response.status === 429) {
        void response.body?.cancel().catch(() => {});
        return { kind: 'rate-limited', retryAt: deadline };
      }
      if (response.status >= 500) {
        void response.body?.cancel().catch(() => {});
        return { kind: 'retry' };
      }
      const reader = response.body?.getReader();
      if (!reader) return { kind: 'retry' };
      try {
        const buffers: Uint8Array[] = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 8 * 1024 * 1024) return { kind: 'retry' };
          buffers.push(value);
        }
        const bytes = Buffer.concat(buffers);
        const outcome = validatePage(
          request,
          request.method === 'emoji.list'
            ? parseEmojiReply(bytes)
            : JSON.parse(bytes.toString('utf8')),
        );
        if (outcome.kind === 'rate-limited')
          return { kind: 'rate-limited', retryAt: deadline };
        if (!response.ok && outcome.kind === 'page') return { kind: 'retry' };
        return outcome;
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } catch {
      return { kind: 'retry' };
    }
  };
}
