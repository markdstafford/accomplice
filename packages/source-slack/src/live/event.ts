import { z } from 'zod';
import type { SlackIdentity } from '@accomplice/contract';
import { exactTime } from '@accomplice/sources';
import { lifecycleAccessIssue } from '../lifecycle.js';
import { slackId, slackMember, slackMessage } from '../read.js';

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
const entry = { eventId: id, time: z.int().nonnegative(), revision: exactTime };
export const liveEvent = z.discriminatedUnion('kind', [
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
  z.strictObject({ ...entry, kind: z.literal('account'), member: slackMember }),
  z.strictObject({ ...entry, kind: z.literal('revoked'), user: z.boolean() }),
]);
export type LiveEvent = z.infer<typeof liveEvent>;
export type Delivery =
  | { kind: 'event'; envelopeId: string; event: LiveEvent }
  | {
      kind: 'drop';
      envelopeId: string;
      reason: 'invalid-attribution' | 'ignored';
    }
  | { kind: 'gap' };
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
  if (!outer.success) return { kind: 'gap' };
  const { envelope_id: envelopeId, payload } = outer.data;
  const cb = callback.safeParse(payload);
  if (!cb.success) return { kind: 'gap' };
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
      : { kind: 'gap' };
  };
  const ignore = (): Delivery => ({
    kind: 'drop',
    envelopeId,
    reason: 'ignored',
  });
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
          member: slackMember.parse(e.user),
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
  } catch {
    return { kind: 'gap' };
  }
}
