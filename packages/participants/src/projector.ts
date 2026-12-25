import { createHash, randomUUID } from 'node:crypto';
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import type {
  ParticipantDetail,
  ParticipantImportanceValue,
  ParticipantIdentity,
  ParticipantRelationship,
} from '@accomplice/contract';
import type { Jobs } from '@accomplice/jobs';
import {
  PropertyAccessError,
  readPersonalUserText,
  type Properties,
} from '@accomplice/properties';
import {
  accountMaterial,
  readSlackSource,
  replyCollectionMaterial,
  sourceAccounts,
  sourceAccountAccess,
  sourceMaterialPermissions,
  sourceEvidence,
  sourcePlaces,
  sourcePlaceAccess,
  type RecordIdentity,
  type CommonRecords,
  type RecordProjectionChange,
} from '@accomplice/sources';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';
import {
  destination,
  resolveChoices,
  type Choice,
  type Operation,
} from './choices.js';
import { appendChoice, assignChoice, loadChoices } from './ledger.js';
import {
  importanceRule,
  relationshipLabels,
  defaultImportanceTuning,
  validateTuning,
  type ImportanceTuning,
} from './importance.js';
import {
  directoryObservations,
  selfAccount,
  selfManager,
  selfManagerEvidence,
  factRefs,
  type Observation,
} from './relationships.js';
import {
  participantAccounts,
  participantDirtyAccounts,
  participantDirtyScores,
  participantReplyPlaces,
  participantBindingAccess,
  participantImportance,
  participantLabelValues,
  participantChoices,
  participantChoiceAccounts,
  participantAssignments,
  participantAssignmentAccounts,
  participantSeed,
  participants,
  participantViewAccounts,
  participantViews,
} from './schema.js';
import {
  accountSet,
  behaviorMaterial,
  bindingAllowed,
  bindingMaterial,
  canReadAccount,
  localViewer,
  nameOf,
  nativeKey,
  reconcileTopology,
  referenceAccounts,
  selectName,
  viewAccounts,
  viewGraph,
  viewFacts,
  factAccess,
  graphFromFacts,
  viewMaterial,
  visibleView,
  type Account,
  type Binding,
  type Fact,
  type View,
} from './topology.js';
import { Trust } from './trust.js';
import { projectReplyPlace, readReplyBasis } from './behavior.js';

const seedJob = 'participants.seed';
const scoreJob = 'participants.importance';
const refreshJob = 'participants.refresh';
const expiryJob = 'participants.reply-expiry';
const batchSize = 64;
const guards = {
  accessIntact: () => true,
  inputsUnchanged: () => true,
  notSuperseded: () => true,
};
const accountPermitMaterial = (id: string) =>
  'participant-account-access:' + id;
const accountLabel = (itemId: string) => ({
  itemKind: 'source-account',
  itemId,
});
const labelProperty = 'personalReferenceLabel';
const item = (itemId: string) => ({ itemKind: 'participant', itemId });
const pending = { state: 'pending' } as const;
const set = <T>(value: T) => ({ state: 'set', value }) as const;
const labelsValue = (labels: ParticipantRelationship[]) =>
  labels.length
    ? set(labels.map((label) => label.label))
    : { state: 'empty' as const };
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rows = (db: ReadDatabase) =>
  db
    .select()
    .from(participantViews)
    .where(
      and(
        eq(participantViews.viewer, localViewer),
        isNull(participantViews.retiredAt),
      ),
    );
const operationOnly = (choice: Choice): Operation => {
  switch (choice.operation) {
    case 'label-add':
    case 'label-remove':
      return { operation: choice.operation, label: choice.label };
    case 'importance-clear':
      return { operation: choice.operation };
    case 'importance-set':
      return { operation: choice.operation, value: choice.value };
  }
};
const currentState = (
  db: ReadDatabase,
  only?: readonly string[],
  directory = false,
  profile = false,
) => {
  const binding = readSlackSource(db);
  const access = bindingAllowed(db, binding);
  const rows = db
    .select({
      account: sourceAccounts,
      viewId: participantViewAccounts.viewId,
      allowed: sourceAccountAccess.visible,
    })
    .from(participantViewAccounts)
    .innerJoin(
      sourceAccounts,
      eq(participantViewAccounts.accountId, sourceAccounts.id),
    )
    .leftJoin(
      sourceAccountAccess,
      and(
        eq(sourceAccountAccess.accountId, sourceAccounts.id),
        eq(sourceAccountAccess.viewer, localViewer),
      ),
    )
    .where(
      and(
        eq(participantViewAccounts.viewer, localViewer),
        profile && binding
          ? sql`NOT EXISTS (
          SELECT 1 FROM source_account_access AS denied
          WHERE denied.account_id = ${sourceAccounts.id} AND denied.viewer = ${binding.identity.slackUserId}
            AND denied.visible = 0
        )`
          : undefined,
        only
          ? or(
              inArray(participantViewAccounts.viewId, only),
              directory && binding
                ? and(
                    eq(sourceAccounts.sourceId, binding.id),
                    inArray(sourceAccounts.identifier, [
                      binding.identity.slackUserId,
                      selfManager(db, binding) ?? binding.identity.slackUserId,
                    ]),
                  )
                : undefined,
            )
          : undefined,
      ),
    )
    .orderBy(sql`source_accounts.rowid`)
    .all();
  const map = new Map<string, string>();
  const accounts = new Map<string, Account>();
  const byView = new Map<string, Account[]>();
  for (const { account, viewId, allowed } of rows) {
    const authorized =
      account.sourceId === binding?.id
        ? access && allowed !== false
        : allowed === true;
    if (!authorized) continue;
    map.set(account.id, viewId);
    accounts.set(account.id, account);
    const group = byView.get(viewId) ?? [];
    group.push(account);
    byView.set(viewId, group);
  }
  const choices = loadChoices(db, only ? [...map.keys()] : undefined);
  const eligible = new Map<string, Choice[]>();
  const ambiguous = new Map<
    string,
    NonNullable<ParticipantDetail['judgments']>['needsAssignment']
  >();
  for (const choice of choices) {
    const destinations = destination(choice, map);
    if (!destinations) continue;
    if (destinations.length !== 1) {
      const value = {
        id: choice.id,
        at: choice.at,
        choice: operationOnly(choice),
        destinations,
      };
      for (const id of destinations) {
        const list = ambiguous.get(id) ?? [];
        list.push(value);
        ambiguous.set(id, list);
      }
      continue;
    }
    const id = destinations[0]!;
    const list = eligible.get(id) ?? [];
    list.push(choice);
    eligible.set(id, list);
  }
  return { binding, map, accounts, byView, eligible, choices, ambiguous };
};

function identityForView(
  view: View,
  accounts: Account[],
  binding: Binding,
  graph: ReturnType<typeof viewGraph>,
) {
  if (graph.components.length !== 1) return;
  const kind = graph.kinds.get(accounts[0]!.id)!;
  const seed = accounts.find(({ id }) => id === view.seedAccount);
  // A default belongs to its original view and is usable only while its
  // creating account remains admitted and the corresponding fact is present.
  const displaySeed = seed?.nameSeed?.value ? seed.nameSeed : undefined;
  const photoSeed = seed?.photoSeed?.value ? seed.photoSeed : undefined;
  return {
    displaySeed,
    photoSeed,
    seedAccount: displaySeed || photoSeed ? seed : undefined,
    kind,
    graph,
    self: accounts.some((account) => selfAccount(account, binding)),
    inactive: accounts.every((account) => account.deactivated === true),
    name: selectName(accounts, view.nameAccount),
  };
}

function replyAuthors(db: ReadDatabase, binding: Binding) {
  const cache = new Map<
    string,
    { account: Account; viewId: string } | undefined
  >();
  return (ref: RecordIdentity) => {
    const key = nativeKey(ref);
    if (cache.has(key)) return cache.get(key);
    const row = db
      .select({
        account: sourceAccounts,
        viewId: participantViewAccounts.viewId,
      })
      .from(sourceAccounts)
      .innerJoin(
        participantViewAccounts,
        and(
          eq(participantViewAccounts.accountId, sourceAccounts.id),
          eq(participantViewAccounts.viewer, localViewer),
        ),
      )
      .where(
        and(
          eq(sourceAccounts.sourceId, ref.sourceId),
          eq(sourceAccounts.identifier, ref.identifier),
        ),
      )
      .get();
    const accessible =
      row && canReadAccount(db, row.account, binding) ? row : undefined;
    cache.set(key, accessible);
    return accessible;
  };
}

