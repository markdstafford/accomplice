import { materialSourceGates } from './schema/properties.js';
import type { Jobs } from '@accomplice/jobs';
import {
  assertSynchronousCallback,
  assertSynchronousResult,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import { z } from 'zod';
import { Computers, type ComputerRegistration } from './computers.js';
import {
  Definitions,
  externalRef,
  propertyJobType,
  propertyKey,
  referenceTargets,
  validateValue,
  type ItemRef,
  type PropertyDefinitionInput,
  type PublishedValue,
  type ValueState,
} from './definitions.js';
import {
  captureExternal,
  readMaterials,
  conversationModelDetails,
  outcomeModelDetails,
  asksModelDetails,
  type AsksModelDetails,
  type OutcomeModelDetails,
  captureGate,
  materialGate,
  captureProperty,
  direct,
  externalClock,
  isAccessible,
  nextVersion,
  propertyClock,
  PropertyAccessError,
  putMaterial,
  ReadSet,
  sourceDetails,
  ruleDetails,
  uniqueSupport,
  userDetails,
  versionMatches,
  versionSchema,
  type MaterialEvidence,
  type ConversationModelDetails,
  type OriginDetails,
  type SourceDetails,
  type Support,
} from './evidence.js';
import { SearchIndex, type ReferenceNameProvider } from './search.js';
import {
  address,
  addressFromKey,
  assertAcyclic,
  effectiveIdentity,
  load,
  loadMany,
  loadViewSlot,
  canReadSlotMaterial,
  slotHeader,
  missingViewSlots,
  slotProvenance,
  slotSupportPage,
  computationSequence,
  pending,
  pruneUnregistered,
  reverse,
  sameSlot,
  save,
  type Address,
  type Slot,
  type SlotName,
  type Snapshot,
} from './storage.js';
import { propertyTuningDefaults, type PropertyTuning } from './tuning.js';

export interface Provenance {
  origin: 'source' | 'rule' | 'model' | 'user';
  details: OriginDetails;
  computedAt: number | null;
  valueVersion: number;
  support: readonly Support[];
}
export type PropertyValue = ValueState & {
  stale: boolean;
  provenance: Provenance | null;
};
const outcomeText = (value: PropertyValue) =>
  value.state === 'set' && typeof value.value === 'string'
    ? value.value.trim() || undefined
    : undefined;
type OutcomePublication = {
  itemId: string;
  changed: boolean;
  current: boolean;
};
type PropertyReadScope = ReadDatabase | DatabaseTransaction;
export type ValueChangedHandler = (
  tx: DatabaseTransaction,
  subject: Readonly<ItemRef & { name: string }>,
) => void;
interface Options {
  now?: () => number;
  tuning?: Partial<PropertyTuning>;
  onMaterialLost?: (
    tx: DatabaseTransaction,
    refs: readonly string[],
    deletion: boolean,
  ) => void;
  onMaterialChanged?: (tx: DatabaseTransaction, materialRef: string) => void;
}

const tuningSchema = z.strictObject({
  modelDebounceMs: versionSchema,
  modelMaxWaitMs: versionSchema,
});
const sourceEvidenceSchema = z.array(
  z.strictObject({
    materialRef: z.string(),
    observedVersion: versionSchema,
    accessEpoch: versionSchema,
    sourceGateGeneration: versionSchema.optional(),
    visibilityEpoch: versionSchema.optional(),
  }),
);
const withdrawn = (): PropertyValue => ({
  ...pending('withdrawn').state,
  stale: false,
  provenance: null,
});

/** Per-writer composition. The owning concept owns identities, data reads and access reports. */
/** Permission-only check for committed readers as well as writer projections. */
export function materialSnapshotAccessible(
  db: ReadDatabase,
  entries: readonly MaterialEvidence[],
  options: { lastKnown?: boolean } = {},
) {
  return entries.every((entry) =>
    isAccessible(db, entry, true, options.lastKnown),
  );
}

export class Properties {
  readonly #definitions = new Definitions();
  readonly #computers: Computers;
  readonly #index: SearchIndex;
  readonly #now: () => number;
  readonly #handlers = new Map<string, ValueChangedHandler[]>();
  readonly #batchMembers = new Set<string>();
  #outcomePublication?: (
    tx: DatabaseTransaction,
    outcome: OutcomePublication,
  ) => void;
  #asksFreshness?: (materialRef: string) => boolean;
  readonly #lastKnownKinds = new Set<string>();
  readonly #computerMembers = new Set<string>();
  readonly #ownedReads = new Map<
    string,
    (db: ReadDatabase, item: ItemRef) => PropertyValue
  >();
  readonly #quietReferenceProofs = new Set<string>();
  #reacting = false;

  constructor(
    private readonly database: ApplicationDatabase,
    jobs: Jobs,
    private readonly options: Options = {},
  ) {
    const tuning = tuningSchema.parse({
      ...propertyTuningDefaults,
      ...options.tuning,
    });
    this.#now = options.now ?? Date.now;
    this.#index = new SearchIndex(database, (item) => this.#visibility(item));
    this.#computers = new Computers(
      jobs,
      {
        visibilityRef: (item) => this.#visibility(item),
        lastSequence: (db, addr) => load(db, addr).sequence,
        readInput: (db, item, name, inputs) =>
          this.#readInput(db, item, name, inputs),
        publish: (tx, addr, value, details, support, sequence, stale) => {
          const db = this.#writeScope(tx);
          const old = load(db, addr);
          assertAcyclic(db, addr.key, support);
          this.#write(tx, addr, old, {
            ...old,
            sequence,
            base: this.#slot(value, details, support, this.#time(), stale),
          });
        },
      },
      tuning,
    );
    database.changeLog.registerKind('property.changed', { name: 'id' });
  }

  seal(): void {
    this.#definitions.seal();
  }
  registerItemKind(
    kind: string,
    visibilityRef: (item: ItemRef) => string,
    options: { readLastKnown?: boolean } = {},
  ): void {
    assertSynchronousCallback(visibilityRef);
    this.#definitions.registerItemKind(kind, visibilityRef);
    if (options.readLastKnown) this.#lastKnownKinds.add(kind);
  }
  defineProperty(definition: PropertyDefinitionInput) {
    return this.#definitions.define(definition);
  }
  /**
   * Read a concept-owned personal ledger. The resolver must authorize the
   * item and each independent proof at the supplied snapshot. This path is
   * for properties whose supports are alternatives, not a slot's conjunction.
   */
  registerPersonalRead(
    itemKind: string,
    name: string,
    resolve: (db: ReadDatabase, item: ItemRef) => PropertyValue,
  ) {
    this.#definitions.assertOpen();
    const def = this.#definitions.get(itemKind, name);
    const key = propertyJobType(itemKind, name);
    if (def.scope !== 'personal' || this.#ownedReads.has(key))
      throw new Error('Expected an unregistered personal read projection');
    assertSynchronousCallback(resolve);
    this.#ownedReads.set(key, resolve);
  }

  /** Registered owner-only projection for rule bases and ledger-derived corrections. */
  registerRuleProjection(
    itemKind: string,
    name: string,
    allowCorrection = false,
    { quietReferenceProofRefresh = false } = {},
  ) {
    this.#definitions.assertOpen();
    const definition = this.#definitions.get(itemKind, name);
    if (
      definition.origin !== 'rule' ||
      definition.correctable ||
      (allowCorrection && definition.scope !== 'personal')
    )
      throw new TypeError('Expected an owner-projected rule');
    const lastKnown = this.#lastKnownKinds.has(itemKind);
    if (quietReferenceProofRefresh) {
      if (
        !lastKnown ||
        allowCorrection ||
        definition.kind !== 'reference' ||
        !definition.staleUsableForViewOps
      )
        throw new TypeError(
          'Expected a last-known reference rule without corrections',
        );
      this.#quietReferenceProofs.add(propertyJobType(itemKind, name));
    }
    return (
      tx: DatabaseTransaction,
      item: Omit<ItemRef, 'itemKind'>,
      change: {
        base?: {
          value: PublishedValue;
          ruleId: string;
          ruleVersion: number;
          basis?: string;
          support: readonly MaterialEvidence[];
          upstream?: readonly string[];
        };
        correction?: {
          value: PublishedValue;
          setAt: number;
          reasonRevision?: string;
          support: readonly MaterialEvidence[];
        } | null;
        pending?: true;
      },
    ): number => {
      const db = this.#writeScope(tx);
      const addr = this.#addr({ ...item, itemKind }, name);
      const old = load(db, addr);
      const updated = { ...old };
      const capture = (
        value: PublishedValue,
        evidence: readonly MaterialEvidence[],
      ) => {
        const inputs = new ReadSet();
        for (const captured of sourceEvidenceSchema.parse(evidence)) {
          const edge = direct(captured);
          if (
            !isAccessible(db, edge, true, lastKnown) ||
            !versionMatches(db, edge)
          )
            throw new PropertyAccessError();
          inputs.add(edge);
        }
        this.#requireValueInputs(db, addr, value, inputs, lastKnown);
        return inputs.snapshot();
      };
      if (change.pending) updated.base = pending('withdrawn');
      if (change.base) {
        const {
          ruleId,
          ruleVersion,
          basis,
          support,
          upstream = [],
        } = change.base;
        const value = validateValue(addr.def, change.base.value);
        const inputs = new ReadSet();
        for (const edge of capture(value, support)) inputs.add(edge);
        let stale = false;
        for (const dependency of upstream) {
          const input = this.#addr(addr.item, dependency);
          const current = this.#read(db, input, false);
          if (!current.provenance) throw new PropertyAccessError();
          const edge = captureProperty(db, input.key);
          inputs.add({ ...edge, contentVersion: null });
          inputs.inherit(current.provenance.support);
          stale ||= current.stale;
        }
        const edges = inputs.snapshot();
        assertAcyclic(db, addr.key, edges);
        updated.base = this.#slot(
          value,
          ruleDetails.parse({
            ruleId,
            ruleVersion,
            ...(basis === undefined ? {} : { basis }),
          }),
          edges,
          this.#time(),
          stale,
        );
        if (
          old.base.computedAt !== null &&
          sameSlot(old.base, {
            ...updated.base,
            computedAt: old.base.computedAt,
          })
        )
          updated.base = old.base;
      }
      if (change.correction !== undefined) {
        if (!allowCorrection)
          throw new TypeError('Rule does not permit owner corrections');
        if (change.correction === null) delete updated.correction;
        else {
          const { setAt, support, reasonRevision } = change.correction;
          const value = validateValue(addr.def, change.correction.value);
          if (value.state === 'empty' && addr.def.kind !== 'labels')
            throw new TypeError('Only label corrections can be empty');
          const details = userDetails.parse({
            setAt,
            ...(reasonRevision ? { note: reasonRevision } : {}),
          });
          updated.correction = this.#slot(
            value,
            details,
            capture(value, support),
            null,
          );
          updated.correction.authoring = details;
        }
      }
      this.#write(tx, addr, old, updated);
      return load(db, addr).version;
    };
  }
  /** Observe only accepted short-batch writes, not broad freshness notifications. */
  onConversationOutcomePublished(
    handler: (tx: DatabaseTransaction, outcome: OutcomePublication) => void,
  ) {
    this.#definitions.assertOpen();
    if (this.#outcomePublication)
      throw new TypeError('Duplicate outcome observer');
    assertSynchronousCallback(handler);
    this.#outcomePublication = handler;
  }

  /** Register an owner for model slots that are always published together. */
  registerModelBatch(
    itemKind: string,
    names: readonly string[],
    provenanceKind: 'generated-text' | 'outcome-evidence' = 'generated-text',
  ) {
    return this.#registerModelBatch(itemKind, names, provenanceKind);
  }

  /** Only the registered Attention owner can publish the personal asks model slot. */
  registerAsksProjection(profileClock: (materialRef: string) => boolean) {
    assertSynchronousCallback(profileClock);
    const owner = this.#registerModelBatch('conversation', ['asks'], 'asks');
    this.#asksFreshness = profileClock;
    return {
      ...owner,
      setStale: (tx: DatabaseTransaction, itemId: string, stale: boolean) => {
        const db = this.#writeScope(tx);
        const addr = this.#addr({ itemKind: 'conversation', itemId }, 'asks');
        const old = load(db, addr);
        if (old.base.state.state !== 'pending' && old.base.stale !== stale)
          this.#write(tx, addr, old, { ...old, base: { ...old.base, stale } });
      },
    };
  }

  #registerModelBatch(
    itemKind: string,
    names: readonly string[],
    provenanceKind: 'generated-text' | 'outcome-evidence' | 'asks',
  ) {
    this.#definitions.assertOpen();
    const required = new Set(names);
    const lastKnown = this.#lastKnownKinds.has(itemKind);
    if (!required.size || required.size !== names.length)
      throw new TypeError('Invalid model batch');
    for (const name of required) {
      const def = this.#definitions.get(itemKind, name);
      if (
        def.origin !== 'model' ||
        def.scope !== (provenanceKind === 'asks' ? 'personal' : 'shared') ||
        def.correctable ||
        (provenanceKind !== 'generated-text' &&
          (def.kind !== 'structured' || names.length !== 1))
      )
        throw new TypeError('Expected a compatible model slot');
      const key = propertyJobType(itemKind, name);
      if (this.#batchMembers.has(key) || this.#computerMembers.has(key))
        throw new TypeError('Duplicate model slot owner');
    }
    for (const name of required)
      this.#batchMembers.add(propertyJobType(itemKind, name));
    const addresses = (itemId: string) =>
      [...required].map((name) => this.#addr({ itemKind, itemId }, name));
    const observesOutcome =
      itemKind === 'conversation' &&
      provenanceKind === 'generated-text' &&
      required.has('outcome');
    const readOutcome = (db: ReadDatabase, itemId: string) =>
      this.#read(db, this.#addr({ itemKind, itemId }, 'outcome'), false);
    const update = (
      tx: DatabaseTransaction,
      itemId: string,
      prepared: readonly { addr: Address; old: Snapshot; base: Slot }[],
      sequence: number,
    ) => {
      const db = this.#writeScope(tx);
      const observe = observesOutcome && this.#outcomePublication;
      const previous = observe
        ? outcomeText(readOutcome(db, itemId))
        : undefined;
      this.#atomic(tx, () => {
        for (const { addr, old, base } of prepared)
          this.#write(
            tx,
            addr,
            old,
            { ...old, sequence, base },
            undefined,
            !!observe && addr.def.name === 'outcome',
          );
      });
      if (observe) {
        const outcome = readOutcome(db, itemId);
        assertSynchronousResult(
          observe(tx, {
            itemId,
            changed: previous !== outcomeText(outcome),
            current: outcome.state !== 'pending' && !outcome.stale,
          }),
        );
      }
    };
    const modelSupport = (
      db: ReadDatabase,
      evidence: readonly MaterialEvidence[],
      upstream: readonly Support[],
      stale: boolean,
    ) => {
      const inputs = new ReadSet();
      for (const captured of sourceEvidenceSchema.parse(evidence)) {
        const edge = direct(captured);
        if (
          !isAccessible(db, edge, true, lastKnown) ||
          (!stale && !versionMatches(db, edge))
        )
          throw new PropertyAccessError();
        inputs.add(edge);
      }
      for (const edge of upstream) {
        if (!isAccessible(db, edge, true, lastKnown))
          throw new PropertyAccessError();
        if (edge.role === 'direct') {
          if (!stale && !versionMatches(db, edge))
            throw new PropertyAccessError();
          inputs.add(edge);
        } else inputs.inherit([edge]);
      }
      return inputs.snapshot();
    };
    return {
      reset: (tx: DatabaseTransaction, itemId: string) => {
        const db = this.#writeScope(tx);
        for (const addr of addresses(itemId)) {
          const old = load(db, addr);
          if (old.base.state.state === 'pending') continue;
          const withdrawals: Address[] = [];
          this.#write(
            tx,
            addr,
            old,
            { ...old, base: pending('withdrawn') },
            withdrawals,
          );
          this.#notify(tx, addr, true);
          this.#invalidateDirect(tx, addr.key);
        }
      },
      notSuperseded: (db: ReadDatabase, itemId: string, sequence: number) =>
        addresses(itemId).every(
          (addr) => sequence > (computationSequence(db, addr) ?? 0),
        ),
      /** Must run inside the same current publication guard as a model result. */
      revalidate: (
        tx: DatabaseTransaction,
        itemId: string,
        fingerprint: string,
        evidence: readonly MaterialEvidence[],
        sequence: number,
        upstream: readonly Support[] = [],
      ) => {
        const db = this.#writeScope(tx);
        if (provenanceKind === 'asks')
          throw new TypeError('Expected a recipe batch');
        const support = modelSupport(db, evidence, upstream, false);
        const refs = new Set(
          support
            .filter(({ role }) => role === 'direct')
            .map(({ materialRef }) => materialRef),
        );
        const prepared = addresses(itemId).flatMap((addr) => {
          const old = load(db, addr);
          const accepted = this.#read(db, addr, true);
          const details = old.base.details;
          if (
            !Number.isSafeInteger(sequence) ||
            sequence <= (old.sequence ?? 0) ||
            accepted.state === 'pending' ||
            (provenanceKind === 'outcome-evidence' &&
              accepted.state !== 'set') ||
            !details ||
            !('inputFingerprint' in details) ||
            details.inputFingerprint !== fingerprint ||
            !this.#requiredRefs(addr, accepted).every((ref) => refs.has(ref))
          )
            throw new PropertyAccessError();
          assertAcyclic(db, addr.key, support);
          const base = { ...old.base, support, stale: false };
          // The accepted values, manifest and original compute time are unchanged.
          return sameSlot(old.base, base) ? [] : [{ addr, old, base }];
        });
        update(tx, itemId, prepared, sequence);
      },
      publish: (
        tx: DatabaseTransaction,
        itemId: string,
        values: Readonly<Record<string, PublishedValue>>,
        provenance:
          ConversationModelDetails | OutcomeModelDetails | AsksModelDetails,
        evidence: readonly MaterialEvidence[],
        sequence: number,
        stale: boolean,
        upstream: readonly Support[] = [],
        admitted?: readonly MaterialEvidence[],
      ) => {
        const db = this.#writeScope(tx);
        if (admitted && provenanceKind !== 'asks')
          throw new TypeError('Only asks can revalidate a semantic snapshot');
        if (Object.keys(values).length !== required.size)
          throw new TypeError('Incomplete model batch');
        const details =
          provenanceKind === 'outcome-evidence'
            ? outcomeModelDetails.parse(provenance)
            : provenanceKind === 'asks'
              ? asksModelDetails.parse(provenance)
              : conversationModelDetails.parse(provenance);
        if ('coverage' in details && details.coverage) {
          const excerpts = details.messagesRead.filter(
            (message) => !('tombstone' in message),
          );
          if (
            details.coverage.excerpts.length !== excerpts.length ||
            details.coverage.excerpts.some(
              ({ id }, i) => id !== excerpts[i]?.id,
            )
          )
            throw new TypeError('Invalid covered excerpt manifest');
        }
        const support = modelSupport(db, evidence, upstream, stale);
        const covered = new Map(
          support
            .filter((edge) => edge.role === 'direct')
            .map((edge) => [edge.materialRef, edge.observedVersion]),
        );
        const read =
          'messagesRead' in details
            ? details.messagesRead.map((input) => ({
                kind: 'message',
                ...input,
              }))
            : details.inputsRead;
        // A semantically equivalent snapshot may have newer record versions
        // (e.g. reactions). Preserve the exact manifest sent to the provider
        // while storing the newly checked support for the accepted result.
        const manifest = admitted
          ? new Map(
              sourceEvidenceSchema.parse(admitted).map((edge) => {
                if (
                  !covered.has(edge.materialRef) ||
                  !isAccessible(db, edge, true, lastKnown)
                )
                  throw new PropertyAccessError();
                return [edge.materialRef, edge.observedVersion] as const;
              }),
            )
          : covered;
        if (
          new Set(read.map(({ kind, id }) => kind + ':' + id)).size !==
            read.length ||
          read.some(
            (input) =>
              !('tombstone' in input && input.tombstone === true) &&
              manifest.get('source-' + input.kind + ':' + input.id) !==
                input.version,
          )
        )
          throw new TypeError('Missing covered input version');
        const at = this.#time();
        // Prepare the entire batch before writing any slot or index row.
        const prepared = addresses(itemId).map((addr) => {
          const old = load(db, addr);
          if (
            !Number.isSafeInteger(sequence) ||
            sequence <= (old.sequence ?? 0)
          )
            throw new TypeError('Superseded model batch');
          if (!Object.hasOwn(values, addr.def.name))
            throw new TypeError('Incomplete model batch');
          const value = validateValue(addr.def, values[addr.def.name]);
          if (!this.#requiredRefs(addr, value).every((ref) => covered.has(ref)))
            throw new PropertyAccessError();
          assertAcyclic(db, addr.key, support);
          return {
            addr,
            old,
            base: this.#slot(value, details, support, at, stale),
          };
        });
        update(tx, itemId, prepared, sequence);
      },
    };
  }

  capturePropertyInput(tx: DatabaseTransaction, item: ItemRef, name: string) {
    const db = this.database.requireTransaction(tx);
    const addr = this.#addr(item, name);
    const value = this.#read(db, addr, false);
    return {
      value,
      support: value.provenance
        ? [
            { ...captureProperty(db, addr.key), contentVersion: null },
            ...value.provenance.support.map((edge): Support => ({
              ...edge,
              role: 'inherited-access',
            })),
          ]
        : [],
    };
  }

  materialSnapshotAccessible(
    db: ReadDatabase,
    entries: readonly MaterialEvidence[],
    options: { lastKnown?: boolean } = {},
  ) {
    return materialSnapshotAccessible(db, entries, options);
  }

  materialSnapshotCurrent(
    db: ReadDatabase,
    entries: readonly MaterialEvidence[],
  ) {
    return entries.every((entry) => versionMatches(db, direct(entry)));
  }

  materialVisibility(db: ReadDatabase, ref: string): string | null {
    return externalClock(db, externalRef(ref)).visibilityRef;
  }

  materialVersion(db: ReadDatabase, ref: string): number | null {
    return externalClock(db, externalRef(ref)).currentVersion;
  }

  registerComputer(registration: ComputerRegistration): void {
    this.#definitions.assertOpen();
    const key = propertyJobType(registration.itemKind, registration.name);
    if (this.#batchMembers.has(key))
      throw new TypeError('Duplicate model slot owner');
    this.#computers.register(
      this.#definitions.get(registration.itemKind, registration.name),
      registration,
    );
    this.#computerMembers.add(key);
  }
  onValueChanged(
    itemKind: string,
    name: string,
    handler: ValueChangedHandler,
  ): void {
    this.#definitions.assertOpen();
    this.#definitions.get(itemKind, name);
    if (typeof handler !== 'function')
      throw new TypeError('Invalid property change handler');
    assertSynchronousCallback(handler);
    const type = propertyJobType(itemKind, name);
    const handlers = this.#handlers.get(type) ?? [];
    handlers.push(handler);
    this.#handlers.set(type, handlers);
  }
  registerReferenceNameProvider(provider: ReferenceNameProvider): void {
    this.#definitions.assertOpen();
    this.#index.register(provider);
  }

  enqueueRefresh(
    tx: DatabaseTransaction,
    item: ItemRef,
    name: string,
    priority?: number,
  ): number {
    return this.#computers.enqueue(tx, this.#addr(item, name), priority, true)!;
  }
  sourceGateGeneration(db: ReadDatabase, sourceId: string): number {
    return materialGate(db, sourceId)?.generation ?? 0;
  }

  setSourceGate(
    tx: DatabaseTransaction,
    sourceId: string,
    held: boolean,
    validFrom: number | null,
    monotonicFrom: number | null,
    validUntil: number | null,
  ): boolean {
    const db = this.#writeScope(tx);
    const prior = materialGate(db, sourceId);
    const row = {
      sourceId,
      held,
      validFrom,
      monotonicFrom,
      validUntil,
      generation: (prior?.generation ?? 0) + (held && !prior?.held ? 1 : 0),
    };
    db.insert(materialSourceGates)
      .values(row)
      .onConflictDoUpdate({ target: materialSourceGates.sourceId, set: row })
      .run();
    return (prior?.held ?? false) !== held;
  }
  bindSourceMaterial(
    tx: DatabaseTransaction,
    ref: string,
    sourceId: string,
    visibilityRef: string | null = null,
  ) {
    const db = this.#writeScope(tx);
    const row = externalClock(db, externalRef(ref));
    if (row.sourceId !== sourceId || row.visibilityRef !== visibilityRef)
      putMaterial(db, { ...row, sourceId, visibilityRef });
  }
  captureMaterial(
    tx: DatabaseTransaction,
    materialRef: string,
    trustedWrite = false,
  ): MaterialEvidence {
    return captureExternal(
      this.database.requireTransaction(tx),
      materialRef,
      trustedWrite,
    );
  }

  /** Capture stored permissions without requiring an active source connection. */
  captureLastKnownMaterial(
    tx: DatabaseTransaction,
    materialRef: string,
  ): MaterialEvidence {
    return captureExternal(
      this.database.requireTransaction(tx),
      materialRef,
      false,
      true,
    );
  }

  captureLastKnownEvidence(
    db: ReadDatabase,
    materialRef: string,
  ): MaterialEvidence {
    return captureExternal(db, materialRef, false, true);
  }

  /** Access and exact clocks for preselected proof references in one read. */
  lastKnownMaterials(db: ReadDatabase, refs: Iterable<string>) {
    return readLastKnownMaterials(db, refs);
  }

  readValue(
    scope: PropertyReadScope,
    item: ItemRef,
    name: string,
  ): PropertyValue {
    return this.#read(this.#readDatabase(scope), this.#addr(item, name), false);
  }
  readComputedValue(
    scope: PropertyReadScope,
    item: ItemRef,
    name: string,
  ): PropertyValue {
    return this.#read(this.#readDatabase(scope), this.#addr(item, name), true);
  }
  /** Batch persisted slots of one kind/name in a single read scope. */
  readValues(
    db: ReadDatabase,
    itemKind: string,
    ids: readonly string[],
    name: string,
    includeComputed = false,
  ) {
    const addresses = [...new Set(ids)].map((itemId) =>
      this.#addr({ itemKind, itemId }, name),
    );
    if (this.#ownedReads.has(propertyJobType(itemKind, name)))
      return new Map(
        addresses.map(({ item }) => {
          const value = this.readValue(db, item, name);
          return [item.itemId, { effective: value, computed: value }];
        }),
      );
    return readStoredSlots(
      db,
      addresses,
      (item) => this.#visibility(item),
      this.#lastKnownKinds.has(itemKind),
      includeComputed,
    );
  }

  searchText(
    scope: PropertyReadScope,
    query: string,
    { itemKind }: { itemKind: string },
  ): ItemRef[] {
    const db = this.#readDatabase(scope);
    this.#definitions.requireKind(itemKind);
    const items = new Map<string, ItemRef>();
    for (const row of this.#index.matches(db, query, itemKind)) {
      const addr = addressFromKey(this.#definitions, row.key);
      if (!addr || addr.def.scope !== row.scope || items.has(addr.item.itemId))
        continue;
      const expected =
        addr.def.kind === 'text'
          ? 'text'
          : addr.def.kind === 'reference'
            ? 'name'
            : null;
      if (expected !== row.kind) continue;
      if (propertyClock(db, addr.key).currentVersion !== row.version) continue;
      const value = this.readValue(db, addr.item, addr.def.name);
      if (
        value.state === 'set' &&
        value.provenance?.valueVersion === row.version
      )
        items.set(addr.item.itemId, addr.item);
    }
    return [...items.values()];
  }
  refreshProjection(
    tx: DatabaseTransaction,
    item: ItemRef,
    name: string,
  ): void {
    this.#writeScope(tx);
    const addr = this.#addr(item, name);
    this.#atomic(tx, () => this.#refreshProjection(tx, addr));
  }

  writeSourceValue(
    tx: DatabaseTransaction,
    item: ItemRef,
    name: string,
    value: PublishedValue,
    provenance: SourceDetails,
    evidence: readonly MaterialEvidence[],
    trustedWrite = false,
  ): void {
    const db = this.#writeScope(tx);
    const addr = this.#addr(item, name);
    if (addr.def.origin !== 'source')
      throw new TypeError('Expected a source property');
    const published = validateValue(addr.def, value);
    const details = sourceDetails.safeParse(provenance);
    const parsed = sourceEvidenceSchema.safeParse(evidence);
    if (!details.success || !parsed.success)
      throw new TypeError('Invalid source provenance');
    const inputs = new ReadSet();
    for (const captured of parsed.data) {
      externalRef(captured.materialRef);
      const edge = direct(captured);
      if (
        !isAccessible(db, edge, true, trustedWrite) ||
        !versionMatches(db, edge)
      )
        throw new PropertyAccessError();
      inputs.add(edge);
    }
    if (
      !parsed.data.some(
        ({ materialRef }) => materialRef === details.data.recordRef,
      )
    )
      throw new TypeError('Missing source record evidence');
    this.#requireValueInputs(db, addr, published, inputs, trustedWrite);
    const old = load(db, addr);
    this.#write(tx, addr, old, {
      ...old,
      base: this.#slot(published, details.data, inputs.snapshot(), null),
    });
  }

  setUserValue(
    tx: DatabaseTransaction,
    item: ItemRef,
    name: string,
    value: PublishedValue,
    note?: string,
  ): void {
    const db = this.#writeScope(tx);
    const addr = this.#addr(item, name);
    const slot = this.#userSlot(addr);
    const published = validateValue(addr.def, value);
    if (slot === 'correction' && published.state !== 'set')
      throw new TypeError('Use clearUserValue to remove a correction');
    const authored = userDetails.safeParse({
      setAt: this.#time(),
      ...(note === undefined ? {} : { note }),
    });
    if (!authored.success)
      throw new TypeError('Invalid authored property metadata');
    const inputs = new ReadSet();
    this.#requireValueInputs(db, addr, published, inputs);
    const old = load(db, addr);
    const updated = this.#slot(
      published,
      authored.data,
      inputs.snapshot(),
      null,
    );
    if (slot === 'correction') updated.authoring = authored.data;
    this.#write(tx, addr, old, { ...old, [slot]: updated });
  }

  clearUserValue(tx: DatabaseTransaction, item: ItemRef, name: string): void {
    const db = this.#writeScope(tx);
    const addr = this.#addr(item, name);
    const slot = this.#userSlot(addr);
    const visible = direct(captureExternal(db, this.#visibility(item)));
    const old = load(db, addr);
    if (slot === 'correction') {
      if (!old.correction) return;
      const cleared = { ...old };
      delete cleared.correction;
      this.#write(tx, addr, old, cleared);
    } else {
      if (
        old.base.state.state === 'empty' &&
        !old.base.suppressed &&
        slotAccessible(db, addr, old.base, 'base', (item) =>
          this.#visibility(item),
        )
      )
        return;
      const details = { setAt: this.#time() };
      this.#write(tx, addr, old, {
        ...old,
        base: this.#slot({ state: 'empty' }, details, [visible], null),
      });
    }
  }

  materialChanged(
    tx: DatabaseTransaction,
    materialRef: string,
    version: number,
  ): void {
    const db = this.#writeScope(tx);
    const ref = externalRef(materialRef);
    if (!versionSchema.safeParse(version).success)
      throw new TypeError('Invalid material version');
    const before = externalClock(db, ref);
    if (
      before.deleted ||
      (before.currentVersion !== null && before.currentVersion >= version)
    )
      return;
    this.#atomic(tx, () => {
      putMaterial(db, { ...before, currentVersion: version });
      this.#invalidateDirect(tx, ref);
      this.options.onMaterialChanged?.(tx, ref);
    });
  }

  materialDeleted(tx: DatabaseTransaction, materialRef: string): void {
    this.#lose(tx, [materialRef], true);
  }
  materialAccessLost(
    tx: DatabaseTransaction,
    materialRefs: readonly string[],
  ): void {
    this.#lose(tx, materialRefs, false);
  }
  materialAccessGained(
    tx: DatabaseTransaction,
    materialRefs: readonly string[],
  ): void {
    this.#writeScope(tx);
    const refs = this.#materialRefs(materialRefs);
    this.#atomic(tx, () => this.#gain(tx, refs));
  }

  #gain(tx: DatabaseTransaction, refs: Set<string>): void {
    const db = this.database.requireTransaction(tx);
    const affected = new Map<string, Set<SlotName>>();
    for (const ref of refs) {
      const current = externalClock(db, ref);
      if (current.deleted || current.accessible) continue;
      putMaterial(db, { ...current, accessible: true });
      this.options.onMaterialChanged?.(tx, ref);
      for (const edge of reverse(db, ref, 'all')) this.#include(affected, edge);
    }
    for (const [key, slots] of affected) {
      const addr = this.#resolveStored(tx, key);
      if (!addr) continue;
      const old = load(db, addr);
      const updated = { ...old };
      const refresh = slots.has('base') && addr.def.origin !== 'user';
      if (refresh && old.base.state.state !== 'pending' && !old.base.stale)
        updated.base = { ...old.base, stale: true };
      for (const name of ['base', 'correction'] as const) {
        const slot = updated[name];
        if (
          slot?.suppressed &&
          slotAccessible(
            db,
            addr,
            slot,
            name,
            (item) => this.#visibility(item),
            true,
            true,
          )
        )
          updated[name] = { ...slot, suppressed: false };
      }
      if (updated.base !== old.base || updated.correction !== old.correction)
        this.#write(tx, addr, old, updated);
      if (refresh) this.#computers.enqueue(tx, addr);
    }
  }

  #addr(item: ItemRef, name: string): Address {
    return address(this.#definitions, item, name);
  }
  #resolveStored(tx: DatabaseTransaction, key: string): Address | undefined {
    const addr = addressFromKey(this.#definitions, key);
    if (addr) return addr;
    pruneUnregistered(this.database.requireTransaction(tx), key);
    this.#index.remove(tx, key);
  }
  #visibility(item: ItemRef): string {
    return this.#definitions.visibilityRef(item);
  }
  #time(): number {
    const now = this.#now();
    if (!Number.isSafeInteger(now))
      throw new RangeError('Invalid property time');
    return now;
  }
  #readDatabase(scope: PropertyReadScope): ReadDatabase {
    return 'recordChange' in scope
      ? this.database.requireTransaction(scope)
      : scope;
  }
  #writeScope(tx: DatabaseTransaction) {
    if (this.#reacting)
      throw new Error('Property change handlers may not write properties');
    return this.database.requireTransaction(tx);
  }
  #atomic(tx: DatabaseTransaction, write: () => void): void {
    try {
      write();
    } catch (error) {
      this.database.markRollbackOnly(tx);
      throw error;
    }
  }
  #userSlot(addr: Address): SlotName {
    if (addr.def.origin === 'user') return 'base';
    if (addr.def.correctable) return 'correction';
    throw new TypeError('Property does not permit user writes');
  }
  #slot(
    state: PublishedValue,
    details: OriginDetails,
    support: Support[],
    computedAt: number | null,
    stale = false,
  ): Slot {
    // Source-wide and parent epochs fence the computation in flight, not the
    // persisted value. Still-visible content is readable after a hold ends.
    const durable = support.map(
      ({
        materialRef,
        observedVersion,
        accessEpoch,
        role,
        contentVersion,
      }) => ({
        materialRef,
        observedVersion,
        accessEpoch,
        role,
        contentVersion,
      }),
    );
    return {
      state,
      details,
      support: durable,
      computedAt,
      stale,
      suppressed: false,
    };
  }
  #requiredRefs(addr: Address, value: ValueState): string[] {
    return [
      this.#visibility(addr.item),
      ...referenceTargets(addr.def, value).map((item) =>
        this.#visibility(item),
      ),
    ];
  }
  #requireValueInputs(
    db: ReadDatabase,
    addr: Address,
    value: ValueState,
    inputs: ReadSet,
    trustedWrite = false,
  ): void {
    for (const ref of this.#requiredRefs(addr, value))
      inputs.require(db, ref, trustedWrite);
  }
  #read(
    db: ReadDatabase,
    addr: Address,
    baseOnly: boolean,
    internalProjection = false,
  ): PropertyValue {
    const owned = this.#ownedReads.get(
      propertyJobType(addr.def.itemKind, addr.def.name),
    );
    if (owned) {
      const value = owned(db, addr.item);
      if (value.state !== 'pending')
        validateValue(
          addr.def,
          value.state === 'set'
            ? { state: 'set', value: value.value }
            : { state: 'empty' },
        );
      return value;
    }
    const ignoreSourceGate =
      internalProjection || this.#lastKnownKinds.has(addr.item.itemKind);
    return readSlotValue(
      db,
      addr,
      (item) => this.#visibility(item),
      baseOnly,
      ignoreSourceGate,
    );
  }

  #readInput(
    db: ReadDatabase,
    item: ItemRef,
    name: string,
    inputs: ReadSet,
  ): ValueState {
    const addr = this.#addr(item, name);
    const result = this.#read(db, addr, false);
    if (result.state === 'pending' && result.pendingReason === 'withdrawn')
      throw new PropertyAccessError();
    inputs.add(captureProperty(db, addr.key));
    inputs.inherit([direct(captureExternal(db, this.#visibility(item)))]);
    if (result.provenance) {
      inputs.inherit(
        result.provenance.support.map((edge) =>
          result.provenance!.origin === 'user'
            ? direct(captureExternal(db, edge.materialRef))
            : captureGate(db, edge),
        ),
      );
    }
    if (result.state === 'pending')
      return { state: 'pending', pendingReason: result.pendingReason };
    return result.state === 'set'
      ? { state: 'set', value: result.value }
      : { state: 'empty' };
  }

  #write(
    tx: DatabaseTransaction,
    addr: Address,
    old: Snapshot,
    updated: Snapshot,
    withdrawals?: Address[],
    observedOutcome = false,
  ): void {
    if (
      old.sequence === updated.sequence &&
      sameSlot(old.base, updated.base) &&
      sameSlot(old.correction, updated.correction)
    )
      return;
    const db = this.database.requireTransaction(tx);
    const contentChanged =
      effectiveIdentity(old) !== effectiveIdentity(updated);
    const contentVersion = propertyClock(db, addr.key).contentVersion!;
    const version = nextVersion(old.version);
    // A direct record version can change without changing reference IDs or
    // their authority (e.g. a channel is renamed). Still advance the exact
    // proof and notify value observers, but distinguish it from a new input.
    const sameReference =
      !withdrawals &&
      this.#quietReferenceProofs.has(
        propertyJobType(addr.item.itemKind, addr.def.name),
      ) &&
      sameReferenceAuthority(old.base, updated.base);
    this.#atomic(tx, () => {
      save(
        db,
        addr,
        { ...updated, version },
        contentChanged ? nextVersion(contentVersion) : contentVersion,
      );
      const value = this.#refreshProjection(tx, addr);
      if (withdrawals) withdrawals.push(addr);
      else {
        this.#notify(
          tx,
          addr,
          false,
          sameReference && value.state !== 'pending',
        );
        if (contentChanged)
          this.#invalidateDirect(
            tx,
            addr.key,
            value.state !== 'pending',
            observedOutcome
              ? propertyKey(addr.item, 'outcomeEvidence')
              : undefined,
          );
      }
    });
  }
  #refreshProjection(tx: DatabaseTransaction, addr: Address): PropertyValue {
    const db = this.database.requireTransaction(tx);
    const version = propertyClock(db, addr.key).currentVersion!;
    const value = this.#read(db, addr, false, true);
    const provenance = value.provenance;
    const validatedMarkdown =
      provenance?.origin === 'model' &&
      'coverage' in provenance.details &&
      provenance.details.task !== 'asks' &&
      provenance.details.coverage !== undefined;
    this.#index.rebuild(tx, addr, version, value, validatedMarkdown);
    return value;
  }
  #notify(
    tx: DatabaseTransaction,
    addr: Address,
    withdrawal: boolean,
    proofOnly = false,
  ): void {
    const { itemKind, itemId } = addr.item;
    const name = addr.def.name;
    if (!proofOnly)
      tx.recordChange({
        kind: 'property.changed',
        subjectKind: itemKind,
        subjectId: itemId,
        data: { name },
        viewHints: [],
        withdrawal,
        // A partial withdrawal can leave the row visible. Force a safe
        // resnapshot instead of dropping that continuing row until an enter.
        requiresResnapshot:
          withdrawal && this.#batchMembers.has(propertyJobType(itemKind, name)),
      });
    const handlers = this.#handlers.get(propertyJobType(itemKind, name));
    if (!handlers) return;
    this.#reacting = true;
    try {
      const subject = Object.freeze({ itemKind, itemId, name });
      for (const handler of handlers)
        assertSynchronousResult(handler(tx, subject));
    } finally {
      this.#reacting = false;
    }
  }
  #invalidateDirect(
    tx: DatabaseTransaction,
    ref: string,
    recoverWithdrawn = false,
    observedDependent?: string,
  ): void {
    const db = this.database.requireTransaction(tx);
    for (const edge of reverse(
      db,
      ref,
      recoverWithdrawn ? 'direct-or-recovery' : 'direct',
    )) {
      const addr = this.#resolveStored(tx, edge.propertyRef);
      if (!addr || edge.slot !== 'base' || addr.def.origin === 'user') continue;
      // The asks owner marks semantic changes itself. These broad clocks
      // still fence capture and withdrawal, but include names and reactions.
      if (
        addr.item.itemKind === 'conversation' &&
        addr.def.name === 'asks' &&
        this.#asksFreshness &&
        !this.#asksFreshness(ref)
      )
        continue;
      const old = load(db, addr);
      // This one dependency tracks the consumed excerpt at its owner.
      // Keep its old support for access checks and ordinary pending recovery.
      if (addr.key === observedDependent && old.base.state.state !== 'pending')
        continue;
      if (old.base.state.state === 'pending') {
        // An immediate rule may already have tried before a withdrawn model could regenerate.
        if (edge.role === 'withdrawn-hint') this.#computers.enqueue(tx, addr);
        continue;
      }
      if (!old.base.stale)
        this.#write(tx, addr, old, {
          ...old,
          base: { ...old.base, stale: true },
        });
      this.#computers.enqueue(tx, addr);
    }
  }
  #materialRefs(refs: readonly string[]): Set<string> {
    if (!Array.isArray(refs))
      throw new TypeError('Expected material references');
    return new Set(refs.map(externalRef));
  }
  #include(
    map: Map<string, Set<SlotName>>,
    edge: { propertyRef: string; slot: SlotName },
  ): void {
    const slots = map.get(edge.propertyRef) ?? new Set<SlotName>();
    slots.add(edge.slot);
    map.set(edge.propertyRef, slots);
  }
  #lose(
    tx: DatabaseTransaction,
    materialRefs: readonly string[],
    deletion: boolean,
  ): void {
    this.#writeScope(tx);
    const refs = this.#materialRefs(materialRefs);
    this.#atomic(tx, () => this.#withdraw(tx, refs, deletion));
  }
  #withdraw(
    tx: DatabaseTransaction,
    refs: Set<string>,
    deletion: boolean,
  ): void {
    const db = this.database.requireTransaction(tx);
    const work: string[] = [];
    const projections = new Set<string>();
    const affected = new Map<string, Set<SlotName>>();
    for (const ref of refs) {
      const row = externalClock(db, ref);
      if (
        row.deleted ||
        (!deletion && !row.accessible && row.accessEpoch !== 0)
      )
        continue;
      putMaterial(db, {
        ...row,
        accessible: false,
        deleted: deletion,
        accessEpoch: nextVersion(row.accessEpoch),
      });
      work.push(ref);
      for (const key of this.#index.usingNameMaterial(db, ref))
        projections.add(key);
    }
    // Discover the whole graph before replacing supports. A late fan-in can affect both slots.
    for (let i = 0; i < work.length; i++) {
      for (const edge of reverse(db, work[i]!, 'live')) {
        if (
          !affected.has(edge.propertyRef) &&
          edge.propertyRef.startsWith('property:')
        ) {
          // Traverse and fence the stored graph even through a removed definition.
          work.push(edge.propertyRef);
          const clock = propertyClock(db, edge.propertyRef);
          putMaterial(db, {
            ...clock,
            accessEpoch: nextVersion(clock.accessEpoch),
          });
        }
        this.#include(affected, edge);
      }
    }
    const withdrawals: Address[] = [];
    for (const [key, slots] of affected) {
      const addr = this.#resolveStored(tx, key);
      if (!addr) {
        projections.delete(key);
        continue;
      }
      const old = load(db, addr);
      const updated = { ...old };
      let refresh = false;
      for (const name of ['base', 'correction'] as const) {
        const slot = old[name];
        if (
          !slot ||
          slot.state.state === 'pending' ||
          (!slots.has(name) &&
            slotAccessible(
              db,
              addr,
              slot,
              name,
              (item) => this.#visibility(item),
              false,
              true,
            ))
        )
          continue;
        if (name === 'correction' || addr.def.origin === 'user') {
          if (!slot.suppressed) updated[name] = { ...slot, suppressed: true };
        } else {
          updated.base = pending(
            'withdrawn',
            uniqueSupport(
              slot.support.map((edge) => ({
                ...edge,
                role: 'withdrawn-hint',
                // Preserve direct property dependencies as recovery hints, not freshness edges.
                contentVersion:
                  edge.role === 'direct' ? edge.contentVersion : null,
              })),
            ),
          );
          refresh = true;
        }
      }
      if (updated.base !== old.base || updated.correction !== old.correction) {
        this.#write(tx, addr, old, updated, withdrawals);
        projections.delete(key);
      }
      if (refresh) this.#computers.enqueue(tx, addr);
    }
    for (const key of projections) {
      const addr = this.#resolveStored(tx, key);
      if (addr) this.#refreshProjection(tx, addr);
    }
    for (const addr of withdrawals) this.#notify(tx, addr, true);
    this.options.onMaterialLost?.(tx, work, deletion);
    for (const ref of work) this.options.onMaterialChanged?.(tx, ref);
  }
}

