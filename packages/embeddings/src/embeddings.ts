import {
  embeddingCleanupGraceMs,
  activeSpaces,
  blockedSpace,
  embeddingSettings,
  embeddingSpaces,
  revisionById,
  activeEmbeddingRevisions,
  supportsEmbeddingSettings,
  selectEmbeddingRevision,
  selectEmbedding,
  spaceMembership,
  type Revision,
} from '@accomplice/ai';
import {
  blocked,
  continueWith,
  defer,
  type Disposition,
  type DomainGuards,
  type Enqueue,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import {
  readLogHead,
  WriterGateContention,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  Inputs,
  inputId,
  inputRef,
  type InputRef,
  type CurrentInput,
} from './inputs.js';
import { recipeText } from './recipes.js';
import {
  byInput,
  materialChanged,
  Rebuilds,
  supportedEntries,
} from './rebuild.js';
import {
  embeddingKinds,
  embeddingTargets as targets,
} from './schema/embeddings.js';
import { similar, type SimilarQuery } from './similarity.js';
import { EntryStorage, materialKey, type CheckSupport } from './storage.js';
import { checkDimension } from './vectors.js';
import { initialDownload, type DownloadStatus } from './runtime/download.js';

const payloadSchema = inputRef.extend({ spaceId: inputId });
type Payload = z.infer<typeof payloadSchema>;
const spacePayload = z.strictObject({ spaceId: inputId });
const materialPayload = z.strictObject({
  key: z.string().regex(/^[a-f0-9]{64}$/),
  after: z.int().nullable(),
});
const jobType = 'embed',
  rebuildType = 'embed.rebuild',
  cleanupType = 'embed.cleanup',
  materialType = 'embed.withdraw';
const starting = 'embedding-storage-starting';
const jobFor = (spaceId: string, ref: InputRef) => ({
  type: jobType,
  key: 'embed:' + spaceId + ':' + ref.kind + ':' + ref.id,
  payload: { spaceId, kind: ref.kind, id: ref.id },
});
const rebuildFor = (spaceId: string) => ({
  type: rebuildType,
  key: rebuildType + ':' + spaceId,
  payload: { spaceId },
});
const cleanupFor = (spaceId: string) => ({
  type: cleanupType,
  key: cleanupType + ':' + spaceId,
  payload: { spaceId },
});
const upkeep = {
  priorityClass: 'background',
  onLeaseExpired: 'reclaim',
  retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
  debounceMs: 0,
  maxWaitMs: 0,
} as const;
const maintenance: DomainGuards = {
  accessIntact: () => true,
  inputsUnchanged: () => true,
  notSuperseded: () => true,
};

export type ComputeOne = (
  ctx: JobContext,
  revision: Revision,
  text: string,
  guards: DomainGuards,
  payload: Payload,
  support: Extract<CurrentInput, { status: 'permitted' }>['support'],
) => Promise<Float32Array | Disposition | { kind: 'finished' }>;
type Options = {
  vectorEnabled: boolean | (() => boolean);
  checkSupport: CheckSupport;
  published?: (tx: DatabaseTransaction, ref?: InputRef) => void;
  servingReady?: (tx: DatabaseTransaction) => void;
  compute: ComputeOne;
  checkPublished?: (tx: DatabaseTransaction, job: JobContext['job']) => void;
  checkExhausted?: (
    tx: DatabaseTransaction,
    key: string,
    job: { id: number; lastTriggerSeq: number },
  ) => void;
  download?: () => DownloadStatus;
  now?: () => number;
  pageSize?: number;
  replayBudget?: number;
  batchSize?: number;
  cleanupMs?: number;
  log?: (
    code:
      | 'rebaseline'
      | 'fence-check'
      | 'promotion'
      | 'cleanup'
      | 'profile-blocked'
      | 'inference-rejected',
  ) => void;
};

export class Embeddings {
  readonly inputs: Inputs;
  readonly #storage: EntryStorage;
  readonly #rebuilds: Rebuilds;
  readonly #now: () => number;
  readonly #pageSize: number;
  readonly #usable = new Set<string>();
  #usableServing: string | undefined;
  #unsubscribe?: () => void;
  #started = false;
  #needsRecovery = true;
  #closed = false;
  #wakeTurn: NodeJS.Immediate | undefined;
  #retryWake: NodeJS.Timeout | undefined;
  #reservedSpace: string | undefined;
  #reservedKeys = new Set<string>();

  constructor(
    private readonly database: ApplicationDatabase,
    private readonly jobs: Jobs,
    private readonly options: Options,
  ) {
    this.inputs = new Inputs(database);
    this.#now = options.now ?? Date.now;
    this.#pageSize = z
      .int()
      .min(1)
      .max(256)
      .parse(options.pageSize ?? 64);
    const replayBudget = z
      .int()
      .min(1)
      .max(256)
      .parse(options.replayBudget ?? 64);
    const cleanupMs = z
      .int()
      .nonnegative()
      .parse(options.cleanupMs ?? embeddingCleanupGraceMs);
    this.#storage = new EntryStorage(
      this.inputs,
      options.checkSupport,
      options.vectorEnabled,
    );
    this.#rebuilds = new Rebuilds(
      this.#storage,
      (tx, id, ref, except) => {
        if (!this.#usable.has(id)) {
          const input = this.inputs.read(tx.db, ref);
          const revision = activeEmbeddingRevisions(tx.db, id).find((r) =>
            supportsEmbeddingSettings(r.settings),
          );
          if (!revision || input.status !== 'permitted') return;
          const settings = embeddingSettings.parse(revision.settings);
          if (
            recipeText(
              input.fields,
              ref.kind === 'unit'
                ? settings.unitRecipeId
                : settings.topicRecipeId,
            ) !== null
          )
            return;
        }
        jobs.ensureDue(tx, jobFor(id, ref), except);
      },
      {
        pageSize: this.#pageSize,
        replayBudget,
        cleanupMs,
        now: this.#now,
        ...(options.log && { log: options.log }),
      },
    );
    database.changeLog.registerKind(materialChanged, {});
    jobs.defineJobType({
      ...upkeep,
      type: jobType,
      payload: payloadSchema,
      keyFor: (payload) => jobFor(payload.spaceId, payload).key,
      debounceMs: 300,
      maxWaitMs: 2000,
      handler: (ctx, payload) =>
        this.#started ? this.#embed(ctx, payload) : blocked(starting),
      onDead: (tx, payload, job) =>
        options.checkExhausted?.(tx, jobFor(payload.spaceId, payload).key, job),
    });
    jobs.defineJobType({
      ...upkeep,
      type: rebuildType,
      payload: spacePayload,
      handler: (ctx, payload) => {
        if (!this.#started) return blocked(starting);
        ctx.commitIfCurrent(maintenance, (tx) => {
          if (
            (!this.inputs.forKind('unit') && !this.inputs.forKind('topic')) ||
            !activeEmbeddingRevisions(tx.db, payload.spaceId).some((r) =>
              supportsEmbeddingSettings(r.settings),
            )
          )
            return;
          if (this.#advance(tx, () => this.#rebuilds.step(tx, payload.spaceId)))
            return continueWith(payload);
        });
        this.#refreshReservation();
      },
    });
    jobs.defineJobType({
      ...upkeep,
      type: cleanupType,
      payload: spacePayload,
      handler: (ctx, payload) => {
        if (!this.#started) return blocked(starting);
        const row = ctx.read((db) =>
          db
            .select()
            .from(embeddingSpaces)
            .where(eq(embeddingSpaces.id, payload.spaceId))
            .get(),
        );
        if (
          row?.cleanupAfterMs !== null &&
          row?.cleanupAfterMs !== undefined &&
          row.cleanupAfterMs > this.#now()
        )
          return defer(row.cleanupAfterMs);
        ctx.commitIfCurrent(maintenance, (tx) => {
          if (this.#rebuilds.cleanup(tx, payload.spaceId))
            return continueWith(payload);
          if (row?.status === 'retired' || row?.status === 'discarded')
            this.jobs.retireWake(tx, blockedSpace(payload.spaceId));
          this.database.afterCommit(tx, () => this.wake());
          return undefined;
        });
      },
    });
    jobs.defineJobType({
      ...upkeep,
      type: materialType,
      payload: materialPayload,
      handler: (ctx, payload) => {
        if (!this.#started) return blocked(starting);
        ctx.commitIfCurrent(maintenance, (tx) => {
          const serving = activeSpaces(tx.db).find(
            (space) => space.status === 'serving',
          );
          if (!serving) return;
          const page = supportedEntries(
            tx.db,
            payload.key,
            payload.after,
            this.#pageSize,
            serving.id,
          );
          for (const entry of page) {
            if (this.#storage.eligible(tx.db, entry)) continue;
            this.#storage.remove(tx.db, entry.spaceId, entry);
            if (this.inputs.read(tx.db, entry).status === 'permitted')
              jobs.ensureDue(tx, jobFor(entry.spaceId, entry));
          }
          if (page.length === this.#pageSize)
            return continueWith({ ...payload, after: page.at(-1)!.entryId });
        });
      },
    });
    jobs.reserveBackground(({ type, key }) => {
      if (
        type === rebuildType &&
        key === rebuildFor(this.#reservedSpace ?? '').key
      )
        return 'replay';
      if (type === jobType && this.#reservedKeys.has(key)) return 'work';
      return undefined;
    }, options.batchSize ?? 16);
  }

  start(): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.inputs.seal();
    this.#unsubscribe = this.database.changeLog.subscribe(() => this.wake());
    this.wake();
  }

  close(): void {
    this.#closed = true;
    clearImmediate(this.#wakeTurn);
    clearTimeout(this.#retryWake);
    this.#unsubscribe?.();
  }

  wake(): void {
    if (!this.#started || this.#closed || this.#wakeTurn || this.#retryWake)
      return;
    this.#wakeTurn = setImmediate(() => {
      this.#wakeTurn = undefined;
      try {
        this.#signalWork();
      } catch (error) {
        if (!(error instanceof WriterGateContention)) throw error;
        // The transaction never started; keep recovery/readiness pending.
        this.#retryWake = setTimeout(() => {
          this.#retryWake = undefined;
          this.wake();
        }, 40);
        this.#retryWake.unref();
        return;
      }
      this.#refreshReservation();
    });
  }

  rebindInterrupted(tx: DatabaseTransaction, key: string) {
    // Space IDs may contain colons; match the registered space prefix and parse
    // the input reference independently of the expired Jobs payload.
    for (const { id: spaceId } of activeSpaces(tx.db)) {
      const prefix = jobType + ':' + spaceId + ':';
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const split = rest.indexOf(':');
      const ref = inputRef.safeParse({
        kind: rest.slice(0, split),
        id: rest.slice(split + 1),
      });
      if (
        ref.success &&
        this.inputs.read(tx.db, ref.data).status === 'permitted'
      )
        return this.jobs.enqueue(tx, jobFor(spaceId, ref.data));
    }
  }

  changed(
    tx: DatabaseTransaction,
    ref: InputRef,
    action: 'upsert' | 'remove',
    mode: 'refresh' | 'keep-assignments' | 'reconsider' = 'refresh',
  ): number {
    inputRef.parse(ref);
    const provider = this.inputs.forKind(ref.kind);
    if (!provider) throw new Error('No embedding input provider');
    const position = tx.recordChange({
      kind: provider.changes[action],
      subjectKind: ref.kind,
      subjectId: ref.id,
      viewHints: [],
      data: action === 'upsert' ? { mode } : {},
    });
    for (const space of activeSpaces(tx.db)) {
      // Building spaces have a durable input log. Let the rebuild enumerate
      // or replay it when a model is usable rather than parking every input.
      // A serving space has no rebuild cursor; keep its normal obligations.
      if (space.status === 'building' && !this.#usable.has(space.id)) continue;
      const job = jobFor(space.id, ref);
      if (action === 'upsert') this.jobs.wakeChangedModelInput(tx, job.key);
      this.jobs.enqueue(tx, job);
    }
    return position;
  }

  materialChanged(tx: DatabaseTransaction, kind: string, id: string): void {
    if (!this.inputs.forKind('unit') && !this.inputs.forKind('topic')) return;
    const key = materialKey(kind, id);
    tx.recordChange({
      kind: materialChanged,
      subjectKind: 'embedding-material',
      subjectId: key,
      // Bookkeeping for rebuild replay only. Saying it touches no view keeps a
      // stream that resumes across it replayable.
      viewHints: [],
      data: {},
    });
    // The job revalidates entries this material supports. With none there is
    // nothing to do, and a later entry is checked against current support when
    // it publishes. Before the embedding system starts these jobs only block,
    // so an import would otherwise leave one behind per message.
    if (!supportedEntries(tx.db, key, null, 1).length) return;
    this.jobs.enqueue(tx, {
      type: materialType,
      key: materialType + ':' + key,
      payload: { key, after: null },
    });
  }

  compareServingUnits(db: ReadDatabase, a: string, b: string) {
    const space = activeSpaces(db).find((s) => s.status === 'serving');
    if (!space) return { status: 'pending' as const };
    const first = { kind: 'unit' as const, id: a },
      second = { kind: 'unit' as const, id: b };
    const left = this.#storage.get(db, space.id, first),
      right = this.#storage.get(db, space.id, second);
    if (
      (left && this.#storage.eligible(db, left) && !left.hasVector) ||
      (right && this.#storage.eligible(db, right) && !right.hasVector)
    )
      return { status: 'none' as const };
    if (
      !this.#storage.vectorEnabled ||
      !selectEmbeddingRevision(db, space.id) ||
      !left ||
      !right ||
      !this.#storage.eligible(db, left) ||
      !this.#storage.eligible(db, right)
    )
      return { status: 'pending' as const };
    const definition = revisionById(db, space.definingRevisionId);
    if (!definition) return { status: 'pending' as const };
    const { dimension } = embeddingSettings.parse(definition.settings);
    const x = this.#storage.vector(db, left, dimension),
      y = this.#storage.vector(db, right, dimension);
    if (!x || !y) return { status: 'pending' as const };
    const l = this.inputs.read(db, first),
      r = this.inputs.read(db, second);
    if (l.status !== 'permitted' || r.status !== 'permitted')
      return { status: 'pending' as const };
    let score = 0;
    for (let i = 0; i < x.length; i++) score += x[i]! * y[i]!;
    return {
      status: 'ready' as const,
      space: space.id,
      score: Math.max(-1, Math.min(1, score)),
      versions: [left.version, right.version] as [number, number],
      support: [...l.support, ...r.support],
    };
  }

  /**
   * Which of `others` have a stored serving vector scoring at least `min`
   * against unit `id`. A screen only: it checks neither eligibility nor
   * support, so confirm each hit with `compareServingUnits`.
   */
  servingUnitsNear(
    db: ReadDatabase,
    id: string,
    others: readonly string[],
    min: number,
  ): Set<string> | undefined {
    const space = activeSpaces(db).find((s) => s.status === 'serving');
    if (!space || !this.#storage.vectorEnabled) return;
    const definition = revisionById(db, space.definingRevisionId);
    if (!definition) return;
    const { dimension } = embeddingSettings.parse(definition.settings);
    const read = (unit: string) => {
      const entry = this.#storage.get(db, space.id, { kind: 'unit', id: unit });
      return entry && this.#storage.vector(db, entry, dimension);
    };
    const x = read(id);
    if (!x) return;
    const near = new Set<string>();
    for (const other of others) {
      const y = read(other);
      if (!y) continue;
      let score = 0;
      for (let i = 0; i < x.length; i++) score += x[i]! * y[i]!;
      if (Math.max(-1, Math.min(1, score)) >= min) near.add(other);
    }
    return near;
  }

  /** Undefined means unavailable or incomplete coverage, not a zero-hit result. */
  completeScores(
    db: ReadDatabase,
    input: InputRef,
    targets: readonly InputRef[],
  ) {
    const space = activeSpaces(db).find(({ status }) => status === 'serving');
    if (
      !space ||
      !this.#storage.vectorEnabled ||
      !selectEmbeddingRevision(db, space.id)
    )
      return;
    const revision = revisionById(db, space.definingRevisionId);
    if (!revision) return;
    const { dimension } = embeddingSettings.parse(revision.settings);
    const source = this.#storage.get(db, space.id, input);
    if (!source || !this.#storage.eligible(db, source)) return;
    if (!source.hasVector) return;
    const vector = this.#storage.vector(db, source, dimension);
    if (!vector) return;
    const scores = new Map<string, number>();
    for (const target of targets) {
      const entry = this.#storage.get(db, space.id, target);
      if (!entry || !this.#storage.eligible(db, entry)) return;
      if (!entry.hasVector) continue;
      const other = this.#storage.vector(db, entry, dimension);
      if (!other) return;
      let dot = 0;
      for (let index = 0; index < dimension; index++)
        dot += vector[index]! * other[index]!;
      scores.set(target.id, Math.max(-1, Math.min(1, dot)));
    }
    return scores;
  }

  similar(query: SimilarQuery) {
    return similar(this.database, this.#storage, query);
  }

  status(db: ReadDatabase) {
    const spaces = activeSpaces(db);
    const serving = spaces.find((s) => s.status === 'serving');
    const building = spaces.find((s) => s.status === 'building');
    const describe = (space: (typeof spaces)[number]) => {
      const revision = revisionById(db, space.definingRevisionId);
      if (!revision) throw new Error('Missing embedding space definition');
      return {
        spaceId: space.id,
        profileId: revision.profileId,
        model: revision.model,
      };
    };
    const available =
      !!serving &&
      this.#storage.vectorEnabled &&
      !!selectEmbeddingRevision(db, serving.id);
    const row = building && this.#rebuilds.get(db, building.id);
    const counts =
      row &&
      db.get<{ covered: number; remaining: number }>(sql`SELECT
      coalesce(sum(covered), 0) AS covered, coalesce(sum(1-covered), 0) AS remaining
      FROM embedding_rebuild_targets WHERE space_id = ${row.spaceId} AND epoch = ${row.epoch}`);
    return {
      download: this.options.download?.() ?? initialDownload,
      serving: serving ? { ...describe(serving), available } : null,
      pendingReason: available
        ? null
        : serving
          ? ('serving-profile-unavailable' as const)
          : ('no-serving-space' as const),
      rebuild: building
        ? {
            ...describe(building),
            phase: row?.phase ?? ('enumerating' as const),
            covered: counts?.covered ?? 0,
            remaining:
              row?.phase === 'catching-up' ? (counts?.remaining ?? 0) : null,
            throughPosition:
              row?.phase === 'catching-up' ? row.processed : null,
          }
        : null,
    };
  }

  #signalWork(): void {
    const recover = this.#needsRecovery;
    const usable = new Set<string>();
    const unblocks: string[] = [];
    const work: Enqueue[] = [];
    let serving: string | undefined;
    // No other connection can write between planning and opening the transaction.
    // In particular, an unrelated log append need not acquire the writer permit.
    this.database.readCommitted((db) => {
      for (const space of activeSpaces(db)) {
        const ready =
          this.#storage.vectorEnabled &&
          !!selectEmbeddingRevision(db, space.id);
        if (ready) {
          usable.add(space.id);
          if (space.status === 'serving') serving = space.id;
        }
        const recovered = ready && !this.#usable.has(space.id);
        if (recovered) unblocks.push(blockedSpace(space.id));
        if (
          space.status !== 'building' ||
          (!this.inputs.forKind('unit') && !this.inputs.forKind('topic'))
        )
          continue;
        const row = this.#rebuilds.get(db, space.id);
        const { head } = readLogHead(db);
        // An unavailable profile can settle real empty inputs, but there
        // is no coverage work to start when the providers have no targets.
        if (
          !ready &&
          !row &&
          !embeddingKinds.some((kind) => {
            const page = this.inputs.forKind(kind)?.page(db, head, null, 1);
            return (
              page !== undefined &&
              ('unavailable' in page ||
                page.inputs.length > 0 ||
                page.next !== null)
            );
          })
        )
          continue;
        if (recover || recovered || !row || row.processed < head)
          work.push(rebuildFor(space.id));
      }
      // Completing one cleanup wakes the next page of durable grace timers.
      if (this.#storage.vectorEnabled) {
        const terminal = db
          .select({ id: embeddingSpaces.id })
          .from(embeddingSpaces)
          .where(isNotNull(embeddingSpaces.cleanupAfterMs))
          .orderBy(asc(embeddingSpaces.cleanupAfterMs), asc(embeddingSpaces.id))
          .limit(this.#pageSize)
          .all();
        for (const { id } of terminal) work.push(cleanupFor(id));
      }
    });
    const ready = serving !== undefined && serving !== this.#usableServing;
    if (
      recover ||
      unblocks.length ||
      work.length ||
      (ready && this.options.servingReady)
    )
      this.database.transaction((tx) => {
        if (recover) this.jobs.unblock(tx, starting);
        for (const reason of unblocks) this.jobs.unblock(tx, reason);
        for (const job of work) this.jobs.ensureDue(tx, job);
        if (ready) this.options.servingReady?.(tx);
      });
    this.#usableServing = serving;
    this.#needsRecovery = false;
    this.#usable.clear();
    for (const id of usable) this.#usable.add(id);
  }

  /**
   * Vectors land unannounced while their space is building. Whichever job
   * makes the space serve must announce the whole space, or consumers that
   * found no vectors never look again.
   */
  #advance(tx: DatabaseTransaction, rebuild: () => boolean): boolean {
    const serving = () =>
      activeSpaces(tx.db).find(({ status }) => status === 'serving')?.id;
    const before = serving();
    const more = rebuild();
    if (serving() !== before) this.options.published?.(tx);
    return more;
  }

  #refreshReservation(): void {
    this.database.readCommitted((db) => {
      const building = activeSpaces(db).find(
        (space) => space.status === 'building',
      );
      const row = building && this.#rebuilds.get(db, building.id);
      this.#reservedSpace =
        row?.phase === 'catching-up' ? row.spaceId : undefined;
      this.#reservedKeys.clear();
      if (!row || row.phase !== 'catching-up') return;
      const uncovered = db
        .select()
        .from(targets)
        .where(
          and(
            eq(targets.spaceId, row.spaceId),
            eq(targets.epoch, row.epoch),
            eq(targets.covered, false),
          ),
        )
        .limit(this.#pageSize)
        .all();
      this.#reservedKeys = new Set(
        uncovered.map((ref) => jobFor(row.spaceId, ref).key),
      );
    });
  }

  async #embed(ctx: JobContext, payload: Payload) {
    const { spaceId } = payload;
    const captured = ctx.read((db) => {
      const space = activeSpaces(db).find(({ id }) => id === spaceId);
      if (!space) return;
      const input = this.inputs.read(db, payload);
      const definition = activeEmbeddingRevisions(db, spaceId).find((r) =>
        supportsEmbeddingSettings(r.settings),
      );
      let revision = definition;
      if (definition && input.status === 'permitted') {
        const settings = embeddingSettings.parse(definition.settings);
        const text = recipeText(
          input.fields,
          payload.kind === 'unit'
            ? settings.unitRecipeId
            : settings.topicRecipeId,
        );
        if (text !== null)
          revision = selectEmbedding(db, ctx.job, spaceId).revision;
      }
      return { input, revision, emptyRevision: definition };
    });
    if (!captured) {
      ctx.commitIfCurrent(maintenance, () => undefined);
      return;
    }
    const { input } = captured;
    const recipeRevision = captured.revision ?? captured.emptyRevision;
    const recipe = (read: CurrentInput) => {
      if (read.status !== 'permitted' || !recipeRevision) return null;
      const settings = embeddingSettings.parse(recipeRevision.settings);
      return recipeText(
        read.fields,
        payload.kind === 'unit'
          ? settings.unitRecipeId
          : settings.topicRecipeId,
      );
    };
    const text = recipe(input);
    const revision = text === null ? recipeRevision : captured.revision;
    const current = (db: ReadDatabase) => this.inputs.read(db, payload);
    const accessIntact = (db: ReadDatabase) =>
      input.status !== 'permitted' ||
      (current(db).status === 'permitted' &&
        input.support.every((edge) => this.options.checkSupport(db, edge)));
    const version = (read: CurrentInput) =>
      read.status === 'permitted' ? read.version : null;
    const guards: DomainGuards = {
      ...(input.status === 'permitted' && {
        inputFingerprint: String(input.version),
      }),
      accessIntact,
      notSuperseded: (db) => {
        const destination = revision && spaceMembership(db, revision.id);
        return revision
          ? destination?.id === spaceId &&
              ['building', 'serving'].includes(destination.status)
          : activeSpaces(db).some((s) => s.id === spaceId);
      },
      inputsUnchanged: (db) =>
        version(current(db)) === version(input) &&
        recipe(current(db)) === text &&
        (input.status !== 'permitted' ||
          (this.#storage.get(db, spaceId, payload)?.version ?? 0) <=
            input.version),
    };
    let result: Float32Array | null = null;
    let dimension = 0;
    if (input.status === 'permitted') {
      if (
        ctx.read((db) => {
          const accepted = this.#storage.get(db, spaceId, payload);
          return !!accepted && this.#storage.eligible(db, accepted);
        })
      ) {
        ctx.commitIfCurrent(guards, (tx, { stale }) => {
          if (!stale) this.options.checkPublished?.(tx, ctx.job);
          if (
            !stale &&
            this.#advance(tx, () =>
              this.#rebuilds.published(tx, spaceId, payload, ctx.job.id),
            )
          )
            this.jobs.ensureDue(tx, rebuildFor(spaceId));
        });
        this.#refreshReservation();
        return;
      }
      if (!revision) {
        this.options.log?.('profile-blocked');
        return blocked(blockedSpace(spaceId));
      }
      if (!ctx.read(accessIntact)) {
        ctx.commitIfCurrent(guards, () => undefined);
        return;
      }
      const settings = embeddingSettings.parse(revision.settings);
      dimension = checkDimension(settings.dimension);
      if (text !== null) {
        if (!this.#storage.vectorEnabled) return blocked(blockedSpace(spaceId));
        const value = await this.options
          .compute(ctx, revision, text, guards, payload, input.support)
          .catch((error: unknown) => {
            this.options.log?.('inference-rejected');
            throw error;
          });
        if (!(value instanceof Float32Array))
          return value.kind === 'finished' ? undefined : value;
        result = value;
      }
    }
    ctx.commitIfCurrent(guards, (tx, { stale }) => {
      if (stale) return;
      if (input.status === 'permitted')
        this.#storage.put(
          tx.db,
          spaceId,
          revision!.id,
          { kind: payload.kind, id: payload.id, version: input.version },
          input.support,
          result,
          dimension,
          this.#now(),
        );
      else {
        // A removal claim never deletes a re-added input (inputsUnchanged above).
        this.#storage.remove(tx.db, spaceId, payload);
        tx.db
          .update(targets)
          .set({ covered: false })
          .where(byInput(spaceId, payload))
          .run();
      }
      if (
        activeSpaces(tx.db).some(
          (space) => space.id === spaceId && space.status === 'serving',
        )
      )
        this.options.published?.(tx, payload);
      if (
        this.#advance(tx, () =>
          this.#rebuilds.published(tx, spaceId, payload, ctx.job.id),
        )
      )
        this.jobs.ensureDue(tx, rebuildFor(spaceId));
      this.options.checkPublished?.(tx, ctx.job);
    });
    this.#refreshReservation();
  }
}
