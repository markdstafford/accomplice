import { createHash, randomUUID } from 'node:crypto';
import { and, eq, isNull, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  conversationProjectionHold,
  projectedConversationScope,
} from '@accomplice/conversations';
import type {
  AuthorLookup,
  ConversationScope,
  ConversationProjectionObserver,
} from '@accomplice/conversations';
import {
  blocked,
  continueWith,
  type Disposition,
  type DomainGuards,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import type {
  MaterialEvidence,
  ModelDetails,
  Properties,
} from '@accomplice/properties';
import {
  slackModelOpen,
  type RecordProjectionChange,
} from '@accomplice/sources';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import {
  TopicCatalog,
  TopicError,
  defineTopicProperties,
  semanticsMaterial,
  topicMaterial,
  type Edit,
  type Fields,
  type PersonLookup,
  type Topic,
} from './catalog.js';
import {
  binding,
  dropMapping,
  mappingList,
  mappingById,
  mappingView,
  permit,
  picker,
  putMapping,
  type SourceBinding,
} from './mappings.js';
import { saveBasis } from './assignment/storage.js';
import { Membership } from './assignment/projection.js';
import { affectsTopicFacts, recordImpact } from './assignment/record-impact.js';
import {
  captureConversation,
  rowAt,
  rowMessages,
  rowPage,
  rowProof,
} from './assignment/rows.js';
import {
  judgePrompt,
  recipe,
  judgment,
  selectCandidates,
  task,
  validateJudgments,
  type Judgments,
} from './assignment/judge.js';
import {
  personalTopics as storage,
  personalTopicBases as bases,
  personalTopicChoices as choices,
  personalTopicChoiceMessages as scopes,
  personalTopicBasisSupport as supportRows,
  personalTopicEvaluations as evaluations,
} from './schema/topics.js';
import { registerTopicReads, topicRoster } from './property-reads.js';
import { TopicVectors } from './assignment/vectors.js';
import type { Embeddings, InputRef } from '@accomplice/embeddings';
import { assignmentTuning as tuning } from './tuning.js';
import type { TopicTarget } from '@accomplice/contract';

const assign = 'topics.assign';
const scan = 'topics.scan';
const obligations = {
  row: (viewer: string, address: string) => ({
    type: assign,
    key: assign + ':' + viewer + ':' + address,
    payload: { viewer, address },
  }),
  scan: (viewer: string, after = '', unevaluated = false) => ({
    type: scan,
    key: scan + ':' + viewer + (unevaluated ? ':history' : ''),
    payload: { viewer, after, unevaluated },
  }),
};
const held = (sourceId: string) => 'topics-source-held:' + sourceId;
const retry = { kind: 'safe', maxAttempts: 5, baseDelayMs: 2_000 } as const;
const ready = {
  accessIntact: () => true,
  notSuperseded: () => true,
  inputsUnchanged: () => true,
};
const opaque = z.string().max(128);
const rowJob = z.strictObject({
  viewer: opaque,
  address: opaque,
  fingerprint: z.string().max(64).optional(),
});
const scanJob = z.strictObject({
  viewer: opaque,
  after: opaque,
  unevaluated: z.boolean().optional(),
});
type Evaluation = {
  born: number;
  fingerprint: string;
  roster: string;
  topology: string[];
  candidates: string[];
  coverage: string[];
  support: MaterialEvidence[];
  prompt: string | null;
};

type ScopeResult =
  | { kind: 'not_found' | 'ambiguous' | 'catching_up' }
  | { kind: 'row'; scope: ConversationScope };
export interface TopicOptions {
  viewer: string;
  now: () => number;
  person: PersonLookup;
  author: AuthorLookup;
  scope(
    tx: DatabaseTransaction,
    address: string,
    viewer: string,
    intent: 'action' | 'read',
  ): ScopeResult;
  prepare(tx: DatabaseTransaction, viewer: string): boolean;
  generate(
    job: JobContext,
    prompt: string,
    schema: typeof judgment,
    guards: DomainGuards & {
      dispatchBlock(db: ReadDatabase): string | undefined;
    },
    payload: z.infer<typeof rowJob>,
    validate: (value: Judgments) => boolean,
  ): Promise<
    | Disposition
    | { kind: 'finished' }
    | { kind: 'result'; value: Judgments; provenance: ModelDetails }
  >;
  embeddings?: Embeddings;
  onMembershipChanged?: (tx: DatabaseTransaction, address: string) => void;
}

export class Topics implements ConversationProjectionObserver {
  readonly catalog: TopicCatalog;
  readonly membership: Membership;
  readonly viewer: string;
  readonly vectors?: TopicVectors;
  readonly #permissionWork = new WeakSet<DatabaseTransaction>();
  readonly #recordWork = new WeakMap<
    DatabaseTransaction,
    RecordProjectionChange[]
  >();
  readonly #materialWork = new WeakMap<DatabaseTransaction, Set<string>>();
  constructor(
    private database: ApplicationDatabase,
    private properties: Properties,
    private jobs: Jobs,
    private options: TopicOptions,
  ) {
    this.viewer = options.viewer;
    defineTopicProperties(properties);
    this.catalog = new TopicCatalog(properties, options.person);
    this.membership = new Membership(
      properties,
      this.catalog,
      options.onMembershipChanged,
    );
    registerTopicReads(properties, this.catalog, this.membership, this.viewer);
    if (options.embeddings)
      this.vectors = new TopicVectors(
        options.embeddings,
        properties,
        options.viewer,
        this.catalog,
      );
    for (const kind of [
      'topic.membership.added',
      'topic.membership.removed',
      'topic.basis.changed',
    ])
      database.changeLog.registerKind(kind, { row: 'id' });
    database.changeLog.registerKind('topic.edited', {});
    database.changeLog.registerKind('topic.access.changed', {});
    database.changeLog.registerKind('topic.presentation.changed', {});
    jobs.defineJobType({
      type: assign,
      payload: rowJob,
      keyFor: ({ viewer, address }) => obligations.row(viewer, address).key,
      priorityClass: 'background',
      debounceMs: tuning.debounceMs,
      maxWaitMs: tuning.maxWaitMs,
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, payload) => this.#judge(job, payload),
    });
    jobs.defineJobType({
      type: scan,
      payload: scanJob,
      keyFor: ({ viewer, unevaluated }) =>
        obligations.scan(viewer, '', unevaluated).key,
      priorityClass: 'background',
      debounceMs: tuning.debounceMs,
      maxWaitMs: tuning.maxWaitMs,
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { viewer, after, unevaluated = false }) => {
        const waiting = this.database.transaction((tx) => {
          const live = binding(tx.db);
          return (
            viewer === this.viewer &&
            this.#hasTopics(tx.db) &&
            !!live &&
            !this.options.prepare(tx, live.viewer)
          );
        });
        if (waiting) return blocked(conversationProjectionHold);
        job.commitIfCurrent(ready, (tx) => {
          if (viewer !== this.viewer || !this.#hasTopics(tx.db)) return;
          const live = binding(tx.db);
          if (!live) return;
          const page = rowPage(
            tx.db,
            live,
            after,
            tuning.pageSize,
            unevaluated ? viewer : undefined,
          );
          const roster = this.#candidates(tx.db, viewer);
          for (const { address } of page) {
            this.vectors?.rowChanged(tx, address, false, true);
            this.membership.publish(tx, viewer, address, live);
            this.#enqueueIfDue(tx, live, address, roster);
          }
          if (page.length === tuning.pageSize)
            return continueWith({
              viewer,
              after: page.at(-1)!.address,
              unevaluated,
            });
        });
      },
    });
  }

  #hasTopics(db: ReadDatabase) {
    return !!db
      .select({ id: storage.topicId })
      .from(storage)
      .where(and(eq(storage.viewer, this.viewer), isNull(storage.mergedInto)))
      .limit(1)
      .get();
  }

  seed(tx: DatabaseTransaction) {
    if (
      this.#hasTopics(tx.db) &&
      !this.jobs.hasObligation(tx, obligations.scan(this.viewer).key)
    )
      this.jobs.enqueue(tx, obligations.scan(this.viewer));
  }

  #scan(tx: DatabaseTransaction, unevaluated = false) {
    if (this.#hasTopics(tx.db))
      this.jobs.enqueue(tx, obligations.scan(this.viewer, '', unevaluated));
  }

  vectorPublished(tx: DatabaseTransaction, ref?: InputRef) {
    if (!this.#hasTopics(tx.db)) return;
    if (!ref) {
      this.#scan(tx);
      return;
    }
    const affected = this.vectors?.reconsiderOnPublication(tx.db, ref);
    if (affected === 'scan') this.#scan(tx);
    else if (affected) {
      const live = binding(tx.db);
      if (live) this.#enqueueIfDue(tx, live, affected);
    }
  }

  wakeSource(tx: DatabaseTransaction, sourceId: string) {
    this.jobs.unblock(tx, held(sourceId));
  }

  admitNewMessages() {
    /* The following projection callback supplies current row IDs. */
  }
  project() {
    return {};
  } // Topic membership is exposed by its separate personal route.
  reconcile(
    tx: DatabaseTransaction,
    {
      changed,
      retired,
      reshaped,
      permissions,
      placeMetadataOnly,
      identityOnly,
      deferRefresh,
    }: Parameters<ConversationProjectionObserver['reconcile']>[1],
  ) {
    if (permissions.size) {
      this.permissionChanged(tx);
      return;
    }
    if (!this.#hasTopics(tx.db)) return;
    const live = binding(tx.db);
    for (const address of new Set([...changed, ...retired, ...reshaped])) {
      if (
        placeMetadataOnly?.has(address) &&
        !retired.has(address) &&
        !reshaped.has(address)
      )
        continue;
      if (
        identityOnly?.has(address) &&
        live &&
        !retired.has(address) &&
        !reshaped.has(address)
      ) {
        if (this.membership.publish(tx, this.viewer, address, live, true))
          this.#enqueueIfDue(tx, live, address);
        continue;
      }
      if (retired.has(address))
        this.jobs.retireUnclaimed(
          tx,
          obligations.row(this.viewer, address).key,
        );
      const key = and(
        eq(bases.viewer, this.viewer),
        eq(bases.address, address),
      );
      if (retired.has(address) || reshaped.has(address))
        tx.db
          .delete(evaluations)
          .where(
            and(
              eq(evaluations.viewer, this.viewer),
              eq(evaluations.address, address),
            ),
          )
          .run();
      this.vectors?.rowChanged(tx, address, retired.has(address));
      if (retired.has(address) || reshaped.has(address))
        tx.db.delete(bases).where(key).run();
      else {
        const next = live && this.#evaluation(tx.db, live, address);
        if (next && this.#answered(tx, address, next)) continue;
        this.#pruneOrStale(tx, address, live);
      }
      this.membership.publish(tx, this.viewer, address, live);
      if (live && !retired.has(address) && !deferRefresh)
        this.#enqueueIfDue(tx, live, address);
    }
    if (deferRefresh && (changed.size || reshaped.size)) this.#scan(tx, true);
  }

  recordsChanged(tx: DatabaseTransaction, change: RecordProjectionChange) {
    // Gate changes only wake work previously parked by the projection observer.
    if (change.kind === 'history-finished') {
      this.#scan(tx, true);
      return;
    }
    if (change.kind === 'place-access') {
      if (binding(tx.db)?.viewer === change.viewer)
        this.database.beforeCommit(tx, () => this.permissionChanged(tx));
      return;
    }
    if (
      (change.kind !== 'place' || change.change === 'access-changed') &&
      change.kind !== 'work-item' &&
      (change.kind !== 'evidence' ||
        !(
          affectsTopicFacts(change.fact.assertion) ||
          (change.previousFact &&
            affectsTopicFacts(change.previousFact.assertion))
        ))
    )
      return;
    if (!this.#hasTopics(tx.db)) return;

    const batch = this.#recordWork.get(tx);
    if (batch) {
      batch.push(change);
      return;
    }
    const changes = [change];
    this.#recordWork.set(tx, changes);
    this.database.beforeCommit(tx, () => {
      const live = binding(tx.db);
      if (!live || this.#permissionWork.has(tx)) return;
      const { addresses, invalidate } = recordImpact(
        tx.db,
        this.viewer,
        live,
        changes,
      );
      for (const address of addresses) {
        // A support or label edit may refresh a mapping proof without
        // changing which topics are eligible for the model.
        if (this.membership.publish(tx, this.viewer, address, live, true))
          this.#enqueueIfDue(tx, live, address);
      }
      if (invalidate) this.#accessChanged(tx);
    });
  }

  materialChanged(tx: DatabaseTransaction, ref: string) {
    if (
      !/^(participant-view|source-account|source-evidence):/.test(ref) ||
      !this.#hasTopics(tx.db)
    )
      return;
    const present = this.#materialWork.get(tx);
    if (present) {
      present.add(ref);
      return;
    }
    const changed = new Set([ref]);
    this.#materialWork.set(tx, changed);
    this.database.beforeCommit(tx, () => {
      // A name or account proof can have been read without being cited.
      // Withdraw those bases before advancing the log head for this edit.
      const affected = tx.db
        .select({ address: supportRows.address })
        .from(supportRows)
        .where(
          and(
            eq(supportRows.viewer, this.viewer),
            inArray(supportRows.ref, [...changed]),
          ),
        )
        .groupBy(supportRows.address)
        .all();
      const live = binding(tx.db);
      for (const { address } of affected) {
        this.#pruneOrStale(tx, address, live, false);
        this.membership.publish(tx, this.viewer, address, live, true);
        this.vectors?.rowChanged(tx, address, !live);
        if (live) this.#enqueueIfDue(tx, live, address);
      }
      this.peopleChanged(tx);
    });
  }

  peopleChanged(tx: DatabaseTransaction) {
    if (!this.#hasTopics(tx.db)) return;
    for (const topic of this.#candidates(tx.db, this.viewer)) {
      const revision = this.catalog.refreshPeople(tx, topic);
      if (!revision) continue;
      this.#edit(tx, revision);
    }
  }

  permissionChanged(tx: DatabaseTransaction) {
    if (this.#permissionWork.has(tx) || !this.#hasTopics(tx.db)) return;
    this.#permissionWork.add(tx);
    this.peopleChanged(tx);
    const live = binding(tx.db);
    for (const { address } of this.membership.known(tx.db, this.viewer)) {
      this.#pruneOrStale(tx, address, live, false);
      this.membership.publish(tx, this.viewer, address, live, true);
    }
    this.#accessChanged(tx);
    this.#scan(tx);
  }

  readonly #assignmentNotices = new WeakSet<DatabaseTransaction>();
  readonly #assignmentPurges = new WeakSet<DatabaseTransaction>();
  assignmentWordingChanged(tx: DatabaseTransaction, withdrawal = false) {
    const seen = withdrawal ? this.#assignmentPurges : this.#assignmentNotices;
    if (seen.has(tx) || this.#assignmentPurges.has(tx)) return;
    seen.add(tx);
    tx.recordChange({
      kind: 'topic.presentation.changed',
      subjectKind: 'topic',
      subjectId: 'installation',
      viewHints: ['personal-topics'],
      data: {},
      withdrawal,
    });
  }

  #accessChanged(tx: DatabaseTransaction) {
    tx.recordChange({
      kind: 'topic.access.changed',
      subjectKind: 'topic',
      subjectId: 'installation',
      viewHints: ['personal-topics'],
      data: {},
    });
  }

  #pruneOrStale(
    tx: DatabaseTransaction,
    address: string,
    live: SourceBinding | undefined,
    stale = true,
  ) {
    const key = and(eq(bases.viewer, this.viewer), eq(bases.address, address));
    const current = live && rowAt(tx.db, live, address);
    const messages = new Set(
      live && current
        ? rowMessages(tx.db, live, address).map(({ id }) => id)
        : [],
    );
    for (const b of tx.db
      .select()
      .from(bases)
      .where(and(key, eq(bases.originKey, 'model')))
      .all()) {
      const proof = and(
        key,
        eq(bases.topicId, b.topicId),
        eq(bases.originKey, b.originKey),
      );
      if (
        !current ||
        current.born !== b.born ||
        !b.basis.coveredMessageIds.every((id) => messages.has(id)) ||
        !this.properties.materialSnapshotAccessible(tx.db, b.support, {
          lastKnown: true,
        }) ||
        !this.properties.materialSnapshotCurrent(tx.db, b.support)
      )
        tx.db.delete(bases).where(proof).run();
      else if (stale && !b.basis.stale)
        tx.db
          .update(bases)
          .set({ basis: { ...b.basis, stale: true } })
          .where(proof)
          .run();
    }
  }

  #edit(tx: DatabaseTransaction, row: Topic) {
    tx.recordChange({
      kind: 'topic.edited',
      subjectKind: 'topic',
      subjectId: row.topicId,
      viewHints: ['personal-topics'],
      data: {},
    });
  }

  #publishKnown(tx: DatabaseTransaction, row: Topic, priority = false) {
    const live = binding(tx.db);
    for (const { address } of this.membership.known(tx.db, this.viewer, row))
      this.membership.publish(tx, this.viewer, address, live, priority);
  }

  create(
    tx: DatabaseTransaction,
    fields: Fields & { name: string },
    edit: Edit,
  ) {
    const row = this.catalog.create(tx, this.viewer, fields, edit);
    this.#edit(tx, row);
    this.vectors?.topicChanged(tx, row.topicId, 'reconsider');
    this.#scan(tx);
    return row;
  }
  readonly #nameObservers: ((tx: DatabaseTransaction, id: string) => void)[] =
    [];
  beforeNameWrite(observe: (tx: DatabaseTransaction, id: string) => void) {
    this.#nameObservers.push(observe);
  }
  update(tx: DatabaseTransaction, row: Topic, fields: Fields, edit: Edit) {
    if (fields.name !== undefined && fields.name !== row.name)
      for (const observe of this.#nameObservers) observe(tx, row.topicId);
    const result = this.catalog.update(tx, row, fields, edit);
    if (result.row.revision === row.revision) return row;
    this.#edit(tx, result.row);
    if (result.embedding)
      this.vectors?.topicChanged(
        tx,
        row.topicId,
        result.semantics ? 'reconsider' : 'keep-assignments',
      );
    if (result.weightsChanged || result.semantics)
      this.#publishKnown(tx, row, result.semantics);
    if (result.semantics) this.#scan(tx);
    return result.row;
  }
  delete(tx: DatabaseTransaction, row: Topic) {
    this.catalog.remove(tx, row);
    this.#edit(tx, row);
    this.vectors?.topicChanged(tx, row.topicId, 'remove');
    this.#publishKnown(tx, row);
  }
  merge(tx: DatabaseTransaction, target: Topic, source: Topic, at: number) {
    const result = this.catalog.merge(tx, target, source, at);
    this.#edit(tx, result);
    this.#edit(tx, source);
    this.vectors?.topicChanged(tx, source.topicId, 'remove');
    this.#publishKnown(tx, target);
    this.#publishKnown(tx, source);
    this.#scan(tx);
    return result;
  }

  putMapping(
    tx: DatabaseTransaction,
    row: Topic,
    target: TopicTarget,
    at: number,
    id?: string,
  ) {
    const result = putMapping(tx, row, target, id);
    const revision = result.changed
      ? this.catalog.bump(tx, row, at).revision
      : row.revision;
    if (result.changed) {
      this.#edit(tx, row);
      this.#publishKnown(tx, row, id !== undefined);
      this.#scan(tx);
    }
    return {
      mapping: mappingView(tx.db, result.row),
      revision,
      changed: result.changed,
    };
  }

  deleteMapping(tx: DatabaseTransaction, row: Topic, id: string, at: number) {
    dropMapping(tx, row, id);
    this.catalog.bump(tx, row, at);
    this.#edit(tx, row);
    this.#publishKnown(tx, row, true);
    this.#scan(tx);
  }

  mappingView = mappingView;
  mappingList = mappingList;
  mappingById = mappingById;
  picker = picker;

  getScope(
    tx: DatabaseTransaction,
    address: string,
    intent: 'action' | 'read',
  ) {
    const live = binding(tx.db);
    if (!live) throw new TopicError('not_found');
    const resolved = this.options.scope(tx, address, live.viewer, intent);
    if (resolved.kind === 'ambiguous' || resolved.kind === 'catching_up')
      throw new TopicError('topic_conflict');
    if (
      resolved.kind !== 'row' ||
      !rowProof(tx.db, this.properties, live, resolved.scope.address)
    )
      throw new TopicError('not_found');
    return { live, scope: resolved.scope };
  }

  setChoice(
    tx: DatabaseTransaction,
    address: string,
    topicId: string,
    choice: 'add' | 'remove',
    edit: Edit,
  ) {
    const topic = this.catalog.resolve(tx.db, this.viewer, topicId);
    if (!topic) throw new TopicError('not_found');
    const { live, scope } = this.getScope(tx, address, 'action');
    const id = randomUUID();
    const order = tx.recordChange({
      kind: 'topic.edited',
      subjectKind: 'topic',
      subjectId: topic.topicId,
      viewHints: ['personal-topics'],
      data: {},
    });
    tx.db
      .insert(choices)
      .values({
        viewer: this.viewer,
        topicId: topic.topicId,
        originalTopicId: topicId,
        id,
        choice,
        address: scope.address,
        order,
        ...edit,
      })
      .run();
    for (const messageId of scope.messageIds)
      tx.db
        .insert(scopes)
        .values({ viewer: this.viewer, choiceId: id, messageId })
        .run();
    this.membership.publish(tx, this.viewer, scope.address, live);
    return topic.topicId;
  }

  conversationTopics(tx: DatabaseTransaction, address: string) {
    const { live, scope } = this.getScope(tx, address, 'read');
    return this.membership.decisions(tx.db, this.viewer, scope.address, live);
  }

  prepareConversationRead(tx: DatabaseTransaction, address: string) {
    // Preserve the existing scope preparation path without rendering a reply.
    this.getScope(tx, address, 'read');
  }

  readConversationTopics(db: ReadDatabase, address: string) {
    const live = binding(db);
    if (!live) throw new TopicError('not_found');
    const reached = projectedConversationScope(db, live, address);
    if (reached.kind === 'ambiguous') throw new TopicError('topic_conflict');
    if (
      reached.kind !== 'row' ||
      !rowProof(db, this.properties, live, reached.scope.address)
    )
      throw new TopicError('not_found');
    return this.membership.decisions(
      db,
      this.viewer,
      reached.scope.address,
      live,
    );
  }

  topicsFor(tx: DatabaseTransaction, address: string, viewer: string) {
    if (viewer !== this.viewer) return [];
    const live = binding(tx.db);
    if (!live) return [];
    return this.membership.forRow(tx.db, viewer, address, live);
  }

  /** Authorized personal topic inputs and the material behind membership. */
  attentionInputs(tx: DatabaseTransaction, address: string) {
    const live = binding(tx.db);
    const item = { itemKind: 'conversation', itemId: 'r-' + address };
    const admitted = this.properties.readValue(tx, item, 'topics');
    if (!live || admitted.state === 'pending')
      return { values: null, material: [], revision: 0 };
    const viewer = this.viewer;
    const material = new Set<string>();
    const candidates = this.#candidates(tx.db, viewer);
    const evaluation = tx.db
      .select()
      .from(evaluations)
      .where(
        and(eq(evaluations.viewer, viewer), eq(evaluations.address, address)),
      )
      .get();
    const current = rowAt(tx.db, live, address);
    const complete =
      !candidates.length ||
      (evaluation?.born === current?.born &&
        evaluation?.roster === topicRoster(candidates));
    for (const candidate of candidates)
      material.add(topicMaterial(candidate.topicId));
    const basisRows = tx.db
      .select()
      .from(bases)
      .where(and(eq(bases.viewer, viewer), eq(bases.address, address)))
      .all();
    for (const row of basisRows) {
      if (
        this.properties.materialSnapshotAccessible(tx.db, row.support, {
          lastKnown: true,
        }) &&
        this.properties.materialSnapshotCurrent(tx.db, row.support)
      )
        for (const edge of row.support) material.add(edge.materialRef);
    }
    const values = this.membership
      .forRow(tx.db, viewer, address, live)
      .flatMap((membership) => {
        const topic = this.catalog.find(tx.db, viewer, membership.topicId);
        if (!topic) return [];
        material.add(topicMaterial(topic.topicId));
        const labels = membership.relationship;
        const relationship = labels.includes('owner')
          ? ('owner' as const)
          : labels.includes('contributor')
            ? ('contributor' as const)
            : labels.includes('following')
              ? ('follower' as const)
              : null;
        return [
          {
            id: topic.topicId,
            name: topic.name,
            description: topic.description,
            relationship,
            weight: membership.effectiveWeight,
          },
        ];
      });
    const revision = Number.parseInt(
      createHash('sha256')
        .update(
          JSON.stringify([
            complete,
            topicRoster(candidates),
            values.map(({ id, weight, relationship }) => [
              id,
              weight,
              relationship,
            ]),
          ]),
        )
        .digest('hex')
        .slice(0, 12),
      16,
    );
    return { values, material: [...material], revision, complete };
  }

  profileTopics(db: ReadDatabase) {
    const out = {
      owner: [],
      contributor: [],
      following: [],
    } as import('@accomplice/contract').Profile['topicsByRelationship'];
    let after = '';
    for (;;) {
      const page = this.catalog.list(db, this.viewer, after, 100);
      for (const row of page) {
        const summary = this.catalog.summary(db, row);
        for (const label of summary.relationship)
          out[label].push({
            topicId: row.topicId,
            name: row.name,
            status: row.status,
            description: row.description,
            origin: 'user',
          });
      }
      if (page.length < 100) return out;
      after = page.at(-1)!.topicId;
    }
  }

  list(tx: DatabaseTransaction, after: string, limit: number) {
    return this.readList(tx.db, after, limit);
  }

  readList(db: ReadDatabase, after: string, limit: number) {
    return this.catalog
      .list(db, this.viewer, after, limit)
      .map((row) => this.catalog.summary(db, row));
  }

  prepareDetail(tx: DatabaseTransaction, id: string) {
    if (!this.catalog.resolve(tx.db, this.viewer, id)) return;
    const live = binding(tx.db);
    if (live) this.options.prepare(tx, live.viewer);
  }

  detail(tx: DatabaseTransaction, id: string, after: string, limit: number) {
    this.prepareDetail(tx, id);
    return this.readDetail(tx.db, id, after, limit);
  }

  readDetail(db: ReadDatabase, id: string, after: string, limit: number) {
    const row = this.catalog.resolve(db, this.viewer, id);
    if (!row) throw new TopicError('not_found');
    const live = binding(db);
    return {
      ...this.catalog.summary(db, row),
      description: row.description,
      people: this.catalog
        .people(db, row)
        .map(({ id, name }) => ({ id, name })),
      ...(row.topicId !== id && { aliasOf: id }),
      assignments: live
        ? this.membership.assigned(db, this.viewer, row, live, after, limit)
        : [],
    };
  }

  #evaluated(tx: DatabaseTransaction, address: string, evaluated: Evaluation) {
    const { born, roster, fingerprint } = evaluated;
    const previous = tx.db
      .select()
      .from(evaluations)
      .where(
        and(
          eq(evaluations.viewer, this.viewer),
          eq(evaluations.address, address),
        ),
      )
      .get();
    if (
      previous?.born === born &&
      previous.roster === roster &&
      previous.fingerprint === fingerprint
    )
      return;
    const row = { viewer: this.viewer, address, born, roster, fingerprint };
    tx.db
      .insert(evaluations)
      .values(row)
      .onConflictDoUpdate({
        target: [evaluations.viewer, evaluations.address],
        set: row,
      })
      .run();
    // An admitted empty topic set can become known without a membership event.
    if (previous?.born !== born || previous.roster !== roster)
      this.options.onMembershipChanged?.(tx, address);
  }

  #candidates(db: ReadDatabase, view: string) {
    return db
      .select()
      .from(storage)
      .where(and(eq(storage.viewer, view), isNull(storage.mergedInto)))
      .orderBy(storage.topicId)
      .all();
  }

  #evaluation(
    db: ReadDatabase,
    live: SourceBinding,
    address: string,
    roster = this.#candidates(db, this.viewer),
  ): Evaluation | undefined {
    const input = rowProof(db, this.properties, live, address);
    if (!input) return;
    const fixed = new Set(
      this.membership
        .decisions(db, this.viewer, address, live)
        .filter((d) => d.winningBasis?.kind !== 'model')
        .map((d) => d.topicId),
    );
    const eligible = roster.filter((t) => !fixed.has(t.topicId));
    const ranking = this.vectors?.rank(
      db,
      address,
      eligible.map(({ topicId }) => topicId),
    );
    const selected = selectCandidates(eligible, ranking?.scores);
    const captured = captureConversation(
      db,
      this.properties,
      input.topology,
      input.messages,
      'judge',
    );
    const semanticSupport = permit(db, this.properties, [
      ...captured.support.map((e) => e.materialRef),
      ...selected.map((topic) => semanticsMaterial(topic.topicId)),
    ]);
    if (!semanticSupport) return;
    const support = permit(db, this.properties, [
      ...semanticSupport.map((e) => e.materialRef),
      ...(ranking?.support.map((e) => e.materialRef) ?? []),
    ]);
    if (!support) return;
    const topology = input.messages.map(({ id }) => id);
    const ids = selected.map(({ topicId }) => topicId);
    // A ranking refresh with the same ordered candidates does not change the
    // question. Keep the original result's full support checks independent.
    const prompt =
      ids.length && captured.text
        ? judgePrompt(selected, captured.text, captured.coverage)
        : null;
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          recipe,
          live,
          topology,
          ids,
          captured.coverage,
          prompt,
          captured.missing,
          semanticSupport.sort((a, b) =>
            a.materialRef.localeCompare(b.materialRef),
          ),
        ]),
      )
      .digest('hex');
    return {
      born: input.row.born,
      fingerprint,
      roster: topicRoster(roster),
      topology,
      candidates: ids,
      coverage: captured.coverage,
      support,
      prompt,
    };
  }

  /**
   * Does the saved answer still stand? A topic outside the question changes the
   * roster only, so save that rather than ask the same question again.
   */
  #answered(tx: DatabaseTransaction, address: string, next: Evaluation) {
    if (!this.#answers(tx.db, address, next)) return false;
    this.#evaluated(tx, address, next);
    return true;
  }

  #answers(db: ReadDatabase, address: string, next: Evaluation): boolean {
    const key = and(
      eq(evaluations.viewer, this.viewer),
      eq(evaluations.address, address),
    );
    const previous = db.select().from(evaluations).where(key).get();
    if (
      previous?.born !== next.born ||
      previous.fingerprint !== next.fingerprint
    )
      return false;
    if (!next.prompt) return true;
    const proofs = db
      .select()
      .from(bases)
      .where(
        and(
          eq(bases.viewer, this.viewer),
          eq(bases.address, address),
          eq(bases.originKey, 'model'),
          inArray(bases.topicId, next.candidates),
        ),
      )
      .all();
    return (
      proofs.length === next.candidates.length &&
      proofs.every(
        (b) =>
          b.born === next.born &&
          !b.basis.stale &&
          b.basis.provenance.recipe === recipe &&
          b.basis.provenance.inputFingerprint === next.fingerprint &&
          this.properties.materialSnapshotAccessible(db, b.support, {
            lastKnown: true,
          }) &&
          this.properties.materialSnapshotCurrent(db, b.support),
      )
    );
  }

  rebindInterrupted(tx: DatabaseTransaction, address: string, key: string) {
    const live = binding(tx.db);
    if (!live || obligations.row(this.viewer, address).key !== key) return;
    return this.#enqueueIfDue(tx, live, address);
  }

  #enqueueIfDue(
    tx: DatabaseTransaction,
    live: SourceBinding,
    address: string,
    roster?: Topic[],
  ) {
    const next = this.#evaluation(tx.db, live, address, roster);
    if (next && !this.#answered(tx, address, next)) {
      const request = obligations.row(this.viewer, address);
      return this.jobs.enqueue(tx, {
        ...request,
        wakeOnInputChange: true,
        payload: { ...request.payload, fingerprint: next.fingerprint },
      });
    }
  }

  async #judge(job: JobContext, data: z.infer<typeof rowJob>) {
    if (data.viewer !== this.viewer) {
      job.commitIfCurrent(ready, () => {});
      return;
    }
    const snapshot = this.database.transaction((tx) => {
      if (!this.jobs.ownsAttempt(tx, job.job)) return;
      const live = binding(tx.db);
      const next = live && this.#evaluation(tx.db, live, data.address);
      if (!live || !next || this.#answered(tx, data.address, next)) return;
      if (data.fingerprint && data.fingerprint !== next.fingerprint) {
        this.#enqueueIfDue(tx, live, data.address);
        return;
      }
      if (!next.prompt) {
        this.#evaluated(tx, data.address, next);
        return;
      }
      return { ...next, live, prompt: next.prompt };
    });
    if (!snapshot) {
      job.commitIfCurrent(ready, () => {});
      return;
    }
    const guards = {
      inputFingerprint: snapshot.fingerprint,
      dispatchBlock: (db: ReadDatabase) =>
        slackModelOpen(db, snapshot.live.sourceId)
          ? undefined
          : held(snapshot.live.sourceId),
      accessIntact: (db: ReadDatabase) => {
        const live = binding(db);
        return (
          !!live &&
          live.sourceId === snapshot.live.sourceId &&
          live.viewer === snapshot.live.viewer &&
          live.workspaceId === snapshot.live.workspaceId &&
          this.properties.materialSnapshotAccessible(db, snapshot.support, {
            lastKnown: true,
          })
        );
      },
      notSuperseded: (db: ReadDatabase) => {
        const row = rowAt(db, snapshot.live, data.address);
        if (
          row?.born !== snapshot.born ||
          !this.properties.materialSnapshotCurrent(db, snapshot.support)
        )
          return false;
        const now = rowMessages(db, snapshot.live, data.address).map(
          ({ id }) => id,
        );
        return snapshot.topology.every((id) => now.includes(id));
      },
      inputsUnchanged: (db: ReadDatabase) =>
        this.#evaluation(db, snapshot.live, data.address)?.fingerprint ===
        snapshot.fingerprint,
    };
    const heldReason = this.database.readCommitted(guards.dispatchBlock);
    if (heldReason) return blocked(heldReason);
    const validate = (value: Judgments) =>
      validateJudgments(value, snapshot.candidates, snapshot.coverage);
    const result = await this.options.generate(
      job,
      snapshot.prompt,
      judgment,
      guards,
      data,
      validate,
    );
    if (result.kind === 'finished') return;
    if (result.kind !== 'result') return result;
    const value = judgment.parse(result.value);
    if (!validate(value)) throw new Error('Topic assignment rejected');
    job.commitIfCurrent(guards, (tx, { stale }) => {
      if (stale) return;
      const decisions = this.membership.decisions(
        tx.db,
        this.viewer,
        data.address,
        snapshot.live,
      );
      const fixed = new Set(
        decisions
          .filter((d) => d.winningBasis?.kind !== 'model')
          .map((d) => d.topicId),
      );
      this.#evaluated(tx, data.address, snapshot);
      for (const item of value.judgments) {
        if (fixed.has(item.topicId)) continue;
        const model = result.provenance;
        const basis: (typeof bases.$inferInsert)['basis'] = {
          kind: 'model',
          positive: item.belongs,
          stale,
          reason: item.reason,
          originalTopicId: item.topicId,
          coveredMessageIds: snapshot.coverage,
          citedMessageIds: item.supportingMessageIds,
          provenance: {
            origin: 'model',
            task,
            recipe,
            inputFingerprint: snapshot.fingerprint,
            provider: model.provider,
            model: model.model,
            profileId: model.profileId,
            profileRevision: model.profileRevision,
            at: this.options.now(),
          },
        };
        const row = {
          viewer: this.viewer,
          address: data.address,
          topicId: item.topicId,
          originKey: 'model',
          basis,
          support: snapshot.support,
          producerRevision: 2,
          born: snapshot.born,
        };
        saveBasis(tx, row);
      }
      this.membership.publish(tx, this.viewer, data.address, snapshot.live);
    });
  }
}
