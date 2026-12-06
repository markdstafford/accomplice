import { and, eq, or } from 'drizzle-orm';
import { z } from 'zod';
import { conversationServingMembers as members } from '@accomplice/conversations';
import { blocked, type Jobs } from '@accomplice/jobs';
import {
  evidenceMaterial,
  placeAccessEvidence,
  slackAccessOpen,
  sourceMessages,
  type ExactOriginals,
  type ExactOriginalResult,
  type OriginalsResult,
} from '@accomplice/sources';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import {
  missingInventory,
  recordOf,
  type OriginalTarget,
} from './inventory.js';
import {
  recoveryDisposition,
  unknownAclRetryAt,
  type MissingReason,
} from './disposition.js';
import { missingOriginals as ledger } from '../schema/lifecycle.js';
import {
  anchorRows,
  expectedRelations,
  visibleMessages,
  type Binding,
} from '../inputs.js';
import {
  PropertyAccessError,
  readMaterialEvidence,
  type Properties,
} from '@accomplice/properties';

const type = 'lifecycle.original';
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const input = (key: string) => ({
  type,
  key: type + ':' + key,
  payload: { key },
});
export const sourceHold = (sourceId: string) =>
  'lifecycle-source-held:' + sourceId;
const find = (db: ReadDatabase, key: string) =>
  db.select().from(ledger).where(eq(ledger.key, key)).get();

export function originalOwners(
  db: ReadDatabase,
  viewer: string,
  target: OriginalTarget,
) {
  const matches = db
    .select({ address: members.address })
    .from(sourceMessages)
    .innerJoin(members, eq(members.messageId, sourceMessages.id))
    .where(
      and(
        eq(members.viewer, viewer),
        eq(sourceMessages.sourceId, target.sourceId),
        eq(sourceMessages.placeId, target.placeId),
        or(
          eq(sourceMessages.identifier, target.nativeId),
          eq(sourceMessages.parentId, target.nativeId),
        ),
      ),
    )
    .groupBy(members.address)
    .all()
    .map(({ address }) => address);
  const relations = expectedRelations(db, viewer, undefined, target).flatMap(
    (relation) => {
      const { assertion, visibility } = relation;
      if (
        assertion.state !== 'asserted' ||
        assertion.value.kind !== 'expected-original' ||
        assertion.value.place.identifier !== target.placeId ||
        (visibility.place &&
          !placeAccessEvidence(db, visibility.place, viewer)?.visible)
      )
        return [];
      try {
        readMaterialEvidence(db, evidenceMaterial(relation.id), false, true);
        return [assertion.value.message];
      } catch (error) {
        if (!(error instanceof PropertyAccessError)) throw error;
        return [];
      }
    },
  );
  return [...new Set([...matches, ...anchorRows(db, viewer, relations)])];
}