function sameReferenceAuthority(before: Slot, after: Slot) {
  if (
    before.suppressed ||
    !before.details ||
    before.state.state === 'pending' ||
    (before.state !== after.state &&
      JSON.stringify(before.state) !== JSON.stringify(after.state))
  )
    return false;
  if (before.support === after.support) return true;
  // The new slot must also pass the ordinary read check. Version-only
  // changes don't affect the old slot's access with the same evidence.
  const authority = (slot: Slot) =>
    slot.support
      .map(
        ({
          materialRef,
          role,
          accessEpoch,
          sourceGateGeneration,
          visibilityEpoch,
        }) =>
          JSON.stringify([
            materialRef,
            role,
            accessEpoch,
            sourceGateGeneration,
            visibilityEpoch,
          ]),
      )
      .sort();
  return JSON.stringify(authority(before)) === JSON.stringify(authority(after));
}

function slotAccessible(
  db: ReadDatabase,
  addr: Address,
  slot: Slot,
  name: SlotName,
  visibility: (item: ItemRef) => string,
  ignoreSuppression = false,
  ignoreSourceGate = false,
  batch?: ReturnType<typeof readMaterials>,
): boolean {
  if (
    (slot.suppressed && !ignoreSuppression) ||
    !slot.details ||
    !slot.support.length ||
    slot.state.state === 'pending'
  )
    return false;
  const directRefs = new Set(
    slot.support
      .filter((edge) => edge.role === 'direct')
      .map((edge) => edge.materialRef),
  );
  const authored = name === 'correction' || addr.def.origin === 'user';
  const required = [
    visibility(addr.item),
    ...referenceTargets(addr.def, slot.state).map(visibility),
  ];
  if (!authored && addr.def.origin === 'source' && 'recordRef' in slot.details)
    required.push(slot.details.recordRef);
  return (
    required.every((ref) => directRefs.has(ref)) &&
    slot.support.every(
      (edge) =>
        edge.role !== 'withdrawn-hint' &&
        isAccessible(db, edge, !authored, ignoreSourceGate, batch),
    )
  );
}