export class Participants {
  readonly #kind;
  readonly #inactive;
  readonly #relationship;
  readonly #importance;
  readonly #authorObservers: ((
    tx: DatabaseTransaction,
    refs: readonly RecordIdentity[],
  ) => void)[] = [];
  onVisibleAuthorsChanged(
    observe: (tx: DatabaseTransaction, refs: readonly RecordIdentity[]) => void,
  ): void {
    this.#authorObservers.push(observe);
  }
  readonly #nameObservers: ((tx: DatabaseTransaction, id: string) => void)[] =
    [];
  /** Observe the pre-write basis; the observer compares the final authorized name. */
  beforeNameWrite(observe: (tx: DatabaseTransaction, id: string) => void) {
    this.#nameObservers.push(observe);
  }
  #authorsChanged(tx: DatabaseTransaction, accounts: Account[]): void {
    if (!accounts.length) return;
    const refs = accounts.map(({ sourceId, identifier }) => ({
      sourceId,
      identifier,
    }));
    for (const observe of this.#authorObservers) observe(tx, refs);
  }
  constructor(
    readonly database: ApplicationDatabase,
    readonly properties: Properties,
    readonly jobs: Jobs,
    readonly records: CommonRecords,
    readonly trust = new Trust(),
    readonly now = Date.now,
    readonly tuning: ImportanceTuning = defaultImportanceTuning,
  ) {
    validateTuning(tuning);
    properties.registerItemKind('participant', ({ itemId }) =>
      viewMaterial(itemId),
    );
    properties.defineProperty({
      itemKind: 'participant',
      name: 'name',
      kind: 'text',
      origin: 'source',
      scope: 'shared',
    });
    properties.defineProperty({
      itemKind: 'participant',
      name: 'kind',
      kind: 'choice',
      choices: ['person', 'bot', 'agent', 'unknown'],
      origin: 'rule',
      scope: 'shared',
    });
    properties.defineProperty({
      itemKind: 'participant',
      name: 'inactive',
      kind: 'flag',
      origin: 'rule',
      scope: 'shared',
    });
    properties.defineProperty({
      itemKind: 'participant',
      name: 'relationship',
      kind: 'labels',
      labels: relationshipLabels,
      origin: 'rule',
      scope: 'personal',
    });
    properties.defineProperty({
      itemKind: 'participant',
      name: 'importance',
      kind: 'choice',
      choices: ['low', 'medium', 'high'],
      origin: 'rule',
      scope: 'personal',
    });
    properties.defineProperty({
      itemKind: 'source-account',
      name: labelProperty,
      scope: 'personal',
      origin: 'user',
      kind: 'text',
      textProjection: 'none',
      viewOperations: false,
    });
    this.#kind = properties.registerRuleProjection('participant', 'kind');
    this.#inactive = properties.registerRuleProjection(
      'participant',
      'inactive',
    );
    this.#relationship = properties.registerRuleProjection(
      'participant',
      'relationship',
      true,
    );
    this.#importance = properties.registerRuleProjection(
      'participant',
      'importance',
      true,
    );
    properties.onValueChanged('participant', 'relationship', (tx, change) =>
      this.#dirty(tx).scores.add(change.itemId),
    );
    const policy = {
      priorityClass: 'background',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      debounceMs: 0,
      maxWaitMs: 0,
      payload: z.strictObject({}),
    } as const;
    jobs.defineJobType({
      ...policy,
      type: refreshJob,
      debounceMs: 50,
      maxWaitMs: 250,
      handler: (ctx) => {
        ctx.commitIfCurrent(guards, (tx) => this.#projectAccounts(tx));
      },
    });
    jobs.defineJobType({
      ...policy,
      type: seedJob,
      handler: (ctx) => {
        ctx.commitIfCurrent(guards, (tx) => this.#seed(tx));
      },
    });
    jobs.defineJobType({
      ...policy,
      type: scoreJob,
      debounceMs: 450,
      maxWaitMs: 2500,
      handler: (ctx) => {
        ctx.commitIfCurrent(guards, (tx) => this.#score(tx));
      },
    });
    jobs.defineJobType({
      ...policy,
      type: expiryJob,
      handler: (ctx) => {
        ctx.commitIfCurrent(guards, (tx) => this.#score(tx));
      },
    });
    jobs.registerRecovery((tx) => {
      this.#ensureMaterial(tx, bindingMaterial);
      this.#ensureMaterial(tx, behaviorMaterial);
      this.#enqueue(tx, seedJob);
      this.#enqueue(tx, refreshJob);
      this.#enqueue(tx, scoreJob);
      this.#scheduleExpiry(tx);
    });
    records.onProjectionChange((tx, change) => this.#change(tx, change));
  }

  #enqueue(tx: DatabaseTransaction, type: string, at?: number) {
    const input = { type, key: type + ':local', payload: {} };
    if (at === undefined) this.jobs.enqueue(tx, input);
    else this.jobs.enqueueAt(tx, input, at);
  }
  readonly #dirtyByTransaction = new WeakMap<
    DatabaseTransaction,
    {
      accounts: Set<string>;
      places: Map<string, RecordIdentity>;
      scores: Set<string>;
    }
  >();

  #dirty(tx: DatabaseTransaction) {
    let dirty = this.#dirtyByTransaction.get(tx);
    if (!dirty) {
      const batch = {
        accounts: new Set<string>(),
        places: new Map<string, RecordIdentity>(),
        scores: new Set<string>(),
      };
      dirty = batch;
      this.#dirtyByTransaction.set(tx, batch);
      this.database.beforeCommit(tx, () => {
        // A Slack page emits many source changes but commits one durable trigger.
        if (batch.accounts.size && this.trust.active) {
          // An admitted authority can invalidate an existing visible component.
          // Repair once per owner transaction; discovery without such an
          // authority is written by the deferred account job below.
          const ids = [...batch.accounts];
          const introduced = new Set<string>();
          for (const row of tx.db
            .select()
            .from(sourceAccounts)
            .where(inArray(sourceAccounts.id, ids))
            .orderBy(sql`source_accounts.rowid`)
            .all())
            this.#ensureSingleton(tx, row, false, introduced);
          this.#reconcile(tx, ids, introduced);
        } else
          for (const accountId of batch.accounts)
            tx.db
              .insert(participantDirtyAccounts)
              .values({ accountId })
              .onConflictDoNothing()
              .run();
        for (const viewId of batch.scores)
          tx.db
            .insert(participantDirtyScores)
            .values({ viewId })
            .onConflictDoNothing()
            .run();
        for (const place of batch.places.values())
          tx.db
            .insert(participantReplyPlaces)
            .values({
              sourceId: place.sourceId,
              place: place.identifier,
              dueAt: 0,
            })
            .onConflictDoUpdate({
              target: [
                participantReplyPlaces.sourceId,
                participantReplyPlaces.place,
              ],
              set: { dueAt: 0 },
              setWhere: sql`${participantReplyPlaces.dueAt} IS NOT 0`,
            })
            .run();
        if (batch.accounts.size && !this.trust.active)
          this.#enqueue(tx, refreshJob);
        if (batch.scores.size || batch.places.size) this.#enqueue(tx, scoreJob);
        this.#dirtyByTransaction.delete(tx);
      });
    }
    return dirty;
  }

  #dirtyPlace(tx: DatabaseTransaction, place: RecordIdentity) {
    this.#dirty(tx).places.set(nativeKey(place), place);
  }

  #dirtyBinding(tx: DatabaseTransaction, binding = readSlackSource(tx.db)) {
    if (!binding) return;
    for (const { place } of tx.db
      .select({ place: sourcePlaceAccess.place })
      .from(sourcePlaceAccess)
      .where(
        and(
          eq(sourcePlaceAccess.sourceId, binding.id),
          eq(sourcePlaceAccess.viewer, binding.identity.slackUserId),
        ),
      )
      .all())
      this.#dirtyPlace(tx, { sourceId: binding.id, identifier: place });
  }

  #dirtyAuthorPlaces(
    tx: DatabaseTransaction,
    account: RecordIdentity,
    withdraw = false,
  ) {
    // A newly resolved author can change the turn immediately before or after it.
    const places = tx.db.all<{
      place_id: string;
    }>(sql`SELECT DISTINCT place_id FROM source_messages
      WHERE source_id=${account.sourceId} AND json_extract(author,'$.identifier')=${account.identifier}
        AND source_time_ms >= ${this.now() - this.tuning.windowMs}`);
    for (const row of places) {
      const place = { sourceId: account.sourceId, identifier: row.place_id };
      if (withdraw) {
        const ref = replyCollectionMaterial(place);
        this.properties.materialAccessLost(tx, [ref]);
        this.properties.materialAccessGained(tx, [ref]);
      }
      this.#dirtyPlace(tx, place);
    }
  }

  #evidenceAccounts(db: ReadDatabase, facts: readonly Fact[]) {
    const ids = new Set<string>();
    for (const fact of facts) {
      const account = db
        .select({ id: sourceAccounts.id })
        .from(sourceAccounts)
        .where(
          and(
            eq(sourceAccounts.sourceId, fact.subjectSourceId),
            eq(sourceAccounts.identifier, fact.subjectIdentifier),
          ),
        )
        .get();
      if (account) ids.add(account.id);
    }
    return [...ids];
  }

  #projectAccounts(tx: DatabaseTransaction) {
    const { db } = tx,
      binding = readSlackSource(db);
    const queue = db
      .select()
      .from(participantDirtyAccounts)
      .limit(batchSize)
      .all();
    if (!queue.length) return;
    const ids = queue.map((row) => row.accountId);
    db.delete(participantDirtyAccounts)
      .where(inArray(participantDirtyAccounts.accountId, ids))
      .run();
    const accounts = db
      .select()
      .from(sourceAccounts)
      .where(inArray(sourceAccounts.id, ids))
      .orderBy(sql`source_accounts.rowid`)
      .all();
    const views = new Set<string>();
    const newViews: Account[] = [];
    let allRelationships = false;
    const manager = selfManager(db, binding);
    for (const account of accounts) {
      const view = this.#ensureSingleton(tx, account, true);
      if (view) views.add(view.id);
      if (view?.created) newViews.push(account);
      if (binding?.id !== account.sourceId) continue;
      const self = selfAccount(account, binding);
      if (self || account.identifier === manager) allRelationships = true;
      if (view?.created) {
        if (self) this.#dirtyBinding(tx, binding);
        else this.#dirtyAuthorPlaces(tx, account);
      }
    }
    this.#refresh(tx, allRelationships ? undefined : [...views]);
    this.#authorsChanged(tx, newViews);
    if (queue.length === batchSize) this.#enqueue(tx, refreshJob);
  }

  #ensureMaterial(tx: DatabaseTransaction, ref: string) {
    this.properties.materialChanged(tx, ref, 1);
    this.properties.materialAccessGained(tx, [ref]);
  }
  #accountPermit(tx: DatabaseTransaction, account: Account) {
    const binding = readSlackSource(tx.db);
    if (!canReadAccount(tx.db, account, binding)) return;
    const denied =
      binding &&
      tx.db
        .select({ id: sourceAccountAccess.accountId })
        .from(sourceAccountAccess)
        .where(
          and(
            eq(sourceAccountAccess.accountId, account.id),
            eq(sourceAccountAccess.viewer, binding.identity.slackUserId),
            eq(sourceAccountAccess.visible, false),
          ),
        )
        .get();
    if (denied) return;
    const ref = accountPermitMaterial(account.id);
    this.properties.bindSourceMaterial(tx, ref, account.sourceId);
    this.#ensureMaterial(tx, ref);
  }

  #ensureSingleton(
    tx: DatabaseTransaction,
    account: Account,
    createView: boolean,
    introduced?: Set<string>,
  ) {
    const { db } = tx;
    let shared = db
      .select()
      .from(participantAccounts)
      .where(eq(participantAccounts.accountId, account.id))
      .get();
    if (!shared) {
      introduced?.add(account.id);
      const id = randomUUID();
      db.insert(participants)
        .values({
          id,
          kind: account.kind === 'person' ? 'person' : 'bot',
          kindUnknown: account.kind === 'unknown',
          nameAccount: selectName([account], null)?.id ?? null,
          inactive: account.deactivated === true,
          createdAt: this.now(),
          accountSet: accountSet([account.id]),
        })
        .run();
      shared = { accountId: account.id, participantId: id };
      db.insert(participantAccounts).values(shared).run();
    } else if (!this.trust.active) {
      db.update(participants)
        .set({
          kind: account.kind === 'person' ? 'person' : 'bot',
          kindUnknown: account.kind === 'unknown',
          nameAccount: selectName([account], null)?.id ?? null,
          inactive: account.deactivated === true,
        })
        .where(eq(participants.id, shared.participantId))
        .run();
    }
    this.#accountPermit(tx, account);
    if (!createView || !canReadAccount(db, account)) return;
    const old = db
      .select()
      .from(participantViewAccounts)
      .where(
        and(
          eq(participantViewAccounts.viewer, localViewer),
          eq(participantViewAccounts.accountId, account.id),
        ),
      )
      .get();
    if (old) return { id: old.viewId, created: false };
    const view = {
      id: randomUUID(),
      viewer: localViewer,
      seedAccount: account.id,
      accountSet: accountSet([account.id]),
      revision: randomUUID(),
      retiredAt: null,
      nameAccount: selectName([account], null)?.id ?? null,
    };
    db.insert(participantViews).values(view).run();
    db.insert(participantViewAccounts)
      .values({ viewer: localViewer, accountId: account.id, viewId: view.id })
      .run();
    this.#ensureMaterial(tx, viewMaterial(view.id));
    return { id: view.id, created: true };
  }
  #seed(tx: DatabaseTransaction) {
    const after =
      tx.db
        .select()
        .from(participantSeed)
        .where(eq(participantSeed.viewer, localViewer))
        .get()?.after ?? 0;
    const ordinal = sql<number>`source_accounts.rowid`;
    const accounts = tx.db
      .select({ row: sourceAccounts, ordinal })
      .from(sourceAccounts)
      .where(gt(ordinal, after))
      .orderBy(ordinal)
      .limit(batchSize)
      .all();
    // Startup and live writes share the same account projector.
    for (const { row } of accounts) this.#dirty(tx).accounts.add(row.id);
    if (accounts.length)
      tx.db
        .insert(participantSeed)
        .values({ viewer: localViewer, after: accounts.at(-1)!.ordinal })
        .onConflictDoUpdate({
          target: participantSeed.viewer,
          set: { after: accounts.at(-1)!.ordinal },
        })
        .run();

    if (accounts.length === batchSize) this.#enqueue(tx, seedJob);
  }
  #withdrawBehavior(tx: DatabaseTransaction) {
    this.properties.materialAccessLost(tx, [behaviorMaterial]);
    this.#ensureMaterial(tx, behaviorMaterial);
    this.#dirtyBinding(tx);
    for (const { id } of rows(tx.db).all()) this.#dirty(tx).scores.add(id);
  }
  bindingChanged(tx: DatabaseTransaction, visible: boolean) {
    const binding = readSlackSource(tx.db);
    if (binding)
      tx.db
        .insert(participantBindingAccess)
        .values({ sourceId: binding.id, visible })
        .onConflictDoUpdate({
          target: participantBindingAccess.sourceId,
          set: { visible },
        })
        .run();
    this.properties.materialAccessLost(tx, [bindingMaterial]);
    this.#ensureMaterial(tx, bindingMaterial);
    this.#reconcile(tx);
    this.#withdrawBehavior(tx);
  }
  #change(tx: DatabaseTransaction, change: RecordProjectionChange) {
    switch (change.kind) {
      case 'account': {
        this.#dirty(tx).accounts.add(change.id);
        if (change.authorKindChanged) {
          const binding = readSlackSource(tx.db);
          if (binding?.id === change.authorKindChanged.sourceId) {
            if (
              change.authorKindChanged.identifier ===
              binding.identity.slackUserId
            )
              this.#withdrawBehavior(tx);
            else this.#dirtyAuthorPlaces(tx, change.authorKindChanged, true);
          }
        }
        return;
      }
      case 'account-access':
        if (
          !change.visible &&
          (change.viewer === localViewer ||
            change.viewer === readSlackSource(tx.db)?.identity.slackUserId)
        )
          this.properties.materialAccessLost(tx, [
            accountPermitMaterial(change.id),
          ]);
        if (
          change.visible &&
          (change.viewer === localViewer ||
            change.viewer === readSlackSource(tx.db)?.identity.slackUserId)
        ) {
          const account = tx.db
            .select()
            .from(sourceAccounts)
            .where(eq(sourceAccounts.id, change.id))
            .get();
          if (account) this.#accountPermit(tx, account);
        }
        if (change.viewer === localViewer) {
          const account = tx.db
            .select()
            .from(sourceAccounts)
            .where(eq(sourceAccounts.id, change.id))
            .get();
          if (account) this.#ensureSingleton(tx, account, false);
          this.#reconcile(tx, [change.id]);
        }
        return;
      case 'place-access':
        if (change.scopedEvidence.length) {
          const facts = tx.db
            .select()
            .from(sourceEvidence)
            .where(inArray(sourceEvidence.id, change.scopedEvidence))
            .all();
          const identity = facts.filter((fact) =>
            this.trust.sourceIds.includes(fact.sourceId),
          );
          if (identity.length)
            this.#reconcile(tx, this.#evidenceAccounts(tx.db, identity));
          const directory = facts.filter((fact) =>
            fact.factKey.startsWith('participant-'),
          );
          if (directory.length) this.#refresh(tx);
        }
        this.#dirtyPlace(tx, change.place);
        return;
      case 'evidence': {
        const value =
          change.fact.assertion.state === 'asserted'
            ? change.fact.assertion.value.kind
            : undefined;
        if (
          value?.startsWith('slack-') ||
          change.fact.factKey.startsWith('participant-')
        ) {
          const binding = readSlackSource(tx.db);
          if (
            !binding ||
            change.fact.sourceId !== binding.id ||
            change.fact.subject.sourceId !== binding.id
          )
            return;
          if (
            change.fact.factKey === 'participant-manager-field' ||
            change.fact.subject.identifier === binding.identity.slackUserId
          ) {
            this.#refresh(tx);
          } else {
            const view = tx.db
              .select({ id: participantViewAccounts.viewId })
              .from(sourceAccounts)
              .innerJoin(
                participantViewAccounts,
                and(
                  eq(participantViewAccounts.accountId, sourceAccounts.id),
                  eq(participantViewAccounts.viewer, localViewer),
                ),
              )
              .where(
                and(
                  eq(sourceAccounts.sourceId, change.fact.subject.sourceId),
                  eq(sourceAccounts.identifier, change.fact.subject.identifier),
                ),
              )
              .get();
            if (view) this.#refresh(tx, [view.id]);
          }
        } else if (this.trust.sourceIds.includes(change.fact.sourceId)) {
          const fact = tx.db
            .select()
            .from(sourceEvidence)
            .where(eq(sourceEvidence.id, change.id))
            .get();
          if (fact) this.#reconcile(tx, this.#evidenceAccounts(tx.db, [fact]));
        }
        return;
      }
      case 'reply-collection':
        this.#dirtyPlace(tx, change.place);
        return;
      case 'place': {
        if (change.change === 'access-changed') return;
        const place = tx.db
          .select({
            sourceId: sourcePlaces.sourceId,
            identifier: sourcePlaces.identifier,
          })
          .from(sourcePlaces)
          .where(eq(sourcePlaces.id, change.id))
          .get();
        if (place) this.#dirtyPlace(tx, place);
      }
    }
  }
  #reconcile(
    tx: DatabaseTransaction,
    accountIds?: readonly string[],
    introduced?: ReadonlySet<string>,
  ) {
    const { retired, changed, touched, accounts, membershipAccounts } =
      reconcileTopology(tx, this.trust, this.now(), accountIds);
    const binding = readSlackSource(tx.db);
    if (accountIds && membershipAccounts.length) {
      if (membershipAccounts.some((account) => selfAccount(account, binding)))
        this.#withdrawBehavior(tx);
      else
        for (const account of membershipAccounts)
          this.#dirtyAuthorPlaces(tx, account, true);
    }
    for (const id of [...retired, ...changed]) {
      this.properties.materialAccessLost(tx, [viewMaterial(id)]);
      tx.db
        .delete(participantImportance)
        .where(eq(participantImportance.viewId, id))
        .run();
      tx.db
        .delete(participantLabelValues)
        .where(eq(participantLabelValues.viewId, id))
        .run();
    }
    for (const id of changed) {
      this.#ensureMaterial(tx, viewMaterial(id));
      if (!introduced?.size) continue;
      const view = visibleView(tx.db, id);
      if (!view || view.seedAccount !== null) continue;
      const members = viewAccounts(tx.db, view);
      // Only initial construction assigns a seed owner. A surviving or
      // newly allocated view after a join/split cannot claim another's seed.
      if (
        members.length &&
        members.every((account) => introduced.has(account.id))
      )
        tx.db
          .update(participantViews)
          .set({ seedAccount: members[0]!.id })
          .where(eq(participantViews.id, id))
          .run();
    }
    const manager = selfManager(tx.db, binding);
    const directoryChanged = accounts.some(
      (account) =>
        selfAccount(account, binding) ||
        (account.sourceId === binding?.id && account.identifier === manager),
    );
    this.#refresh(tx, accountIds && !directoryChanged ? touched : undefined);
    this.#authorsChanged(tx, membershipAccounts);
  }
  #capture(tx: DatabaseTransaction, refs: readonly string[]) {
    return [...new Set(refs)]
      .sort()
      .map((ref) => this.properties.captureMaterial(tx, ref));
  }
  /** Current Slack-backed candidates, without loading importance judgements. */
  profilePeople(db: ReadDatabase, labels = true) {
    const { state, candidates } = this.#profileRoster(db);
    const observed = directoryObservations(db, state.binding, [
      ...state.accounts.values(),
    ]);
    const relationships = labels
      ? this.#profileLabels(db, candidates, state.binding)
      : undefined;
    return candidates.map(({ view, accounts, identity }) => {
      const slackAccounts = accounts.filter(
        ({ sourceId }) => sourceId === state.binding?.id,
      );
      const choices = resolveChoices(state.eligible.get(view.id) ?? []);
      return {
        id: view.id,
        name:
          identity.displaySeed?.value ?? nameOf(identity.name, identity.kind),
        kind: identity.kind,
        self: identity.self,
        aliases: slackAccounts.map(({ identifier }) => identifier),
        labels: relationships?.(view, choices) ?? [],
        managerChosen: choices.labels.get('manager')?.operation === 'label-add',
        vipRemoved: choices.labels.get('vip')?.operation === 'label-remove',
        importedVip: slackAccounts.some(({ id }) =>
          observed.get(id)?.some(({ label }) => label === 'vip'),
        ),
      };
    });
  }

  #profileRoster(
    db: ReadDatabase,
    after?: string,
    limit?: number,
    search?: string,
  ) {
    const state = currentState(db, undefined, false, true);
    const binding = state.binding;
    const candidates: {
      view: View;
      accounts: Account[];
      identity: NonNullable<ReturnType<typeof identityForView>>;
    }[] = [];
    if (!bindingAllowed(db, binding) || !binding) return { state, candidates };
    const term = search?.toLocaleLowerCase() ?? '';
    const views =
      after === undefined
        ? rows(db).all()
        : db
            .select()
            .from(participantViews)
            .where(
              and(
                eq(participantViews.viewer, localViewer),
                isNull(participantViews.retiredAt),
                gt(participantViews.id, after),
              ),
            )
            .orderBy(participantViews.id)
            .all();
    const byId = new Map(views.map((view) => [view.id, view]));
    // Profile preserves existing source/account appearance order; the picker seeks by view ID.
    const ordered =
      after === undefined
        ? [...state.byView.keys()].flatMap((id) => byId.get(id) ?? [])
        : views;
    const facts = viewFacts(
      db,
      ordered.map(({ id }) => id),
    );
    const allowed = factAccess(db, binding, [...facts.values()].flat());
    for (const view of ordered) {
      const accounts = state.byView.get(view.id) ?? [];
      if (!accounts.some(({ sourceId }) => sourceId === binding.id)) continue;
      const identity = this.#identity(db, view, accounts, binding, false, () =>
        graphFromFacts(
          accounts,
          (facts.get(view.id) ?? []).filter(allowed),
          this.trust,
        ),
      );
      if (!identity) continue;
      if (after !== undefined) {
        if (identity.kind !== 'person' || identity.self) continue;
        if (
          term &&
          ![
            identity.displaySeed?.value ?? nameOf(identity.name, identity.kind),
            ...accounts.flatMap(({ name, handle }) => [name, handle]),
          ].some((text) => text?.toLocaleLowerCase().includes(term))
        )
          continue;
      }
      candidates.push({ view, accounts, identity });
      if (limit !== undefined && candidates.length === limit) break;
    }
    return { state, candidates };
  }

  #profileLabels(
    db: ReadDatabase,
    candidates: readonly { view: View }[],
    binding: Binding,
  ) {
    const ids = candidates.map(({ view }) => view.id);
    const properties = this.properties.readValues(
      db,
      'participant',
      ids,
      'relationship',
    );
    const allowed =
      binding &&
      sourceMaterialPermissions(
        db,
        {
          sourceId: binding.id,
          viewer: binding.identity.slackUserId,
        },
        [...properties.values()].flatMap(
          ({ effective }) =>
            effective.provenance?.support.map(
              ({ materialRef }) => materialRef,
            ) ?? [],
        ),
      );

    const labels = new Map<
      string,
      (typeof participantLabelValues.$inferSelect)[]
    >();
    for (let i = 0; i < ids.length; i += 512)
      for (const row of db
        .select()
        .from(participantLabelValues)
        .where(inArray(participantLabelValues.viewId, ids.slice(i, i + 512)))
        .orderBy(
          participantLabelValues.viewer,
          participantLabelValues.label,
          participantLabelValues.origin,
          participantLabelValues.supportKey,
        )
        .all()) {
        const group = labels.get(row.viewId) ?? [];
        group.push(row);
        labels.set(row.viewId, group);
      }
    return (view: View, choices: ReturnType<typeof resolveChoices>) => {
      const property = properties.get(view.id)?.effective;
      if (
        !property ||
        property.state === 'pending' ||
        (allowed &&
          !property.provenance?.support.every(({ materialRef }) =>
            allowed(materialRef),
          ))
      )
        return [];

      return this.#labels(
        (labels.get(view.id) ?? [])
          .filter(
            (row) => row.slotRevision === property.provenance?.valueVersion,
          )
          .map((row) => row.support as Observation),
        choices.labels,
      );
    };
  }

  listProfilePeople(
    db: ReadDatabase,
    after: string,
    limit: number,
    search?: string,
  ) {
    const { state, candidates } = this.#profileRoster(
      db,
      after,
      limit + 1,
      search,
    );
    const page = candidates.slice(0, limit);
    const ids = page.map(({ view }) => view.id);
    if (!ids.length) return { participants: [], next: null };
    const labels = this.#profileLabels(db, page, state.binding);
    const importance = this.properties.readValues(
      db,
      'participant',
      ids,
      'importance',
      true,
    );
    const allowed =
      state.binding &&
      sourceMaterialPermissions(
        db,
        {
          sourceId: state.binding.id,
          viewer: state.binding.identity.slackUserId,
        },
        [...importance.values()].flatMap(({ effective, computed }) =>
          [effective, computed].flatMap(
            (property) =>
              property.provenance?.support.map(
                ({ materialRef }) => materialRef,
              ) ?? [],
          ),
        ),
      );
    const admitted = (property: ReturnType<Properties['readValue']>) =>
      allowed &&
      property.provenance?.support.some(
        ({ materialRef }) => !allowed(materialRef),
      )
        ? {
            state: 'pending' as const,
            pendingReason: 'withdrawn' as const,
            stale: false,
            provenance: null,
          }
        : property;

    const records = new Map(
      db
        .select()
        .from(participantImportance)
        .where(inArray(participantImportance.viewId, ids))
        .all()
        .map((row) => [row.viewId, row]),
    );
    const participants = page.map(({ view, accounts, identity }) => {
      const choices = resolveChoices(state.eligible.get(view.id) ?? []);
      const { computed, effective } = importance.get(view.id)!;
      return {
        id: view.id,
        membershipRevision: view.revision,
        ...this.#identityFields(identity, accounts),
        self: identity.self,
        inactive: identity.inactive,
        judgments: {
          labels: labels(view, choices),
          importance: this.#readImportance(
            identity.kind,
            choices,
            records.get(view.id),
            admitted(computed),
            admitted(effective),
          ),
          needsAssignment: state.ambiguous.get(view.id) ?? [],
        },
      };
    });
    return {
      participants,
      next: candidates.length > limit ? participants.at(-1)!.id : null,
    };
  }

  profilePersonError(db: ReadDatabase, id: string) {
    const state = currentState(db, [id], false, true);
    const view = visibleView(db, id);
    const accounts = state.byView.get(id) ?? [];
    if (
      !state.binding ||
      !accounts.some((account) => account.sourceId === state.binding?.id)
    )
      return 'not_found' as const;
    const identity = view && this.#identity(db, view, accounts, state.binding);
    if (!identity) return 'not_found' as const;
    if (identity.self || identity.kind !== 'person')
      return 'invalid_request' as const;
    return undefined;
  }

  setProfileLabel(
    tx: DatabaseTransaction,
    id: string,
    label: 'manager' | 'vip',
    present: boolean,
    at: number,
  ) {
    const state = currentState(tx.db);
    const binding = state.binding!;
    const anchors = (state.byView.get(id) ?? [])
      .filter(({ sourceId }) => sourceId === binding.id)
      .map(({ id }) => id);
    const changed = new Set<string>();
    const operation = present ? 'label-add' : 'label-remove';
    if (label === 'manager') {
      // Replace manager choices even if an earlier choice is temporarily dormant
      // or needs assignment. Leave all source evidence and other labels intact.
      const active = new Map<string, Choice>();
      for (const choice of state.choices) {
        if (!('label' in choice) || choice.label !== 'manager') continue;
        const key = JSON.stringify([...choice.anchors].sort());
        active.set(key, choice);
      }
      for (const choice of active.values()) {
        if (choice.operation !== 'label-add') continue;
        const destinations = destination(choice, state.map);
        if (destinations?.length === 1 && destinations[0] === id) continue;
        const bound = tx.db
          .select({ id: sourceAccounts.id })
          .from(sourceAccounts)
          .where(
            and(
              eq(sourceAccounts.sourceId, binding.id),
              inArray(sourceAccounts.id, choice.anchors),
            ),
          )
          .all()
          .map(({ id }) => id);
        if (bound.length !== choice.anchors.length) continue;
        appendChoice(tx, { operation: 'label-remove', label }, bound, at);
        for (const dest of destinations ?? []) changed.add(dest);
      }
    }
    if (
      resolveChoices(state.eligible.get(id) ?? []).labels.get(label)
        ?.operation !== operation
    ) {
      appendChoice(tx, { operation, label }, anchors, at);
      changed.add(id);
    }
    if (changed.size) this.#refresh(tx, [...changed]);
    return changed.size > 0;
  }

  #userManager(db: ReadDatabase, binding: NonNullable<Binding>) {
    const ids = db
      .select({ id: participantViewAccounts.viewId })
      .from(participantChoices)
      .leftJoin(
        participantAssignments,
        and(
          eq(participantAssignments.choiceId, participantChoices.id),
          eq(participantAssignments.current, true),
        ),
      )
      .leftJoin(
        participantChoiceAccounts,
        and(
          eq(participantChoiceAccounts.choiceId, participantChoices.id),
          isNull(participantAssignments.id),
        ),
      )
      .leftJoin(
        participantAssignmentAccounts,
        eq(
          participantAssignmentAccounts.assignmentId,
          participantAssignments.id,
        ),
      )
      .innerJoin(
        participantViewAccounts,
        eq(
          participantViewAccounts.accountId,
          sql`coalesce(${participantAssignmentAccounts.accountId}, ${participantChoiceAccounts.accountId})`,
        ),
      )
      .innerJoin(
        sourceAccounts,
        eq(sourceAccounts.id, participantViewAccounts.accountId),
      )
      .where(
        and(
          eq(participantChoices.viewer, localViewer),
          eq(participantChoices.operation, 'label-add'),
          eq(participantChoices.label, 'manager'),
          eq(participantViewAccounts.viewer, localViewer),
          eq(sourceAccounts.sourceId, binding.id),
        ),
      )
      .groupBy(participantViewAccounts.viewId)
      .all()
      .map(({ id }) => id);
    if (!ids.length) return;
    const state = currentState(db, ids);
    return ids
      .flatMap((id) => {
        const choice = resolveChoices(state.eligible.get(id) ?? []).labels.get(
          'manager',
        );
        const account = state.byView
          .get(id)
          ?.find(
            ({ sourceId, identifier, kind }) =>
              sourceId === binding.id &&
              identifier !== binding.identity.slackUserId &&
              kind === 'person',
          );
        return choice?.operation === 'label-add' &&
          account &&
          visibleView(db, id)
          ? [{ account, order: choice.order }]
          : [];
      })
      .sort((a, b) => b.order - a.order)[0]?.account;
  }

  /** Authorized profile for personal conversation judgments. */
  askProfile(db: ReadDatabase, sourceId: string, viewer: string) {
    const binding = readSlackSource(db);
    if (
      binding?.status !== 'connected' ||
      binding.id !== sourceId ||
      binding.identity.slackUserId !== viewer ||
      !bindingAllowed(db, binding)
    )
      return {
        accounts: [],
        self: null,
        manager: null,
        material: [],
        managerAccount: null,
      };
    const selfAccount = { sourceId, identifier: viewer };
    const self = this.visibleAuthor(db, selfAccount, viewer);
    const chosen = this.#userManager(db, binding);
    const evidence = chosen
      ? undefined
      : selfManagerEvidence(db, binding, true);
    const identifier = chosen?.identifier ?? evidence?.identifier;
    const candidate =
      self?.kind === 'person' && identifier
        ? this.visibleAuthor(db, { sourceId, identifier }, viewer)
        : undefined;
    const manager = candidate?.kind === 'person' ? candidate : undefined;
    const selfMaterial = [bindingMaterial, ...(self?.material ?? [])];
    const managerMaterial = manager
      ? [...manager.material, ...(evidence?.material ?? [])]
      : [];
    return {
      accounts: [selfAccount],
      self: self?.id ?? null,
      manager: manager?.id ?? null,
      managerAccount: manager ? (identifier ?? null) : null,
      material: [...selfMaterial, ...managerMaterial],
      selfMaterial,
      managerMaterial,
    };
  }

  /** Resolve the current effective relationship labels for the installed viewer. */
  attentionProfile(db: ReadDatabase, sourceId: string, viewer: string) {
    const base = this.askProfile(db, sourceId, viewer);
    if (!base.accounts.length) return { ...base, team: [], vips: [] };
    const kinds = ['manager', 'team', 'vip'] as const;
    const automatic = db
      .select({ id: participantLabelValues.viewId })
      .from(participantLabelValues)
      .where(
        and(
          eq(participantLabelValues.viewer, localViewer),
          inArray(participantLabelValues.label, kinds),
        ),
      )
      .all()
      .map(({ id }) => id);
    // Include endpoints of manual additions even when no automatic label ever
    // cited that participant, including choices assigned to a split account.
    const manual = db
      .select({ id: participantViewAccounts.viewId })
      .from(participantChoices)
      .leftJoin(
        participantAssignments,
        and(
          eq(participantAssignments.choiceId, participantChoices.id),
          eq(participantAssignments.current, true),
        ),
      )
      .leftJoin(
        participantChoiceAccounts,
        and(
          eq(participantChoiceAccounts.choiceId, participantChoices.id),
          isNull(participantAssignments.id),
        ),
      )
      .leftJoin(
        participantAssignmentAccounts,
        eq(
          participantAssignmentAccounts.assignmentId,
          participantAssignments.id,
        ),
      )
      .innerJoin(
        participantViewAccounts,
        eq(
          participantViewAccounts.accountId,
          sql`coalesce(${participantAssignmentAccounts.accountId}, ${participantChoiceAccounts.accountId})`,
        ),
      )
      .where(
        and(
          eq(participantChoices.viewer, localViewer),
          eq(participantViewAccounts.viewer, localViewer),
          eq(participantChoices.operation, 'label-add'),
          inArray(participantChoices.label, kinds),
        ),
      )
      .all()
      .map(({ id }) => id);
    const values = {
      manager: [] as string[],
      team: [] as string[],
      vip: [] as string[],
    };
    // If the authoritative directory result has not projected yet, it can
    // supply the manager; a projected removal is authoritative over it.
    const material = new Set(base.material);
    const selfIsPerson =
      !!base.self && this.visiblePerson(db, base.self)?.kind === 'person';
    for (const id of [
      ...new Set([
        ...automatic,
        ...manual,
        ...(base.manager ? [base.manager] : []),
      ]),
    ].sort()) {
      if (!visibleView(db, id)) continue;
      const labels = this.properties.readValue(db, item(id), 'relationship');
      for (const kind of kinds)
        if (
          (kind !== 'manager' ||
            (selfIsPerson && this.visiblePerson(db, id)?.kind === 'person')) &&
          ((labels.state === 'set' &&
            Array.isArray(labels.value) &&
            labels.value.includes(kind)) ||
            (labels.state === 'pending' &&
              kind === 'manager' &&
              id === base.manager))
        )
          values[kind].push(id);
      if (kinds.some((kind) => values[kind].includes(id)))
        for (const { materialRef } of labels.provenance?.support ?? [])
          if (!materialRef.startsWith('property:')) material.add(materialRef);
    }
    const manager =
      values.manager.find((id) => id === base.manager) ??
      values.manager[0] ??
      null;
    return {
      ...base,
      selfMaterial: [
        bindingMaterial,
        ...(base.self
          ? (this.visiblePerson(db, base.self)?.material ?? [])
          : []),
      ],
      manager,
      managerAccount: manager === base.manager ? base.managerAccount : null,
      team: values.team,
      vips: values.vip,
      material: [...material],
    };
  }

  relationshipAccounts(db: ReadDatabase, id: string): RecordIdentity[] {
    const view = visibleView(db, id);
    return view
      ? viewAccounts(db, view).map(({ sourceId, identifier }) => ({
          sourceId,
          identifier,
        }))
      : [];
  }

  #referenceAccount(
    db: ReadDatabase,
    sourceId: string,
    viewer: string,
    id: string,
  ) {
    return referenceAccounts(db, sourceId, viewer, [id])[0];
  }

  /** Label-free grant for the exact account, including an unenriched anchor. */
  captureAccountReference(
    tx: DatabaseTransaction,
    sourceId: string,
    viewer: string,
    id: string,
  ) {
    if (!this.#referenceAccount(tx.db, sourceId, viewer, id)) return;
    const ref = accountPermitMaterial(id);
    this.properties.bindSourceMaterial(tx, ref, sourceId);
    this.#ensureMaterial(tx, ref);
    this.#ensureMaterial(tx, bindingMaterial);
    return [ref, bindingMaterial].map((key) =>
      this.properties.captureLastKnownMaterial(tx, key),
    );
  }

  /** Presentation boundary: no participant substitution, including for merged views. */
  accountReferenceLabel(
    db: ReadDatabase,
    sourceId: string,
    viewer: string,
    id: string,
  ) {
    const account = referenceAccountLabels(db, sourceId, viewer, [id])[0];
    return account && (account.label ?? '@someone');
  }

  readonly #referenceLabelObservers: ((
    tx: DatabaseTransaction,
    row: Pick<Account, 'id' | 'sourceId' | 'identifier' | 'handle'>,
  ) => void)[] = [];
  beforeReferenceLabelWrite(
    observe: (
      tx: DatabaseTransaction,
      row: Pick<Account, 'id' | 'sourceId' | 'identifier' | 'handle'>,
    ) => void,
  ) {
    this.#referenceLabelObservers.push(observe);
  }

  setAccountReferenceLabel(
    tx: DatabaseTransaction,
    sourceId: string,
    viewer: string,
    id: string,
    name: string,
  ) {
    if (!this.#referenceAccount(tx.db, sourceId, viewer, id))
      throw new PropertyAccessError();
    const label = name.trim();
    if (!label || label.length > 256)
      throw new TypeError('Invalid account label');
    if (this.#referenceLabelObservers.length) {
      const row = tx.db
        .select()
        .from(sourceAccounts)
        .where(eq(sourceAccounts.id, id))
        .get();
      if (row)
        for (const observe of this.#referenceLabelObservers) observe(tx, row);
    }
    this.properties.setUserValue(tx, accountLabel(id), labelProperty, {
      state: 'set',
      value: label,
    });
  }

  /** A current, permission-checked view identity for an author in another concept. */
  visibleAuthor(db: ReadDatabase, ref: RecordIdentity, viewer: string) {
    const binding = readSlackSource(db);
    if (
      !binding ||
      binding.id !== ref.sourceId ||
      binding.identity.slackUserId !== viewer
    )
      return;
    const match = replyAuthors(db, binding)(ref);
    if (!match) return;
    const view = visibleView(db, match.viewId);
    if (!view) return;
    const state = currentState(db, [view.id]);
    const accounts = state.byView.get(view.id) ?? [];
    const identity = this.#identity(db, view, accounts, binding, true);
    if (!identity) return;
    return {
      id: view.id,
      kind: identity.kind,
      material: [
        viewMaterial(view.id),
        ...accounts.map(({ id }) => accountMaterial(id)),
        ...identity.graph.facts.flatMap(factRefs),
      ],
    };
  }

  /** Label-free identity edges use the existing exact-account access permits.
   * Keep the native account keys separately for author-indexed work. */
  visibleIdentityAuthor(db: ReadDatabase, ref: RecordIdentity, viewer: string) {
    const author = this.visibleAuthor(db, ref, viewer);
    if (!author) return;
    const accounts = author.material.flatMap((key) =>
      key.startsWith('source-account:') ? [key.slice(15)] : [],
    );
    return {
      ...author,
      accounts,
      material: author.material.map((key) =>
        key.startsWith('source-account:')
          ? accountPermitMaterial(key.slice(15))
          : key,
      ),
    };
  }

  /** Authorized name and dependencies for a personal topic's participant reference. */
  visiblePerson(db: ReadDatabase, id: string) {
    const view = visibleView(db, id);
    if (!view) return;
    const state = currentState(db, [id], true);
    const accounts = state.byView.get(id) ?? [];
    const identity = this.#identity(db, view, accounts, state.binding, true);
    if (!identity) return;
    return {
      id,
      kind: identity.kind,
      name:
        identity.displaySeed?.value ??
        identity.name?.name ??
        identity.name?.handle ??
        'Unknown participant',
      material: [
        viewMaterial(view.id),
        ...accounts.map(({ id }) => accountMaterial(id)),
        ...identity.graph.facts.flatMap(factRefs),
      ],
    };
  }

  #identity(
    db: ReadDatabase,
    view: View,
    accounts: Account[],
    binding: Binding,
    lastKnown = false,
    graph = () => viewGraph(db, view, accounts, binding, this.trust, lastKnown),
  ) {
    if (
      !accounts.length ||
      accountSet(accounts.map((account) => account.id)) !== view.accountSet
    )
      return;
    return identityForView(view, accounts, binding, graph());
  }
  #refresh(tx: DatabaseTransaction, only?: readonly string[]) {
    if (only?.length === 0) return;
    const { db } = tx;
    this.#ensureMaterial(tx, bindingMaterial);
    const state = currentState(db, only, true);
    const observations = directoryObservations(
      db,
      state.binding,
      [...state.accounts.values()],
      only &&
        new Set(
          only.flatMap((id) =>
            (state.byView.get(id) ?? []).map((account) => account.id),
          ),
        ),
    );
    const views = only
      ? only.map((id) => visibleView(db, id)).filter((v): v is View => !!v)
      : rows(db).all();
    for (const view of views) {
      const accounts = state.byView.get(view.id) ?? [];
      const identity = this.#identity(db, view, accounts, state.binding);
      if (!identity) continue;
      const ref = viewMaterial(view.id),
        target = item(view.id);
      const named = identity.displaySeed ? identity.seedAccount : identity.name;
      const recordRef = named ? accountMaterial(named.id) : ref;
      const proofRefs = identity.graph.facts.flatMap(factRefs);
      const supports = this.#capture(tx, [
        ref,
        ...accounts.map((account) => accountMaterial(account.id)),
        ...proofRefs,
      ]);
      const text =
        identity.displaySeed?.value ?? nameOf(identity.name, identity.kind);
      const old = this.properties.readValue(tx, target, 'name');
      if (
        old.state !== 'set' ||
        old.value !== text ||
        old.stale ||
        !old.provenance?.support.some(
          (input) => input.materialRef === recordRef,
        )
      ) {
        for (const observe of this.#nameObservers) observe(tx, view.id);
        this.properties.writeSourceValue(
          tx,
          target,
          'name',
          set(text),
          {
            recordRef,
            sourceId: named?.sourceId ?? 'participant',
            lastReportedAt: this.now(),
          },
          supports,
        );
      }
      if (view.nameAccount !== (identity.name?.id ?? null))
        db.update(participantViews)
          .set({ nameAccount: identity.name?.id ?? null })
          .where(eq(participantViews.id, view.id))
          .run();
      for (const [name, value, write] of [
        ['kind', identity.kind, this.#kind],
        ['inactive', identity.inactive, this.#inactive],
      ] as const) {
        const prior = this.properties.readValue(tx, target, name);
        if (prior.state !== 'set' || prior.value !== value || prior.stale)
          write(tx, target, {
            base: {
              value: set(value),
              ruleId: 'participant-' + name,
              ruleVersion: 1,
              support: supports,
            },
          });
      }
      const eligible = state.eligible.get(view.id) ?? [];
      const selected = resolveChoices(eligible);
      const automatic = identity.self
        ? []
        : accounts.flatMap((account) => observations.get(account.id) ?? []);
      const base = this.#labels(automatic, new Map());
      const effective = this.#labels(automatic, selected.labels);
      const baseRefs = [ref, ...automatic.flatMap((o) => o.refs)];
      const effectiveRefs = [
        ref,
        ...automatic
          .filter((o) => !selected.labels.has(o.label))
          .flatMap((o) => o.refs),
      ];
      const existing = db
        .select()
        .from(participantLabelValues)
        .where(eq(participantLabelValues.viewId, view.id))
        .all();
      const existingHash = hash(existing.map((row) => row.supportKey).sort());
      const keys = automatic.map((o) => hash(o)).sort();
      const last = [...selected.labels.values()].sort(
        (a, b) => b.order - a.order,
      )[0];
      const labelProperty = this.properties.readValue(
        tx,
        target,
        'relationship',
      );
      const labelCause = hash([automatic, [...selected.labels.values()]]);
      const marker = 'participant-labels:' + labelCause;
      const computed = this.properties.readComputedValue(
        tx,
        target,
        'relationship',
      );
      if (
        hash(keys) !== existingHash ||
        labelProperty.state === 'pending' ||
        computed.stale ||
        !(
          computed.provenance?.details &&
          'ruleId' in computed.provenance.details &&
          computed.provenance.details.ruleId === marker
        )
      ) {
        const slotRevision = this.#relationship(tx, target, {
          base: {
            value: labelsValue(base),
            ruleId: marker,
            ruleVersion: 1,
            support: this.#capture(tx, baseRefs),
          },
          correction: last
            ? {
                value: labelsValue(effective),
                setAt: last.at,
                support: this.#capture(tx, effectiveRefs),
              }
            : null,
        });
        db.delete(participantLabelValues)
          .where(eq(participantLabelValues.viewId, view.id))
          .run();
        for (const observation of automatic)
          db.insert(participantLabelValues)
            .values({
              viewer: localViewer,
              viewId: view.id,
              label: observation.label,
              origin: observation.origin,
              supportKey: hash(observation),
              support: observation,
              at: this.now(),
              slotRevision,
            })
            .onConflictDoNothing()
            .run();
        // Effective labels are inputs to the rule. Do not expose the prior reason after they change.
        this.#importance(tx, target, { pending: true });
        db.delete(participantImportance)
          .where(eq(participantImportance.viewId, view.id))
          .run();
      }
      const winner = selected.winner;
      const importance = this.properties.readValue(tx, target, 'importance');
      const sidecar = db
        .select()
        .from(participantImportance)
        .where(eq(participantImportance.viewId, view.id))
        .get();
      const why = this.#settingWhy(selected);
      const userRefs = why ? this.#capture(tx, [ref]) : [];
      const correction =
        winner?.operation === 'importance-set'
          ? {
              value: set(winner.value),
              setAt: winner.at,
              reasonRevision: hash(why),
              support: userRefs,
            }
          : null;
      if (importance.provenance?.origin === 'user' || correction) {
        const rev = this.#importance(tx, target, { correction });
        if (sidecar)
          db.update(participantImportance)
            .set({ slotRevision: rev })
            .where(eq(participantImportance.viewId, view.id))
            .run();
      }
    }
  }
  #labels(
    observations: Observation[],
    choices: ReadonlyMap<string, Choice>,
  ): ParticipantRelationship[] {
    return relationshipLabels.flatMap((label): ParticipantRelationship[] => {
      const choice = choices.get(label);
      if (choice?.operation === 'label-remove') return [];
      if (choice?.operation === 'label-add')
        return [
          {
            label,
            origin: 'user',
            support: [{ kind: 'choice', at: choice.at }],
          },
        ];
      const matching = observations.filter((o) => o.label === label);
      return matching.length
        ? [
            {
              label,
              origin: matching.some((o) => o.origin === 'source')
                ? 'source'
                : 'inference',
              support: matching.map((o) => o.support),
            },
          ]
        : [];
    });
  }
  #storedLabels(
    db: ReadDatabase,
    view: View,
    choices: ReturnType<typeof resolveChoices>,
    revision: number | undefined,
  ) {
    const observed = db
      .select()
      .from(participantLabelValues)
      .where(eq(participantLabelValues.viewId, view.id))
      .all();
    return this.#labels(
      observed
        .filter((row) => row.slotRevision === revision)
        .map((row) => row.support as Observation),
      choices.labels,
    );
  }
  #settingWhy(selected: ReturnType<typeof resolveChoices>) {
    const winner = selected.winner;
    if (winner?.operation !== 'importance-set') return;
    const toSetting = (choice: typeof winner) => ({
      at: choice.at,
      accounts: [...choice.anchors].sort(),
      value: choice.value,
    });
    return {
      kind: 'user' as const,
      reason: 'set by you' as const,
      winner: toSetting(winner),
      competing: selected.contenders
        .filter(
          (c): c is typeof winner =>
            c.operation === 'importance-set' && c.id !== winner.id,
        )
        .map(toSetting),
    };
  }
  #scheduleExpiry(tx: DatabaseTransaction) {
    const next = tx.db
      .select({ at: participantReplyPlaces.dueAt })
      .from(participantReplyPlaces)
      .where(
        and(
          isNotNull(participantReplyPlaces.dueAt),
          gt(participantReplyPlaces.dueAt, this.now()),
        ),
      )
      .orderBy(participantReplyPlaces.dueAt)
      .limit(1)
      .get()?.at;
    if (next != null) this.#enqueue(tx, expiryJob, next);
  }
  #score(tx: DatabaseTransaction) {
    const { db } = tx,
      now = this.now();
    const placeKeys = db
      .select()
      .from(participantReplyPlaces)
      .where(lte(participantReplyPlaces.dueAt, now))
      .orderBy(participantReplyPlaces.dueAt)
      .limit(3)
      .all();
    const binding = readSlackSource(db);
    const resolve = replyAuthors(db, binding);
    const self =
      binding &&
      resolve({
        sourceId: binding.id,
        identifier: binding.identity.slackUserId,
      });
    const affected = new Set<string>();
    for (const { sourceId, place } of placeKeys.slice(0, 2))
      for (const id of projectReplyPlace(
        tx,
        this.records,
        { sourceId, identifier: place },
        binding,
        self,
        resolve,
        now,
        this.tuning,
      ))
        affected.add(id);
    for (const viewId of affected)
      db.insert(participantDirtyScores)
        .values({ viewId })
        .onConflictDoNothing()
        .run();
    if (placeKeys.length > 2) {
      this.#enqueue(tx, scoreJob, now);
      return;
    }
    const dirty = db.select().from(participantDirtyScores).limit(25).all();
    const publish = dirty.slice(0, 24).map((row) => row.viewId);
    if (publish.length)
      db.delete(participantDirtyScores)
        .where(inArray(participantDirtyScores.viewId, publish))
        .run();
    if (dirty.length > 24) this.#enqueue(tx, scoreJob, now);
    this.#scheduleExpiry(tx);
    if (!publish.length) return;
    const state = currentState(db, publish);
    const { eligible, byView } = state;
    for (const id of publish) {
      const view = visibleView(db, id);
      if (!view) continue;
      const members = byView.get(view.id) ?? [];
      const identity = this.#identity(db, view, members, state.binding);
      if (!identity) continue;
      const target = item(view.id);
      if (identity.kind === 'unknown') {
        this.#importance(tx, target, { pending: true });
        db.delete(participantImportance)
          .where(eq(participantImportance.viewId, view.id))
          .run();
        continue;
      }
      const labelProperty = this.properties.readValue(
        tx,
        target,
        'relationship',
      );
      if (labelProperty.state === 'pending') continue;
      const selected = resolveChoices(eligible.get(view.id) ?? []);
      const labels = this.#storedLabels(
        db,
        view,
        selected,
        labelProperty.provenance?.valueVersion,
      );
      const basis = readReplyBasis(db, view.id);
      const explanation = importanceRule(
        identity.kind,
        identity.self,
        labels
          .filter((entry) => identity.kind !== 'bot' || entry.origin === 'user')
          .map((entry) => entry.label),
        basis.counts,
        now,
        this.tuning,
      );
      const support = this.#capture(tx, [
        viewMaterial(view.id),
        behaviorMaterial,
        bindingMaterial,
        ...(self ? [viewMaterial(self.viewId)] : []),
        ...(labelProperty.provenance?.support.map((edge) => edge.materialRef) ??
          []),
        ...basis.refs,
      ]);
      const slotRevision = this.#importance(tx, target, {
        base: {
          value: set(explanation.result),
          ruleId: explanation.revision + ':' + hash(explanation),
          ruleVersion: 1,
          support,
        },
      });
      const record = {
        viewer: localViewer,
        viewId: view.id,
        value: explanation.result,
        at: now,
        ruleRevision: explanation.revision,
        slotRevision,
        reason: explanation,
      };
      db.insert(participantImportance)
        .values(record)
        .onConflictDoUpdate({
          target: [participantImportance.viewer, participantImportance.viewId],
          set: record,
        })
        .run();
    }
  }

  #readImportance(
    kind: ParticipantIdentity['kind'],
    choices: ReturnType<typeof resolveChoices>,
    record: typeof participantImportance.$inferSelect | undefined,
    base: ReturnType<Properties['readComputedValue']>,
    effective: ReturnType<Properties['readValue']>,
  ) {
    const why = this.#settingWhy(choices);
    let computed: ParticipantImportanceValue = pending;
    if (
      kind !== 'unknown' &&
      base.state === 'set' &&
      record?.slotRevision === base.provenance?.valueVersion &&
      base.value === record?.value &&
      record
    ) {
      computed = { ...set(record.value), why: record.reason };
    }
    return {
      computed,
      effective:
        effective.state === 'set' &&
        effective.provenance?.origin === 'user' &&
        why &&
        effective.value === why.winner.value
          ? { ...set(why.winner.value), why }
          : computed,
    };
  }
  #entry(
    db: ReadDatabase,
    view: View,
    state: ReturnType<typeof currentState>,
  ): ParticipantDetail | undefined {
    const accounts = state.byView.get(view.id) ?? [];
    const identity = this.#identity(db, view, accounts, state.binding);
    if (!identity) return;
    const choices = resolveChoices(state.eligible.get(view.id) ?? []);
    const needsAssignment = state.ambiguous.get(view.id) ?? [];
    const target = item(view.id);
    const record = db
      .select()
      .from(participantImportance)
      .where(eq(participantImportance.viewId, view.id))
      .get();
    const base = this.properties.readComputedValue(db, target, 'importance');
    const effective = this.properties.readValue(db, target, 'importance');
    const labelProperty = this.properties.readValue(db, target, 'relationship');
    return {
      id: view.id,
      membershipRevision: view.revision,
      ...this.#identityFields(identity, accounts),
      self: identity.self,
      inactive: identity.inactive,
      joins: identity.graph.proofs.map((proof) => ({
        accounts: proof.accounts,
        proof: proof.kind,
      })),
      judgments: {
        labels:
          labelProperty.state === 'pending'
            ? []
            : this.#storedLabels(
                db,
                view,
                choices,
                labelProperty.provenance?.valueVersion,
              ),
        importance: this.#readImportance(
          identity.kind,
          choices,
          record,
          base,
          effective,
        ),
        needsAssignment,
      },
    };
  }
  detail(id: string) {
    return this.database.readCommitted((db) => {
      const view = visibleView(db, id);
      return view ? this.#entry(db, view, currentState(db)) : undefined;
    });
  }
  #identityFields(
    identity: {
      displaySeed: { value: string | null } | undefined;
      name: ReturnType<typeof selectName>;
      kind: ParticipantIdentity['kind'];
    },
    accounts: Account[],
  ): ParticipantIdentity {
    return {
      name: identity.displaySeed?.value ?? nameOf(identity.name, identity.kind),
      kind: identity.kind,
      accounts: accounts.map(({ id, sourceId, name, handle }) => ({
        id,
        sourceId,
        name,
        handle,
      })),
    };
  }
  identityForAccount(
    db: ReadDatabase,
    sourceId: string,
    viewer: string,
    accountId: string,
  ): ParticipantIdentity | undefined {
    if (!participantAccountAllowed(db, sourceId, viewer, accountId)) return;
    const link = this.#accountMembership(db, accountId);
    const view = link && visibleView(db, link.viewId);
    if (!view) return;
    const binding = readSlackSource(db);
    const members = viewAccounts(db, view);
    const local = members.filter((account) => account.sourceId === sourceId);
    const permitted = new Set(
      referenceAccounts(
        db,
        sourceId,
        viewer,
        local.map(({ id }) => id),
      ).map(({ id }) => id),
    );
    const accounts = members.filter((account) =>
      account.sourceId === sourceId
        ? permitted.has(account.id)
        : canReadAccount(db, account, binding),
    );
    if (!accounts.some(({ id }) => id === accountId)) return;
    const identity = this.#identity(db, view, accounts, binding);
    return identity && this.#identityFields(identity, accounts);
  }
  list(after: string, limit: number) {
    return this.database.readCommitted((db) =>
      this.listVisible(db, after, limit),
    );
  }
  listVisible(
    db: ReadDatabase,
    after: string,
    limit: number,
    picker?: { search?: string | undefined },
  ) {
    const state = currentState(db);
    const entries: ParticipantDetail[] = [];
    const term = picker?.search?.toLocaleLowerCase() ?? '';
    let cursor = after;
    for (;;) {
      const page = db
        .select()
        .from(participantViews)
        .where(
          and(
            eq(participantViews.viewer, localViewer),
            isNull(participantViews.retiredAt),
            gt(participantViews.id, cursor),
          ),
        )
        .orderBy(participantViews.id)
        .limit(limit + 1)
        .all();
      for (const view of page) {
        const entry = this.#entry(db, view, state);
        if (
          entry &&
          (!picker ||
            (entry.kind === 'person' &&
              !entry.self &&
              entry.accounts.some(
                ({ sourceId }) => sourceId === state.binding?.id,
              ) &&
              (!term ||
                [
                  entry.name,
                  ...entry.accounts.flatMap(({ name, handle }) => [
                    name,
                    handle,
                  ]),
                ].some((text) => text?.toLocaleLowerCase().includes(term)))))
        )
          entries.push(entry);
        if (entries.length > limit) break;
      }
      if (entries.length > limit || page.length <= limit) break;
      cursor = page.at(-1)!.id;
    }
    const more = entries.length > limit;
    const participants = entries.slice(0, limit).map((entry) => ({
      id: entry.id,
      membershipRevision: entry.membershipRevision,
      name: entry.name,
      kind: entry.kind,
      self: entry.self,
      inactive: entry.inactive,
      accounts: entry.accounts,
      judgments: entry.judgments,
    }));
    return { participants, next: more ? participants.at(-1)!.id : null };
  }
  #accountMembership(db: ReadDatabase, accountId: string) {
    return db
      .select()
      .from(participantViewAccounts)
      .where(
        and(
          eq(participantViewAccounts.viewer, localViewer),
          eq(participantViewAccounts.accountId, accountId),
        ),
      )
      .get();
  }
  lookupAuthor(db: ReadDatabase, accountId: string) {
    const link = this.#accountMembership(db, accountId);
    if (!link) return;
    const view = visibleView(db, link.viewId),
      binding = readSlackSource(db);
    if (
      view &&
      this.#identity(
        db,
        view,
        viewAccounts(db, view).filter((account) =>
          canReadAccount(db, account, binding),
        ),
        binding,
      )
    )
      return view.id;
  }
  mutate(
    tx: DatabaseTransaction,
    id: string,
    revision: string,
    request: Operation | { choiceId: string },
    at: number,
  ) {
    const view = visibleView(tx.db, id),
      state = currentState(tx.db);
    const accounts = state.byView.get(id) ?? [];
    if (!view || !this.#identity(tx.db, view, accounts, state.binding))
      return 'not_found';
    if (view.revision !== revision) return 'participant_view_changed';
    if ('choiceId' in request) {
      const choice = state.choices.find((row) => row.id === request.choiceId);
      const destinations = choice && destination(choice, state.map);
      if (!choice || !destinations) return 'not_found';
      if (destinations.length < 2 || !destinations.includes(id))
        return 'participant_choice_conflict';
      assignChoice(
        tx,
        choice,
        choice.anchors.filter((anchor) => state.map.get(anchor) === id),
        at,
      );
    } else {
      appendChoice(
        tx,
        request,
        accounts.map((account) => account.id),
        at,
      );
    }
    this.#refresh(tx, [id]);
    return null;
  }
}

