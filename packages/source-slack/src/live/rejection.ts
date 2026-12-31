import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

// Everything logged about a rejected event comes from these lists. A name
// Slack sent that is not listed is reported as "other", never repeated.
const eventTypes = [
  'message',
  'reaction_added',
  'reaction_removed',
  'member_joined_channel',
  'member_left_channel',
  'user_change',
  'team_join',
  'tokens_revoked',
  'app_uninstalled',
  'channel_rename',
  'channel_archive',
  'channel_unarchive',
  'channel_deleted',
  'group_rename',
  'group_archive',
  'group_unarchive',
  'group_deleted',
] as const;
const messageTypes = [
  'assistant_app_thread',
  'bot_add',
  'bot_message',
  'bot_remove',
  'channel_archive',
  'channel_convert_to_private',
  'channel_convert_to_public',
  'channel_join',
  'channel_leave',
  'channel_name',
  'channel_posting_permissions',
  'channel_purpose',
  'channel_topic',
  'channel_unarchive',
  'document_mention',
  'ekm_access_denied',
  'file_comment',
  'file_mention',
  'file_share',
  'group_archive',
  'group_join',
  'group_leave',
  'group_name',
  'group_purpose',
  'group_topic',
  'group_unarchive',
  'huddle_thread',
  'me_message',
  'message_changed',
  'message_deleted',
  'message_replied',
  'pinned_item',
  'reminder_add',
  'reply_broadcast',
  'thread_broadcast',
  'tombstone',
  'unpinned_item',
] as const;
const fieldNames = new Set([
  'app_id',
  'assistant_app_thread',
  'attachments',
  'blocks',
  'bot_id',
  'bot_profile',
  'channel',
  'channel_type',
  'client_msg_id',
  'count',
  'deleted',
  'deleted_ts',
  'display_as_bot',
  'display_name',
  'edited',
  'email',
  'event_ts',
  'fallback',
  'files',
  'hidden',
  'icons',
  'id',
  'inviter',
  'is_bot',
  'is_deleted',
  'is_locked',
  'item',
  'item_user',
  'language',
  'last_read',
  'latest_reply',
  'locale',
  'member',
  'message',
  'metadata',
  'mode',
  'name',
  'no_notifications',
  'old_name',
  'parent_user_id',
  'permalink',
  'pinned_info',
  'pinned_to',
  'previous_message',
  'profile',
  'purpose',
  'reaction',
  'reactions',
  'real_name',
  'replies',
  'reply_count',
  'reply_users',
  'reply_users_count',
  'room',
  'root',
  'saved',
  'source_team',
  'streaming_state',
  'subscribed',
  'subtype',
  'team',
  'team_id',
  'text',
  'thread_ts',
  'topic',
  'ts',
  'type',
  'unread_count',
  'upload',
  'user',
  'user_profile',
  'user_team',
  'username',
  'users',
  'x_files',
]);
const codes = [
  'added',
  'removed',
  'changed',
  'custom',
  'invalid_element',
  'invalid_format',
  'invalid_key',
  'invalid_type',
  'invalid_union',
  'invalid_value',
  'not_multiple_of',
  'too_big',
  'too_small',
  'unrecognized_keys',
] as const;
type Known<T extends readonly string[]> = T[number] | 'other';
const known = <const T extends readonly string[]>(
  list: T,
  value: unknown,
): Known<T> =>
  list.find((item): item is T[number] => item === value) ?? 'other';

export type RejectionProblem = { field: string; code: Known<typeof codes> };
export type RejectionDetail = {
  eventType: Known<typeof eventTypes>;
  subtype?: Known<typeof messageTypes>;
  messageType?: Known<typeof messageTypes>;
  previousMessageType?: Known<typeof messageTypes>;
  problems: RejectionProblem[];
};
const maxProblems = 20;

const fieldPath = (path: readonly PropertyKey[]) =>
  path
    // Array positions add nothing, and an unlisted name could be content.
    .filter((part) => typeof part === 'string')
    .slice(0, 4)
    .map((part) => (fieldNames.has(part) ? part : 'other'))
    .join('.') || 'event';

export function schemaProblems(
  error: unknown,
  prefix: readonly string[] = [],
): RejectionProblem[] {
  if (!(error instanceof z.ZodError))
    return [{ field: fieldPath(prefix), code: 'other' }];
  return error.issues.flatMap((issue) =>
    (issue.code === 'unrecognized_keys' ? issue.keys : [undefined]).map(
      (key) => ({
        field: fieldPath([
          ...prefix,
          ...issue.path,
          ...(key === undefined ? [] : [key]),
        ]),
        code: known(codes, issue.code),
      }),
    ),
  );
}

const asObject = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Which top-level fields differ between the two copies of a changed message. */
export function copyProblems(
  next: unknown,
  prior: unknown,
  ignored: readonly string[],
): RejectionProblem[] {
  const after = asObject(next);
  const before = asObject(prior);
  if (!after || !before) return [];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(
      (key) =>
        !ignored.includes(key) && !isDeepStrictEqual(before[key], after[key]),
    )
    .map((key) => ({
      field: fieldPath(['message', key]),
      code: !Object.hasOwn(before, key)
        ? 'added'
        : !Object.hasOwn(after, key)
          ? 'removed'
          : 'changed',
    }));
}

export function rejectionDetail(
  event: { type: string } & Record<string, unknown>,
  problems: readonly RejectionProblem[],
): RejectionDetail {
  const distinct = new Map(
    problems.map((problem) => [problem.field + ' ' + problem.code, problem]),
  );
  const message = asObject(event.message);
  const previous = asObject(event.previous_message);
  const isMessage = event.type === 'message';
  return {
    eventType: known(eventTypes, event.type),
    ...(isMessage &&
      event.subtype !== undefined && {
        subtype: known(messageTypes, event.subtype),
      }),
    ...(isMessage &&
      message?.subtype !== undefined && {
        messageType: known(messageTypes, message.subtype),
      }),
    ...(isMessage &&
      previous?.subtype !== undefined && {
        previousMessageType: known(messageTypes, previous.subtype),
      }),
    problems: [...distinct.keys()]
      .sort()
      .slice(0, maxProblems)
      .map((key) => distinct.get(key)!),
  };
}
