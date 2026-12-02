import { randomUUID } from 'node:crypto';
import { and, eq, isNull, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { TopicBasis } from '@accomplice/contract';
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
import type { ModelDetails, Properties } from '@accomplice/properties';
import {
  slackAccessOpen,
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
import {
  captureConversation,
  rowAt,
  rowMessages,
  rowPage,
  rowProof,
} from './assignment/rows.js';
import {
  judgePrompt,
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
  scan: (viewer: string, after = '') => ({
    type: scan,
    key: scan + ':' + viewer,
    payload: { viewer, after },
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
const rowJob = z.strictObject({ viewer: opaque, address: opaque });
const scanJob = z.strictObject({ viewer: opaque, after: opaque });

type ScopeResult =
  | { kind: 'not_found' | 'ambiguous' }
  | { kind: 'row'; scope: ConversationScope };
export interface TopicOptions {
  viewer: string;
  now: () => number;
  person: PersonLookup;
  author: AuthorLookup;
  scope(tx: DatabaseTransaction, address: string, viewer: string): ScopeResult;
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
}

export class Topics implements ConversationProjectionObserver {
  readonly catalog: TopicCatalog;
  readonly membership: Membership;
  readonly viewer: string;
  readonly vectors?: TopicVectors;
  readonly #permissionWork = new WeakSet<DatabaseTransaction>();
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
    this.membership = new Membership(properties, this.catalog);
    registerTopicReads(properties, this.catalog, this.membership, this.viewer);
    if (options.embeddings)
      this.vectors = new TopicVectors(
        options.embeddings,
        properties,
        options.viewer,
        this.catalog,
        options.author,
        options.person,
      );
    for (const kind of [
      'topic.membership.added',
      'topic.membership.removed',
      'topic.basis.changed',
    ])
      database.changeLog.registerKind(kind, { row: 'id' });
    database.changeLog.registerKind('topic.edited', {});
    database.changeLog.registerKind('topic.access.changed', {});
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
      keyFor: ({ viewer }) => obligations.scan(viewer).key,
      priorityClass: 'background',
      debounceMs: tuning.debounceMs,
      maxWaitMs: tuning.maxWaitMs,
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { viewer, after }) => {
        job.commitIfCurrent(ready, (tx) => {
          if (viewer !== this.viewer || !this.#hasTopics(tx.db)) return;
          const live = binding(tx.db);
          if (!live || !this.options.prepare(tx, live.viewer)) return;
          const page = rowPage(tx.db, live, after, tuning.pageSize);
          for (const { address } of page) {
            this.vectors?.rowChanged(tx, address, false, true);
            this.membership.publish(tx, viewer, address, live);
            this.jobs.enqueue(tx, obligations.row(viewer, address));
          }
          if (page.length === tuning.pageSize)
            return continueWith({ viewer, after: page.at(-1)!.address });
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

  #scan(tx: DatabaseTransaction) {
    if (this.#hasTopics(tx.db))
      this.jobs.enqueue(tx, obligations.scan(this.viewer));
  }

  vectorPublished(tx: DatabaseTransaction, ref?: InputRef) {
    if (!this.#hasTopics(tx.db)) return;
    if (!ref) {
      this.#scan(tx);
      return;
    }
    const affected = this.vectors?.reconsiderOnPublication(tx.db, ref);
    if (affected === 'scan') this.#scan(tx);
    else if (affected)
      this.jobs.enqueue(tx, obligations.row(this.viewer, affected));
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
      if (retired.has(address))
        this.jobs.retireUnclaimed(
          tx,
          obligations.row(this.viewer, address).key,
        );
      const key = and(
        eq(bases.viewer, this.viewer),
        eq(bases.address, address),
      );
      tx.db
        .delete(evaluations)
        .where(
          and(
            eq(evaluations.viewer, this.viewer),
            eq(evaluations.address, address),
          ),
        )
        .run();
      if (retired.has(address) || reshaped.has(address))
        tx.db.delete(bases).where(key).run();
      else this.#pruneOrStale(tx, address, live);
      this.membership.publish(tx, this.viewer, address, live);
      this.vectors?.rowChanged(tx, address, retired.has(address));
      if (live && !retired.has(address) && !deferRefresh)
        this.jobs.enqueue(tx, obligations.row(this.viewer, address));
    }
    if (deferRefresh && (changed.size || reshaped.size)) this.#scan(tx);
  }

  recordsChanged(tx: DatabaseTransaction, change: RecordProjectionChange) {
    // Gate changes only wake work previously parked by the projection observer.
    if (change.kind === 'source-gate' || !this.#hasTopics(tx.db)) return;
    const relevant = (
      fact:
        | { state: 'withdrawn' }
        | { state: 'asserted'; value: { kind: string } }
        | undefined,
    ) =>
      fact?.state === 'asserted' &&
      [
        'topic-grouping',
        'work-item-discussion',
        'resolved-work-item-reference',
        'work-item-topic-link',
      ].includes(fact.value.kind);
    if (
      (change.kind === 'evidence' &&
        (relevant(change.fact.assertion) ||
          relevant(change.previousFact?.assertion))) ||
      change.kind === 'work-item' ||
      change.kind === 'place' ||
      change.kind === 'place-access'
    ) {
      if (this.#permissionWork.has(tx)) return;
      this.#permissionWork.add(tx);
      this.database.beforeCommit(tx, () => this.permissionChanged(tx));
    } else if (change.kind === 'history-finished') this.#scan(tx);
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
        if (live) this.jobs.enqueue(tx, obligations.row(this.viewer, address));
      }
      this.peopleChanged(tx);
    });
  }

  peopleChanged(tx: DatabaseTransaction) {
    if (!this.#hasTopics(tx.db)) return;
    let changed = false;
    for (const topic of this.#candidates(tx.db, this.viewer)) {
      const revision = this.catalog.refreshPeople(tx, topic);
      if (!revision) continue;
      changed = true;
      this.#edit(tx, revision);
      this.#publishKnown(tx, revision, true);
      this.vectors?.topicChanged(tx, topic.topicId, 'reconsider');
    }
    if (changed) this.#scan(tx);
  }

  permissionChanged(tx: DatabaseTransaction) {
    if (!this.#hasTopics(tx.db)) return;
    this.peopleChanged(tx);
    const live = binding(tx.db);
    for (const { address } of this.membership.known(tx.db, this.viewer)) {
      this.#pruneOrStale(tx, address, live, false);
      this.membership.publish(tx, this.viewer, address, live, true);
    }
    tx.recordChange({
      kind: 'topic.access.changed',
      subjectKind: 'topic',
      subjectId: 'installation',
      viewHints: ['personal-topics'],
      data: {},
    });
    this.#scan(tx);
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
    for (const b of tx.db.select().from(bases).where(key).all()) {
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
  update(tx: DatabaseTransaction, row: Topic, fields: Fields, edit: Edit) {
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

  getScope(tx: DatabaseTransaction, address: string) {
    const live = binding(tx.db);
    if (!live) throw new TopicError('not_found');
    const resolved = this.options.scope(tx, address, live.viewer);
    if (resolved.kind === 'ambiguous') throw new TopicError('topic_conflict');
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
    const { live, scope } = this.getScope(tx, address);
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
    const { live, scope } = this.getScope(tx, address);
    return this.membership.decisions(tx.db, this.viewer, scope.address, live);
  }

  topicsFor(tx: DatabaseTransaction, address: string, viewer: string) {
    if (viewer !== this.viewer) return [];
    const live = binding(tx.db);
    if (!live) return [];
    return this.membership.forRow(tx.db, viewer, address, live);
  }

  list(tx: DatabaseTransaction, after: string, limit: number) {
    return this.catalog
      .list(tx.db, this.viewer, after, limit)
      .map((row) => this.catalog.summary(tx.db, row));
  }

  detail(tx: DatabaseTransaction, id: string, after: string, limit: number) {
    const row = this.catalog.resolve(tx.db, this.viewer, id);
    if (!row) throw new TopicError('not_found');
    const live = binding(tx.db);
    if (live) this.options.prepare(tx, live.viewer);
    return {
      ...this.catalog.summary(tx.db, row),
      description: row.description,
      people: this.catalog
        .people(tx.db, row)
        .map(({ id, name }) => ({ id, name })),
      ...(row.topicId !== id && { aliasOf: id }),
      assignments: live
        ? this.membership.assigned(tx, this.viewer, row, live, after, limit)
        : [],
    };
  }

  #evaluated(
    tx: DatabaseTransaction,
    address: string,
    born: number,
    roster: readonly Topic[],
  ) {
    const row = {
      viewer: this.viewer,
      address,
      born,
      roster: topicRoster(roster),
    };
    tx.db
      .insert(evaluations)
      .values(row)
      .onConflictDoUpdate({
        target: [evaluations.viewer, evaluations.address],
        set: row,
      })
      .run();
  }

  #candidates(db: ReadDatabase, view: string) {
    return db
      .select()
      .from(storage)
      .where(and(eq(storage.viewer, view), isNull(storage.mergedInto)))
      .orderBy(storage.topicId)
      .all();
  }

  async #judge(job: JobContext, data: z.infer<typeof rowJob>) {
    if (data.viewer !== this.viewer) {
      job.commitIfCurrent(ready, () => {});
      return;
    }
    const snapshot = this.database.transaction((tx) => {
      if (!this.jobs.ownsAttempt(tx, job.job)) return;
      const live = binding(tx.db);
      const input =
        live && rowProof(tx.db, this.properties, live, data.address);
      if (!live || !input) return;
      const decisions = this.membership.decisions(
        tx.db,
        this.viewer,
        data.address,
        live,
      );
      const fixed = new Set(
        decisions
          .filter((d) => d.winningBasis?.kind !== 'model')
          .map((d) => d.topicId),
      );
      const current = this.#candidates(tx.db, this.viewer);
      const eligible = current.filter((t) => !fixed.has(t.topicId));
      const ranking = this.vectors?.rank(
        tx.db,
        data.address,
        eligible.map(({ topicId }) => topicId),
      );
      const selected = selectCandidates(eligible, ranking?.scores);
      if (!selected.length) {
        this.#evaluated(tx, data.address, input.row.born, current);
        return;
      }
      const captured = captureConversation(
        tx.db,
        this.properties,
        live,
        input.topology,
        input.messages,
        this.options.author,
        this.options.person,
      );
      if (!captured.text || !captured.coverage.length) {
        this.#evaluated(tx, data.address, input.row.born, current);
        return;
      }
      const candidates = selected.map((topic) => ({
        topic,
        people: this.catalog.people(tx.db, topic),
      }));
      const support = permit(tx.db, this.properties, [
        ...captured.support.map((e) => e.materialRef),
        ...(ranking?.support.map((e) => e.materialRef) ?? []),
        ...candidates.flatMap(({ topic, people }) => [
          semanticsMaterial(topic.topicId),
          ...people.flatMap((person) => person.material),
        ]),
      ]);
      if (!support) return;
      return {
        live,
        born: input.row.born,
        coverage: captured.coverage,
        support,
        topology: input.messages.map(({ id }) => id),
        candidates: selected.map(({ topicId }) => topicId),
        roster: current.map(({ topicId, semanticsRevision }) => [
          topicId,
          semanticsRevision,
        ]),
        prompt: judgePrompt(
          candidates.map(({ topic, people }) => ({
            topic,
            names: people.map(({ name }) => name),
          })),
          captured.text,
          captured.coverage,
        ),
      };
    });
    if (!snapshot) {
      job.commitIfCurrent(ready, () => {});
      return;
    }
    const guards = {
      dispatchBlock: (db: ReadDatabase) =>
        slackAccessOpen(db, snapshot.live.sourceId)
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
        return (
          snapshot.topology.every((id) => now.includes(id)) &&
          JSON.stringify(
            this.#candidates(db, this.viewer).map(
              ({ topicId, semanticsRevision }) => [topicId, semanticsRevision],
            ),
          ) === JSON.stringify(snapshot.roster)
        );
      },
      inputsUnchanged: (db: ReadDatabase) =>
        JSON.stringify(
          rowMessages(db, snapshot.live, data.address).map(({ id }) => id),
        ) === JSON.stringify(snapshot.topology),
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
      this.#evaluated(
        tx,
        data.address,
        snapshot.born,
        this.#candidates(tx.db, this.viewer),
      );
      for (const item of value.judgments) {
        if (fixed.has(item.topicId)) continue;
        const model = result.provenance;
        const basis: TopicBasis = {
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
          producerRevision: 1,
          born: snapshot.born,
        };
        saveBasis(tx, row);
      }
      this.membership.publish(tx, this.viewer, data.address, snapshot.live);
    });
  }
}
