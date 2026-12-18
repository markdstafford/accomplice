import {
  ensureSourceIdentity,
  type activityInput,
  type CommonRecords,
  type messageInput,
  type RecordIdentity,
} from '@accomplice/sources';
import type { DatabaseTransaction } from '@accomplice/store';
import type { z } from 'zod';

// One batch may repeat authors and selections across messages, activities and
// staged live events. The cache belongs to the transaction, not the connector.
const anchored = new WeakMap<DatabaseTransaction, Set<string>>();
export function anchorMappedObservation(
  records: CommonRecords,
  tx: DatabaseTransaction,
  mapped:
    | { kind: 'message'; message: z.input<typeof messageInput> }
    | { kind: 'activity'; activity: z.input<typeof activityInput> },
  now: number,
  viewer: string,
) {
  let seen = anchored.get(tx);
  if (!seen) anchored.set(tx, (seen = new Set()));
  const ensure = (
    target: 'account' | 'place',
    identity: RecordIdentity | null | undefined,
  ) => {
    if (!identity) return;
    const key = JSON.stringify([
      target,
      identity.sourceId,
      identity.identifier,
    ]);
    if (seen.has(key)) return;
    ensureSourceIdentity(records, tx, target, identity, now, viewer);
    seen.add(key);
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