export class Recovery {
  constructor(
    database: ApplicationDatabase,
    private jobs: Jobs,
    private properties: Properties,
    private binding: (db: ReadDatabase) => Binding | undefined,
    private now: () => number,
    private refresh: (tx: DatabaseTransaction, address: string) => void,
    fetch: ExactOriginals,
    report?: (reason: MissingReason | 'recovered', durationMs: number) => void,
  ) {
    jobs.defineJobType({
      type,
      keyFor: ({ key }) => input(key).key,
      payload: z.strictObject({ key: token }),
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      handler: async (job, { key }) => {
        const prepared = database.transaction((tx) => {
          const db = tx.db;
          const row = find(db, key);
          const binding = this.binding(db);
          if (
            !row ||
            row.reason !== 'unknown' ||
            row.viewer !== binding?.viewer ||
            row.sourceId !== binding.sourceId ||
            !this.jobs.ownsAttempt(tx, job.job)
          )
            return;
          const place = { sourceId: row.sourceId, identifier: row.placeId };
          const access = placeAccessEvidence(db, place, row.viewer);
          if (access?.visible === false) return;
          const needs = originalOwners(db, binding.viewer, row).flatMap(
            (address) => {
              const entry = this.inventory(tx, binding, address).find(
                (entry) => entry.key === key,
              );
              return entry ? [{ address, basis: entry.basis }] : [];
            },
          );
          if (!needs.length) return;
          const record = recordOf(db, row);
          return {
            row,
            place,
            epoch: access?.epoch ?? null,
            version: record?.materialVersion,
            needs,
          };
        });
        if (!prepared) {
          job.commitIfCurrent(
            {
              accessIntact: () => true,
              notSuperseded: () => true,
              inputsUnchanged: () => true,
            },
            () => {},
          );
          return;
        }
        const { row, place, epoch, version, needs } = prepared;
        const accessIntact = (db: ReadDatabase, exact = false) => {
          const current = this.binding(db);
          const access = placeAccessEvidence(db, place, row.viewer);
          const live = find(db, key);
          return (
            current?.sourceId === row.sourceId &&
            current.viewer === row.viewer &&
            (epoch === null
              ? !access
              : access?.visible === true && access.epoch === epoch) &&
            live?.reason === 'unknown' &&
            live.attempts === row.attempts &&
            needs.some(
              ({ address, basis }) =>
                originalOwners(db, current.viewer, row).includes(address) &&
                this.properties.materialSnapshotAccessible(db, basis, {
                  lastKnown: true,
                }) &&
                (!exact || this.properties.materialSnapshotCurrent(db, basis)),
            )
          );
        };
        const stillNeeded = (db: ReadDatabase) =>
          accessIntact(db, true) &&
          this.jobs.isCurrentAttempt(db, job.job) &&
          recordOf(db, row)?.materialVersion === version;
        if (!job.read((db) => slackAccessOpen(db, row.sourceId)))
          return blocked('slack-live-session:' + row.sourceId);
        const guards = {
          accessIntact,
          notSuperseded: () => true,
          inputsUnchanged: () => true,
        };
        if (epoch === null) {
          // Recheck an unresolved ACL, but never ask the connector for content
          // or spend its fetch-attempt budget without a current grant.
          job.commitIfCurrent(guards, (tx) => {
            const at = now();
            const retryAt = unknownAclRetryAt(row.retryAt ?? at, at);
            tx.db
              .update(ledger)
              .set({ retryAt })
              .where(eq(ledger.key, key))
              .run();
            jobs.replaceDeadline(tx, input(key), retryAt);
          });
          return;
        }
        const started = now();
        let result: ExactOriginalResult;
        try {
          result = await fetch(
            { place, nativeId: row.nativeId },
            stillNeeded,
            job,
          );
        } catch {
          result = { status: 'retryable' } as const;
        }
        if (
          result.status === 'held' ||
          !job.read((db) => slackAccessOpen(db, row.sourceId))
        )
          return blocked('slack-live-session:' + row.sourceId);
        const observed = exactResult(result, row);
        const publication = job.commitIfCurrent(guards, (tx) => {
          const record = recordOf(tx.db, row);
          const disposition =
            record?.sourceVersion.kind === 'deleted'
              ? ({ reason: 'deleted', retryAt: null } as const)
              : recoveryDisposition(observed, row.attempts, now());
          if (report) {
            const elapsed = Math.max(0, now() - started);
            database.afterCommit(tx, () => report(disposition.reason, elapsed));
          }
          if (
            disposition.reason === 'recovered' ||
            (record &&
              !record.deleted &&
              !record.originalMissing &&
              disposition.reason !== 'deleted')
          ) {
            tx.db.delete(ledger).where(eq(ledger.key, key)).run();
          } else {
            tx.db
              .update(ledger)
              .set({ ...disposition, attempts: row.attempts + 1 })
              .where(eq(ledger.key, key))
              .run();
            if (disposition.retryAt !== null)
              jobs.replaceDeadline(tx, input(key), disposition.retryAt);
          }
          const live = this.binding(tx.db);
          if (live)
            for (const address of originalOwners(tx.db, live.viewer, row))
              refresh(tx, address);
        });
        if (publication === 'rejected-access')
          database.transaction((tx) => {
            // An address or permission basis can change while the old attempt runs.
            // Reconcile only current authorized owners, not the captured addresses.
            const live = this.binding(tx.db);
            if (live)
              for (const address of originalOwners(tx.db, live.viewer, row))
                refresh(tx, address);
          });
      },
    });
  }

  inventory(tx: DatabaseTransaction, binding: Binding, address: string) {
    return missingInventory(
      tx,
      this.properties,
      binding,
      address,
      visibleMessages(tx.db, binding, address),
    );
  }

  reconcile(tx: DatabaseTransaction, binding: Binding, address: string) {
    const inventory = this.inventory(tx, binding, address);
    for (const entry of inventory) {
      const { target, key, reason, ledger: prior, epoch } = entry;
      const retryAt =
        reason === 'unknown'
          ? prior?.epoch === epoch
            ? (prior.retryAt ?? this.now())
            : this.now()
          : null;
      const row = {
        ...target,
        viewer: binding.viewer,
        key,
        reason,
        retryAt,
        epoch,
        attempts: prior?.attempts ?? 0,
      };
      tx.db
        .insert(ledger)
        .values(row)
        .onConflictDoUpdate({
          target: [ledger.viewer, ledger.sourceId, ledger.nativeId],
          set: { reason, retryAt, epoch },
        })
        .run();
      if (reason !== 'unknown') this.jobs.retireUnclaimed(tx, input(key).key);
      else if (
        retryAt !== null &&
        (!this.jobs.hasObligation(tx, input(key).key) || prior?.epoch !== epoch)
      )
        this.jobs.replaceDeadline(tx, input(key), retryAt);
    }
    return inventory;
  }
}

function exactResult(
  result: OriginalsResult,
  target: OriginalTarget,
): OriginalsResult {
  if (result.status === 'retryable') return result;
  if (result.originals.length !== 1) return { status: 'retryable' };
  const original = result.originals[0]!;
  const matched =
    original.status === 'recovered'
      ? original.message.sourceId === target.sourceId &&
        original.message.place.identifier === target.placeId &&
        original.message.identifier === target.nativeId
      : original.id === target.nativeId;
  return matched ? result : { status: 'retryable' };
}
