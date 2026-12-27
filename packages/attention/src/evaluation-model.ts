import { createHash } from 'node:crypto';
import { z } from 'zod';
import { asksRecipe, attentionRulesRecipe, type Recipe } from '@accomplice/ai';
import {
  admitResult,
  asksPrompt,
  generationSchema,
  validateResult,
  type RecipeInput,
} from './asks/recipe.js';
import { defaultPolicy } from './policy/default-policy.js';
import {
  digest,
  offlineExcerpt,
  prompt,
  recipeInput,
  validMatrix,
} from './policy/unstructured/recipe.js';
import { decisionsSchema } from './policy/unstructured/schema.js';
import {
  evaluationCacheEntry,
  hasNormalizedInputs,
  type EvaluatedCase,
  type ReviewCase,
} from './evaluation.js';
import type { ItemSignals, SignalTopic } from './signals/types.js';

export interface EvaluationCall {
  identity(recipe: Recipe): string | undefined;
  run<T>(
    recipe: Recipe,
    prompt: string,
    schema: z.ZodType<T>,
    validate: (result: T) => boolean,
  ): Promise<T | undefined>;
}
export type EvaluationTopics = (
  caseId: string,
  signals: ItemSignals,
  roster: SignalTopic[],
) => Promise<SignalTopic[] | undefined>;
export const evaluationCacheValue = z.record(z.string(), z.unknown());
export type EvaluationCache = z.infer<typeof evaluationCacheValue>;

const stableId = (value: unknown) => {
  const hex = createHash('sha256').update(JSON.stringify(value)).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),
    '8' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
};
export async function evaluateCase(
  entry: ReviewCase,
  broker: EvaluationCall,
  topicsFor: EvaluationTopics,
  cache: EvaluationCache,
): Promise<EvaluatedCase | null> {
  if (!hasNormalizedInputs(entry)) return null;
  const { id, signals } = entry;
  // Each question uses the model chosen for it. One without a model leaves the
  // case unscored where that question is reached.
  const routes = (
    [
      asksRecipe.steps.generate,
      'topic-assignment',
      attentionRulesRecipe.step,
    ] as const
  ).map((recipe) => broker.identity(recipe) ?? null);
  if (!routes.at(-1)) return null;
  const cacheKey = digest([
    entry,
    defaultPolicy.version,
    asksRecipe.promptVersion.generate,
    attentionRulesRecipe.promptVersion,
    'topic-assignment-v1',
    routes,
  ]);
  const prior = z
    .strictObject({
      ...evaluationCacheEntry.shape,
      decisions: decisionsSchema.optional(),
    })
    .safeParse(cache[cacheKey]);
  const current = {
    ...signals,
    asks: signals.asks ?? (prior.success ? prior.data.asks : null),
    topics: signals.topics ?? (prior.success ? prior.data.topics : null),
  };
  const saveIntermediate = () => {
    cache[cacheKey] = { asks: current.asks, topics: current.topics };
  };
  if (!current.asks) {
    const localIds = new Map<string, string>();
    const messageIds = new Map<string, string>();
    const convert = (id: string) => {
      const value = stableId(['participant', id]);
      localIds.set(value, id);
      return value;
    };
    const request: RecipeInput = {
      accounts: current.self ? [current.self] : [],
      self: current.self ? convert(current.self) : null,
      manager: current.manager ? convert(current.manager) : null,
      prior: [],
      triggeringReply: null,
      messages: current.messages.map((msg, i) => {
        const messageId = stableId([id, msg.id]);
        messageIds.set(messageId, msg.id);
        return {
          id: messageId,
          version: 1,
          at: i,
          own: msg.own ?? msg.actor?.own ?? false,
          deleted: false,
          text: offlineExcerpt(msg.normalizedMarkdown),
          author: msg.actor ? convert(msg.actor.id) : null,
          participantKind: msg.actor?.kind ?? null,
        };
      }),
    };
    const wire = await broker.run(
      asksRecipe.steps.generate,
      asksPrompt('generate', request),
      generationSchema,
      (value) => validateResult('generate', request, value),
    );
    const generated = admitResult('generate', request, wire);
    if (!generated || !('outstanding' in generated)) return null;
    current.asks = generated.outstanding.map((ask, index) => {
      const introduction = messageIds.get(ask.introducingMessageId)!;
      const requester = current.messages.find(
        ({ id }) => id === introduction,
      )?.actor;
      return {
        id: stableId([id, index, ask.introducingMessageId]),
        kind: ask.kind,
        requester: requester ?? {
          id: localIds.get(ask.askerId)!,
          kind: null,
          own: false,
        },
        since: request.messages.find(
          ({ id }) => id === ask.introducingMessageId,
        )!.at,
        need: ask.text,
        normalizedMarkdown: ask.text,
        introduction: { kind: 'message', id: introduction },
      };
    });
    saveIntermediate();
  }
  if (!current.topics) {
    const roster = entry.topics;
    const assigned = roster.length ? await topicsFor(id, current, roster) : [];
    if (!assigned) return null;
    current.topics = assigned;
    saveIntermediate();
  }
  const input = recipeInput(defaultPolicy, current);
  const cached = prior.success ? prior.data.decisions : undefined;
  const model =
    cached && validMatrix(cached, input)
      ? cached
      : await broker.run(
          attentionRulesRecipe.step,
          prompt(input),
          decisionsSchema,
          (value) => validMatrix(value, input),
        );
  const validated = decisionsSchema.safeParse(model);
  if (!validated.success || !validMatrix(validated.data, input)) return null;
  const decisions = validated.data;
  cache[cacheKey] = { asks: current.asks, topics: current.topics, decisions };
  return { signals: current, decisions };
}
