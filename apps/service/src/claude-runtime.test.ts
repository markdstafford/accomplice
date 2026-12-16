import { expect, test, vi } from 'vitest';
import {
  claudeCandidate,
  claudeRuntime,
  teamOutputLimit,
  subscriptionRecipes,
  type Binding,
  type LanguageTask,
  type Recipe,
  type RuntimeCheck,
} from '@accomplice/ai';
import type { DispatchIdentity, Inference } from './ai-jobs.js';
import {
  ClaudeHandoff,
  type ClaudeCompletion,
  type ClaudeInput,
} from './claude-runtime.js';

const binding: Binding = {
  ...claudeRuntime,
  revision: 2,
  label: 'Fixture Team',
  plan: 'team',
  identity: 'fixture',
  model: claudeCandidate,
};
const contracts = (
  Object.entries(subscriptionRecipes) as [LanguageTask, readonly Recipe[]][]
).flatMap(([task, recipes]) =>
  recipes.map((recipe) => ({
    task,
    recipe,
    limit: teamOutputLimit(task, recipe),
  })),
);
function fixture(
  task: LanguageTask,
  recipe: Recipe,
  answer: ClaudeCompletion = { kind: 'complete', text: '{}' },
) {
  const observation: RuntimeCheck = {
    ...claudeRuntime,
    label: binding.label,
    identity: binding.identity,
    models: [binding.model],
    isolation: true,
    sameContext: true,
    recipes: { [recipe]: { context: 32_768, completion: 16_384 } },
  };
  const submit = vi.fn<(input: ClaudeInput) => Promise<ClaudeCompletion>>(
    async () => answer,
  );
  const countInput = vi.fn<(input: ClaudeInput) => Promise<number>>(
    async () => 120,
  );
  const close = vi.fn();
  const seat = { model: binding.model, observation, submit, countInput, close };
  const runtime = {
    inspect: vi.fn(async () => observation),
    prepare: vi.fn(async () => seat),
  };
  const database = {
    aiInspect: vi.fn(),
    aiBegin: vi.fn(async () => ({
      status: 'dispatch' as const,
      subscriptionExpiresAt: null as number | null,
    })),
  };
  const request: DispatchIdentity = {
    task,
    recipe,
    id: 'call',
    revisionId: 'fixture:0',
    basis: { id: 'basis', input: 'recipe-input', logicalKey: 'logical-key' },
    job: { id: 1, key: 'example', attemptId: 'attempt', lastTriggerSeq: 2 },
  };
  const inference: Extract<Inference, { kind: 'language' }> = {
    kind: 'language',
    prompt: 'invented input',
    jsonSchema: { type: 'object', additionalProperties: false },
  };
  const call = (settings = {}) =>
    new ClaudeHandoff().call(
      database,
      runtime,
      request,
      inference,
      { binding, recipe, generation: 4, check: observation },
      { settings },
      new AbortController().signal,
    );
  return { call, seat, database, runtime, inference };
}

test.each(contracts)(
  'subscription control checks preserve $recipe and $limit completion tokens',
  async ({ task, recipe, limit }) => {
    const f = fixture(task, recipe);
    if (recipe !== 'grouping-pair' && recipe !== 'grouping-split')
      f.inference.outputLimit = limit;
    expect(await f.call()).toMatchObject({
      status: 'response',
      diagnostics: { effectiveOutputLimit: limit },
    });
    const input = f.seat.submit.mock.calls[0]?.[0];
    expect(input).toEqual({
      prompt: expect.stringContaining(JSON.stringify(f.inference.jsonSchema)),
      completionLimit: limit,
      recipe,
    });
    expect(f.seat.countInput).toHaveBeenCalledWith(input);
    expect(f.database.aiBegin).toHaveBeenCalledOnce();
    expect(f.runtime.inspect).not.toHaveBeenCalled();
    expect(f.seat.close).toHaveBeenCalledOnce();
  },
);

test('an incompatible ceiling or rendered size stops before reservation without trimming', async () => {
  const f = fixture('attention', 'unstructured-rules');
  expect(await f.call({ maxOutputTokens: 4096 })).toMatchObject({
    status: 'blocked',
  });
  expect(f.runtime.prepare).not.toHaveBeenCalled();
  f.seat.countInput.mockResolvedValueOnce(28_000);
  expect(await f.call()).toEqual({
    status: 'blocked',
    reason: 'ai-failed-input:logical-key',
  });
  expect(f.database.aiBegin).not.toHaveBeenCalled();
  expect(f.seat.submit).not.toHaveBeenCalled();
});

test('a different seat and a stale admission both send nothing', async () => {
  const f = fixture('conversation-summary', 'summary');
  f.runtime.prepare.mockResolvedValueOnce({
    ...f.seat,
    observation: { ...f.seat.observation, identity: 'other-seat' },
  });
  expect(await f.call()).toMatchObject({
    status: 'failure',
    subscriptionFailure: 'pre-send',
  });
  expect(f.database.aiBegin).not.toHaveBeenCalled();
  const gate = {
    ...f.database,
    aiBegin: vi.fn(async () => ({ status: 'recheck' as const })),
  };
  const replaced = new ClaudeHandoff();
  expect(
    await replaced.call(
      gate,
      f.runtime,
      {
        id: 'call',
        task: 'conversation-summary',
        revisionId: 'fixture:0',
        job: { id: 1, key: 'example', attemptId: 'attempt', lastTriggerSeq: 2 },
      },
      f.inference,
      {
        binding,
        recipe: 'summary',
        generation: 4,
        check: f.seat.observation,
      },
      { settings: {} },
      new AbortController().signal,
    ),
  ).toEqual({ status: 'recheck' });
  expect(f.seat.submit).not.toHaveBeenCalled();
});

test.each([
  'refused',
  'truncated',
  'quota',
  'ambiguous',
  'identity-or-billing',
] as const)(
  'preserves %s evidence without synthetic usage or fallback',
  async (kind) => {
    const f = fixture('conversation-summary', 'summary', { kind });
    const result = await f.call();
    if (kind === 'refused' || kind === 'truncated')
      expect(result).toMatchObject({
        status: 'response',
        body: null,
        tokens: { input: null, output: null },
        diagnostics: {
          invalidOutputReason: kind === 'refused' ? 'refusal' : 'truncated',
        },
      });
    else
      expect(result).toMatchObject({
        status: 'failure',
        subscriptionFailure: kind,
      });
    expect(f.seat.submit).toHaveBeenCalledOnce();
  },
);

test('authorization expiring before handoff proves no submission', async () => {
  const f = fixture('conversation-summary', 'summary');
  f.database.aiBegin.mockResolvedValueOnce({
    status: 'dispatch',
    subscriptionExpiresAt: Date.now() - 1,
  });
  expect(await f.call()).toMatchObject({
    status: 'failure',
    subscriptionFailure: 'withdrawn-before-send',
  });
  expect(f.seat.submit).not.toHaveBeenCalled();
});

test('listing the exact model does not qualify an execution context set to an alias', async () => {
  const f = fixture('conversation-summary', 'summary');
  f.runtime.prepare.mockResolvedValueOnce({ ...f.seat, model: 'haiku' });
  expect(await f.call()).toMatchObject({
    status: 'failure',
    subscriptionFailure: 'pre-send',
  });
  expect(f.database.aiBegin).not.toHaveBeenCalled();
  expect(f.seat.submit).not.toHaveBeenCalled();
});