export function participantAccountAllowed(
  db: ReadDatabase,
  sourceId: string,
  viewer: string,
  id: string,
) {
  return referenceAccounts(db, sourceId, viewer, [id]).length === 1;
}

/** Labels are scoped to an exact account, not participant topology. */
export function referenceAccountLabels(
  db: ReadDatabase,
  sourceId: string,
  viewer: string,
  keys: readonly string[],
  key: 'opaque' | 'native' = 'opaque',
  queried?: () => void,
) {
  const accounts = referenceAccounts(db, sourceId, viewer, keys, key);
  if (keys.length) queried?.();
  if (accounts.length) queried?.();
  const personal = readPersonalUserText(
    db,
    'source-account',
    labelProperty,
    accounts.map(({ id }) => ({ id, visibility: accountMaterial(id) })),
  );
  return accounts.map(({ id, identifier, name }) => ({
    id,
    identifier,
    label: (personal.get(id) ?? name)?.trim() || undefined,
  }));
}

/** Display-only basis. The caller first checks the published participant name
 * proof; nameAccount is not a fallback search through membership. */
export function participantDisplayBasis(
  db: ReadDatabase,
  sourceId: string,
  viewer: string,
  ids: readonly string[],
) {
  return db
    .select({
      id: participantViews.id,
      account: participantViews.nameAccount,
      self: sql<boolean>`EXISTS (
      SELECT 1 FROM participant_view_accounts AS member
      JOIN source_accounts AS owner ON owner.id = member.account_id
      WHERE member.view_id = ${participantViews.id} AND owner.source_id = ${sourceId}
        AND owner.identifier = ${viewer}
    )`,
    })
    .from(participantViews)
    .where(
      and(
        eq(participantViews.viewer, localViewer),
        isNull(participantViews.retiredAt),
        inArray(participantViews.id, ids),
      ),
    )
    .all();
}
