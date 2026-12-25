import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import {
  conversationProjectedMembers as members,
  conversationProjectedRows as rows,
  conversationProjectionHold,
  rowItemId,
  rowMaterial,
  type AuthorLookup,
  type ConversationProjectionObserver,
} from '@accomplice/conversations';
import { blocked, continueWith, type Jobs } from '@accomplice/jobs';
import { modelRecipeFingerprint } from '@accomplice/properties';
import type {
  MaterialEvidence,
  Properties,
  PropertyDefinitionInput,
} from '@accomplice/properties';
import type { CommonRecords, ExactOriginals } from '@accomplice/sources';
import type {
  ApplicationDatabase,
  ConfigurationStore,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import {
  addressSchema,
  binding,
  fences,
  freshness,
  idle,
  item,
  names,
  payload,
  retry,
  row,
  sourceRef,
  work,
} from './context.js';
import type { MissingReason } from './fidelity/disposition.js';
import { FirstEvidenceGate } from './first-evidence-gate.js';
import { Recovery, sourceHold } from './fidelity/recovery.js';
import { captureInputs, permitted, type Binding } from './inputs.js';
import {
  refresh,
  outcomeEvidenceTask,
  registerOutcomeJob,
  type OutcomeGenerator,
} from './outcome-job.js';
import { projectLifecycle } from './projection.js';
import { lifecycleRows as metadata } from './schema/lifecycle.js';
import { captureRecipe, outcomeInputBasis, recipeVersion } from './recipe.js';
import { sourceChanged } from './source-changes.js';
import { lifecycleState } from './state.js';
import { evidenceSchema, outcomeStatus, type OutcomeStatus } from './status.js';
import { inactivityPeriod } from './tuning.js';

const timer = 'lifecycle.inactivity';
const seed = 'lifecycle.seed';
const seedKey = seed + ':installation';
const statusEvent = 'conversation.outcome-status.changed';
const stateEvent = 'conversation.lifecycle-state.changed';

export interface LifecycleOptions extends OutcomeGenerator {
  now(): number;
  priority(): number;
  author: AuthorLookup;
  generatedOutcome?: boolean;
  propertiesOutstanding?(tx: DatabaseTransaction, address: string): boolean;
  modelConfigured?(tx: DatabaseTransaction): boolean;
  prepareProjection(tx: DatabaseTransaction, viewer: string): boolean;
  reconsider(tx: DatabaseTransaction, messageId: string): void;
  fetchOriginal: ExactOriginals;
  onActivitiesChanged?(tx: DatabaseTransaction, address: string): void;
  onRecovery?(reason: MissingReason | 'recovered', durationMs: number): void;
}

const unique = (support: readonly MaterialEvidence[]) => [
  ...new Map(support.map((edge) => [edge.materialRef, edge])).values(),
];

const common = { itemKind: 'conversation', scope: 'shared' } as const;
const rule = { ...common, origin: 'rule' } as const;
export const lifecycleRuleProperties = [
  {
    ...rule,
    name: names.status,
    kind: 'choice',
    choices: ['unachieved', 'achieved', 'abandoned'],
  },
  { ...rule, name: names.date, kind: 'date' },
  {
    ...rule,
    name: names.state,
    kind: 'choice',
    choices: ['active', 'inactive', 'complete'],
  },
  {
    ...rule,
    name: names.fidelity,
    kind: 'choice',
    choices: ['full', 'summarized', 'partial'],
  },
] as const satisfies readonly PropertyDefinitionInput[];

export class Lifecycle implements ConversationProjectionObserver {
  readonly #evidence;
  readonly #rules;
  readonly #recovery;
  readonly #firstEvidence?: FirstEvidenceGate;
  readonly #bulk = new WeakMap<DatabaseTransaction, Set<string>>();
  readonly #pendingChecks = new WeakMap<DatabaseTransaction, Set<string>>();

  constructor(
    private db: ApplicationDatabase,
    private properties: Properties,
    private jobs: Jobs,
    private config: ConfigurationStore,
    records: CommonRecords,
    private options: LifecycleOptions,
  ) {
    properties.defineProperty({
      ...common,
      name: names.evidence,
      origin: 'model',
      kind: 'structured',
      schema: evidenceSchema,
    });
    for (const definition of lifecycleRuleProperties)
      properties.defineProperty(definition);
    this.#evidence = properties.registerModelBatch(
      'conversation',
      [names.evidence],
      'outcome-evidence',
    );
    this.#rules = {
      status: properties.registerRuleProjection('conversation', names.status),
      date: properties.registerRuleProjection('conversation', names.date),
      state: properties.registerRuleProjection('conversation', names.state),
      fidelity: properties.registerRuleProjection(
        'conversation',
        names.fidelity,
      ),
    };
    db.changeLog.registerKind(statusEvent, {});
    db.changeLog.registerKind(stateEvent, {});
    this.#recovery = new Recovery(
      db,
      jobs,
      properties,
      binding,
      options.now,
      (tx, address) => {
        const live = binding(tx.db);
        if (live) this.#fidelity(tx, live, address);
      },
      options.fetchOriginal,
      options.onRecovery,
    );
    if (options.generatedOutcome)
      this.#firstEvidence = new FirstEvidenceGate(
        db,
        jobs,
        properties,
        options.now,
        (tx, address) => options.propertiesOutstanding?.(tx, address) ?? false,
      );
    registerOutcomeJob(
      db,
      jobs,
      properties,
      config,
      this.#evidence,
      options,
      this.#firstEvidence,
      (tx, address) => this.#evaluate(tx, address),
    );
    jobs.defineJobType({
      type: timer,
      payload,
      keyFor: ({ address }) => work(timer, address).key,
      priorityClass: 'normal',
      debounceMs: 0,
      maxWaitMs: 0,
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { address }) => {
        job.commitIfCurrent(idle, (tx) => {
          const live = binding(tx.db);
          if (live && row(tx.db, live.viewer, address))
            this.#evaluate(tx, address);
        });
      },
    });
    jobs.defineJobType({
      type: seed,
      keyFor: () => seedKey,
      payload: z.strictObject({
        after: z.union([z.literal(''), addressSchema]),
      }),
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      retry,
      onLeaseExpired: 'reclaim',
      handler: (job, { after }) => {
        const waiting = this.db.transaction((tx) => {
          const live = binding(tx.db);
          return !!live && !options.prepareProjection(tx, live.viewer);
        });
        if (waiting) return blocked(conversationProjectionHold);
        job.commitIfCurrent(idle, (tx) => {
          const live = binding(tx.db);
          if (!live) return;
          this.#source(tx, live.sourceId);
          const page = tx.db
            .select({ address: rows.address })
            .from(rows)
            .where(and(eq(rows.viewer, live.viewer), gt(rows.address, after)))
            .orderBy(rows.address)
            .limit(64)
            .all();
          for (const { address } of page) {
            this.#refresh(tx, live, address, false);
            const value = properties.readValue(
              tx,
              item(address),
              names.evidence,
            );
            if (
              (value.state === 'pending' || value.stale) &&
              !jobs.hasObligation(tx, work(refresh, address).key)
            )
              this.#enqueue(tx, address);
          }
          if (page.length === 64)
            return continueWith({ after: page.at(-1)!.address });
        });
      },
    });
    jobs.registerRecovery((tx) => this.seed(tx));
    properties.onValueChanged('conversation', names.evidence, (tx, subject) => {
      this.#check(tx, subject.itemId.slice(2));
    });
    if (this.#firstEvidence)
      properties.onConversationOutcomePublished((tx, publication) => {
        const address = publication.itemId.slice(2);
        const live = binding(tx.db);
        if (!live || !row(tx.db, live.viewer, address)) return;
        if (publication.changed) this.#refresh(tx, live, address, true);
        if (publication.current) this.#firstEvidence!.release(tx, address);
      });
    records.onProjectionChange((tx, change) =>
      sourceChanged(db, tx, change, {
        seed: (tx) => this.seed(tx),
        refresh: (tx, live, address) => {
          this.#refresh(tx, live, address, true);
          this.options.onActivitiesChanged?.(tx, address);
        },
        signals: (tx, address) =>
          this.options.onActivitiesChanged?.(tx, address),
        fidelity: (tx, live, address) => this.#fidelity(tx, live, address),
        activity: (tx, live, address) => {
          if (this.#activity(tx, live, address)) this.#evaluate(tx, address);
        },
      }),
    );
  }

  seed(tx: DatabaseTransaction, restart = false) {
    if (restart || !this.jobs.hasObligation(tx, seedKey))
      this.jobs.enqueue(tx, {
        type: seed,
        key: seedKey,
        payload: { after: '' },
      });
  }

  wakeSource(tx: DatabaseTransaction, sourceId: string) {
    this.jobs.unblock(tx, sourceHold(sourceId));
  }

  #source(tx: DatabaseTransaction, id: string) {
    this.properties.bindSourceMaterial(tx, sourceRef(id), id);
    this.properties.materialAccessGained(tx, [sourceRef(id)]);
    this.properties.materialChanged(tx, sourceRef(id), 1);
  }

  admitNewMessages(
    tx: DatabaseTransaction,
    messages: ReadonlySet<string>,
    reshaped: ReadonlySet<string>,
  ) {
    const live = binding(tx.db);
    if (!live) return;
    for (const id of messages) {
      const owner = tx.db
        .select({ address: members.address })
        .from(members)
        .where(and(eq(members.viewer, live.viewer), eq(members.messageId, id)))
        .get();
      if (!owner || reshaped.has(owner.address)) continue;
      const status = this.properties.readValue(
        tx,
        item(owner.address),
        names.status,
      );
      if (
        status.state === 'set' &&
        (status.value === 'achieved' || status.value === 'abandoned')
      )
        this.options.reconsider(tx, id);
    }
  }

  retune(tx: DatabaseTransaction) {
    // A pending continuation may already be beyond rows evaluated with the old period.
    this.jobs.enqueue(tx, { type: seed, key: seedKey, payload: { after: '' } });
  }

  reconcile(
    tx: DatabaseTransaction,
    changes: Parameters<ConversationProjectionObserver['reconcile']>[1],
  ) {
    const live = binding(tx.db);
    for (const source of changes.permissions) {
      if (live?.sourceId !== source)
        this.properties.materialAccessLost(tx, [sourceRef(source)]);
    }
    for (const address of changes.retired) {
      const topology = (fences(tx.db, address)?.topology ?? 0) + 1;
      tx.db
        .insert(metadata)
        .values({ address, topology })
        .onConflictDoUpdate({
          target: metadata.address,
          set: { topology, evidenceGate: null },
        })
        .run();
      this.#firstEvidence?.retire(tx, address);
      this.#evidence.reset(tx, rowItemId(address));
      this.properties.materialAccessLost(tx, [
        rowMaterial(rowItemId(address)),
        freshness(address),
      ]);
      this.jobs.retireUnclaimed(tx, work(refresh, address).key);
      this.jobs.retireUnclaimed(tx, work(timer, address).key);
      for (const rule of Object.values(this.#rules))
        rule(tx, item(address), { pending: true });
      this.#emit(tx, address, null, null);
    }
    if (!live) return;
    this.#source(tx, live.sourceId);
    const touched = new Set(
      [...changes.changed].filter(
        (address) => !changes.placeMetadataOnly?.has(address),
      ),
    );
    if (changes.permissions.has(live.sourceId)) this.seed(tx);
    if (changes.deferRefresh && touched.size) {
      let bulk = this.#bulk.get(tx);
      if (!bulk) {
        bulk = new Set();
        this.#bulk.set(tx, bulk);
      }
      for (const address of touched) bulk.add(address);
      this.seed(tx);
    }
    for (const address of touched) {
      if (changes.reshaped.has(address)) {
        const prev = fences(tx.db, address);
        tx.db
          .insert(metadata)
          .values({ address, topology: 1 })
          .onConflictDoUpdate({
            target: metadata.address,
            set: { topology: (prev?.topology ?? 0) + 1 },
          })
          .run();
        this.#firstEvidence?.reshape(tx, address);
        this.#evidence.reset(tx, rowItemId(address));
        this.#evaluate(tx, address);
      }
      if (
        (!changes.deferRefresh || changes.reshaped.has(address)) &&
        (!changes.identityOnly?.has(address) ||
          !this.#identityUnchanged(tx, live, address))
      )
        this.#refresh(tx, live, address, true);
    }
  }

  #identityUnchanged(tx: DatabaseTransaction, live: Binding, address: string) {
    const { entries, missing } = captureInputs(
      tx,
      this.properties,
      live,
      address,
      this.options.author,
    );
    const value = this.properties.readValue(tx, item(address), names.evidence);
    if (!entries.length) return value.state !== 'set';
    const details = value.provenance?.details;
    if (
      value.state !== 'set' ||
      value.stale ||
      !details ||
      !('inputsRead' in details) ||
      !details.inputFingerprint
    )
      return false;
    const upstream = this.options.generatedOutcome
      ? this.properties.readValue(tx, item(address), 'outcome')
      : undefined;
    const current = captureRecipe(
      entries,
      details.witnessSelector,
      upstream?.state === 'set' && typeof upstream.value === 'string'
        ? upstream.value
        : undefined,
    );
    return (
      modelRecipeFingerprint(
        outcomeEvidenceTask,
        recipeVersion,
        details,
        current.prompt,
        outcomeInputBasis(missing, current.support),
      ) === details.inputFingerprint
    );
  }

  rebindInterrupted(tx: DatabaseTransaction, address: string, key: string) {
    const live = binding(tx.db);
    if (
      !live ||
      work(refresh, address).key !== key ||
      !row(tx.db, live.viewer, address)
    )
      return;
    return this.#enqueue(tx, address);
  }

  #enqueue(tx: DatabaseTransaction, address: string, revision?: number) {
    if (this.options.modelConfigured?.(tx) === false) return;
    if (revision !== undefined)
      this.jobs.wakeChangedModelInput(tx, work(refresh, address).key);
    return this.jobs.enqueue(tx, {
      ...work(refresh, address),
      ...(revision !== undefined && { payload: { address, revision } }),
      priority: this.options.priority(),
    });
  }

  #refresh(
    tx: DatabaseTransaction,
    live: Binding,
    address: string,
    changed: boolean,
  ) {
    if (!row(tx.db, live.viewer, address)) return;
    const itemRef = item(address);
    const refs = [rowMaterial(itemRef.itemId), freshness(address)];
    for (const ref of refs) {
      this.properties.bindSourceMaterial(tx, ref, live.sourceId);
      this.properties.materialAccessGained(tx, [ref]);
    }
    this.properties.materialChanged(tx, refs[0]!, 1);
    const version = this.properties.materialVersion(tx.db, refs[1]!) ?? 0;
    this.properties.materialChanged(
      tx,
      refs[1]!,
      changed ? version + 1 : Math.max(1, version),
    );
    if (!this.#activity(tx, live, address)) return;
    this.#fidelity(tx, live, address);
    this.#evaluate(tx, address);
    if (changed) this.#enqueue(tx, address, version + 1);
  }

  visibleActivities(tx: DatabaseTransaction, live: Binding, address: string) {
    return captureInputs(tx, this.properties, live, address).actors;
  }

  #activity(tx: DatabaseTransaction, live: Binding, address: string) {
    const itemRef = item(address);
    const basis = permitted(
      tx,
      this.properties,
      rowMaterial(itemRef.itemId),
      sourceRef(live.sourceId),
    );
    if (!basis) return;
    const { activity, activitySupport } = captureInputs(
      tx,
      this.properties,
      live,
      address,
    );
    this.#rules.date(tx, itemRef, {
      base: {
        value:
          activity === null
            ? { state: 'empty' }
            : { state: 'set', value: activity },
        ruleId: 'conversation-qualifying-activity',
        ruleVersion: 1,
        support: unique([...basis, ...activitySupport]),
      },
    });
    return true;
  }

  #fidelity(tx: DatabaseTransaction, live: Binding, address: string) {
    const basis = permitted(
      tx,
      this.properties,
      rowMaterial(rowItemId(address)),
      sourceRef(live.sourceId),
    );
    if (!basis || !row(tx.db, live.viewer, address)) return;
    const missing = this.#recovery.reconcile(tx, live, address);
    this.#rules.fidelity(tx, item(address), {
      base: {
        value: { state: 'set', value: missing.length ? 'partial' : 'full' },
        ruleId: 'conversation-originals',
        ruleVersion: 1,
        basis: JSON.stringify(
          missing.map(({ id, reason }) => [id, reason]).sort(),
        ),
        support: unique([...basis, ...missing.flatMap((entry) => entry.basis)]),
      },
    });
  }

  #check(tx: DatabaseTransaction, address: string) {
    let pendingRows = this.#pendingChecks.get(tx);
    if (!pendingRows) {
      pendingRows = new Set();
      this.#pendingChecks.set(tx, pendingRows);
      const batch = pendingRows;
      this.db.beforeCommit(tx, () => {
        for (const id of batch) {
          const live = binding(tx.db);
          if (!live || !row(tx.db, live.viewer, id)) {
            this.#rules.status(tx, item(id), { pending: true });
            this.#rules.state(tx, item(id), { pending: true });
            this.#emit(tx, id, null, null);
            this.jobs.retireUnclaimed(tx, work(timer, id).key);
            continue;
          }
          this.#evaluate(tx, id);
          const evidence = this.properties.readValue(
            tx,
            item(id),
            names.evidence,
          );
          if (
            !this.#bulk.get(tx)?.has(id) &&
            (evidence.state === 'pending' || evidence.stale) &&
            !this.jobs.hasObligation(tx, work(refresh, id).key, false)
          )
            this.#enqueue(tx, id);
        }
      });
    }
    pendingRows.add(address);
  }

  #emit(
    tx: DatabaseTransaction,
    address: string,
    status: string | null,
    state: string | null,
  ) {
    const prior = fences(tx.db, address);
    if (
      status === (prior?.statusEvent ?? null) &&
      state === (prior?.stateEvent ?? null)
    )
      return;
    for (const [value, old, kind] of [
      [status, prior?.statusEvent, statusEvent],
      [state, prior?.stateEvent, stateEvent],
    ] as const)
      if (value !== (old ?? null))
        tx.recordChange({
          kind,
          subjectKind: 'conversation',
          subjectId: rowItemId(address),
          data: {},
          withdrawal: value === null,
          requiresResnapshot: value === null,
        });
    tx.db
      .insert(metadata)
      .values({ address, topology: 0, statusEvent: status, stateEvent: state })
      .onConflictDoUpdate({
        target: metadata.address,
        set: { statusEvent: status, stateEvent: state },
      })
      .run();
  }

  #evaluate(tx: DatabaseTransaction, address: string) {
    const ref = item(address);
    const evidence = this.properties.readValue(tx, ref, names.evidence);
    const verdict =
      evidence.state === 'set'
        ? evidenceSchema.parse(evidence.value).verdict
        : undefined;
    const status: OutcomeStatus | undefined = verdict && outcomeStatus(verdict);
    this.#rules.status(
      tx,
      ref,
      status
        ? {
            base: {
              value: { state: 'set', value: status },
              support: [],
              upstream: [names.evidence],
              ruleId: 'conversation-outcome-status',
              ruleVersion: 1,
            },
          }
        : { pending: true },
    );
    const date = this.properties.readValue(tx, ref, names.date);
    const activity =
      date.state === 'set'
        ? (date.value as number)
        : date.state === 'empty'
          ? null
          : undefined;
    const period = inactivityPeriod(this.config, tx.db);
    const state = lifecycleState(status, activity, this.options.now(), period);
    this.#rules.state(
      tx,
      ref,
      state
        ? {
            base: {
              value: { state: 'set', value: state },
              support: [],
              upstream:
                state === 'complete'
                  ? [names.status]
                  : [names.status, names.date],
              ruleId: 'conversation-lifecycle-state',
              ruleVersion: 1,
              ...(state === 'complete' ? {} : { basis: String(period) }),
            },
          }
        : { pending: true },
    );
    this.#emit(tx, address, status ?? null, state ?? null);
    const obligation = work(timer, address);
    if (state === 'active' && typeof activity === 'number')
      this.jobs.replaceDeadline(tx, obligation, activity + period);
    else this.jobs.retireUnclaimed(tx, obligation.key);
  }

  project(db: ReadDatabase, address: string): Record<string, unknown> {
    return projectLifecycle(db, this.properties, this.#recovery, address);
  }
}
