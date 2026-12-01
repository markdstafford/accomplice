import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import {
  continueWith,
  type DomainGuards,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import {
  canReadPlace,
  recordReferenceInput,
  sourceEvidence,
  sourceMessages,
  type RecordIdentity,
} from '@accomplice/sources';
import type {
  ApplicationDatabase,
  ConfigurationStore,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';
import {
  bucket,
  candidateParts,
  explicitObservations,
  isHub,
  resolveSlack,
} from '../candidates/discovery.js';
import {
  activityGap,
  observation,
  pairOf,
  qualifiesSimilarity,
  referenceKey,
  workKey,
} from '../candidates/signals.js';
import { admitSignals, guardCode, trigramCosine } from '../guards/guards.js';
import {
  applyModelCut,
  canJoin,
  componentOf,
  reviseEdge,
  withdrawModelCut,
} from '../identity/grouping.js';
import { messageIdOf, messageRef, metadataScope } from '../identity/proof.js';
import { recordOperation } from '../identity/storage.js';
import {
  buildPairPrompt,
  buildSplitPrompt,
  pairDecision,
  pairPromptVersion,
  splitDecision,
  splitPromptVersion,
  validatePair,
  validateSplit,
} from '../judge/prompt.js';
import { createLink, retireOwnedLink, slackTarget } from '../links/links.js';
import {
  conversationMaintenance,
  conversationMembership,
  conversationUnits,
} from '../schema/conversations.js';
import {
  decision,
  groupingAfterOutcome,
  groupingCuts,
  groupingEffects,
  groupingJudgments,
  groupingParts,
  groupingReviewed,
  groupingSupport,
  groupingUnitVersions,
  groupingWork,
  inputManifest,
  operands,
  type GroupingOperands,
} from '../schema/grouping.js';
import { defaultGrouping, readGroupingTuning } from '../tuning.js';
import { compareSource } from '../units/partition.js';
import type { AuthorLookup } from '../visibility/properties.js';
import {
  capture,
  fingerprint,
  part,
  partRef,
  readable,
  readSide,
  references,
  targetRef,
  unitParts,
  viewerOf,
  type Side,
} from './inputs.js';
import type {
  GroupingJudge,
  GroupingProvenance,
  GroupingVectors,
} from './ports.js';

const seedJob = 'conversations.grouping.seed';
const discoverJob = 'conversations.grouping.discover';
const bucketJob = 'conversations.grouping.reference-removed';
const judgeJob = 'conversations.grouping.judge';
const target = recordReferenceInput.pick({ namespace: true, identifier: true });
const bucketPayload = target.extend({
  after: z
    .strictObject({ id: z.string(), position: z.int().nonnegative() })
    .optional(),
});
const pageSize = 32;
const idle: DomainGuards = {
  accessIntact: () => true,
  notSuperseded: () => true,
  inputsUnchanged: () => true,
};
const run = {
  priorityClass: 'normal',
  retry: { kind: 'safe', maxAttempts: 4, baseDelayMs: 1000 },
  onLeaseExpired: 'reclaim',
  debounceMs: 0,
  maxWaitMs: 0,
} as const;
type Work = typeof groupingWork.$inferSelect;
const keyOf = (o: GroupingOperands) =>
  o.kind === 'pair'
    ? workKey('pair', ...o.parts)
    : o.kind === 'split'
      ? workKey('split', o.cut ?? o.conversation)
      : workKey('similarity', o.part);
const partIdForMember = (db: ReadDatabase, unit: string, id: string) =>
  unitParts(db, unit).find((part) => part.members.some((m) => m.id === id))?.id;
const recurrenceRef = (author: string) =>
  'grouping-start-author:' + fingerprint(author);
const distinctSupport = (items: MaterialEvidence[]) => {
  const result = new Map<string, MaterialEvidence>();
  for (const item of items)
    if (!result.has(item.materialRef)) result.set(item.materialRef, item);
  return [...result.values()];
};

export class OutcomeGrouping {
  constructor(
    private database: ApplicationDatabase,
    private jobs: Jobs,
    private properties: Properties,
    private config: ConfigurationStore,
    private authors: AuthorLookup,
    private call: GroupingJudge,
    private now: () => number,
    private topologyChanged: (tx: DatabaseTransaction, ids: string[]) => void,
    private vectors?: GroupingVectors,
  ) {
    jobs.defineJobType({
      ...run,
      type: seedJob,
      priorityClass: 'background',
      payload: z.strictObject({ after: z.string() }),
      handler: (ctx, input) => {
        ctx.commitIfCurrent(idle, (tx) => {
          if (!tx.db.select().from(conversationMaintenance).get()?.seeded)
            return;
          const units = tx.db
            .select({ id: conversationUnits.id })
            .from(conversationUnits)
            .where(gt(conversationUnits.id, input.after))
            .orderBy(asc(conversationUnits.id))
            .limit(pageSize)
            .all();
          this.unitsChanged(
            tx,
            units.map((u) => u.id),
            false,
          );
          if (units.length === pageSize)
            return continueWith({ after: units.at(-1)!.id });
        });
      },
    });
    jobs.defineJobType({
      ...run,
      type: discoverJob,
      debounceMs: 100,
      maxWaitMs: 500,
      payload: z.strictObject({ id: z.string(), after: z.string().optional() }),
      handler: (ctx, input) => {
        ctx.commitIfCurrent(idle, (tx) =>
          this.#discover(tx, input.id, input.after),
        );
      },
    });
    jobs.defineJobType({
      ...run,
      type: bucketJob,
      payload: bucketPayload,
      handler: (ctx, input) => {
        ctx.commitIfCurrent(idle, (tx) => {
          let count = 0;
          for (const row of bucket(
            tx.db,
            input.namespace,
            input.identifier,
            undefined,
            undefined,
            input.after,
          )) {
            const id = partIdForMember(tx.db, row.unit, row.message.id);
            if (id) this.#enqueue(tx, { kind: 'similarity', part: id });
            if (++count === pageSize)
              return continueWith({
                ...input,
                after: { id: row.message.id, position: row.ref.position },
              });
          }
        });
      },
    });
    jobs.defineJobType({
      ...run,
      type: judgeJob,
      payload: operands.refine((o) => o.kind !== 'similarity'),
      keyFor: (o) => keyOf(o),
      debounceMs: defaultGrouping.groupingQuietMs,
      maxWaitMs: defaultGrouping.groupingMaxWaitMs,
      timing: (db) => {
        const t = readGroupingTuning(config, db);
        return {
          debounceMs: t.groupingQuietMs,
          maxWaitMs: t.groupingMaxWaitMs,
        };
      },
      handler: async (ctx, input) => {
        if (input.kind === 'pair') return this.#pair(ctx, input);
        if (input.kind === 'split')
          return input.cut
            ? this.#recheck(ctx, input, input.cut)
            : this.#split(ctx, input);
      },
    });
    jobs.registerRecovery((tx) => this.seed(tx));
  }

  seed(tx: DatabaseTransaction) {
    this.jobs.enqueue(tx, {
      type: seedJob,
      key: seedJob + ':all',
      payload: { after: '' },
    });
  }
  tuningChanged(tx: DatabaseTransaction, key: string) {
    this.seed(tx);
    if (key === 'promptSideChars') this.#wakeDirtyCuts(tx);
  }

  #wakeDirtyCuts(tx: DatabaseTransaction) {
    const cuts = tx.db
      .select()
      .from(groupingWork)
      .where(
        and(eq(groupingWork.kind, 'split'), eq(groupingWork.state, 'dirty')),
      )
      .all();
    for (const row of cuts)
      if (row.operands.kind === 'split' && row.operands.cut)
        this.#enqueue(tx, row.operands);
  }

  #work(db: ReadDatabase, key: string) {
    return db
      .select()
      .from(groupingWork)
      .where(eq(groupingWork.key, key))
      .get();
  }
  #row(tx: DatabaseTransaction, o: GroupingOperands) {
    const key = keyOf(o);
    tx.db
      .insert(groupingWork)
      .values({
        key,
        kind: o.kind,
        operands: operands.parse(o),
        generation: 0,
        state: 'dirty',
        raw: [],
        admitted: [],
        guards: [],
      })
      .onConflictDoNothing()
      .run();
    return key;
  }
  #enqueue(tx: DatabaseTransaction, o: GroupingOperands, live = true) {
    const key = this.#row(tx, o);
    const priority = live
      ? this.jobs.tuning.maxBasePriority
      : this.jobs.tuning.minBasePriority;
    if (o.kind === 'similarity') {
      this.jobs.enqueue(tx, {
        type: discoverJob,
        key: discoverJob + ':' + o.part,
        payload: { id: o.part },
        priority,
      });
    } else {
      this.jobs.enqueue(tx, { type: judgeJob, key, payload: o, priority });
    }
  }

  #depend(
    tx: DatabaseTransaction,
    key: string,
    refs: string[],
    proof: MaterialEvidence[] = [],
    role: 'signal' | 'input' | 'proof' = 'input',
  ) {
    tx.db
      .delete(groupingSupport)
      .where(and(eq(groupingSupport.key, key), eq(groupingSupport.role, role)))
      .run();
    const materials = new Map(proof.map((item) => [item.materialRef, item]));
    for (const ref of new Set([...refs, ...materials.keys()])) {
      const item = materials.get(ref);
      tx.db
        .insert(groupingSupport)
        .values({
          key,
          ref,
          role,
          version: item?.observedVersion ?? null,
          accessEpoch: item?.accessEpoch ?? null,
        })
        .run();
    }
  }

  hasDependencies(db: ReadDatabase, ref: string) {
    return !!db
      .select({ ref: groupingSupport.ref })
      .from(groupingSupport)
      .where(eq(groupingSupport.ref, ref))
      .limit(1)
      .get();
  }

  invalidate(
    tx: DatabaseTransaction,
    ref: string,
    options: { denied?: boolean; withdrawText?: boolean } = {},
  ) {
    const rows = tx.db
      .selectDistinct({ work: groupingWork })
      .from(groupingSupport)
      .innerJoin(groupingWork, eq(groupingWork.key, groupingSupport.key))
      .where(eq(groupingSupport.ref, ref))
      .all();
    if (options.withdrawText || options.denied) {
      // Historical judgments keep only their identity and content-free manifest after withdrawal.
      tx.db
        .update(groupingJudgments)
        .set({ decision: null })
        .where(
          sql`EXISTS (
        SELECT 1 FROM json_each(${groupingJudgments.manifest})
        WHERE json_extract(json_each.value, '$.materialRef') = ${ref}
      )`,
        )
        .run();
    }
    for (const { work } of rows) {
      if (work.kind === 'similarity') {
        const operand = work.operands;
        if (operand.kind !== 'similarity') continue;
        const current = tx.db
          .select()
          .from(groupingParts)
          .where(eq(groupingParts.id, operand.part))
          .get();
        if (current) this.unitsChanged(tx, [current.unit], true, false);
      }
      // Split checks are arrival-driven; an edit does not increment the watermark.
      if (
        work.operands.kind === 'split' &&
        work.operands.cut &&
        !options.denied
      )
        tx.db
          .update(groupingWork)
          .set({ state: 'dirty' })
          .where(eq(groupingWork.key, work.key))
          .run();
      if (
        work.kind !== 'split' ||
        (work.operands.kind === 'split' && work.operands.cut && !options.denied)
      )
        this.#enqueue(tx, work.operands);
    }
  }

  accessChanged(
    tx: DatabaseTransaction,
    place: { sourceId: string; identifier?: string },
    visible: boolean,
  ) {
    if (!visible) {
      // Manifest references without source text are retained for lineage; only derived text is scrubbed.
      tx.db
        .update(groupingJudgments)
        .set({ decision: null })
        .where(
          sql`EXISTS (
        SELECT 1 FROM json_each(${groupingJudgments.manifest})
        JOIN ${sourceMessages} ON 'source-message:' || ${sourceMessages.id} = json_extract(json_each.value, '$.materialRef')
        WHERE ${sourceMessages.sourceId} = ${place.sourceId}
        ${place.identifier === undefined ? sql`` : sql`AND ${sourceMessages.placeId} = ${place.identifier}`}
      )`,
        )
        .run();
    }
    this.seed(tx);
    if (visible) this.#wakeDirtyCuts(tx);
  }

  placementsChanged(tx: DatabaseTransaction, ids: string[]) {
    const units = tx.db
      .selectDistinct({ id: conversationMembership.unitId })
      .from(conversationMembership)
      .where(inArray(conversationMembership.messageId, ids))
      .all();
    this.unitsChanged(
      tx,
      units.map(({ id }) => id),
    );
  }

  sourceMessageChanged(
    tx: DatabaseTransaction,
    id: string,
    removed: readonly z.infer<typeof target>[] = [],
    previousAuthor?: RecordIdentity,
  ) {
    const member = tx.db
      .select()
      .from(conversationMembership)
      .where(eq(conversationMembership.messageId, id))
      .get();
    if (member)
      this.#wakePart(tx, partIdForMember(tx.db, member.unitId, id) ?? '', true);
    const row = tx.db
      .select()
      .from(sourceMessages)
      .where(eq(sourceMessages.id, id))
      .get();
    this.invalidate(tx, messageRef(id), {
      denied: row?.sourceVersion.kind === 'inferred-deleted',
      withdrawText: row?.deleted === true,
    });
    const viewer = viewerOf(tx.db);
    if (
      viewer &&
      tx.db
        .select()
        .from(groupingParts)
        .where(eq(groupingParts.anchor, id))
        .get()
    ) {
      const authors = new Set(
        [row?.author, previousAuthor].flatMap((author) => {
          const visible = author && this.authors(tx.db, author, viewer);
          return visible ? [visible.id] : [];
        }),
      );
      for (const author of authors) this.invalidate(tx, recurrenceRef(author));
    }
    for (const ref of references(tx.db, [id]))
      this.invalidate(tx, targetRef(referenceKey(ref)));
    // A pair may never have been admitted when this bucket was over the cap.
    // Reverse proof alone cannot find such pairs when a citation disappears.
    for (const ref of removed) {
      this.invalidate(tx, targetRef(referenceKey(ref)));
      if (ref.namespace !== 'slack')
        this.jobs.enqueue(tx, {
          type: bucketJob,
          key: workKey('reference-removed', referenceKey(ref)),
          payload: ref,
        });
    }
  }

  unitsChanged(
    tx: DatabaseTransaction,
    ids: readonly string[],
    live = true,
    discover = true,
  ) {
    for (const id of new Set(ids)) {
      const current = unitParts(tx.db, id);
      const prior = tx.db
        .select()
        .from(groupingParts)
        .where(eq(groupingParts.unit, id))
        .all();
      const kept = new Set(current.map((p) => p.id));
      for (const existing of prior) {
        if (kept.has(existing.id)) continue;
        tx.db
          .delete(groupingParts)
          .where(eq(groupingParts.id, existing.id))
          .run();
        this.#embeddingRevision(tx, existing.id, 'remove', '');
        this.#enqueue(tx, { kind: 'similarity', part: existing.id }, live);
        this.#wakePart(tx, existing.id, live);
      }
      const conversations = new Set<string>();
      for (const { members, ...entry } of current) {
        tx.db
          .insert(groupingParts)
          .values(entry)
          .onConflictDoUpdate({ target: groupingParts.id, set: entry })
          .run();
        const viewer = viewerOf(tx.db);
        const side = viewer && readSide(tx.db, members, viewer, this.authors);
        if (side)
          this.#embeddingRevision(
            tx,
            entry.id,
            'upsert',
            fingerprint([side.prompt, [...side.evidence.values()]]),
          );
        if (discover) {
          this.#enqueue(tx, { kind: 'similarity', part: entry.id }, live);
          this.#wakePart(tx, entry.id, live);
        }
        const conversation = componentOf(tx.db, entry.anchor);
        if (conversation) conversations.add(conversation);
      }
      for (const conversation of conversations)
        if (discover) this.#considerSplit(tx, conversation, live);
    }
  }

  #wakePart(tx: DatabaseTransaction, id: string, live: boolean) {
    const rows = tx.db
      .selectDistinct({ work: groupingWork })
      .from(groupingSupport)
      .innerJoin(groupingWork, eq(groupingWork.key, groupingSupport.key))
      .where(eq(groupingSupport.ref, partRef(id)))
      .all();
    for (const { work } of rows)
      if (work.kind === 'pair') this.#enqueue(tx, work.operands, live);
  }

  vectorChanged(tx: DatabaseTransaction, id: string) {
    this.#enqueue(tx, { kind: 'similarity', part: id });
    this.#wakePart(tx, id, true);
  }

  #embeddingRevision(
    tx: DatabaseTransaction,
    id: string,
    action: 'upsert' | 'remove',
    revision: string,
  ) {
    if (!this.vectors) return;
    const previous = this.#embeddingVersion(tx.db, id, Number.MAX_SAFE_INTEGER);
    if (
      previous?.revision === revision &&
      previous.removed === (action === 'remove')
    )
      return;
    const position = this.vectors.changed(tx, id, action);
    tx.db
      .insert(groupingUnitVersions)
      .values({ id, position, removed: action === 'remove', revision })
      .run();
  }
  #embeddingVersion(db: ReadDatabase, id: string, position: number) {
    return db
      .select()
      .from(groupingUnitVersions)
      .where(
        and(
          eq(groupingUnitVersions.id, id),
          lte(groupingUnitVersions.position, position),
        ),
      )
      .orderBy(desc(groupingUnitVersions.position))
      .limit(1)
      .get();
  }
  embeddingVersionAt(db: ReadDatabase, id: string, position: number) {
    const version = this.#embeddingVersion(db, id, position);
    return version && !version.removed ? version.position : null;
  }
  embeddingPage(
    db: ReadDatabase,
    position: number,
    cursor: string | null,
    limit: number,
  ) {
    const page = db.all<{ id: string; version: number }>(sql`
      SELECT v.id, v.position AS version FROM conversation_grouping_unit_versions v
      WHERE v.id > ${cursor ?? ''} AND v.position <= ${position} AND NOT v.removed
        AND NOT EXISTS (SELECT 1 FROM conversation_grouping_unit_versions n
          WHERE n.id = v.id AND n.position > v.position AND n.position <= ${position})
      ORDER BY v.id LIMIT ${limit + 1}
    `);
    const inputs = page.slice(0, limit);
    return { inputs, next: page.length > limit ? inputs.at(-1)!.id : null };
  }
  embeddingInput(db: ReadDatabase, id: string) {
    const p = part(db, id);
    if (!p) return { status: 'removed' as const };
    const version = this.embeddingVersionAt(db, id, Number.MAX_SAFE_INTEGER);
    const viewer = viewerOf(db);
    const input = viewer && readSide(db, p.members, viewer, this.authors);
    if (
      !input ||
      version === null ||
      fingerprint([input.prompt, [...input.evidence.values()]]) !==
        this.#embeddingVersion(db, id, version)?.revision
    )
      return { status: 'denied' as const };
    return {
      status: 'permitted' as const,
      version,
      side: input.prompt,
      support: [...input.evidence.values()],
    };
  }

  #discover(tx: DatabaseTransaction, id: string, after = '') {
    const o = { kind: 'similarity', part: id } as const;
    const key = this.#row(tx, o);
    const viewer = viewerOf(tx.db);
    if (!viewer) return;
    const p = part(tx.db, id);
    const side = p && readSide(tx.db, p.members, viewer, this.authors);
    if (!side) {
      if (!p) {
        this.#retire(tx, key, viewer);
        tx.db
          .update(groupingWork)
          .set({ state: 'none' })
          .where(eq(groupingWork.key, key))
          .run();
      }
      return;
    }
    const tuning = readGroupingTuning(this.config, tx.db);
    const neighborhood = candidateParts(tx.db, side, tuning, viewer);
    const refs = side.references.map((r) => targetRef(referenceKey(r)));
    const vector = this.vectors?.compare(tx.db, id, id);
    const targets = side.references
      .filter((r) => r.namespace === 'slack')
      .flatMap((citation) => {
        const target = resolveSlack(tx.db, citation.identifier);
        const version = target && capture(tx.db, messageRef(target.id));
        return target && version && readable(tx.db, target, viewer)
          ? [[citation, target, version] as const]
          : [];
      });
    const revision = fingerprint([
      side.prompt,
      [...side.evidence.values()],
      tuning.hubTargetCount,
      targets.map(([citation, target, version]) => [
        citation.messageId,
        target.id,
        version,
      ]),
    ]);
    const work = this.#work(tx.db, key);
    const state = vector?.status === 'pending' ? 'pending_vectors' : 'none';
    if (work?.revision !== revision) {
      if (this.#hidden(tx.db, key, viewer)) return;
      this.#retire(tx, key, viewer, 'link');
      if (isHub(side, tuning)) {
        const qualifying = [
          ...new Map(side.references.map((r) => [referenceKey(r), r])).values(),
        ]
          .slice(0, tuning.hubTargetCount)
          .map((r) => side.evidence.get(messageRef(r.messageId))!);
        const seen = new Set<string>();
        const retained: MaterialEvidence[] = [];
        for (const [citation, target, cited] of targets) {
          if (p.members.some((m) => m.id === target.id)) continue;
          const pair = JSON.stringify([citation.messageId, target.id]);
          if (seen.has(pair)) continue;
          seen.add(pair);
          const support = distinctSupport([
            ...qualifying,
            side.evidence.get(messageRef(citation.messageId))!,
            cited,
          ]);
          this.#effect(
            tx,
            key,
            'link',
            createLink(
              tx,
              this.properties,
              {
                kind: 'mentioned_in',
                from: citation.messageId,
                to: target.id,
                bundles: [support],
              },
              viewer,
              this.now(),
              { disclose: [citation.messageId, target.id] },
            ),
          );
          retained.push(...support);
          refs.push(messageRef(target.id));
        }
        this.#depend(tx, key, [], distinctSupport(retained), 'proof');
      } else {
        this.#depend(tx, key, [], [], 'proof');
      }
      this.#depend(tx, key, refs, [...side.evidence.values()]);
    }
    tx.db
      .update(groupingWork)
      .set({ revision, state })
      .where(eq(groupingWork.key, key))
      .run();
    const page = [...neighborhood]
      .filter((other) => other > after && other !== id)
      .sort()
      .slice(0, pageSize + 1);
    for (const other of page.slice(0, pageSize)) {
      const pair = { kind: 'pair' as const, parts: pairOf(id, other) };
      const exists = this.#work(tx.db, keyOf(pair));
      const input = this.#pairInput(tx.db, pair.parts);
      if (!input || input.kind !== 'prepared') continue;
      if (
        (exists && exists.revision !== input.revision) ||
        (!exists && (input.explicit.raw.length || input.pending))
      )
        this.#enqueue(tx, pair);
    }
    if (page.length > pageSize)
      return continueWith({ id, after: page[pageSize - 1]! });
  }

  #recurs(
    db: ReadDatabase,
    side: Side,
    viewer: string,
    tuning: ReturnType<typeof readGroupingTuning>,
  ) {
    const m = side.rows[0]!;
    const start = side.perMessage.get(m.id);
    const proof: MaterialEvidence[] = [];
    if (!start) return { recurring: false, proof };
    let cursor = '',
      count = 0;
    for (;;) {
      const rows = db
        .select({ message: sourceMessages })
        .from(groupingParts)
        .innerJoin(sourceMessages, eq(sourceMessages.id, groupingParts.anchor))
        .where(gt(groupingParts.anchor, cursor))
        .orderBy(groupingParts.anchor)
        .limit(pageSize)
        .all();
      for (const { message } of rows) {
        const author =
          message.author && this.authors(db, message.author, viewer);
        if (
          author?.id !== start.id ||
          !readable(db, message, viewer) ||
          trigramCosine(m.text ?? '', message.text ?? '') <
            tuning.recurrenceCosine
        )
          continue;
        const inputs = [messageRef(message.id), ...author.material].map((ref) =>
          capture(db, ref),
        );
        if (inputs.some((ref) => !ref)) continue;
        proof.push(...(inputs as MaterialEvidence[]));
        if (++count >= tuning.recurrenceCount)
          return { recurring: true, proof };
      }
      if (rows.length < pageSize) return { recurring: false, proof };
      cursor = rows.at(-1)!.message.id;
    }
  }

  #pairInput(db: ReadDatabase, ids: [string, string]) {
    const viewer = viewerOf(db);
    const tuning = readGroupingTuning(this.config, db);
    if (!viewer) return;
    const a = part(db, ids[0]),
      b = part(db, ids[1]);
    const l = a && readSide(db, a.members, viewer, this.authors);
    const r = b && readSide(db, b.members, viewer, this.authors);
    if (!a || !b || !l || !r)
      return {
        kind: 'unavailable',
        viewer,
        inaccessible:
          (!!a &&
            !l &&
            a.members.some(
              (m) => !m.deleted || m.sourceVersion.kind === 'inferred-deleted',
            )) ||
          (!!b &&
            !r &&
            b.members.some(
              (m) => !m.deleted || m.sourceVersion.kind === 'inferred-deleted',
            )),
        vanished: !l || !r,
      } as const;
    const explicit = explicitObservations(db, l, r, tuning, viewer);
    const gap = activityGap(l.prompt, r.prompt);
    const shared = [...l.people].some(
      ([id, kind]) => kind === 'person' && r.people.get(id) === 'person',
    );
    let vector =
      shared && gap <= tuning.similarityWindowMs
        ? this.vectors?.compare(db, a.id, b.id)
        : undefined;
    const vectorSupport =
      vector?.status === 'ready'
        ? vector.support.map((item) => {
            const current = capture(db, item.materialRef);
            return current &&
              current.observedVersion === item.observedVersion &&
              current.accessEpoch === item.accessEpoch
              ? current
              : undefined;
          })
        : [];
    if (vectorSupport.some((item) => item === undefined))
      vector = { status: 'pending' };
    if (
      vector?.status === 'ready' &&
      qualifiesSimilarity(vector.score, gap, shared, tuning)
    )
      explicit.raw.push({
        code: 'similarity',
        left: l.rows[0]!.id,
        right: r.rows[0]!.id,
        score: vector.score,
        space: vector.space,
        versions: vector.versions,
      });
    const similarityOnly =
      explicit.raw.some((s) => s.code === 'similarity') &&
      !admitSignals(
        explicit.raw.filter((s) => s.code !== 'similarity'),
        {},
        {},
      ).admitted.length;
    const start = (side: Side) => {
      const kind = side.perMessage.get(side.rows[0]!.id)?.kind;
      return {
        ...(kind && { kind }),
        ...(similarityOnly
          ? this.#recurs(db, side, viewer, tuning)
          : { proof: [] }),
      };
    };
    const leftStart = start(l),
      rightStart = start(r);
    const { admitted, codes } = admitSignals(
      explicit.raw,
      leftStart,
      rightStart,
    );
    const recurrence = similarityOnly
      ? [l, r].flatMap((side) => {
          const author = side.perMessage.get(side.rows[0]!.id);
          return author ? [recurrenceRef(author.id)] : [];
        })
      : [];
    const left = l.rows.map((m) => m.id),
      right = r.rows.map((m) => m.id);
    const fence = !canJoin(db, left, right);
    if (fence) codes.push('cut');
    const prompt =
      admitted.length && !fence
        ? buildPairPrompt(l.prompt, r.prompt, admitted, tuning.promptSideChars)
        : undefined;
    if (admitted.length && !fence && !prompt) codes.push('witness_budget');
    const materials = distinctSupport([
      ...l.evidence.values(),
      ...r.evidence.values(),
      ...[...explicit.witnesses].flatMap(
        (id) => capture(db, messageRef(id)) ?? [],
      ),
      ...(leftStart.proof ?? []),
      ...(rightStart.proof ?? []),
      ...(vector?.status === 'ready' &&
      admitted.some((s) => s.code === 'similarity')
        ? vectorSupport.flatMap((item) => item ?? [])
        : []),
    ]);
    const metadata = new Map([...l.metadata, ...r.metadata]);
    const policy = [
      tuning.referenceWindowMs,
      tuning.referenceUnitLimit,
      tuning.similarityWindowMs,
      tuning.similarityCosine,
      tuning.recurrenceCount,
      tuning.recurrenceCosine,
      tuning.hubTargetCount,
      tuning.promptSideChars,
    ] as const;
    const revision = fingerprint([
      viewer,
      a.members.map((m) => m.id),
      b.members.map((m) => m.id),
      materials,
      policy,
      explicit.raw,
      admitted,
      codes,
      vector,
      pairPromptVersion,
    ]);
    return {
      kind: 'prepared' as const,
      viewer,
      left,
      right,
      explicit,
      admitted,
      codes,
      prompt,
      materials,
      metadata,
      revision,
      recurrence,
      pending: vector?.status === 'pending',
    };
  }

  async #pair(ctx: JobContext, o: Extract<GroupingOperands, { kind: 'pair' }>) {
    const key = keyOf(o);
    const prepared = ctx.read((db) => ({
      snapshot: this.#pairInput(db, o.parts),
      work: this.#work(db, key),
    }));
    const { snapshot, work } = prepared;
    if (!snapshot || !work) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const hasHidden = (db: ReadDatabase) =>
      this.#hidden(db, key, snapshot.viewer);
    if (ctx.read(hasHidden)) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    if (snapshot.kind !== 'prepared') {
      ctx.commitIfCurrent(idle, (tx) => {
        if (snapshot.vanished && !snapshot.inaccessible && !hasHidden(tx.db)) {
          this.#retire(tx, key, snapshot.viewer);
          tx.db
            .update(groupingWork)
            .set({ state: 'none', revision: null })
            .where(eq(groupingWork.key, key))
            .run();
        }
      });
      return;
    }
    if (snapshot.revision === work.revision && work.state !== 'dirty') {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const guards = this.#guards(
      snapshot.viewer,
      snapshot.materials,
      (db) => this.#pairInput(db, o.parts)?.revision === snapshot.revision,
      (db) => this.#work(db, key)?.generation === work.generation,
    );
    const status =
      snapshot.codes.length && !snapshot.prompt && !snapshot.pending
        ? 'guarded'
        : snapshot.pending &&
            !snapshot.prompt &&
            !snapshot.codes.includes('witness_budget') &&
            !snapshot.codes.includes('cut')
          ? 'pending_vectors'
          : !snapshot.prompt && snapshot.codes.length
            ? 'guarded'
            : 'none';
    const refs = [
      ...o.parts.map(partRef),
      ...snapshot.recurrence,
      ...[...snapshot.explicit.markers].map(targetRef),
    ];
    const ground = new Set(
      [
        ...snapshot.explicit.witnesses,
        ...snapshot.explicit.raw.flatMap(({ left, right }) => [left, right]),
      ].map(messageRef),
    );
    const recordDependencies = (tx: DatabaseTransaction) => {
      this.#depend(tx, key, refs, snapshot.materials);
      this.#depend(
        tx,
        key,
        [],
        snapshot.materials.filter(({ materialRef }) => ground.has(materialRef)),
        'signal',
      );
    };
    const persist = (
      tx: DatabaseTransaction,
      state: Work['state'],
      judgment?: string,
    ) => {
      recordDependencies(tx);
      tx.db
        .update(groupingWork)
        .set({
          generation: work.generation + 1,
          state,
          revision: snapshot.revision,
          raw: z.array(observation).parse(snapshot.explicit.raw),
          admitted: z.array(observation).parse(snapshot.admitted),
          guards: z.array(guardCode).parse(snapshot.codes),
          ...(judgment && { judgment }),
        })
        .where(eq(groupingWork.key, key))
        .run();
    };
    if (!snapshot.prompt) {
      ctx.commitIfCurrent(guards, (tx, { stale }) => {
        if (stale) return;
        if (
          (status === 'none' ||
            (status === 'guarded' &&
              !snapshot.codes.some(
                (c) => c === 'cut' || c === 'witness_budget',
              ))) &&
          !hasHidden(tx.db)
        )
          this.#retire(tx, key, snapshot.viewer);
        persist(tx, status);
      });
      return;
    }
    const prompt = snapshot.prompt;
    // Keep observations and the reverse index while route setup is pending too.
    this.database.transaction((tx) => {
      if (
        !this.jobs.ownsAttempt(tx, ctx.job) ||
        !this.database.read(
          (db) =>
            guards.accessIntact(db) &&
            guards.notSuperseded(db) &&
            guards.inputsUnchanged(db),
        )
      )
        return;
      recordDependencies(tx);
      tx.db
        .update(groupingWork)
        .set({
          state: 'dirty',
          revision: snapshot.revision,
          raw: z.array(observation).parse(snapshot.explicit.raw),
          admitted: z.array(observation).parse(snapshot.admitted),
          guards: z.array(guardCode).parse(snapshot.codes),
        })
        .where(eq(groupingWork.key, key))
        .run();
    });
    const judged = await this.call(
      ctx,
      prompt.input,
      pairDecision,
      guards,
      o,
      (value) => validatePair(value, prompt.left, prompt.right),
    );
    if (judged.kind !== 'result')
      return judged.kind === 'finished' ? undefined : judged;
    if (!validatePair(judged.value, prompt.left, prompt.right))
      throw new Error('Invalid grouping decision');
    ctx.commitIfCurrent(guards, (tx, { stale }) => {
      if (stale) return;
      const { value, provenance } = judged;
      const judgment = this.#judgment(
        tx,
        work,
        provenance,
        pairPromptVersion,
        value,
        snapshot.materials,
        [...prompt.left, ...prompt.right],
      );
      this.#publishMetadata(
        tx,
        snapshot.viewer,
        snapshot.metadata,
        snapshot.materials,
      );
      const same = value.relation === 'same' && value.confidence === 'high';
      const effects = this.#owned(tx.db, key);
      const previousEdges = effects
        .filter((effect) => effect.kind === 'edge')
        .map((effect) => effect.id);
      const proof = snapshot.materials;
      const edge = reviseEdge(
        tx,
        this.properties,
        snapshot.viewer,
        this.now(),
        previousEdges,
        same
          ? {
              left: snapshot.left,
              right: snapshot.right,
              proof,
              disclose: value.supportingMessageIds,
            }
          : undefined,
        judgment,
      );
      for (const effect of effects)
        if (effect.kind === 'link') retireOwnedLink(tx, effect.id, this.now());
      tx.db.delete(groupingEffects).where(eq(groupingEffects.key, key)).run();
      if (edge) this.#effect(tx, key, 'edge', edge);
      if (!same && value.relation !== 'neither') {
        this.#effect(
          tx,
          key,
          'link',
          createLink(
            tx,
            this.properties,
            {
              kind: 'related',
              from: snapshot.left[0]!,
              to: snapshot.right[0]!,
              bundles: [proof],
            },
            snapshot.viewer,
            this.now(),
            { judgment, disclose: value.supportingMessageIds },
          ),
        );
      }
      this.#depend(tx, key, [], proof, 'proof');
      persist(tx, 'judged', judgment);
      this.topologyChanged(tx, [...snapshot.left, ...snapshot.right]);
      for (const id of new Set([
        componentOf(tx.db, snapshot.left[0]!),
        componentOf(tx.db, snapshot.right[0]!),
      ]))
        if (id) this.#considerSplit(tx, id, true);
    });
  }

  #guards(
    viewer: string,
    support: MaterialEvidence[],
    current: (db: ReadDatabase) => boolean,
    notSuperseded: DomainGuards['notSuperseded'] = () => true,
  ): DomainGuards {
    return {
      accessIntact: (db) =>
        viewerOf(db) === viewer &&
        support.every((s) => {
          const now = capture(db, s.materialRef);
          if (!now) {
            const id = messageIdOf(s.materialRef);
            const row =
              id &&
              db
                .select()
                .from(sourceMessages)
                .where(eq(sourceMessages.id, id))
                .get();
            // An authoritative deletion is changed input, not a permission loss.
            return (
              !!row &&
              row.deleted &&
              row.sourceVersion.kind !== 'inferred-deleted' &&
              canReadPlace(
                db,
                { sourceId: row.sourceId, identifier: row.placeId },
                viewer,
              )
            );
          }
          return (
            (!!messageIdOf(s.materialRef) ||
              !!metadataScope(db, s.materialRef, viewer)) &&
            now.accessEpoch === s.accessEpoch &&
            now.visibilityEpoch === s.visibilityEpoch &&
            now.sourceGateGeneration === s.sourceGateGeneration
          );
        }),
      notSuperseded,
      inputsUnchanged: current,
    };
  }

  #hidden(db: ReadDatabase, key: string, viewer: string) {
    return db
      .select()
      .from(groupingSupport)
      .where(
        and(eq(groupingSupport.key, key), eq(groupingSupport.role, 'proof')),
      )
      .all()
      .some(({ ref }) => {
        const id = messageIdOf(ref);
        if (!id) {
          if (ref.startsWith('source-evidence:')) {
            // A retired assertion is invalid evidence, not lost access.
            const fact = db
              .select()
              .from(sourceEvidence)
              .where(eq(sourceEvidence.id, ref.slice(16)))
              .get();
            return (
              !!fact?.current &&
              (!metadataScope(db, ref, viewer) || !capture(db, ref))
            );
          }
          return (
            !ref.startsWith('participant-view:') &&
            (!metadataScope(db, ref, viewer) || !capture(db, ref))
          );
        }
        const m = db
          .select()
          .from(sourceMessages)
          .where(eq(sourceMessages.id, id))
          .get();
        return (
          !!m &&
          (m.sourceVersion.kind === 'inferred-deleted' ||
            !canReadPlace(
              db,
              { sourceId: m.sourceId, identifier: m.placeId },
              viewer,
            ))
        );
      });
  }

  #owned(db: ReadDatabase, key: string) {
    return db
      .select()
      .from(groupingEffects)
      .where(eq(groupingEffects.key, key))
      .all();
  }
  #effect(
    tx: DatabaseTransaction,
    key: string,
    kind: 'edge' | 'link' | 'cut',
    id: string,
  ) {
    tx.db.insert(groupingEffects).values({ key, kind, id }).run();
  }
  #retire(tx: DatabaseTransaction, key: string, viewer: string, only?: 'link') {
    const effects = this.#owned(tx.db, key).filter((effect) =>
      only ? effect.kind === only : effect.kind !== 'cut',
    );
    const edges = effects.filter((e) => e.kind === 'edge').map((e) => e.id);
    if (edges.length)
      reviseEdge(tx, this.properties, viewer, this.now(), edges);
    for (const { kind, id } of effects) {
      if (kind === 'link') retireOwnedLink(tx, id, this.now());
      tx.db
        .delete(groupingEffects)
        .where(
          and(
            eq(groupingEffects.key, key),
            eq(groupingEffects.kind, kind),
            eq(groupingEffects.id, id),
          ),
        )
        .run();
    }
    if (edges.length) this.topologyChanged(tx, []);
  }
  #judgment(
    tx: DatabaseTransaction,
    work: Work,
    p: GroupingProvenance,
    version: string,
    value: z.infer<typeof decision>,
    manifest: MaterialEvidence[],
    promptIds: readonly string[],
  ) {
    const id = randomUUID();
    const ordinal = new Map(
      promptIds.map((messageId, index) => [messageRef(messageId), index]),
    );
    tx.db
      .insert(groupingJudgments)
      .values({
        id,
        key: work.key,
        generation: work.generation + 1,
        completed: this.now(),
        task: p.task,
        provider: p.provider,
        model: p.model,
        revision: p.revisionId,
        prompt: version,
        kind: work.kind === 'split' ? 'split' : 'pair',
        decision: decision.parse(value),
        manifest: inputManifest.parse(
          manifest.map((entry) => ({
            ...entry,
            promptOrdinal: ordinal.get(entry.materialRef),
          })),
        ),
      })
      .run();
    return id;
  }
  #publishMetadata(
    tx: DatabaseTransaction,
    viewer: string,
    metadata: Side['metadata'],
    materials: MaterialEvidence[],
  ) {
    const proofs = materials.flatMap((m) => {
      const fact = metadata.get(m.materialRef);
      return fact
        ? [
            {
              ...fact,
              metadata: true as const,
              ref: m.materialRef,
              viewer,
              version: m.observedVersion,
              deletion: 'none' as const,
            },
          ]
        : [];
    });
    if (proofs.length)
      recordOperation(tx, 'visibility', 'grouping-metadata', this.now(), [], {
        proofs,
      });
  }

  // Split progress is attached to messages, not a conversation ID that can be retired or divided.
  #considerSplit(tx: DatabaseTransaction, id: string, live: boolean) {
    const count =
      tx.db.get<{
        total: number;
      }>(sql`SELECT count(*) AS total FROM ${conversationMembership}
      LEFT JOIN ${groupingReviewed} USING(message_id)
      JOIN ${sourceMessages} ON ${sourceMessages.id} = ${conversationMembership.messageId}
      WHERE ${conversationMembership.conversationId} = ${id} AND ${groupingReviewed.message} IS NULL AND NOT ${sourceMessages.deleted}`)
        ?.total ?? 0;
    const forced = tx.db
      .select()
      .from(groupingAfterOutcome)
      .innerJoin(
        conversationMembership,
        eq(conversationMembership.messageId, groupingAfterOutcome.message),
      )
      .where(
        and(
          eq(conversationMembership.conversationId, id),
          eq(groupingAfterOutcome.checked, false),
        ),
      )
      .get();
    if (
      forced ||
      count >= readGroupingTuning(this.config, tx.db).splitMessageCount
    )
      this.#enqueue(tx, { kind: 'split', conversation: id }, live);
  }

  reconsiderAfterOutcome(
    tx: DatabaseTransaction,
    conversation: string,
    ids: readonly string[],
  ) {
    for (const message of new Set(ids)) {
      if (componentOf(tx.db, message) !== conversation) continue;
      tx.db
        .insert(groupingAfterOutcome)
        .values({ message })
        .onConflictDoNothing()
        .run();
    }
    this.#considerSplit(tx, conversation, true);
  }

  #splitInput(db: ReadDatabase, conversation: string, after?: string | null) {
    const viewer = viewerOf(db);
    if (!viewer) return;
    const rows = db
      .select({ m: sourceMessages })
      .from(conversationMembership)
      .innerJoin(
        sourceMessages,
        eq(sourceMessages.id, conversationMembership.messageId),
      )
      .where(eq(conversationMembership.conversationId, conversation))
      .all()
      .map(({ m }) => m)
      .sort(compareSource);
    const side = readSide(db, rows, viewer, this.authors);
    if (
      !side ||
      side.rows.length !==
        rows.filter((m) =>
          m.deleted && m.sourceVersion.kind !== 'inferred-deleted'
            ? false
            : true,
        ).length
    )
      return;
    const tuning = readGroupingTuning(this.config, db);
    const revision = fingerprint([
      side.prompt,
      [...side.evidence.values()],
      rows.map((m) => m.id),
      tuning.splitMessageCount,
      tuning.promptSideChars,
      splitPromptVersion,
    ]);
    const missing =
      db.get<{
        total: number;
      }>(sql`SELECT count(*) AS total FROM ${conversationMembership}
      JOIN ${sourceMessages} ON ${sourceMessages.id} = ${conversationMembership.messageId}
      LEFT JOIN ${groupingReviewed} USING(message_id) WHERE ${conversationMembership.conversationId} = ${conversation}
      AND ${groupingReviewed.message} IS NULL AND NOT ${sourceMessages.deleted}`)
        ?.total ?? 0;
    const forced = db
      .select()
      .from(groupingAfterOutcome)
      .innerJoin(
        conversationMembership,
        eq(conversationMembership.messageId, groupingAfterOutcome.message),
      )
      .where(
        and(
          eq(conversationMembership.conversationId, conversation),
          eq(groupingAfterOutcome.checked, false),
        ),
      )
      .get();
    if (!forced && missing < tuning.splitMessageCount) return;
    const start = after
      ? side.prompt.messages.findIndex((m) => m.id === after) + 1
      : 0;
    const budget = tuning.promptSideChars * 2;
    const context = side.prompt.messages
      .slice(Math.max(0, start - 2), start)
      .map((m) => ({ ...m, text: m.text.slice(0, 500) }));
    const reviewed = [];
    let prompt: string | undefined;
    for (const message of side.prompt.messages.slice(start)) {
      reviewed.push({
        ...message,
        text:
          message.text.length > 1800
            ? message.text.slice(0, 1800) + '…'
            : message.text,
      });
      const next = buildSplitPrompt(reviewed, context, budget);
      if (!next) {
        reviewed.pop();
        break;
      }
      prompt = next;
    }
    return {
      viewer,
      side,
      rows,
      revision,
      prompt,
      reviewed,
      context,
      complete: start + reviewed.length === side.rows.length,
    };
  }

  async #split(
    ctx: JobContext,
    o: Extract<GroupingOperands, { kind: 'split' }>,
  ) {
    const key = keyOf(o);
    const { input, work } = ctx.read((db) => {
      const work = this.#work(db, key);
      const first = this.#splitInput(db, o.conversation);
      return {
        work,
        input:
          first?.revision === work?.revision && work?.cursor
            ? this.#splitInput(db, o.conversation, work.cursor)
            : first,
      };
    });
    if (!input?.prompt || !work) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const { viewer, reviewed, context, revision, rows, side } = input;
    const manifest = distinctSupport(
      [...context, ...reviewed].map((m) =>
        side.evidence.get(messageRef(m.id))!,
      ),
    );
    const ids = reviewed.map((m) => m.id);
    const guards = this.#guards(
      viewer,
      manifest,
      (db) => this.#splitInput(db, o.conversation)?.revision === revision,
    );
    const result = await this.call(
      ctx,
      input.prompt,
      splitDecision,
      guards,
      o,
      (value) => validateSplit(value, ids),
    );
    if (result.kind !== 'result')
      return result.kind === 'finished' ? undefined : result;
    if (!validateSplit(result.value, ids))
      throw new Error('Invalid split decision');
    ctx.commitIfCurrent(guards, (tx, { stale }) => {
      if (stale) return;
      const judgment = this.#judgment(
        tx,
        work,
        result.provenance,
        splitPromptVersion,
        result.value,
        manifest,
        [...context.map((message) => message.id), ...ids],
      );
      const [root, ...later] = result.value.segments;
      const split =
        later.length > 0 &&
        ((input.complete && !context.length) ||
          later.every(
            (segment) =>
              'supportingMessageIds' in segment &&
              this.#splitLink(
                tx.db,
                side,
                root!.messageIds,
                segment.messageIds,
                segment.supportingMessageIds,
              ),
          ));
      if (split) {
        const move = new Set(later.flatMap((s) => s.messageIds));
        const rootIds = rows.filter((m) => !move.has(m.id)).map((m) => m.id);
        // In a partial scan, do not expel the historical earliest member.
        if (rootIds[0] === rows[0]!.id) {
          const segments = [rootIds, ...later.map((s) => s.messageIds)];
          const cut = applyModelCut(
            tx,
            this.properties,
            viewer,
            o.conversation,
            segments,
            manifest,
            this.now(),
            judgment,
            ids,
          );
          const owner = this.#row(tx, {
            kind: 'split',
            conversation: o.conversation,
            cut,
          });
          tx.db
            .update(groupingWork)
            .set({ state: 'judged' })
            .where(eq(groupingWork.key, owner))
            .run();
          tx.db
            .insert(groupingCuts)
            .values({ id: cut, reviewed: ids, segments })
            .run();
          this.#effect(tx, owner, 'cut', cut);
          this.#depend(tx, owner, [], manifest, 'proof');
          this.#publishSplitLinks(
            tx,
            owner,
            viewer,
            side,
            result.value,
            manifest,
            judgment,
          );
          this.unitsChanged(
            tx,
            rows.flatMap(
              (m) =>
                tx.db
                  .select({ id: conversationMembership.unitId })
                  .from(conversationMembership)
                  .where(eq(conversationMembership.messageId, m.id))
                  .get()?.id ?? [],
            ),
          );
          this.topologyChanged(
            tx,
            rows.map((m) => m.id),
          );
        }
      }
      if (input.complete || split) {
        for (const id of input.complete ? side.rows.map((m) => m.id) : ids) {
          tx.db
            .insert(groupingReviewed)
            .values({ message: id })
            .onConflictDoNothing()
            .run();
          tx.db
            .update(groupingAfterOutcome)
            .set({ checked: true })
            .where(eq(groupingAfterOutcome.message, id))
            .run();
        }
      }
      this.#depend(tx, key, [], manifest);
      tx.db
        .update(groupingWork)
        .set({
          generation: work.generation + 1,
          state: 'judged',
          judgment,
          revision,
          cursor: input.complete || split ? null : ids.at(-1)!,
          watermark: input.complete
            ? side.rows.map((m) => m.id)
            : work.watermark,
        })
        .where(eq(groupingWork.key, key))
        .run();
      if (!input.complete && !split) return continueWith(o);
    });
  }

  #publishSplitLinks(
    tx: DatabaseTransaction,
    owner: string,
    viewer: string,
    side: Side,
    value: z.infer<typeof splitDecision>,
    proof: MaterialEvidence[],
    judgment: string,
  ) {
    const [root, ...later] = value.segments;
    for (const segment of later) {
      if (
        !('relation' in segment) ||
        segment.relation !== 'related' ||
        !this.#splitLink(
          tx.db,
          side,
          root!.messageIds,
          segment.messageIds,
          segment.supportingMessageIds,
        )
      )
        continue;
      const id = createLink(
        tx,
        this.properties,
        {
          kind: 'related',
          from: root!.messageIds[0]!,
          to: segment.messageIds[0]!,
          bundles: [proof],
        },
        viewer,
        this.now(),
        { judgment, disclose: segment.supportingMessageIds },
      );
      this.#effect(tx, owner, 'link', id);
    }
  }

  #cutInput(db: ReadDatabase, id: string) {
    const cut = db
      .select()
      .from(groupingCuts)
      .where(eq(groupingCuts.id, id))
      .get();
    const viewer = viewerOf(db);
    if (!cut || !viewer) return;
    const rows = db
      .select()
      .from(sourceMessages)
      .where(inArray(sourceMessages.id, cut.reviewed))
      .all()
      .sort(compareSource);
    if (
      rows.some(
        (m) =>
          m.sourceVersion.kind === 'inferred-deleted' ||
          !canReadPlace(
            db,
            { sourceId: m.sourceId, identifier: m.placeId },
            viewer,
          ),
      )
    )
      return;
    const side = readSide(db, rows, viewer, this.authors);
    const manifest =
      side?.rows.map((m) => side.evidence.get(messageRef(m.id))!) ?? [];
    const tuning = readGroupingTuning(this.config, db);
    const revision = fingerprint([
      viewer,
      rows.map((m) => [m.id, m.materialVersion, m.deleted]),
      manifest,
      tuning.promptSideChars,
      splitPromptVersion,
    ]);
    const prompt =
      side &&
      buildSplitPrompt(
        side.prompt.messages.map((m) => ({
          ...m,
          text: m.text.slice(0, 1800),
        })),
        [],
        tuning.promptSideChars * 2,
      );
    return { cut, viewer, side, manifest, revision, prompt };
  }

  async #recheck(
    ctx: JobContext,
    o: Extract<GroupingOperands, { kind: 'split' }>,
    cutId: string,
  ) {
    const key = keyOf(o);
    const { input, work } = ctx.read((db) => ({
      input: this.#cutInput(db, cutId),
      work: this.#work(db, key),
    }));
    if (!input || !work || work.state !== 'dirty') {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const { cut, manifest, viewer, prompt, side, revision } = input;
    const guards = this.#guards(
      viewer,
      manifest,
      (db) => this.#cutInput(db, cutId)?.revision === revision,
    );
    const withdraw = (tx: DatabaseTransaction, judgment?: string) => {
      this.#retire(tx, key, viewer, 'link');
      const ids = withdrawModelCut(tx, cut.id, this.now(), judgment);
      tx.db.delete(groupingCuts).where(eq(groupingCuts.id, cut.id)).run();
      tx.db.delete(groupingEffects).where(eq(groupingEffects.key, key)).run();
      tx.db
        .update(groupingWork)
        .set({
          state: 'none',
          revision,
          ...(judgment && { judgment, generation: work.generation + 1 }),
        })
        .where(eq(groupingWork.key, key))
        .run();
      this.#depend(tx, key, [], [], 'proof');
      this.placementsChanged(tx, ids);
      this.topologyChanged(tx, ids);
      return ids;
    };
    if (!side || side.rows.length < 2) {
      ctx.commitIfCurrent(guards, (tx, { stale }) => {
        if (!stale) withdraw(tx);
      });
      return;
    }
    if (!prompt) {
      ctx.commitIfCurrent(idle, () => {});
      return;
    }
    const reviewed = side.rows.map((m) => m.id);
    const exact = (value: z.infer<typeof splitDecision>) =>
      validateSplit(value, reviewed);
    const result = await this.call(
      ctx,
      prompt,
      splitDecision,
      guards,
      o,
      exact,
    );
    if (result.kind !== 'result')
      return result.kind === 'finished' ? undefined : result;
    if (!exact(result.value)) throw new Error('Invalid cut recheck');
    ctx.commitIfCurrent(guards, (tx, { stale }) => {
      if (stale) return;
      const judgment = this.#judgment(
        tx,
        work,
        result.provenance,
        splitPromptVersion,
        result.value,
        manifest,
        reviewed,
      );
      const segments = result.value.segments.map(
        (segment) => segment.messageIds,
      );
      if (segments.length === 1) {
        withdraw(tx, judgment);
        return;
      }
      const prior = cut.segments
        .map((ids) => ids.filter((id) => reviewed.includes(id)))
        .filter((ids) => ids.length);
      const same = JSON.stringify(prior) === JSON.stringify(segments);
      if (same) {
        this.#retire(tx, key, viewer, 'link');
        recordOperation(
          tx,
          'visibility',
          'grouping-cut-proof-revised',
          this.now(),
          [],
          {
            cutVersion: 1,
            modelCuts: [{ id: cut.id, cohort: reviewed, proof: [manifest] }],
          },
          manifest,
          judgment,
        );
        this.#depend(tx, key, [], manifest, 'proof');
        this.#publishSplitLinks(
          tx,
          key,
          viewer,
          side,
          result.value,
          manifest,
          judgment,
        );
        tx.db
          .update(groupingWork)
          .set({
            state: 'judged',
            revision,
            generation: work.generation + 1,
            judgment,
          })
          .where(eq(groupingWork.key, key))
          .run();
        this.topologyChanged(tx, reviewed);
      } else {
        const members = withdraw(tx, judgment);
        // A replacement partitions only a still-contiguous cohort. Previously
        // separated components need new pair evidence rather than an implicit join.
        const component = componentOf(tx.db, reviewed[0]!);
        if (
          !component ||
          !reviewed.every((id) => componentOf(tx.db, id) === component)
        )
          return;
        const move = new Set(segments.slice(1).flat());
        const kept = members.filter(
          (id) => !move.has(id) && componentOf(tx.db, id) === component,
        );
        const nextSegments = [kept, ...segments.slice(1)];
        const id = applyModelCut(
          tx,
          this.properties,
          viewer,
          component,
          nextSegments,
          manifest,
          this.now(),
          judgment,
          reviewed,
        );
        const owner = this.#row(tx, {
          kind: 'split',
          conversation: component,
          cut: id,
        });
        tx.db
          .update(groupingWork)
          .set({ state: 'judged' })
          .where(eq(groupingWork.key, owner))
          .run();
        tx.db
          .insert(groupingCuts)
          .values({ id, reviewed, segments: nextSegments })
          .run();
        this.#effect(tx, owner, 'cut', id);
        this.#depend(tx, owner, [], manifest, 'proof');
        this.#publishSplitLinks(
          tx,
          owner,
          viewer,
          side,
          result.value,
          manifest,
          judgment,
        );
        this.placementsChanged(tx, members);
      }
    });
  }

  #splitLink(
    db: ReadDatabase,
    side: Side,
    root: string[],
    later: string[],
    support: string[],
  ) {
    if (
      support.some((id) => root.includes(id)) &&
      support.some((id) => later.includes(id))
    )
      return true;
    if (support.length !== 1 || !later.includes(support[0]!)) return false;
    const m = side.rows.find((row) => row.id === support[0]);
    if (!m) return false;
    return side.rows.some(
      (other) =>
        root.includes(other.id) &&
        ((other.sourceId === m.sourceId &&
          other.placeId === m.placeId &&
          other.identifier === m.parentId) ||
          side.references.some(
            (ref) =>
              ref.messageId === m.id &&
              ref.namespace === 'slack' &&
              ref.identifier === slackTarget(db, other),
          )),
    );
  }
}
