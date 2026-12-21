import {
  ensureSourceIdentity,
  type activityInput,
  type CommonRecords,
  type MessageWriteInput,
  type RecordIdentity,
} from '@accomplice/sources';
import type { DatabaseTransaction } from '@accomplice/store';
import type { z } from 'zod';
import type { slackMessage } from '../read.js';

/** Prefetch possible selections only if an admitted body needs them. These
 * are lookup candidates, not identity claims; only the translator can admit
 * rich selections. Narrow collection to fields it can use for selections. */
export function pageBodyIdentities(
  records: Pick<CommonRecords, 'preloadSourceIdentities'>,
  tx: DatabaseTransaction,
  sourceId: string,
  rows: readonly z.output<typeof slackMessage>[],
) {
  let prepared = false;
  return () => {
    if (prepared) return;
    prepared = true;
    const accounts = new Set<string>();
    const places = new Set<string>();
    const native = /^[A-Z][A-Z0-9]{0,63}$/;
    const text = (value: string | undefined) => {
      for (const [, kind, id] of value?.matchAll(
        /<([@#])([A-Z][A-Z0-9]{0,63})(?:[|>])/g,
      ) ?? [])
        (kind === '@' ? accounts : places).add(id!);
    };
    const blocks = (value: unknown) => {
      if (Array.isArray(value)) {
        value.forEach(blocks);
        return;
      }
      if (!value || typeof value !== 'object') return;
      const row = value as Record<string, unknown>;
      if (typeof row.user_id === 'string' && native.test(row.user_id))
        accounts.add(row.user_id);
      if (typeof row.channel_id === 'string' && native.test(row.channel_id))
        places.add(row.channel_id);
      if (row.type === 'mrkdwn' && typeof row.text === 'string') text(row.text);
      for (const field of ['elements', 'fields', 'text']) blocks(row[field]);
    };
    for (const envelope of rows) {
      const body =
        envelope.subtype === 'message_changed'
          ? (envelope.message ?? envelope)
          : envelope;
      text(body.text);
      blocks(body.blocks);
    }
    records.preloadSourceIdentities(tx, sourceId, 'account', accounts);
    records.preloadSourceIdentities(tx, sourceId, 'place', places);
  };
}

export function anchorMappedObservation(
  records: CommonRecords,
  tx: DatabaseTransaction,
  mapped:
    | { kind: 'message'; message: MessageWriteInput }
    | { kind: 'activity'; activity: z.input<typeof activityInput> },
  now: number,
  viewer: string,
) {
  const ensure = (
    target: 'account' | 'place',
    identity: RecordIdentity | null | undefined,
  ) => {
    if (identity)
      ensureSourceIdentity(records, tx, target, identity, now, viewer);
  };
  if (mapped.kind === 'activity') {
    const { activity } = mapped;
    if (activity.result.kind === 'place-deleted') return;
    if (activity.affectedKind === 'place') ensure('place', activity.affected);
    ensure('account', activity.actor);
    if (activity.result.kind === 'membership')
      ensure('account', activity.result.member);
    return;
  }
  const { message } = mapped;
  if (
    message.sourceVersion.kind === 'deleted' ||
    message.sourceVersion.kind === 'inferred-deleted'
  )
    return;
  ensure('place', message.place);
  ensure('account', message.author);
  for (const mention of message.markup?.mentions ?? []) {
    if (mention.kind === 'user' || mention.kind === 'channel')
      ensure(mention.kind === 'user' ? 'account' : 'place', {
        sourceId: message.sourceId,
        identifier: mention.identifier,
      });
  }
}