function readSlotValue(
  db: ReadDatabase,
  addr: Address,
  visibility: (item: ItemRef) => string,
  baseOnly: boolean,
  ignoreSourceGate: boolean,
  batch?: {
    slots: ReturnType<typeof loadMany>;
    material: ReturnType<typeof readMaterials>;
  },
): PropertyValue {
  try {
    captureExternal(
      db,
      visibility(addr.item),
      ignoreSourceGate,
      false,
      batch?.material,
    );
  } catch (error) {
    if (error instanceof PropertyAccessError) return withdrawn();
    throw error;
  }
  const loaded = batch?.slots.values.get(addr.key);
  const name = batch
    ? loaded
      ? !baseOnly && loaded.correction
        ? 'correction'
        : 'base'
      : 'missing'
    : canReadSlotMaterial(db, addr, baseOnly, ignoreSourceGate);
  if (!name) return withdrawn();
  if (name === 'missing')
    return {
      state: 'pending',
      pendingReason: 'never-computed',
      stale: false,
      provenance: null,
    };
  if (
    batch &&
    !batch.slots.edges
      .get(addr.key)
      ?.[name].every(
        (edge) =>
          edge.role === 'withdrawn-hint' ||
          isAccessible(
            db,
            edge,
            name === 'base' && addr.def.origin !== 'user',
            ignoreSourceGate,
            batch.material,
          ),
      )
  )
    return withdrawn();
  const snapshot = loaded ?? load(db, addr, name);
  const slot = snapshot[name]!;
  const clock = batch
    ? batch.material.material(addr.key)
    : propertyClock(db, addr.key);
  const version = clock ? clock.currentVersion : 0;
  if (slot.state.state === 'pending')
    return { ...slot.state, stale: false, provenance: null };
  if (
    version !== snapshot.version ||
    !slotAccessible(
      db,
      addr,
      slot,
      name,
      visibility,
      false,
      ignoreSourceGate,
      batch?.material,
    )
  )
    return withdrawn();
  return {
    ...slot.state,
    stale: slot.stale,
    provenance: {
      origin: name === 'correction' ? 'user' : addr.def.origin,
      details: slot.details!,
      computedAt: slot.computedAt,
      valueVersion: snapshot.version,
      support: slot.support,
    },
  };
}
/** Read a persisted property without starting a writer or any computers. */
export function readStoredProperty(
  db: ReadDatabase,
  item: ItemRef,
  def: Address['def'],
  visibility: (item: ItemRef) => string,
  lastKnown: boolean,
): PropertyValue {
  return readSlotValue(
    db,
    { item, def, key: propertyKey(item, def.name) },
    visibility,
    false,
    lastKnown,
  );
}

