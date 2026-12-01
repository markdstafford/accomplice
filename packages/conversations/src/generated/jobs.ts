import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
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
  slackAccessOpen,
  sourceMessages,
  type RecordIdentity,
} from '@accomplice/sources';
import {
  PropertyAccessError,
  type ModelDetails,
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
  shortSchema,
  sourceMaterial,
  summarySchema,
  type GeneratedOutput,
} from './recipe.js';

const addressSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const payload = z.strictObject({ address: addressSchema });
const seedType = 'conversations.generated-seed';
const seedKey = seedType + ':installation';
const keys = (task: GeneratedTask, address: string) =>
  type(task) + ':' + address;
const type = (task: GeneratedTask) => 'conversations.' + task;
const guards: DomainGuards = {
  accessIntact: () => true,
  notSuperseded: () => true,
  inputsUnchanged: () => true,
};

export interface GeneratedOptions {
  generate<T>(
    job: JobContext,
    task: GeneratedTask,
    prompt: string,
    schema: z.ZodType<T>,
    guards: DomainGuards,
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
  return source?.status === 'connected' &&
    !source.health.accessIssue &&
    slackAccessOpen(db, source.id)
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
  if ('summary' in output) return { summary: text(output.summary) };
  return {
    title: text(output.title),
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
      });
    jobs.defineJobType({
      type: seedType,
      payload: z.strictObject({
        after: z.union([z.literal(''), addressSchema]),
      }),
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      handler: (job, { after }) => {
        job.commitIfCurrent(guards, (tx) => {
          const binding = installation(tx.db);
          if (!binding) return;
          const { viewer, sourceId } = binding;
          if (!this.projectionReady(tx, viewer)) return;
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

  seed(tx: DatabaseTransaction) {
    if (!this.jobs.hasObligation(tx, seedKey))
      this.jobs.enqueue(tx, {
        type: seedType,
        key: seedKey,
        payload: { after: '' },
      });
  }

  #enqueue(tx: DatabaseTransaction, task: GeneratedTask, address: string) {
    this.jobs.enqueue(tx, {
      type: type(task),
      key: keys(task, address),
      payload: { address },
      priority: this.options.priority(),
    });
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
    const version = this.properties.materialVersion(tx.db, ref) ?? 0;
    this.properties.materialChanged(
      tx,
      ref,
      advance ? version + 1 : Math.max(1, version),
    );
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
    }
  }

  /** Changes are sourced from current projected identities, never saved addresses. */
  reconcile(
    tx: DatabaseTransaction,
    changed: ReadonlySet<string>,
    retired: ReadonlySet<string>,
    gateTransition: ReadonlySet<string>,
  ) {
    for (const sourceId of gateTransition)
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
    if (gateTransition.has(sourceId))
      for (const { id } of tx.db
        .select({ id: rows.address })
        .from(rows)
        .where(eq(rows.viewer, viewer))
        .all())
        touched.add(id);
    for (const id of touched) {
      this.#row(tx, id, sourceId, true);
      for (const task of generatedTasks) {
        const key = keys(task, id);
        // Reopening the source can follow startup. Keep an existing window or
        // setup block unless topology/content changed. A running claim needs a
        // successor because its captured access epoch is no longer valid.
        if (!changed.has(id) && this.jobs.hasObligation(tx, key, false))
          continue;
        this.jobs.retireUnclaimed(tx, key, true);
        this.#enqueue(tx, task, id);
      }
    }
  }

  forMessages(db: ReadDatabase, viewer: string, ids: readonly string[]) {
    return db
      .select({ id: members.address })
      .from(members)
      .where(and(eq(members.viewer, viewer), inArray(members.messageId, ids)))
      .groupBy(members.address)
      .all()
      .map(({ id }) => id);
  }

  forPlace(db: ReadDatabase, viewer: string, ref: RecordIdentity) {
    return this.#matching(
      db,
      viewer,
      and(
        eq(sourceMessages.sourceId, ref.sourceId),
        eq(sourceMessages.placeId, ref.identifier),
      ),
    );
  }

  forAuthor(db: ReadDatabase, viewer: string, ref: RecordIdentity) {
    return this.#matching(
      db,
      viewer,
      and(
        eq(sourceMessages.sourceId, ref.sourceId),
        sql`json_extract(${sourceMessages.author}, '$.identifier') = ${ref.identifier}`,
        sql`json_extract(${sourceMessages.author}, '$.sourceId') = ${ref.sourceId}`,
      ),
    );
  }

  #matching(
    db: ReadDatabase,
    viewer: string,
    predicate: ReturnType<typeof and>,
  ) {
    return db
      .select({ id: members.address })
      .from(sourceMessages)
      .innerJoin(members, eq(members.messageId, sourceMessages.id))
      .where(
        and(
          predicate,
          eq(members.viewer, viewer),
          eq(sourceMessages.deleted, false),
        ),
      )
      .groupBy(members.address)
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
        const recipe = captureRecipe(
          tx,
          this.properties,
          this.author,
          task,
          row,
          sourceId,
          viewer,
        );
        if (recipe) return { binding, recipe };
      });
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
      job.commitIfCurrent({ ...guards, accessIntact: () => false }, () => {});
      return;
    }
    if (!capture) {
      job.commitIfCurrent(guards, () => {});
      return;
    }
    const { binding, recipe } = capture;
    const seq = job.job.lastTriggerSeq;
    const fence: DomainGuards = {
      accessIntact: (db) => {
        const live = installation(db);
        return (
          live?.viewer === binding.viewer &&
          live.sourceId === binding.sourceId &&
          !!current(db, address, binding.viewer) &&
          this.properties.materialSnapshotAccessible(db, recipe.support)
        );
      },
      notSuperseded: (db) => writer.notSuperseded(db, itemId, seq),
      inputsUnchanged: (db) =>
        this.properties.materialSnapshotCurrent(db, recipe.support),
    };
    const schema: z.ZodType<GeneratedOutput> =
      task === shortTask ? shortSchema(recipe.participantIds) : summarySchema;
    const result = await this.options.generate(
      job,
      task,
      recipe.prompt,
      schema,
      fence,
      { address },
    );
    if (result.kind === 'finished') return;
    if (result.kind !== 'result') return result;
    job.commitIfCurrent(fence, (tx, { stale }) => {
      writer.publish(
        tx,
        itemId,
        values(result.value),
        {
          ...result.provenance,
          task,
          promptVersion: recipe.version,
          messagesRead: recipe.messagesRead,
        },
        recipe.support,
        seq,
        stale,
      );
    });
  }
}
