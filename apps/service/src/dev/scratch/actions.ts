import {
  errors,
  type ContractReply,
  type ErrorCode,
  type RouteInput,
} from '@accomplice/contract';
import {
  scratchItems,
  type ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { count, eq } from 'drizzle-orm';

export type ScratchOperation =
  | 'createScratchItem'
  | 'setScratchTitle'
  | 'setScratchRank'
  | 'hideScratchItem'
  | 'restoreScratchItem';
export type ScratchInput = {
  [K in ScratchOperation]: {
    route: K;
    params: RouteInput<K, 'params'>;
    body: RouteInput<K, 'body'>;
  };
}[ScratchOperation];
export const scratchKind = 'scratch';
export const capacity = 1000;
export function registerScratch(db: ApplicationDatabase) {
  for (const kind of ['entered', 'count', 'property', 'moved', 'withdrawn'])
    db.changeLog.registerKind(`scratch.${kind}`, {});
}

function error(code: ErrorCode): ContractReply {
  const [status, message] = errors[code];
  return { status, body: { error: { code, message } } };
}

export function mutateScratch(
  tx: DatabaseTransaction,
  input: ScratchInput,
): ContractReply {
  const db = tx.db;
  const id =
    input.route === 'createScratchItem' ? input.body.id : input.params.id;
  const where = eq(scratchItems.id, id);
  const row = db.select().from(scratchItems).where(where).get();
  const log = (kind: string, withdrawal = false) =>
    tx.recordChange({
      kind: `scratch.${kind}`,
      subjectKind: scratchKind,
      subjectId: id,
      viewHints: withdrawal ? null : [scratchKind],
      withdrawal,
      data: {},
    });
  const result = (status: number) => ({
    status,
    body: { itemRef: { kind: scratchKind, id } },
  });
  if (input.route === 'createScratchItem') {
    if (row) return error('scratch_item_exists');
    if (
      db.select({ total: count() }).from(scratchItems).get()!.total >= capacity
    )
      return error('scratch_capacity');
    db.insert(scratchItems)
      .values({ ...input.body, visible: true })
      .run();
    log('entered');
    log('count');
    return result(201);
  }
  if (!row) return error('not_found');
  switch (input.route) {
    case 'setScratchTitle':
      if (row.title !== input.body.title) {
        db.update(scratchItems).set(input.body).where(where).run();
        log('property');
      }
      break;
    case 'setScratchRank':
      if (row.rank !== input.body.rank) {
        db.update(scratchItems).set(input.body).where(where).run();
        log('moved');
      }
      break;
    case 'hideScratchItem':
    case 'restoreScratchItem': {
      const visible = input.route === 'restoreScratchItem';
      if (row.visible !== visible) {
        db.update(scratchItems).set({ visible }).where(where).run();
        log(visible ? 'entered' : 'withdrawn', !visible);
        log('count');
      }
    }
  }
  return result(200);
}
