import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { SlackIdentity } from '@accomplice/contract';
import { compareTime, exactTime } from '@accomplice/sources';
import { lifecycleAccessIssue } from '../lifecycle.js';
import { mapMarkup } from '../map/markup.js';
import { slackId, slackMember, slackMessage } from '../read.js';
import {
  copyProblems,
  rejectionDetail,
  schemaProblems,
  type RejectionDetail,
  type RejectionProblem,
} from './rejection.js';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const object = z.looseObject({ type: z.string().max(80) });
const authorization = z.object({
  team_id: slackId,
  user_id: slackId,
  is_bot: z.literal(false),
});
const callback = z.object({
  type: z.literal('event_callback'),
  api_app_id: slackId,
  event_id: id,
  event_time: z.int().nonnegative().max(8_640_000_000_000),
  authorizations: z.array(z.unknown()).max(100),
  event: object,
});
const place = z.object({ channel: slackId });
// Only directory reads interpret custom profile fields (including manager
// evidence). Project them out of live callbacks before staging or validation.
const liveMember = slackMember.extend({
  profile: slackMember.shape.profile.unwrap().omit({ fields: true }).optional(),
});
const member = z.object({
  channel: slackId,
  user: slackId,
  inviter: slackId.optional(),
});
const thread = z.object({
  channel: slackId,
  message: z.object({
    ts: exactTime,
    thread_ts: exactTime.optional(),
    latest_reply: exactTime.optional(),
    reply_count: z.int().nonnegative().optional(),
  }),
});
const reaction = z.object({
  user: slackId,
  reaction: z.string().regex(/^[\w+:-]{1,128}$/),
  item: z.object({
    type: z.literal('message'),
    channel: slackId,
    ts: exactTime,
  }),
});
const rename = z.object({
  channel: z.object({ id: slackId, name: z.string().max(256) }),
});
const identityFields = { eventId: id, time: z.int().nonnegative() };
const entry = { ...identityFields, revision: exactTime };
const text = z.string().max(65_536);
const locale = z
  .string()
  .max(64)
  .regex(/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i);
const notDeleted = {
  deleted: z.literal(false).optional(),
  is_deleted: z.literal(false).optional(),
};
const localeCopy = z.strictObject({
  type: z.literal('message'),
  ts: exactTime,
  user: slackId,
  text,
  locale: locale.optional(),
  channel: slackId.optional(),
  files: z.tuple([]).optional(),
  reactions: z.tuple([]).optional(),
  reply_count: z.literal(0).optional(),
  hidden: z.literal(false).optional(),
  ...notDeleted,
});
const localeChange = z.strictObject({
  type: z.literal('message'),
  subtype: z.literal('message_changed'),
  channel: slackId,
  ts: exactTime.optional(),
  event_ts: exactTime.optional(),
  hidden: z.boolean().optional(),
  ...notDeleted,
  message: localeCopy,
  previous_message: localeCopy,
});
// An unedited change may repeat a broadcast, attach unfurls or annotate language. Compare
// complete wire copies before stripping anything. Only the thread address
// crosses the writer boundary; the authenticated read supplies all content.
const richCopy = z.looseObject({
  type: z.literal('message'),
  subtype: z.enum(['bot_message', 'thread_broadcast', 'file_share']).optional(),
  ts: exactTime,
  thread_ts: exactTime.optional(),
  channel: slackId.optional(),
  user: slackId.optional(),
  bot_id: slackId.optional(),
  app_id: slackId.optional(),
  text,
  hidden: z.literal(false).optional(),
  edited: z.never().optional(),
  deleted_ts: z.never().optional(),
  attachments: z.array(z.looseObject({})).max(2000).optional(),
  ...notDeleted,
});
const richChange = localeChange.extend({
  channel_type: z.enum(['channel', 'group', 'im', 'mpim']),
  message: richCopy,
  previous_message: richCopy,
});
// Slack's language annotation is separate from the sparse locale candidate.
// Keep this list closed and outside mapMessage. In particular, files, blocks,
// author identity, relay metadata and any unknown deltas must still match.
const annotations = ['attachments', 'language'] as const;
function comparableCopy(copy: z.output<typeof richCopy>) {
  return { ...copy, attachments: undefined, language: undefined };
}
/** Why neither unedited shape matched, for the optional local log only. */
function uneditedProblems(event: Record<string, unknown>) {
  const rich = richChange.safeParse(event);
  const message = slackMessage.safeParse(event.message);
  return [
    ...(rich.success ? [] : schemaProblems(rich.error)),
    ...(message.success ? [] : schemaProblems(message.error, ['message'])),
    ...copyProblems(event.message, event.previous_message, annotations),
  ];
}
function refreshRoot(event: unknown) {
  const parsed = richChange.safeParse(event);
  if (!parsed.success) return;
  const { channel, message, previous_message } = parsed.data;
  const root = message.thread_ts ?? message.ts;
  if (
    !(message.user || message.bot_id) ||
    (message.channel !== undefined && message.channel !== channel) ||
    (message.subtype === 'thread_broadcast' && !message.thread_ts) ||
    compareTime(root, message.ts) > 0 ||
    !slackMessage.safeParse(message).success ||
    !isDeepStrictEqual(
      comparableCopy(message),
      comparableCopy(previous_message),
    )
  )
    return;
  // conversations.replies also returns the single root when it has no replies.
  return root;
}
export const localeEvent = z.strictObject({
  ...identityFields,
  kind: z.literal('locale-candidate'),
  place: slackId,
  ts: exactTime,
  user: slackId,
  text,
});
export const liveEvent = z.discriminatedUnion('kind', [
  localeEvent,
  z.strictObject({
    ...identityFields,
    kind: z.literal('refresh-thread'),
    place: slackId,
    root: exactTime,
  }),
  z.strictObject({
    ...entry,
    kind: z.literal('message'),
    place: slackId,
    message: slackMessage,
  }),
  z.strictObject({
    ...entry,
    kind: z.literal('thread'),
    place: slackId,
    root: exactTime,
    latest: exactTime.optional(),
    count: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    ...entry,
    kind: z.literal('reaction'),
    place: slackId,
    target: exactTime,
    user: slackId,
    reaction: reaction.shape.reaction,
    present: z.boolean(),
  }),
  z.strictObject({
    ...entry,
    kind: z.literal('membership'),
    place: slackId,
    user: slackId,
    joined: z.boolean(),
    inviter: slackId.optional(),
  }),
  z.strictObject({
    ...entry,
    kind: z.literal('place'),
    place: slackId,
    action: z.enum(['rename', 'archive', 'unarchive', 'deleted']),
    name: z.string().max(256).optional(),
    private: z.boolean(),
  }),
  z.strictObject({ ...entry, kind: z.literal('account'), member: liveMember }),
  z.strictObject({ ...entry, kind: z.literal('revoked'), user: z.boolean() }),
]);
export type LiveEvent = z.infer<typeof liveEvent>;
type NonRejectionGapReason =
  | 'malformed-envelope'
  | 'writer-failure'
  | 'queue-overflow'
  | 'transport-loss'
  | 'unknown';
