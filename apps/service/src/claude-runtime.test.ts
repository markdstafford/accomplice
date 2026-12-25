import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { closeSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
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
  installedClaude,
  type ClaudeCompletion,
  type ClaudeInput,
  type ClaudeRuntime,
} from './claude-runtime.js';
import {
  claudeDiagnosticAppender,
  validateClaudeRejection,
  type AppendClaudeRejection,
} from './claude-diagnostics.js';
import { openPrivateLog } from './settings.js';

vi.mock('node:child_process', async (importOriginal) => {
  const cp = await importOriginal<typeof import('node:child_process')>();
  return { ...cp, fork: vi.fn(cp.fork) };
});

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
  const call = (
    settings = {},
    {
      otherRuntime,
      append,
      signal = new AbortController().signal,
    }: {
      otherRuntime?: ClaudeRuntime;
      append?: AppendClaudeRejection;
      signal?: AbortSignal;
    } = {},
  ) =>
    new ClaudeHandoff(append).call(
      database,
      otherRuntime ?? runtime,
      request,
      inference,
      { binding, recipe, generation: 4, check: observation },
      { settings },
      signal,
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
  expect(await f.call()).toMatchObject({
    status: 'failure',
    subscriptionFailure: 'input-too-long',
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
    subscriptionFailure: 'identity-or-billing',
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

test.each([
  [80_000, null, 'response'],
  [91_000, null, 'failure'],
  [80_000, 79_000, 'failure'],
] as const)(
  'Team answer at %s ms respects the absolute cutoff, including expiry %s',
  async (delivery, permit, status) => {
    vi.useFakeTimers();
    try {
      const f = fixture('conversation-summary', 'summary');
      f.seat.submit.mockImplementationOnce(
        async () =>
          new Promise((resolve) => {
            setTimeout(
              () => resolve({ kind: 'complete', text: '{}' }),
              delivery,
            );
          }),
      );
      if (permit !== null)
        f.database.aiBegin.mockResolvedValueOnce({
          status: 'dispatch',
          subscriptionExpiresAt: Date.now() + permit,
        });
      const answer = f.call();
      await vi.advanceTimersByTimeAsync(delivery);
      expect(await answer).toMatchObject({ status });
      expect(f.seat.submit).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  },
);

test('listing the exact model does not qualify an execution context set to an alias', async () => {
  const f = fixture('conversation-summary', 'summary');
  f.runtime.prepare.mockResolvedValueOnce({ ...f.seat, model: 'haiku' });
  expect(await f.call()).toMatchObject({
    status: 'failure',
    subscriptionFailure: 'identity-or-billing',
  });
  expect(f.database.aiBegin).not.toHaveBeenCalled();
  expect(f.seat.submit).not.toHaveBeenCalled();
});

const diagnostic = {
  reasonCode: 'assistant-error',
  stage: 'assistant',
  handoffObserved: true,
  observedStreamStarts: 1,
} as const;
const oldInitDiagnostic = {
  reasonCode: 'invalid-init',
  stage: 'init',
  handoffObserved: true,
  observedStreamStarts: 0,
} as const;
const initDiagnostic = {
  ...oldInitDiagnostic,
  initCheckCodes: ['model'],
} as const;
const rejection = {
  kind: 'identity-or-billing',
  handedOff: true,
  diagnostic,
} as const;
const outcome = {
  status: 'failure',
  subscriptionFailure: 'identity-or-billing',
  subscriptionGeneration: 4,
  teamHandoff: 'confirmed',
  finishedAtMs: expect.any(Number),
};
const nextImmediate = () => new Promise<void>((done) => setImmediate(done));

test.each<[string, unknown]>([
  ['absent', undefined],
  ['array', [diagnostic]],
  ['null', null],
  [
    'missing',
    {
      reasonCode: 'assistant-error',
      stage: 'assistant',
      handoffObserved: true,
    },
  ],
  [
    'extra',
    { ...diagnostic, arbitraryProviderField: 'invented-provider-secret' },
  ],
  ['symbol key', { ...diagnostic, [Symbol()]: 'invented-provider-secret' }],
  ['inherited fields', Object.create(diagnostic)],
  ['code', { ...diagnostic, reasonCode: 'authentication_failed' }],
  ['stage', { ...diagnostic, stage: 'init' }],
  ['contradictory handoff', { ...diagnostic, handoffObserved: false }],
  ['null known handoff', { ...diagnostic, handoffObserved: null }],
  ['coercible handoff', { ...diagnostic, handoffObserved: 'true' }],
  ['coercible count', { ...diagnostic, observedStreamStarts: '1' }],
  ['negative count', { ...diagnostic, observedStreamStarts: -1 }],
  ['fractional count', { ...diagnostic, observedStreamStarts: 1.5 }],
  [
    'unsafe count',
    { ...diagnostic, observedStreamStarts: Number.MAX_SAFE_INTEGER + 1 },
  ],
  ['non-finite count', { ...diagnostic, observedStreamStarts: Infinity }],
  ['old init record', oldInitDiagnostic],
  ['missing init detail', { ...initDiagnostic, initCheckCodes: undefined }],
  ['extra init key', { ...initDiagnostic, arbitraryProviderField: true }],
  ['wrong init stage', { ...initDiagnostic, stage: 'session' }],
  ['non-init reason with detail', { ...diagnostic, initCheckCodes: ['model'] }],
  ...(
    [
      ['string', 'model'],
      ['array-like object', { 0: 'model', length: 1 }],
      ['empty', []],
      ['oversized', Array.from({ length: 11 }, () => 'model')],
      ['unknown code', ['invented-diagnostic-code-secret']],
      ['non-string code', [1]],
      ['object code', [{ code: 'model' }]],
      ['hole', Object.assign(new Array(2), { 0: 'model' })],
      [
        'hole with extra property',
        Object.assign(new Array(2), { 0: 'model', extra: true }),
      ],
      ['extra list property', Object.assign(['model'], { extra: true })],
      ['extra list symbol', Object.assign(['model'], { [Symbol()]: true })],
      ['duplicate code', ['model', 'model']],
      ['wrong order', ['tools', 'model']],
    ] satisfies [string, unknown][]
  ).map(([label, list]): [string, unknown] => [
    label,
    { ...initDiagnostic, initCheckCodes: list },
  ]),
  [
    'throwing metadata',
    {
      ...diagnostic,
      get stage() {
        throw new Error('invented-getter-secret');
      },
    },
  ],
])('drops %s metadata without changing the outcome', async (_, metadata) => {
  const f = fixture('conversation-summary', 'summary', {
    ...rejection,
    diagnostic: metadata,
  } as ClaudeCompletion);
  const append = vi.fn();
  expect(await f.call({}, { append })).toEqual(outcome);
  await nextImmediate();
  expect(append).not.toHaveBeenCalled();
});

test('init detail is bounded before any elements are read', () => {
  const list = new Array(11);
  const read = vi.fn(() => 'model');
  Object.defineProperty(list, 0, { get: read });
  expect(
    validateClaudeRejection({ ...initDiagnostic, initCheckCodes: list }, true),
  ).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

test('the parent copies a canonical init list before scheduling the append', async () => {
  const list = ['session-id', 'model', 'duplicate-init'] as const;
  const metadata = { ...initDiagnostic, initCheckCodes: list };
  const append = vi.fn();
  const f = fixture('conversation-summary', 'summary', {
    ...rejection,
    diagnostic: metadata,
  });
  expect(await f.call({}, { append })).toEqual(outcome);
  await nextImmediate();
  expect(append).toHaveBeenCalledExactlyOnceWith(metadata);
  expect(append.mock.calls[0]?.[0].initCheckCodes).not.toBe(list);
});

test('an unknown marker requires explicit null, and null survives serialization', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-log-'));
  const path = join(directory, 'service.log');
  const fd = openPrivateLog(path);
  try {
    const append = vi.fn(claudeDiagnosticAppender(() => fd));
    for (const handoffObserved of [true, null] as const) {
      const record = {
        ...diagnostic,
        handoffObserved,
        observedStreamStarts: null,
      };
      const f = fixture('conversation-summary', 'summary', {
        kind: rejection.kind,
        diagnostic: record,
      });
      expect(await f.call({}, { append })).toEqual({
        ...outcome,
        teamHandoff: 'indeterminate',
      });
      await nextImmediate();
      if (handoffObserved === true) expect(append).not.toHaveBeenCalled();
      else {
        expect(append).toHaveBeenCalledExactlyOnceWith(record);
        expect(append.mock.calls[0]?.[0]).not.toBe(record);
        expect(await readFile(path, 'utf8')).toBe(
          JSON.stringify({
            event: 'claude-team-runtime-rejection',
            ...record,
          }) + '\n',
        );
      }
    }
  } finally {
    closeSync(fd);
    await rm(directory, { recursive: true, force: true });
  }
});

test.each(['throw', 'reject', 'pending', 'absent'] as const)(
  'an appender that is %s does not delay or revise the result',
  async (mode) => {
    const append = vi.fn(() => {
      const error = new Error('invented-sink-exception-secret');
      if (mode === 'throw') throw error;
      if (mode === 'reject') return Promise.reject(error);
      return new Promise<void>(() => {});
    });
    const f = fixture('conversation-summary', 'summary', rejection);
    expect(await f.call({}, mode === 'absent' ? {} : { append })).toEqual(
      outcome,
    );
    expect(append).not.toHaveBeenCalled();
    await nextImmediate();
    expect(append).toHaveBeenCalledTimes(mode === 'absent' ? 0 : 1);
  },
);

test('the queued append looks up the live descriptor instead of retaining it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-log-'));
  const path = join(directory, 'service.log');
  const fd = openPrivateLog(path);
  let liveFd: number | undefined = fd;
  try {
    const append = claudeDiagnosticAppender(() => liveFd);
    const f = fixture('conversation-summary', 'summary', rejection);
    expect(await f.call({}, { append })).toEqual(outcome);
    liveFd = undefined;
    await nextImmediate();
    expect(await readFile(path, 'utf8')).toBe('');
    // A real write error must not be thrown or fall back.
    expect(() => claudeDiagnosticAppender(() => -1)(diagnostic)).not.toThrow();
  } finally {
    closeSync(fd);
    await rm(directory, { recursive: true, force: true });
  }
});

test('serialization projects fixed fields and copies a checked init list', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-log-'));
  const path = join(directory, 'service.log');
  const fd = openPrivateLog(path);
  try {
    const record = {
      ...diagnostic,
      arbitraryProviderField: 'invented-sink-secret',
    };
    const append = claudeDiagnosticAppender(() => fd);
    const initCheckCodes = ['model'] as const;
    Object.setPrototypeOf(initCheckCodes, {
      toJSON: () => ['invented-array-json-secret'],
    });
    await append(record);
    await append({ ...initDiagnostic, initCheckCodes });
    await append({ ...initDiagnostic, initCheckCodes: ['model', 'model'] });
    const log = await readFile(path, 'utf8');
    expect(/invented-[\w-]+-secret|arbitraryProviderField/.test(log)).toBe(
      false,
    );
    expect(log).toBe(
      [diagnostic, initDiagnostic]
        .map(
          (fields) =>
            JSON.stringify({
              event: 'claude-team-runtime-rejection',
              ...fields,
            }) + '\n',
        )
        .join(''),
    );
  } finally {
    closeSync(fd);
    await rm(directory, { recursive: true, force: true });
  }
});

test('an injected reply arriving after permit expiry cannot emit a diagnostic', async () => {
  vi.useFakeTimers();
  try {
    const append = vi.fn();
    const f = fixture('conversation-summary', 'summary');
    const entered = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<ClaudeCompletion>();
    f.database.aiBegin.mockResolvedValueOnce({
      status: 'dispatch',
      subscriptionExpiresAt: Date.now() + 1000,
    });
    f.seat.submit.mockImplementationOnce(() => {
      entered.resolve();
      return reply.promise;
    });
    const result = f.call({}, { append });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(1000);
    reply.resolve(rejection);
    expect(await result).toEqual(outcome);
    await vi.runAllTimersAsync();
    expect(append).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  'rejected',
  'init-valid',
  'init-absent',
  'init-malformed',
  'init-throw-access',
  'init-throw-projection',
  'forged-init',
  'quota',
  'lost',
] as const)(
  'the private worker handles a %s submit over the real IPC transport',
  async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), 'claude-ipc-'));
    const path = join(directory, 'service.log');
    const fd = openPrivateLog(path);
    const actual =
      await vi.importActual<typeof import('node:child_process')>(
        'node:child_process',
      );
    const children: ChildProcess[] = [];
    const exits: Promise<unknown[]>[] = [];
    let stdout = '',
      stderr = '';
    const replies: unknown[] = [];
    const f = fixture('conversation-summary', 'summary');
    vi.mocked(fork).mockImplementation((_, __, options) => {
      const child = actual.fork(
        new URL('./claude-private-worker.test-support.mjs', import.meta.url),
        [mode, JSON.stringify(f.seat.observation)],
        { ...options, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
      );
      child.on('message', (reply) => replies.push(reply));
      child.stdout!.on('data', (chunk) => (stdout += String(chunk)));
      child.stderr!.on('data', (chunk) => (stderr += String(chunk)));
      children.push(child);
      // Node 26 may omit 'close' after a parent-initiated IPC disconnect.
      exits.push(
        Promise.all([
          once(child, 'exit'),
          finished(child.stdout!),
          finished(child.stderr!),
        ]).then(([exit]) => exit),
      );
      return child;
    });
    try {
      const otherRuntime = installedClaude(directory, directory);
      const append = vi.fn(claudeDiagnosticAppender(() => fd));
      expect(await otherRuntime.inspect()).toEqual(f.seat.observation);
      expect(append).not.toHaveBeenCalled();
      const result = await f.call({}, { otherRuntime, append });
      expect(await Promise.all(exits)).toEqual([
        [0, null],
        [0, null],
      ]);
      await nextImmediate();
      expect(stdout === '' && stderr === '').toBe(true);
      const log = await readFile(path, 'utf8');
      expect(
        /invented-ipc[\w-]*-secret|arbitraryProviderField/.test(
          JSON.stringify(replies) + log + stdout + stderr,
        ),
      ).toBe(false);
      if (mode === 'rejected' || mode === 'init-valid') {
        const record = mode === 'rejected' ? diagnostic : initDiagnostic;
        expect(replies.at(-1)).toEqual({ ...rejection, diagnostic: record });
        expect(result).toEqual(outcome);
        expect(append).toHaveBeenCalledExactlyOnceWith(record);
        expect(log).toBe(
          JSON.stringify({
            event: 'claude-team-runtime-rejection',
            ...record,
          }) + '\n',
        );
      } else {
        if (mode === 'lost' || mode === 'quota')
          expect(result).toEqual({
            ...outcome,
            subscriptionFailure: mode === 'lost' ? 'ambiguous' : 'quota',
            teamHandoff: mode === 'lost' ? 'indeterminate' : 'confirmed',
          });
        else {
          expect(replies.at(-1)).toEqual({
            kind: rejection.kind,
            handedOff: true,
            ...(mode === 'forged-init' && { diagnostic: oldInitDiagnostic }),
          });
          expect(result).toEqual(outcome);
        }
        expect(append).not.toHaveBeenCalled();
        expect(log).toBe('');
      }
    } finally {
      vi.mocked(fork).mockReset();
      for (const child of children)
        if (child.exitCode === null && child.signalCode === null)
          child.kill('SIGKILL');
      closeSync(fd);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
