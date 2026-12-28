import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  blocked,
  continueWith,
  type Disposition,
  type DomainGuards,
  type JobContext,
  type Jobs,
} from '@accomplice/jobs';
import {
  assertSynchronousCallback,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import {
  readSlackSource,
  slackModelOpen,
  sourceMessages,
  sourcePlaceAccess,
  sourcePlaces,
  type RecordIdentity,
} from '@accomplice/sources';
import {
  modelRecipeFingerprint,
  recipeUnchanged,
  PropertyAccessError,
  type ModelDetails,
  type ModelRecipeRoute,
  type Properties,
  type PublishedValue,
} from '@accomplice/properties';
import {
  conversationProjectedMembers as members,
  conversationProjectedRows as rows,
} from '../schema/conversations.js';
import { generatedTuning } from '../tuning.js';
import {
  rowItemId,
  rowMaterial,
  type AuthorLookup,
} from '../visibility/properties.js';
import {
  generatedNames,
  generatedTasks,
  registerGenerated,
  shortTask,
  type GeneratedTask,
} from './definitions.js';
import {
  captureRecipe,
  coveredBodiesCurrent,
  resolveOutput,
  type ReferenceLookup,
  shortSchema,
  sourceMaterial,
  type GeneratedOutput,
} from './recipe.js';

const addressSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const payload = z.strictObject({
  address: addressSchema,
  revision: z.int().nonnegative().optional(),
});
const seedPayload = z.strictObject({
  after: z.union([z.literal(''), addressSchema]),
});
const seedType = 'conversations.generated-seed';
const seedKey = seedType + ':installation';
export const generatedAimWait = (address: string) =>
  'lifecycle.first-evidence:' + address;

function fallbackAllowed(reason: string) {
  return /^(ai-failed-input|ai-connection-paused|needs-setup):/.test(reason);
}
const keys = (task: GeneratedTask, address: string) =>
  type(task) + ':' + address;
const type = (task: GeneratedTask) => 'conversations.' + task;
const guards: DomainGuards = {
  accessIntact: () => true,
  notSuperseded: () => true,
  inputsUnchanged: () => true,
};

type DispatchGuards = DomainGuards & {
  dispatchBlock(db: ReadDatabase): string | undefined;
};
const heldReason = (sourceId: string) => 'conversation-source-held:' + sourceId;
const dispatchBlock = (db: ReadDatabase, sourceId: string) =>
  slackModelOpen(db, sourceId) ? undefined : heldReason(sourceId);

export interface GeneratedOptions {
  referencePermission?: ReferenceLookup;
  onSkip?(
    task: GeneratedTask,
    counts: {
      missingNormalized: number;
      unusable: number;
      omitted: number;
    },
  ): void;
  selectRoute?(
    db: ReadDatabase,
    job: JobContext['job'],
    task: GeneratedTask,
  ): ModelRecipeRoute | undefined;
  modelConfigured?(tx: DatabaseTransaction, task: GeneratedTask): boolean;
  generate<T>(
    job: JobContext,
    task: GeneratedTask,
    prompt: string,
    schema: z.ZodType<T>,
    guards: DispatchGuards,
    payload: { address: string },
  ): Promise<
    | Disposition
    | { kind: 'finished' }
    | {
        kind: 'result';
        value: T;
        provenance: ModelDetails;
      }
  >;
  priority(): number;
  tuning?: typeof generatedTuning;
}

function installation(db: ReadDatabase) {
  const source = readSlackSource(db);
  return source?.status === 'connected' && !source.health.accessIssue
    ? { sourceId: source.id, viewer: source.identity.slackUserId }
    : undefined;
}

const current = (db: ReadDatabase, address: string, viewer: string) =>
  db
    .select({ id: rows.address, explanations: rows.explanations })
    .from(rows)
    .where(and(eq(rows.viewer, viewer), eq(rows.address, address)))
    .get();

const text = (value: string | null): PublishedValue =>
  value === null ? { state: 'empty' } : { state: 'set', value: value.trim() };
export function values(
  output: GeneratedOutput,
): Record<string, PublishedValue> {
  return {
    title: text(output.title),
    summary: text(output.summary),
    state: text(output.state),
    outcome: text(output.outcome),
    progress: text(output.progress),
    mover: output.mover.length
      ? {
          state: 'set',
          value: output.mover.map((itemId) => ({
            itemKind: 'participant',
            itemId,
          })),
        }
      : { state: 'empty' },
  };
}

export class GeneratedJobs {
  readonly #writers;
  constructor(
    private db: ApplicationDatabase,
    private jobs: Jobs,
    private properties: Properties,
    private author: AuthorLookup,
    private projectionReady: (
      tx: DatabaseTransaction,
      viewer: string,
    ) => boolean,
    private importHold: (db: ReadDatabase) => string | undefined,
    private options: GeneratedOptions,
  ) {
    assertSynchronousCallback(options.priority);
    this.#writers = registerGenerated(properties);
    const tuning = options.tuning ?? generatedTuning;
    for (const task of generatedTasks)
      jobs.defineJobType({
        type: type(task),
        keyFor: ({ address }) => keys(task, address),
        payload,
        priorityClass: 'normal',
        debounceMs: tuning.pauseMs,
        maxWaitMs: tuning.maxWaitMs,
        retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 1000 },
        onLeaseExpired: 'reclaim',
        handler: (job, { address }) => this.#generate(job, task, address),
        onDead: (tx, { address }) =>
          jobs.unblock(tx, generatedAimWait(address)),
        onBlocked: (tx, { address }, reason) => {
          if (fallbackAllowed(reason))
            jobs.unblock(tx, generatedAimWait(address));
        },
      });
    jobs.defineJobType({
      type: seedType,
      payload: seedPayload,
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      handler: (job, { after }) => {
        const reason = job.read(this.importHold);
        if (reason) return blocked(reason);
        const waiting = this.db.transaction((tx) => {
          const binding = installation(tx.db);
          return !!binding && !this.projectionReady(tx, binding.viewer);
        });
        if (waiting) return blocked('conversation-projection');
        job.commitIfCurrent(guards, (tx) => {
          const binding = installation(tx.db);
          if (!binding) return;
          const { viewer, sourceId } = binding;
          this.#source(tx, sourceId);
          const batch = tx.db
            .select({ id: rows.address })
            .from(rows)
            .where(and(eq(rows.viewer, viewer), gt(rows.address, after)))
            .orderBy(rows.address)
            .limit(64)
            .all();
          for (const { id } of batch) this.#seed(tx, id, sourceId);
          if (batch.length === 64)
            return continueWith({ after: batch.at(-1)!.id });
        });
      },
    });
    jobs.registerRecovery((tx) => this.seed(tx));
  }

  seed(tx: DatabaseTransaction, restart = false) {
    if (
      !generatedTasks.some(
        (task) => this.options.modelConfigured?.(tx, task) !== false,
      )
    )
      return;
    if (restart || !this.jobs.hasObligation(tx, seedKey))
      this.jobs.enqueue(tx, {
        type: seedType,
        key: seedKey,
        payload: { after: '' },
      });
  }

  hasPropertiesObligation(db: ReadDatabase, address: string): boolean {
    const active = db.get<{ reason: string | null; state: string }>(sql`
      SELECT state, blocked_reason AS reason FROM jobs
      WHERE key = ${keys(shortTask, address)}
        AND state IN ('pending', 'blocked', 'running')
      ORDER BY last_trigger_seq DESC LIMIT 1
    `);
    if (active)
      return active.state !== 'blocked' || !fallbackAllowed(active.reason!);

    const seed = db.get(sql`
      SELECT json_extract(payload, '$.after') AS "after" FROM jobs
      WHERE key = ${seedKey} AND state IN ('pending', 'running', 'blocked')
        AND json_extract(payload, '$.after') < ${address}
      LIMIT 1
    `);
    if (!seed) return false;
    const value = this.properties.readValue(
      db,
      { itemKind: 'conversation', itemId: rowItemId(address) },
      'title',
    );
    return value.state === 'pending' || value.stale;
  }

  wakeSource(tx: DatabaseTransaction, sourceId: string) {
    this.jobs.unblock(tx, heldReason(sourceId));
  }

  #enqueue(
    tx: DatabaseTransaction,
    task: GeneratedTask,
    address: string,
    revision?: number,
  ) {
    if (this.options.modelConfigured?.(tx, task) === false) return;
    if (revision !== undefined)
      this.jobs.wakeChangedModelInput(tx, keys(task, address));
    return this.jobs.enqueue(tx, {
      type: type(task),
      key: keys(task, address),
      payload: { address, ...(revision !== undefined && { revision }) },
      priority: this.options.priority(),
    });
  }

  rebindInterrupted(
    tx: DatabaseTransaction,
    previous: {
      jobKey: string;
      address: string;
      viewer: string;
      source: string;
    },
  ) {
    const { jobKey, address, viewer, source } = previous;
    const binding = installation(tx.db);
    if (
      !binding ||
      binding.viewer !== viewer ||
      binding.sourceId !== source ||
      !current(tx.db, address, viewer) ||
      this.jobs.hasObligation(tx, jobKey)
    )
      return;
    const task = generatedTasks.find(
      (candidate) => keys(candidate, address) === jobKey,
    );
    if (
      !task ||
      !this.properties.materialVersion(tx.db, rowMaterial(rowItemId(address)))
    )
      return;
    return this.#enqueue(tx, task, address);
  }

  #source(tx: DatabaseTransaction, sourceId: string) {
    const ref = sourceMaterial(sourceId);
    this.properties.bindSourceMaterial(tx, ref, sourceId);
    this.properties.materialAccessGained(tx, [ref]);
    this.properties.materialChanged(tx, ref, 1);
  }

  #row(
    tx: DatabaseTransaction,
    id: string,
    sourceId: string,
    advance: boolean,
  ) {
    const ref = rowMaterial(rowItemId(id));
    this.properties.bindSourceMaterial(tx, ref, sourceId);
    this.properties.materialAccessGained(tx, [ref]);
    const previous = this.properties.materialVersion(tx.db, ref) ?? 0;
    const version = advance ? previous + 1 : Math.max(1, previous);
    this.properties.materialChanged(tx, ref, version);
    return version;
  }

  #seed(tx: DatabaseTransaction, id: string, sourceId: string) {
    this.#row(tx, id, sourceId, false);
    for (const task of generatedTasks) {
      const item = { itemKind: 'conversation', itemId: rowItemId(id) };
      const state = this.properties.readValue(
        tx,
        item,
        generatedNames[task][0],
      );
      if (
        (state.state === 'pending' || state.stale) &&
        !this.jobs.hasObligation(tx, keys(task, id))
      )
        this.#enqueue(tx, task, id);
      else this.jobs.unblock(tx, generatedAimWait(id));
    }
  }

  /** Changes are sourced from current projected identities, never saved addresses. */
  reconcile(
    tx: DatabaseTransaction,
    changed: ReadonlySet<string>,
    retired: ReadonlySet<string>,
    permissionChanges: ReadonlySet<string>,
    placeMetadataOnly?: ReadonlySet<string>,
  ) {
    for (const sourceId of permissionChanges)
      this.properties.materialAccessLost(tx, [sourceMaterial(sourceId)]);
    for (const id of retired) {
      this.properties.materialAccessLost(tx, [rowMaterial(rowItemId(id))]);
      for (const task of generatedTasks)
        this.jobs.retireUnclaimed(tx, keys(task, id));
    }
    const binding = installation(tx.db);
    if (!binding) return;
    const { sourceId, viewer } = binding;
    this.#source(tx, sourceId);
    const touched = new Set(changed);
    if (permissionChanges.has(sourceId))
      for (const { id } of tx.db
        .select({ id: rows.address })
        .from(rows)
        .where(eq(rows.viewer, viewer))
        .all())
        touched.add(id);
    for (const id of touched) {
      // A place record still carries its own version into generated proof.
      // Refresh its work without advancing an unchanged row's structural clock.
      const advance =
        permissionChanges.has(sourceId) || !placeMetadataOnly?.has(id);
      const revision = this.#row(tx, id, sourceId, advance);
      for (const task of generatedTasks) this.#enqueue(tx, task, id, revision);
    }
  }

  forPlace(
    db: ReadDatabase,
    viewer: string,
    ref: RecordIdentity,
    page?: { after: string; limit: number },
  ) {
    return this.#matching(
      db,
      viewer,
      and(
        eq(sourceMessages.sourceId, ref.sourceId),
        eq(sourceMessages.placeId, ref.identifier),
      ),
      page,
    );
  }

  forAuthor(
    db: ReadDatabase,
    viewer: string,
    ref: RecordIdentity,
    page?: { after: string; limit: number },
  ) {
    return this.#matching(
      db,
      viewer,
      and(
        eq(sourceMessages.sourceId, ref.sourceId),
        sql`json_extract(${sourceMessages.author}, '$.identifier') = ${ref.identifier}`,
        sql`json_extract(${sourceMessages.author}, '$.sourceId') = ${ref.sourceId}`,
      ),
      page,
    );
  }

  #matching(
    db: ReadDatabase,
    viewer: string,
    predicate: ReturnType<typeof and>,
    page?: { after: string; limit: number },
  ) {
    return db
      .select({ id: members.address })
      .from(sourceMessages)
      .innerJoin(members, eq(members.messageId, sourceMessages.id))
      .where(
        and(
          predicate,
          page
            ? sql`${members.address} > ${page.after} AND EXISTS (
            SELECT 1 FROM ${sourcePlaceAccess} AS a JOIN ${sourcePlaces} AS p
              ON p.source_id = a.source_id AND p.identifier = a.place AND p.removed = 0
            WHERE a.source_id = ${sourceMessages.sourceId} AND a.place = ${sourceMessages.placeId}
              AND a.viewer = ${viewer} AND a.visible = 1
          )`
            : undefined,
          eq(members.viewer, viewer),
          eq(sourceMessages.deleted, false),
        ),
      )
      .groupBy(members.address)
      .orderBy(members.address)
      .limit(page?.limit ?? -1)
      .all()
      .map(({ id }) => id);
  }

  async #generate(job: JobContext, task: GeneratedTask, address: string) {
    const itemId = rowItemId(address);
    const writer = this.#writers[task];
    let capture;
    try {
      capture = this.db.transaction((tx) => {
        const binding = installation(tx.db);
        if (!binding || !this.jobs.ownsAttempt(tx, job.job))
          throw new PropertyAccessError();
        const { sourceId, viewer } = binding;
        const row = current(tx.db, address, viewer);
        if (!row) throw new PropertyAccessError();
        const reason = dispatchBlock(tx.db, sourceId);
        if (reason) return { kind: 'held', reason } as const;
        const recipe = captureRecipe(
          tx,
          this.properties,
          this.author,
          task,
          row,
          sourceId,
          viewer,
          this.options.referencePermission,
        );
        if (!recipe.messagesRead.length) {
          const { missingNormalized, unusable, omitted } = recipe.coverage;
          return {
            kind: 'empty-input',
            counts: { missingNormalized, unusable, omitted },
          } as const;
        }
        const item = { itemKind: 'conversation', itemId };
        const route = this.options.selectRoute?.(tx.db, job.job, task);
        const fingerprintBy = (
          producer: Parameters<typeof modelRecipeFingerprint>[2],
        ) =>
          modelRecipeFingerprint(
            task,
            recipe.version,
            producer,
            recipe.prompt,
            recipe.referenceTargets,
          );
        const accepted = generatedNames[task].map((name) =>
          this.properties.readValue(tx, item, name),
        );
        const saved = accepted.map(({ state, provenance }) => {
          const details = provenance?.details;
          return route &&
            state !== 'pending' &&
            details &&
            'coverage' in details &&
            details.coverage !== undefined &&
            recipeUnchanged(route, details, fingerprintBy)
            ? details.inputFingerprint
            : undefined;
        });
        const hit = saved.every((value) => value && value === saved[0]);
        const fingerprint = hit ? saved[0] : route && fingerprintBy(route);
        return {
          kind: 'captured',
          binding,
          recipe,
          route,
          fingerprint,
          hit,
        } as const;
      });
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
      // An explicit gap is a dispatch hold, not a permission withdrawal.
      const reason = job.read((db) => {
        const live = installation(db);
        return live && dispatchBlock(db, live.sourceId);
      });
      if (reason) return blocked(reason);
      job.commitIfCurrent({ ...guards, accessIntact: () => false }, () => {});
      this.db.transaction((tx) =>
        this.jobs.unblock(tx, generatedAimWait(address)),
      );
      return;
    }
    const wakeAfterRejection = (
      outcome: ReturnType<typeof job.commitIfCurrent>,
    ) => {
      if (outcome === 'rejected-access' || outcome === 'rejected-superseded')
        this.db.transaction((tx) =>
          this.jobs.unblock(tx, generatedAimWait(address)),
        );
    };
    if (capture.kind === 'empty-input') {
      const committed = job.commitIfCurrent(guards, (tx) =>
        this.jobs.unblock(tx, generatedAimWait(address)),
      );
      wakeAfterRejection(committed);
      if (committed === 'committed-current')
        this.options.onSkip?.(task, capture.counts);
      return;
    }
    if (capture.kind === 'held') return blocked(capture.reason);
    const { binding, recipe, route, fingerprint, hit } = capture;
    const seq = job.job.lastTriggerSeq;
    const fence: DispatchGuards = {
      ...(fingerprint === undefined ? {} : { inputFingerprint: fingerprint }),
      dispatchBlock: (db) => dispatchBlock(db, binding.sourceId),
      accessIntact: (db) => {
        const live = installation(db);
        return (
          live?.viewer === binding.viewer &&
          live.sourceId === binding.sourceId &&
          !!current(db, address, binding.viewer) &&
          this.properties.materialSnapshotAccessible(db, recipe.support, {
            lastKnown: true,
          })
        );
      },
      notSuperseded: (db) => writer.notSuperseded(db, itemId, seq),
      inputsUnchanged: (db) => {
        const selected = this.options.selectRoute?.(db, job.job, task);
        return (
          selected?.profileId === route?.profileId &&
          selected?.profileRevision === route?.profileRevision &&
          this.properties.materialSnapshotCurrent(db, recipe.support) &&
          coveredBodiesCurrent(db, recipe.covered)
        );
      },
    };
    if (hit) {
      const committed = job.commitIfCurrent(fence, (tx, { stale }) => {
        if (hit && fingerprint && !stale) {
          writer.revalidate(tx, itemId, fingerprint, recipe.support, seq);
          this.jobs.unblock(tx, generatedAimWait(address));
        }
      });
      wakeAfterRejection(committed);
      return;
    }
    const schema: z.ZodType<GeneratedOutput> = shortSchema(
      recipe.participantIds,
      recipe.aliases,
    );
    job.protectPublication?.(fence.dispatchBlock);
    const result = await this.options.generate(
      job,
      task,
      recipe.prompt,
      schema,
      fence,
      { address },
    );
    if (result.kind === 'finished') {
      this.db.transaction((tx) =>
        this.jobs.unblock(tx, generatedAimWait(address)),
      );
      return;
    }
    if (result.kind !== 'result') return result;
    const output = resolveOutput(
      result.value,
      recipe.participantIds,
      recipe.aliases,
    );
    const committed = job.commitIfCurrent(fence, (tx, { stale }) => {
      // The queue retains/coalesces a successor for a stale turn. A replaced
      // covered body is not an authorized stale completion, however.
      if (!output) throw new Error('Generated batch rejected');
      if (stale && !coveredBodiesCurrent(tx.db, recipe.covered)) return;
      writer.publish(
        tx,
        itemId,
        values(output),
        {
          ...result.provenance,
          task,
          inputFingerprint: modelRecipeFingerprint(
            task,
            recipe.version,
            result.provenance,
            recipe.prompt,
            recipe.referenceTargets,
          ),
          promptVersion: recipe.version,
          messagesRead: recipe.messagesRead,
          coverage: recipe.coverage,
        },
        recipe.support,
        seq,
        stale,
      );
      if (!stale) this.jobs.unblock(tx, generatedAimWait(address));
    });
    wakeAfterRejection(committed);
  }
}
