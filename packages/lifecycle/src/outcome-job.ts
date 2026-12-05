import { z } from 'zod';
import {
  captureProof,
  currentConversationHasReadableMember,
  conversationHistoryModelHold,
  holdConversationHistoryModels,
  rowMaterial,
  type AuthorLookup,
} from '@accomplice/conversations';
import {
  blocked,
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
import { slackModelOpen } from '@accomplice/sources';
import type {
  ApplicationDatabase,
  ConfigurationStore,
  DatabaseTransaction,
  ReadDatabase,
} from '@accomplice/store';
import {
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
import { sourceHold } from './fidelity/recovery.js';
import { captureInputs, permitted } from './inputs.js';
import { captureRecipe, recipeVersion } from './recipe.js';
import {
  evidenceSchema,
  validEvidence,
  type OutcomeEvidence,
} from './status.js';
import { evidenceTiming, lifecycleDefaults } from './tuning.js';

export const outcomeEvidenceTask = 'outcome-evidence';
export const refresh = 'lifecycle.evidence';
export interface OutcomeGenerator {
  generate(
    job: JobContext,
    prompt: string,
    schema: typeof evidenceSchema,
    guards: DomainGuards & {
      dispatchBlock(db: ReadDatabase): string | undefined;
    },
    payload: { address: string },
    validate: (result: OutcomeEvidence) => boolean,
  ): Promise<
    | Disposition
    | { kind: 'finished' }
    | { kind: 'result'; value: OutcomeEvidence; provenance: ModelDetails }
  >;
}

export function registerOutcomeJob(
  database: ApplicationDatabase,
  jobs: Jobs,
  properties: Properties,
  config: ConfigurationStore,
  writer: ReturnType<Properties['registerModelBatch']>,
  options: OutcomeGenerator & {
    author: AuthorLookup;
    generatedOutcome?: boolean;
  },
  evaluate: (tx: DatabaseTransaction, address: string) => void,
) {
  jobs.defineJobType({
    type: refresh,
    payload: payload.extend({ revision: z.int().nonnegative().optional() }),
    keyFor: ({ address }) => work(refresh, address).key,
    // Seed and live triggers share one key and one debounce window. Bulk
    // catch-up must not drain all of its calls before other background work.
    priorityClass: 'background',
    debounceMs: lifecycleDefaults.pauseMs,
    maxWaitMs: lifecycleDefaults.maxWaitMs,
    timing: (db) => evidenceTiming(config, db),
    retry,
    onLeaseExpired: 'reclaim',
    handler: (job, { address }) => generate(job, address),
  });
  async function generate(job: JobContext, address: string) {
    const ref = item(address);
    const capture = database.transaction((tx) => {
      const live = binding(tx.db);
      const current = live && row(tx.db, live.viewer, address);
      if (
        !current ||
        !live ||
        !jobs.ownsAttempt(tx, job.job) ||
        !currentConversationHasReadableMember(tx.db, live, address)
      )
        return;
      if (!slackModelOpen(tx.db, live.sourceId))
        return { kind: 'held', reason: sourceHold(live.sourceId) } as const;
      if (holdConversationHistoryModels(tx.db))
        return { kind: 'held', reason: conversationHistoryModelHold } as const;
      const basis = permitted(
        tx,
        properties,
        rowMaterial(ref.itemId),
        freshness(address),
        sourceRef(live.sourceId),
      );
      if (!basis) return;
      for (const proof of current.explanations.flat()) {
        const edge = captureProof(tx, properties, live.viewer, proof, true);
        if (!edge) throw new Error('Lifecycle proof unavailable');
        const parent = properties.materialVisibility(tx.db, edge.materialRef);
        const parentSupport = parent ? permitted(tx, properties, parent) : [];
        if (!parentSupport) throw new Error('Lifecycle proof unavailable');
        basis.push(edge, ...parentSupport);
      }
      const { entries } = captureInputs(
        tx,
        properties,
        live,
        address,
        options.author,
      );
      const prior = properties.readValue(tx, ref, names.evidence);
      const outcome = options.generatedOutcome
        ? properties.capturePropertyInput(tx, ref, 'outcome')
        : undefined;
      const text =
        outcome?.value.state === 'set'
          ? (outcome.value.value as string)
          : undefined;
      const recipe = captureRecipe(
        entries,
        prior.state === 'set' ? evidenceSchema.parse(prior.value) : undefined,
        text,
      );
      const outcomeVersion =
        text === undefined
          ? undefined
          : outcome!.value.provenance?.valueVersion;
      const accepted =
        prior.provenance?.origin === 'model'
          ? prior.provenance.details
          : undefined;
      if (
        prior.state === 'set' &&
        !prior.stale &&
        accepted &&
        'inputsRead' in accepted &&
        'promptVersion' in accepted &&
        accepted.promptVersion === recipeVersion &&
        ('outcomeVersion' in accepted ? accepted.outcomeVersion : undefined) ===
          outcomeVersion &&
        JSON.stringify(accepted.inputsRead) === JSON.stringify(recipe.inputs)
      )
        return;
      return {
        kind: 'captured' as const,
        live,
        recipe,
        topology: fences(tx.db, address)?.topology ?? 0,
        support: unique([...basis, ...recipe.support]),
        upstream: text === undefined ? [] : outcome!.support,
        outcomeVersion,
      };
    });
    if (!capture) {
      job.commitIfCurrent(idle, () => {});
      return;
    }
    if (capture.kind === 'held') return blocked(capture.reason);
    const { live, recipe, topology, support, upstream, outcomeVersion } =
      capture;
    const seq = job.job.lastTriggerSeq;
    const guards = {
      inputFingerprint: JSON.stringify([
        recipeVersion,
        recipe.inputs,
        outcomeVersion,
      ]),
      dispatchBlock: (db: ReadDatabase) =>
        slackModelOpen(db, live.sourceId)
          ? holdConversationHistoryModels(db)
            ? conversationHistoryModelHold
            : undefined
          : sourceHold(live.sourceId),
      accessIntact: (db: ReadDatabase) => {
        const current = binding(db);
        return (
          current?.sourceId === live.sourceId &&
          current.viewer === live.viewer &&
          !!row(db, live.viewer, address) &&
          currentConversationHasReadableMember(db, current, address) &&
          (fences(db, address)?.topology ?? 0) === topology &&
          properties.materialSnapshotAccessible(db, [...support, ...upstream], {
            lastKnown: true,
          })
        );
      },
      notSuperseded: (db: ReadDatabase) =>
        writer.notSuperseded(db, ref.itemId, seq),
      inputsUnchanged: (db: ReadDatabase) =>
        properties.materialSnapshotCurrent(db, [
          ...support,
          ...upstream.filter((edge) => edge.role === 'direct'),
        ]),
    };
    const validate = (value: OutcomeEvidence) =>
      validEvidence(value, recipe.inputs);
    const result = await options.generate(
      job,
      recipe.prompt,
      evidenceSchema,
      guards,
      { address },
      validate,
    );
    if (result.kind === 'finished') {
      reconcileRejected(address);
      return;
    }
    if (result.kind !== 'result') return result;
    const value = evidenceSchema.parse(result.value);
    if (!validate(value)) throw new Error('Outcome evidence rejected');
    const publication = job.commitIfCurrent(guards, (tx, { stale }) => {
      writer.publish(
        tx,
        ref.itemId,
        { [names.evidence]: { state: 'set', value } },
        {
          ...result.provenance,
          task: outcomeEvidenceTask,
          promptVersion: recipeVersion,
          inputsRead: recipe.inputs,
          ...(outcomeVersion === undefined
            ? {}
            : {
                outcomeVersion,
                outcomeExcerptLength: recipe.outcomeExcerptLength,
              }),
        },
        support,
        seq,
        stale,
        upstream,
      );
      evaluate(tx, address);
    });
    if (publication === 'rejected-access') reconcileRejected(address);
  }

  function reconcileRejected(address: string) {
    database.transaction((tx) => {
      const live = binding(tx.db);
      if (!live || !row(tx.db, live.viewer, address)) return;
      const current = properties.readValue(tx, item(address), names.evidence);
      const obligation = work(refresh, address);
      if (
        (current.state === 'pending' || current.stale) &&
        !jobs.hasObligation(tx, obligation.key)
      )
        jobs.enqueue(tx, obligation);
    });
  }
}

function unique(support: readonly MaterialEvidence[]) {
  return [...new Map(support.map((edge) => [edge.materialRef, edge])).values()];
}
