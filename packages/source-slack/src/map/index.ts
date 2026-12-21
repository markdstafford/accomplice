import type { SlackIdentity } from '@accomplice/contract';
import {
  profilePhoto,
  type accountInput,
  type activityInput,
  type placeInput,
  type MessageWriteInput,
  type evidenceInput,
  evidenceValue,
  type RecordIdentity,
  type SourceVersion,
  type MessageVersion,
} from '@accomplice/sources';
import type { z } from 'zod';
import {
  domain,
  type slackPlace,
  type slackMessage,
  type slackMember,
  type slackBot,
  type SlackMessageBody,
} from '../read.js';
import { mapMarkup } from './markup.js';
import {
  translateSlackMessage,
  type SlackTranslationContext,
} from './translate.js';
export { mapMarkup };
export {
  translateSlackMessage,
  type SlackTranslationContext,
  type SlackTranslationEvidence,
} from './translate.js';

export type MappingContext = {
  sourceId: string;
  identity: SlackIdentity;
  sequence: number;
};
const key = (
  ctx: Pick<MappingContext, 'sourceId'>,
  identifier: string,
): RecordIdentity => ({ sourceId: ctx.sourceId, identifier });
const version = (ctx: MappingContext): SourceVersion => ({
  kind: 'snapshot',
  sequence: ctx.sequence,
});
export const messageKey = (channel: string, ts: string) => `${channel}/${ts}`;
export const epoch = (ts: string) => {
  const [s, frac] = ts.split('.') as [string, string];
  return Number(s) * 1000 + Number(frac.padEnd(3, '0').slice(0, 3));
};
export const slackTime = (time: number) =>
  `${Math.floor(time / 1000)}.${String(time % 1000).padStart(3, '0')}000`;
export function placeLink(
  ctx: Pick<MappingContext, 'identity'>,
  channel: string,
) {
  const parsed = domain.safeParse(ctx.identity.workspaceDomain);
  return parsed.success
    ? `https://${parsed.data}.slack.com/archives/${channel}`
    : null;
}
export function mapPlace(
  ctx: MappingContext,
  raw: z.infer<typeof slackPlace>,
): (z.input<typeof placeInput> & { externallyShared?: boolean }) | null {
  const type = raw.is_im
    ? 'dm'
    : raw.is_mpim
      ? 'group-dm'
      : raw.is_private || raw.is_group
        ? 'private-channel'
        : raw.is_channel
          ? 'channel'
          : null;
  if (!type || raw.is_member === false) return null;
  return {
    ...key(ctx, raw.id),
    link: placeLink(ctx, raw.id) ?? undefined,
    sourceVersion: version(ctx),
    type,
    observation: 'place-discovery',
    name: raw.name ?? undefined,
    ...(type === 'dm' && raw.user !== undefined ? { dmPeer: raw.user } : {}),
    ...(raw.is_archived === undefined ? {} : { archived: raw.is_archived }),
    ...(typeof raw.is_ext_shared === 'boolean'
      ? { externallyShared: raw.is_ext_shared }
      : {}),
  };
}
export function membership(
  ctx: MappingContext,
  place: RecordIdentity,
): z.input<typeof evidenceInput> {
  return {
    sourceId: ctx.sourceId,
    subject: key(ctx, ctx.identity.slackUserId),
    subjectKind: 'account',
    factKey: `membership:${place.identifier}`,
    visibility: { viewer: ctx.identity.slackUserId, place },
    sourceVersion: version(ctx),
    assertion: { state: 'asserted', value: { kind: 'membership', place } },
  };
}
export function mapMember(
  ctx: MappingContext,
  member: z.infer<typeof slackMember>,
  observation: 'directory' | 'account-event' = 'directory',
) {
  const account: z.input<typeof accountInput> = {
    ...key(ctx, member.id),
    sourceVersion: version(ctx),
    observation,
    kind:
      observation === 'account-event' &&
      member.is_bot === undefined &&
      member.is_app_user !== true &&
      !member.profile?.bot_id
        ? undefined
        : member.is_app_user
          ? 'app'
          : member.is_bot || member.profile?.bot_id
            ? 'bot'
            : 'person',
    name:
      member.profile?.display_name ||
      member.profile?.real_name ||
      member.real_name ||
      (member.profile?.display_name === null &&
      member.profile.real_name === null
        ? null
        : undefined),
    photo:
      profilePhoto.safeParse(member.profile?.image_192).data ??
      (member.profile?.image_192 === null ? null : undefined),
    handle: member.name,
    homeWorkspace: member.team_id ?? member.profile?.team,
    deactivated: member.deleted,
  };
  const email = member.profile?.email;
  const evidence: z.input<typeof evidenceInput> | undefined =
    email &&
    evidenceValue.safeParse({ kind: 'directory-email', email }).success &&
    ctx.identity.grantedScopes.includes('users:read.email')
      ? {
          sourceId: ctx.sourceId,
          subject: key(ctx, member.id),
          subjectKind: 'account',
          factKey: 'slack-directory-email',
          visibility: { viewer: ctx.identity.slackUserId },
          sourceVersion: version(ctx),
          assertion: {
            state: 'asserted',
            value: { kind: 'directory-email', email },
          },
        }
      : undefined;
  return { account, evidence };
}
export function mapBot(
  ctx: MappingContext,
  bot: z.infer<typeof slackBot>,
): z.input<typeof accountInput> {
  return {
    ...key(ctx, bot.id),
    sourceVersion: version(ctx),
    observation: 'bot-directory',
    kind: bot.app_id ? 'app' : 'bot',
    name: bot.name,
    deactivated: bot.deleted,
    homeWorkspace: bot.team_id,
  };
}
type Mapped =
  | {
      kind: 'activity';
      activity: z.input<typeof activityInput>;
      timestamp: string;
    }
  | {
      kind: 'message';
      message: MessageWriteInput;
      timestamp: string;
      thread?: string;
      bot?: string;
    };