function readStoredSlots(
  db: ReadDatabase,
  addresses: Address[],
  visibility: (item: ItemRef) => string,
  ignoreSourceGate: boolean,
  includeComputed: boolean,
) {
  const slots = loadMany(db, addresses);
  const refs = new Set<string>();
  for (const addr of addresses) {
    refs.add(addr.key);
    refs.add(visibility(addr.item));
    const record = slots.edges.get(addr.key);
    for (const edges of [record?.base, record?.correction])
      for (const edge of edges ?? []) refs.add(edge.materialRef);
  }
  const material = readMaterials(db, refs);
  return new Map(
    addresses.map((addr) => {
      const effective = readSlotValue(
        db,
        addr,
        visibility,
        false,
        ignoreSourceGate,
        { slots, material },
      );
      return [
        addr.item.itemId,
        {
          effective,
          computed: includeComputed
            ? readSlotValue(db, addr, visibility, true, ignoreSourceGate, {
                slots,
                material,
              })
            : effective,
        },
      ];
    }),
  );
}

/** The read-only worker batches precisely the same slot and authority checks. */
export function readStoredProperties(
  db: ReadDatabase,
  items: readonly ItemRef[],
  def: Address['def'],
  visibility: (item: ItemRef) => string,
  lastKnown: boolean,
) {
  return readStoredSlots(
    db,
    items.map((item) => ({ item, def, key: propertyKey(item, def.name) })),
    visibility,
    lastKnown,
    false,
  );
}