type DecoderRejection = {
  rejectionSite: 'decoder';
  eventFamily: 'changed-message' | 'other-known-event';
};
type WriterRejection = {
  rejectionSite:
    | 'normalized-validation'
    | 'future-time'
    | 'immediate-locale-corroboration'
    | 'staged-locale-corroboration';
  eventFamily?: never;
};
export type LiveGapDiagnostic =
  | {
      reason: NonRejectionGapReason;
      rejectionSite?: never;
      eventFamily?: never;
    }
  | ({ reason: 'rejected-known-event' } & (DecoderRejection | WriterRejection));
export type LiveGapCause = LiveGapDiagnostic['reason'];
export type Delivery =
  | { kind: 'event'; envelopeId: string; event: LiveEvent }
  | {
      kind: 'drop';
      envelopeId: string;
      reason: 'invalid-attribution' | 'ignored';
    }
  | { kind: 'gap'; cause: 'malformed-envelope' }
  | ({
      kind: 'gap';
      cause: 'rejected-known-event';
      envelopeId: string;
      eventId: string;
      detail: RejectionDetail;
    } & DecoderRejection);
const envelope = z.object({
  type: z.literal('events_api'),
  envelope_id: id,
  payload: z.unknown(),
});

export function decodeDelivery(
  input: unknown,
  identity: SlackIdentity,
): Delivery {
  const outer = envelope.safeParse(input);
  if (!outer.success) return { kind: 'gap', cause: 'malformed-envelope' };
  const { envelope_id: envelopeId, payload } = outer.data;
  const cb = callback.safeParse(payload);
  if (!cb.success) return { kind: 'gap', cause: 'malformed-envelope' };
  const body = cb.data;
  const authed = body.authorizations.some((candidate) => {
    const auth = authorization.safeParse(candidate);
    return (
      auth.success &&
      auth.data.team_id === identity.workspaceId &&
      auth.data.user_id === identity.slackUserId
    );
  });
  if (body.api_app_id !== identity.appId || !authed)
    return { kind: 'drop', envelopeId, reason: 'invalid-attribution' };
  const e = body.event;
  const rejected = (problems: readonly RejectionProblem[]): Delivery => ({
    kind: 'gap',
    cause: 'rejected-known-event',
    rejectionSite: 'decoder',
    eventFamily:
      e.type === 'message' && e.subtype === 'message_changed'
        ? 'changed-message'
        : 'other-known-event',
    envelopeId,
    eventId: body.event_id,
    detail: rejectionDetail(e, problems),
  });
  const base = {
    eventId: body.event_id,
    time: body.event_time * 1000,
    revision:
      e.event_ts ??
      (e.type === 'message' ? e.ts : undefined) ??
      `${body.event_time}.0`,
  };
  const accept = (normalized: unknown): Delivery => {
    const result = liveEvent.safeParse(normalized);
    return result.success
      ? { kind: 'event', envelopeId, event: result.data }
      : rejected(schemaProblems(result.error));
  };
  const ignore = (): Delivery => ({
    kind: 'drop',
    envelopeId,
    reason: 'ignored',
  });
  // An unedited change is judged by its two copies, not by the closed locale
  // shape it is parsed with last.
  const unedited =
    e.type === 'message' &&
    e.subtype === 'message_changed' &&
    !(
      e.message &&
      typeof e.message === 'object' &&
      Object.hasOwn(e.message, 'edited')
    );
  try {
    switch (e.type) {
      case 'tokens_revoked':
      case 'app_uninstalled': {
        const issue = lifecycleAccessIssue(
          { ...body, team_id: identity.workspaceId },
          identity,
        );
        return issue
          ? accept({
              ...base,
              kind: 'revoked',
              user: issue.credentialRole === 'user',
            })
          : ignore();
      }
      case 'message': {
        const { channel } = place.parse(e);
        if (unedited) {
          const root = refreshRoot(e);
          if (root)
            return accept({
              kind: 'refresh-thread',
              eventId: base.eventId,
              time: base.time,
              place: channel,
              root,
            });
          const { message: next, previous_message: prior } =
            localeChange.parse(e);
          if (
            next.ts !== prior.ts ||
            next.user !== prior.user ||
            next.text !== prior.text ||
            next.locale === prior.locale ||
            next.channel !== prior.channel ||
            (next.channel !== undefined && next.channel !== channel) ||
            (['files', 'reactions', 'reply_count'] as const).some(
              (field) =>
                Object.hasOwn(next, field) !== Object.hasOwn(prior, field),
            )
          )
            return rejected(uneditedProblems(e));
          const markup = mapMarkup(next.text);
          if (
            markup.links.length ||
            markup.mentions.length ||
            /<[!@#][^<>]+>/.test(next.text)
          )
            return rejected(uneditedProblems(e));
          return accept({
            kind: 'locale-candidate',
            eventId: base.eventId,
            time: base.time,
            place: channel,
            ts: next.ts,
            user: next.user,
            text: next.text,
          });
        }
        if (e.subtype === 'message_replied') {
          const m = thread.parse(e).message;
          return accept({
            ...base,
            kind: 'thread',
            place: channel,
            root: m.thread_ts ?? m.ts,
            latest: m.latest_reply,
            count: m.reply_count,
          });
        }
        // Deletes can omit ts and edits use the original identity of the nested message.
        const message = slackMessage.parse({ ...e, ts: e.ts ?? e.event_ts });
        return accept({ ...base, kind: 'message', place: channel, message });
      }
      case 'reaction_added':
      case 'reaction_removed': {
        if (
          e.item &&
          typeof e.item === 'object' &&
          'type' in e.item &&
          e.item.type !== 'message'
        )
          return ignore();
        const r = reaction.parse(e);
        return accept({
          ...base,
          kind: 'reaction',
          place: r.item.channel,
          target: r.item.ts,
          user: r.user,
          reaction: r.reaction,
          present: e.type === 'reaction_added',
        });
      }
      case 'member_joined_channel':
      case 'member_left_channel': {
        const m = member.parse(e);
        return accept({
          ...base,
          kind: 'membership',
          place: m.channel,
          user: m.user,
          ...(m.inviter ? { inviter: m.inviter } : {}),
          joined: e.type === 'member_joined_channel',
        });
      }
      case 'user_change':
      case 'team_join':
        return accept({
          ...base,
          kind: 'account',
          member: e.user,
        });
      default: {
        const action =
          /^(channel|group)_(rename|archive|unarchive|deleted)$/.exec(e.type);
        if (!action) return ignore();
        const renamed =
          action[2] === 'rename' ? rename.parse(e).channel : undefined;
        return accept({
          ...base,
          kind: 'place',
          place: renamed?.id ?? place.parse(e).channel,
          action: action[2],
          name: renamed?.name,
          private: action[1] === 'group',
        });
      }
    }
  } catch (error) {
    return rejected(unedited ? uneditedProblems(e) : schemaProblems(error));
  }
}