export function mapMessage(
  ctx: Omit<MappingContext, 'sequence'> & { sequence?: number },
  channel: string,
  envelope: z.infer<typeof slackMessage>,
  options?: {
    lookupEmoji?: SlackTranslationContext['lookupEmoji'];
    prepareIdentities?: () => void;
  },
): Mapped {
  const place = key(ctx, channel);
  const deleted =
    envelope.subtype === 'message_deleted' || envelope.subtype === 'tombstone';
  const raw =
    envelope.subtype === 'message_changed'
      ? envelope.message!
      : deleted
        ? (envelope.previous_message ?? envelope)
        : envelope;
  const ts = deleted ? (envelope.deleted_ts ?? raw.ts) : raw.ts;
  const actor = raw.user ?? raw.bot_id ?? raw.app_id;
  const join = raw.subtype === 'channel_join' || raw.subtype === 'group_join';
  const leave =
    raw.subtype === 'channel_leave' || raw.subtype === 'group_leave';
  const subtype = raw.subtype ?? '';
  const result =
    join || leave
      ? ({ kind: 'membership', joined: join } as const)
      : /^(channel|group)_rename$/.test(subtype) && raw.name !== undefined
        ? ({ kind: 'rename', name: raw.name } as const)
        : /^(channel|group)_(archive|unarchive)$/.test(subtype)
          ? ({
              kind: 'place-state',
              archived: subtype.endsWith('_archive'),
            } as const)
          : /^(channel|group)_(topic|purpose|name)$/.test(subtype)
            ? ({
                kind: 'notice',
                text: raw.topic ?? raw.purpose ?? raw.name ?? raw.text ?? '',
              } as const)
            : null;
  const baseLink = placeLink(ctx, channel);
  const permalink = baseLink ? baseLink + '/p' + ts.replace('.', '') : null;
  if (result && !deleted)
    return {
      kind: 'activity',
      timestamp: ts,
      activity: {
        ...key(ctx, `${channel}/${envelope.event_ts ?? ts}/${subtype}`),
        link: permalink,
        sourceVersion: { kind: 'immutable' },
        affectedKind: 'place',
        affected: place,
        actor: actor ? key(ctx, actor) : null,
        sourceTime: epoch(ts),
        type: subtype,
        result,
      },
    };
  const parent =
    raw.thread_ts && raw.thread_ts !== ts ? raw.thread_ts : undefined;
  const observation =
    ctx.sequence === undefined ? {} : { observation: ctx.sequence };
  // Slack omits the reactions field when a full message has none. A
  // partial envelope or broadcast may omit it without asserting emptiness.
  const reactions =
    raw.reactions?.map((r) => ({ ...r, users: r.users ?? [] })) ??
    (ctx.sequence !== undefined &&
    (!envelope.subtype || envelope.subtype === 'bot_message') &&
    raw.text !== undefined
      ? []
      : undefined);
  const sourceVersion: MessageVersion = deleted
    ? { kind: 'deleted' }
    : raw.edited
      ? { kind: 'edited', edited: raw.edited.ts, ...observation }
      : { kind: 'original', ...observation };
  const thread =
    parent ?? ((raw.reply_count ?? 0) > 0 || raw.latest_reply ? ts : undefined);
  const { text, blocks, attachments, files } = raw;
  const original = {
    ...(text !== undefined ? { text } : {}),
    ...(blocks !== undefined ? { blocks } : {}),
    ...(attachments !== undefined ? { attachments } : {}),
    ...(files !== undefined ? { files } : {}),
  };
  const {
    sourceId,
    identity: { workspaceId },
  } = ctx;
  return {
    kind: 'message',
    timestamp: ts,
    ...(thread ? { thread } : {}),
    ...(!deleted && !raw.user && raw.bot_id ? { bot: raw.bot_id } : {}),
    message: {
      ...key(ctx, messageKey(channel, ts)),
      place,
      sourceVersion,
      timestamp: ts,
      sourceTime: epoch(ts),
      link:
        permalink && parent
          ? `${permalink}?thread_ts=${parent}&cid=${channel}`
          : permalink,
      ...(actor ? { author: key(ctx, actor) } : {}),
      ...(parent ? { parent: key(ctx, messageKey(channel, parent)) } : {}),
      ...(!deleted && Object.keys(original).length
        ? {
            body: {
              original,
              normalize: (
                original,
                { messagePermalink, externallyShared, resolveIdentity },
              ) => {
                const context = {
                  sourceId,
                  workspaceId,
                  messagePermalink,
                  place: { is_ext_shared: externallyShared ?? undefined },
                };
                const { body, evidence } = translateSlackMessage(
                  {
                    ts,
                    ...(original as Pick<
                      SlackMessageBody,
                      'text' | 'blocks' | 'attachments' | 'files'
                    >),
                  },
                  {
                    ...context,
                    resolveIdentity: (target, identifier) => {
                      options?.prepareIdentities?.();
                      return resolveIdentity(target, identifier);
                    },
                    ...(options?.lookupEmoji
                      ? { lookupEmoji: options.lookupEmoji }
                      : {}),
                  },
                );
                return {
                  markdown: body,
                  translation: evidence,
                  context: {
                    ...context,
                    place: { is_ext_shared: externallyShared },
                  },
                };
              },
            },
          }
        : {}),
      ...(!deleted && raw.text !== undefined
        ? { markup: mapMarkup(raw.text, raw.metadata?.event_payload) }
        : {}),
      ...(!deleted && reactions !== undefined ? { reactions } : {}),
      ...(!deleted &&
      !parent &&
      (raw.reply_count !== undefined || raw.latest_reply !== undefined)
        ? {
            threadMetadata: {
              count: raw.reply_count,
              latest: raw.latest_reply,
            },
          }
        : {}),
      ...(!deleted && raw.files !== undefined
        ? {
            attachmentNames: raw.files.flatMap((f) =>
              f.name === undefined ? [] : [f.name],
            ),
          }
        : {}),
    },
  };
}