/** Batch only the fixed-size owner and absent-slot answers. Existing values
 * (and their potentially large support sets) still use the paced proof. */
export function readSparseViewProperties(
  db: ReadDatabase,
  items: readonly ItemRef[],
  definitions: readonly Address['def'][],
  visibility: (item: ItemRef) => string,
): ReadonlyMap<string, Map<string, ValueState & { stale: boolean }>> {
  const refs = items.map(visibility);
  const material = readMaterials(db, refs);
  const values = new Map<
    string,
    Map<string, ValueState & { stale: boolean }>
  >();
  const addresses: Address[] = [];
  for (const [i, item] of items.entries()) {
    const known = new Map<string, ValueState & { stale: boolean }>();
    values.set(item.itemId, known);
    try {
      captureExternal(db, refs[i]!, true, false, material);
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
      for (const { name } of definitions) known.set(name, withdrawn());
      continue;
    }
    for (const def of definitions)
      addresses.push({ item, def, key: propertyKey(item, def.name) });
  }
  const missing = new Set(missingViewSlots(db, addresses));
  for (const { key, item, def } of addresses)
    if (missing.has(key))
      values.get(item.itemId)!.set(def.name, {
        state: 'pending',
        pendingReason: 'never-computed',
        stale: false,
      });
  return values;
}

