import { z } from 'zod';
import {
  captureProof,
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
import {
  modelRecipeFingerprint,
  recipeUnchanged,
  type MaterialEvidence,
  type ModelDetails,
  type ModelRecipeRoute,
  type Properties,
  type PropertyValue,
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
import type { FirstEvidenceGate } from './first-evidence-gate.js';
import { sourceHold } from './fidelity/recovery.js';
import { captureInputs, permitted } from './inputs.js';
import {
  captureRecipe,
  outcomeExcerpt,
  outcomeInputBasis,
  recipeVersion,
} from './recipe.js';
import {
  evidenceSchema,
  validEvidence,
  type OutcomeEvidence,
} from './status.js';
import { evidenceTiming, lifecycleDefaults } from './tuning.js';

export const outcomeEvidenceTask = 'outcome-evidence';
export const refresh = 'lifecycle.evidence';
export interface OutcomeGenerator {
  selectRoute?(
    db: ReadDatabase,
    job: JobContext['job'],
  ): ModelRecipeRoute | undefined;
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
  firstEvidence: FirstEvidenceGate | undefined,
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
    const captureOutcome = (tx: DatabaseTransaction) =>
      options.generatedOutcome
        ? properties.capturePropertyInput(tx, ref, 'outcome')
        : undefined;
    const capture = database.transaction((tx) => {
      const live = binding(tx.db);
      const current = live && row(tx.db, live.viewer, address);
      if (!current || !live || !jobs.ownsAttempt(tx, job.job)) return;
      if (!slackModelOpen(tx.db, live.sourceId))
        return { kind: 'held', reason: sourceHold(live.sourceId) } as const;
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
      const prior = properties.readValue(tx, ref, names.evidence);
      const admission = firstEvidence?.admit(
        tx,
        address,
        live.sourceId,
        prior.state === 'set',
      );
      if (admission?.kind === 'held') return admission;
      const { entries, missing } = captureInputs(
        tx,
        properties,
        live,
        address,
        options.author,
      );
      const outcome = captureOutcome(tx);
      const outcomeText = outcomeValue(outcome?.value);
      const text = outcomeExcerpt(outcomeText);
      const route = options.selectRoute?.(tx.db, job.job);
      const fingerprintFor =
        (recipe: ReturnType<typeof captureRecipe>) =>
        (producer: Parameters<typeof modelRecipeFingerprint>[2]) =>
          modelRecipeFingerprint(
            outcomeEvidenceTask,
            recipeVersion,
            producer,
            recipe.prompt,
            outcomeInputBasis(missing, recipe.support),
          );
      const details = prior.provenance?.details;
      const accepted =
        prior.state === 'set' && details && 'inputsRead' in details
          ? details
          : undefined;
      const unchanged = (recipe: ReturnType<typeof captureRecipe>) =>
        !!route &&
        !!accepted &&
        recipeUnchanged(route, accepted, fingerprintFor(recipe));
      const saved = accepted?.witnessSelector;
      const savedRecipe = saved && captureRecipe(entries, saved, outcomeText);
      const savedHit = !!savedRecipe && unchanged(savedRecipe);
      const selector = savedHit
        ? saved!
        : prior.state === 'set'
          ? evidenceSchema.parse(prior.value).witnesses
          : [];
      const recipe = savedHit
        ? savedRecipe!
        : captureRecipe(entries, selector, outcomeText);
      const hit = unchanged(recipe);
      const fingerprint = hit
        ? accepted!.inputFingerprint
        : route && fingerprintFor(recipe)(route);
      const outcomeVersion =
        text === undefined
          ? undefined
          : outcome!.value.provenance?.valueVersion;
      const legacyHit =
        !!accepted &&
        !prior.stale &&
        !accepted.inputFingerprint &&
        (!route || route.made(accepted)) &&
        accepted.promptVersion === recipeVersion &&
        accepted.outcomeVersion === outcomeVersion &&
        JSON.stringify(accepted.inputsRead) === JSON.stringify(recipe.inputs);
      return {
        kind: 'captured' as const,
        live,
        route,
        recipe,
        missing,
        selector,
        fingerprint,
        hit,
        legacyHit,
        text,
        timeout: admission?.kind === 'timeout' ? admission.gate : undefined,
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
    const {
      live,
      route,
      recipe,
      missing,
      selector,
      topology,
      support,
      upstream,
      outcomeVersion,
      fingerprint,
      timeout,
      hit,
      legacyHit,
      text,
    } = capture;
    const seq = job.job.lastTriggerSeq;
    const windowIntact = (db: ReadDatabase) =>
      !timeout ||
      firstEvidence!.timeoutIntact(db, address, live.sourceId, timeout);
    const guards = {
      ...(fingerprint === undefined ? {} : { inputFingerprint: fingerprint }),
      dispatchBlock: (db: ReadDatabase) =>
        slackModelOpen(db, live.sourceId)
          ? undefined
          : sourceHold(live.sourceId),
      accessIntact: (db: ReadDatabase) => {
        const current = binding(db);
        return (
          current?.sourceId === live.sourceId &&
          current.viewer === live.viewer &&
          !!row(db, live.viewer, address) &&
          (fences(db, address)?.topology ?? 0) === topology &&
          properties.materialSnapshotAccessible(db, [...support, ...upstream], {
            lastKnown: true,
          })
        );
      },
      notSuperseded: (db: ReadDatabase) =>
        writer.notSuperseded(db, ref.itemId, seq),
      inputsUnchanged: (db: ReadDatabase) => {
        const selected = options.selectRoute?.(db, job.job);
        const current = captureInputs(
          db,
          properties,
          live,
          address,
          options.author,
        );
        const outcome = options.generatedOutcome
          ? properties.readValue(db, ref, 'outcome')
          : undefined;
        return (
          selected?.profileId === route?.profileId &&
          selected?.profileRevision === route?.profileRevision &&
          windowIntact(db) &&
          text ===
            outcomeExcerpt(
              outcomeValue(
                options.generatedOutcome
                  ? properties.readValue(db, ref, 'outcome')
                  : undefined,
              ),
            ) &&
          properties.materialSnapshotCurrent(db, support) &&
          JSON.stringify(current.missing) === JSON.stringify(missing) &&
          captureRecipe(current.entries, selector, outcomeValue(outcome))
            .prompt === recipe.prompt
        );
      },
    };
    if (!recipe.inputs.length) {
      job.commitIfCurrent(guards, () => {});
      return;
    }
    if (hit || legacyHit) {
      job.commitIfCurrent(guards, (tx, { stale }) => {
        if (hit && fingerprint && !stale) {
          writer.revalidate(
            tx,
            ref.itemId,
            fingerprint,
            support,
            seq,
            upstream,
          );
        }
      });
      return;
    }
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
      if (stale || !windowIntact(tx.db)) return; // A stale completion must not pass an invalidated window.
      const currentUpstream =
        !stale && text !== undefined ? captureOutcome(tx)!.support : upstream;
      writer.publish(
        tx,
        ref.itemId,
        { [names.evidence]: { state: 'set', value } },
        {
          ...result.provenance,
          task: outcomeEvidenceTask,
          inputFingerprint: modelRecipeFingerprint(
            outcomeEvidenceTask,
            recipeVersion,
            result.provenance,
            recipe.prompt,
            outcomeInputBasis(missing, recipe.support),
          ),
          witnessSelector: selector,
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
        currentUpstream,
      );
      firstEvidence?.release(tx, address);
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

function outcomeValue(value: PropertyValue | undefined) {
  return value?.state === 'set' && typeof value.value === 'string'
    ? value.value
    : undefined;
}

function unique(support: readonly MaterialEvidence[]) {
  return [...new Map(support.map((edge) => [edge.materialRef, edge])).values()];
}