/** The scope accessor is valid only while the caller drives the iterator.
 * Neither a statement nor a database scope is retained by this read. */
export function* readStoredViewProperty(
  db: () => ReadDatabase,
  item: ItemRef,
  def: Address['def'],
  visibility: (item: ItemRef) => string,
): Generator<void, ValueState & { stale: boolean }> {
  const addr = { item, def, key: propertyKey(item, def.name) };
  const owner = visibility(item);
  try {
    captureExternal(db(), owner, true);
  } catch (error) {
    if (error instanceof PropertyAccessError) return withdrawn();
    throw error;
  }
  const header = slotHeader(db(), addr);
  if (!header)
    return { state: 'pending', pendingReason: 'never-computed', stale: false };
  const name = header.corrected ? 'correction' : 'base';
  const authored = name === 'correction' || def.origin === 'user';
  const directRefs = new Set<string>();
  let count = 0;
  let hints = false;
  let after: Support | undefined;
  for (;;) {
    const page = slotSupportPage(db(), addr, header.version, name, after);
    yield;
    if (!page.length) break;
    for (const edge of page) {
      if (edge.role === 'withdrawn-hint') hints = true;
      else if (!isAccessible(db(), edge, !authored, true)) return withdrawn();
      if (edge.role === 'direct') directRefs.add(edge.materialRef);
      count++;
      after = edge;
      yield;
    }
    if (page.length < 32) break;
  }
  const slot = yield* loadViewSlot(db, addr, name);
  yield;
  if (slot.state.state === 'pending') return { ...slot.state, stale: false };
  const provenance = slotProvenance(db(), addr, header.version, name);
  const details = provenance?.details as OriginDetails | null | undefined;
  if (
    slot.suppressed ||
    !details ||
    !count ||
    count !== provenance?.supportCount ||
    hints ||
    !directRefs.has(owner) ||
    propertyClock(db(), addr.key).currentVersion !== header.version ||
    (!authored &&
      def.origin === 'source' &&
      'recordRef' in details &&
      !directRefs.has(details.recordRef))
  )
    return withdrawn();
  for (const ref of referenceTargets(def, slot.state)) {
    if (!directRefs.has(visibility(ref))) return withdrawn();
    yield;
  }
  return { ...slot.state, stale: slot.stale };
}

export function readLastKnownMaterials(
  db: ReadDatabase,
  refs: Iterable<string>,
) {
  const batch = readMaterials(db, refs);
  return {
    capture: (ref: string) => captureExternal(db, ref, false, true, batch),
    accessible: (entry: MaterialEvidence) =>
      isAccessible(db, entry, true, true, batch),
    /** Distinguish a known withdrawal from material never acquired. */
    revoked: (ref: string) => {
      const row = batch.material(ref);
      return !!row && (row.deleted || (!row.accessible && row.accessEpoch > 0));
    },
    current: (entry: MaterialEvidence) => {
      const row = batch.material(entry.materialRef);
      return (
        !!row &&
        row.accessible &&
        !row.deleted &&
        row.accessEpoch === entry.accessEpoch &&
        row.currentVersion === entry.observedVersion &&
        isAccessible(db, entry, true, true, batch)
      );
    },
  };
}
