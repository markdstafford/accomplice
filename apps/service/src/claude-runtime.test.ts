import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { closeSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
import { expect, test, vi } from 'vitest';
import {
  checkSteps,
  claudeKind,
  type Recipe,
  type SessionAccount,
} from '@accomplice/ai';
import { claudeAdapter } from './ai-adapters.js';
import { broker } from './ai-broker.js';
import { ClaudeFolders } from './claude-folders.js';
import { SendPermits } from './ai-send-permits.js';
import {
  installedClaude,
  type ClaudeCompletion,
  type ClaudeInput,
  type ClaudeRuntime,
  type ClaudeSession,
} from './claude-runtime.js';
import {
  claudeDiagnosticAppender,
  validateClaudeRejection,
  type AppendClaudeRejection,
} from './claude-diagnostics.js';
import { CLAUDE_ANSWER_TIMEOUT_MS } from './claude-deadline.js';
import { claudeContextBytes, framedBytes } from './claude-inspect.js';
import { openPrivateLog } from './settings.js';

vi.mock('node:child_process', async (importOriginal) => {
  const cp = await importOriginal<typeof import('node:child_process')>();
  return { ...cp, fork: vi.fn(cp.fork) };
});

const model = 'claude-haiku-5-5';
const account: SessionAccount = {
  label: 'Fixture account',
  identity: 'fixture',
  models: [model],
};
const recipes = Object.keys(checkSteps) as Recipe[];
/** One call through the real sender, over a scripted database and session. */
function fixture(
  recipe: Recipe,
  answer: ClaudeCompletion = { kind: 'complete', text: '{}' },
) {
  const submit = vi.fn<(input: ClaudeInput) => Promise<ClaudeCompletion>>(
    async () => answer,
  );
  const close = vi.fn();
  const runtime = {
    inspect: vi.fn<ClaudeRuntime['inspect']>(),
    prepare: vi.fn<ClaudeRuntime['prepare']>(
      async (): Promise<ClaudeSession> => ({
        kind: 'matching',
        value: { account, submit, close },
      }),
    ),
  };
  const aiBegin = vi
    .fn<Parameters<typeof broker>[0]['aiBegin']>()
    .mockResolvedValue({ status: 'dispatch' });
  const aiObserveConnection = vi.fn(async () => {});
  const inference = {
    kind: 'language' as const,
    prompt: 'invented input',
    jsonSchema: { type: 'object', additionalProperties: false },
  };
  const call = (
    settings = {},
    {
      otherRuntime,
      append,
    }: {
      otherRuntime?: ClaudeRuntime;
      append?: AppendClaudeRejection;
    } = {},
  ) =>
    broker(
      {
        aiInspect: async () => ({
          status: 'inspect',
          value: {
            revision: {
              id: 'fixture:0',
              profileId: 'fixture',
              revisionNumber: 1,
              name: 'Fixture',
              createdAtMs: 0,
              model,
              settings,
              target: { kind: 'remote', connectionId: 'one' },
              endpointId: null,
              dimension: null,
              localTarget: null,
            },
            nativeSchema: null,
            connection: {
              id: 'one',
              kind: claudeKind,
              binding: 2,
              generation: 4,
              login: 'usual',
              identity: account.identity,
            },
          },
        }),
        aiBegin,
        aiObserveConnection,
      },
      { [claudeKind]: claudeAdapter(otherRuntime ?? runtime, append) },
      new SendPermits(),
    )(
      {
        id: 'call',
        task: checkSteps[recipe].task,
        recipe,
        revisionId: 'fixture:0',
        job: { id: 1, key: 'example', attemptId: 'attempt', lastTriggerSeq: 2 },
        inference,
      },
      new AbortController().signal,
    );
  return {
    call,
    submit,
    close,
    aiBegin,
    aiObserveConnection,
    runtime,
    inference,
  };
}

test.each(recipes)(
  '%s keeps its answer allowance and schema',
  async (recipe) => {
    const f = fixture(recipe);
    const limit = checkSteps[recipe].output;
    expect(await f.call()).toMatchObject({
      status: 'response',
      diagnostics: { effectiveOutputLimit: limit },
    });
    expect(f.submit.mock.calls[0]?.[0]).toEqual({
      prompt: expect.stringContaining(JSON.stringify(f.inference.jsonSchema)),
      completionLimit: limit,
    });
    expect(f.runtime.prepare).toHaveBeenCalledExactlyOnceWith(
      'usual',
      { identity: account.identity, model, limit },
      expect.any(AbortSignal),
    );
    expect(f.aiBegin).toHaveBeenCalledOnce();
    expect(f.runtime.inspect).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalled();
  },
);

test('a smaller ceiling narrows the answer and an oversize request is measured whole', async () => {
  const f = fixture('unstructured-rules');
  expect(await f.call({ maxOutputTokens: 1024 })).toMatchObject({
    diagnostics: { effectiveOutputLimit: 1024 },
  });
  expect(f.aiBegin.mock.lastCall![0].observed).toEqual({
    binding: 2,
    generation: 4,
    keyPresent: true,
  });
  const stop = { status: 'blocked', reason: 'too long' } as const;
  f.aiBegin.mockResolvedValueOnce(stop);
  f.inference.prompt = 'x'.repeat(256 * 1024);
  expect(await f.call()).toEqual(stop);
  expect(f.aiBegin.mock.lastCall![0].observed).toMatchObject({
    tooLarge: true,
  });
  expect(f.submit).toHaveBeenCalledOnce();
  expect(f.close).toHaveBeenCalledTimes(2);
});

test.each([-1, 0, 1])(
  'Claude prepares an inclusive whole-request byte limit (%s)',
  async (offset) => {
    const f = fixture('ask-generation');
    const suffix =
      '\nReturn one complete JSON value without Markdown. Match this schema:\n' +
      JSON.stringify(f.inference.jsonSchema);
    const repair =
      '\nReturn only a complete JSON value matching the requested schema.';
    const allowance = checkSteps['ask-generation'].output;
    const room =
      claudeContextBytes - framedBytes(repair + suffix, allowance) + offset;
    f.inference.prompt =
      'é'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2) + repair;
    if (offset > 0)
      f.aiBegin.mockResolvedValueOnce({
        status: 'blocked',
        reason: 'too long',
      });
    await f.call();
    expect(f.aiBegin.mock.lastCall![0].observed.tooLarge ?? false).toBe(
      offset > 0,
    );
    expect(f.submit).toHaveBeenCalledTimes(offset > 0 ? 0 : 1);
  },
);

test('explicit subscription length rejection keeps confirmed handoff', async () => {
  const f = fixture('properties', { kind: 'input-too-long' });
  expect(await f.call()).toMatchObject({
    status: 'failure',
    diagnostics: {
      failureClass: 'request-rejected',
      inferenceFailure: 'input-too-long',
    },
    delivery: { handoff: 'confirmed' },
  });
});

test('a different seat and a stale admission both send nothing', async () => {
  const f = fixture('properties');
  f.runtime.prepare.mockResolvedValueOnce({
    kind: 'matching',
    value: {
      account: { ...account, identity: 'other-seat' },
      submit: f.submit,
      close: f.close,
    },
  });
  expect(await f.call()).toEqual({ status: 'recheck' });
  expect(f.aiObserveConnection).toHaveBeenCalledExactlyOnceWith({
    id: 'one',
    generation: 4,
    value: { kind: 'incompatible', reason: 'account-changed' },
  });
  expect(f.aiBegin).not.toHaveBeenCalled();
  f.aiBegin.mockResolvedValueOnce({ status: 'recheck' });
  expect(await f.call()).toEqual({ status: 'recheck' });
  expect(f.submit).not.toHaveBeenCalled();
});

test('a missing model reports the account it was missing from', async () => {
  const f = fixture('properties');
  const value = { ...account, models: ['claude-sonnet-5-6'] };
  f.runtime.prepare.mockResolvedValueOnce({ kind: 'model-unavailable', value });
  expect(await f.call()).toEqual({ status: 'recheck' });
  expect(f.aiObserveConnection).toHaveBeenCalledExactlyOnceWith({
    id: 'one',
    generation: 4,
    value: { kind: 'matching', value },
  });
  expect(f.aiBegin).not.toHaveBeenCalled();
});

test.each([
  ['refused', { invalidOutputReason: 'refusal' }, 'confirmed'],
  ['truncated', { invalidOutputReason: 'truncated' }, 'confirmed'],
  ['quota', { failureClass: 'quota' }, 'confirmed'],
  ['ambiguous', { failureClass: 'network' }, 'indeterminate'],
  ['identity-or-billing', { failureClass: 'network' }, 'indeterminate'],
] as const)(
  'preserves %s evidence without synthetic usage or fallback',
  async (kind, diagnostics, handoff) => {
    const f = fixture('properties', { kind });
    const result = await f.call();
    const answered = kind === 'refused' || kind === 'truncated';
    expect(result).toMatchObject({
      status: answered ? 'response' : 'failure',
      diagnostics,
      delivery: { handoff },
      ...(answered && { body: null, tokens: { input: null, output: null } }),
    });
    expect('review' in result).toBe(kind === 'identity-or-billing');
    expect(f.submit).toHaveBeenCalledOnce();
  },
);

test('a session that is gone before the prompt leaves reports nothing sent', async () => {
  const f = fixture('properties', { kind: 'pre-send' });
  expect(await f.call()).toEqual({ status: 'withdrawn', unavailable: true });
});

test.each([
  [80_000, 'response'],
  [91_000, 'failure'],
] as const)(
  'a Claude answer at %s ms respects the absolute cutoff',
  async (delivery, status) => {
    vi.useFakeTimers();
    try {
      const f = fixture('properties');
      f.submit.mockImplementationOnce(
        async () =>
          new Promise((resolve) => {
            setTimeout(
              () => resolve({ kind: 'complete', text: '{}' }),
              delivery,
            );
          }),
      );
      const answer = f.call();
      await vi.advanceTimersByTimeAsync(delivery);
      expect(await answer).toMatchObject({ status });
      expect(f.submit).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  },
);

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
  review: true,
  delivery: { handoff: 'confirmed' },
  diagnostics: expect.objectContaining({ failureClass: 'network' }),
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
  const f = fixture('properties', {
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
  const f = fixture('properties', {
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
      const f = fixture('properties', {
        kind: rejection.kind,
        diagnostic: record,
      });
      expect(await f.call({}, { append })).toEqual({
        ...outcome,
        delivery: { handoff: 'indeterminate' },
      });
      await nextImmediate();
      if (handoffObserved === true) expect(append).not.toHaveBeenCalled();
      else {
        expect(append).toHaveBeenCalledExactlyOnceWith(record);
        expect(append.mock.calls[0]?.[0]).not.toBe(record);
        expect(await readFile(path, 'utf8')).toBe(
          JSON.stringify({
            event: 'claude-runtime-rejection',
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
    const f = fixture('properties', rejection);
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
    const f = fixture('properties', rejection);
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
              event: 'claude-runtime-rejection',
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

test('an injected reply arriving after the answer cutoff cannot emit a diagnostic', async () => {
  vi.useFakeTimers();
  try {
    const append = vi.fn();
    const f = fixture('properties');
    const entered = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<ClaudeCompletion>();
    f.submit.mockImplementationOnce(() => {
      entered.resolve();
      return reply.promise;
    });
    const result = f.call({}, { append });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(CLAUDE_ANSWER_TIMEOUT_MS);
    reply.resolve(rejection);
    expect(await result).toMatchObject({ status: 'failure', review: true });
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
    const f = fixture('properties');
    vi.mocked(fork).mockImplementation((_, __, options) => {
      const child = actual.fork(
        new URL('./claude-private-worker.test-support.mjs', import.meta.url),
        [mode, JSON.stringify(account)],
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
      const otherRuntime = installedClaude(
        directory,
        directory,
        undefined,
        null,
      );
      await new ClaudeFolders(directory).create('usual');
      const append = vi.fn(claudeDiagnosticAppender(() => fd));
      expect(
        await otherRuntime.inspect('usual', new AbortController().signal),
      ).toEqual({ kind: 'matching', value: account });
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
            event: 'claude-runtime-rejection',
            ...record,
          }) + '\n',
        );
      } else {
        if (mode === 'lost' || mode === 'quota')
          expect(result).toEqual({
            status: 'failure',
            finishedAtMs: expect.any(Number),
            diagnostics: expect.objectContaining({
              failureClass: mode === 'lost' ? 'network' : 'quota',
            }),
            delivery: {
              handoff: mode === 'lost' ? 'indeterminate' : 'confirmed',
            },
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

test('a folder stays until the last session that uses it has ended', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-ipc-'));
  const { fork: realFork } =
    await vi.importActual<typeof import('node:child_process')>(
      'node:child_process',
    );
  vi.mocked(fork).mockImplementation((_, __, options) =>
    realFork(
      new URL('./claude-private-worker.test-support.mjs', import.meta.url),
      ['quota', JSON.stringify(account)],
      options,
    ),
  );
  try {
    const folders = new ClaudeFolders(directory);
    await folders.create('usual');
    const { prepare, logins } = installedClaude(
      directory,
      directory,
      undefined,
      null,
    );
    const { signal } = new AbortController();
    const session = await prepare(
      'usual',
      { identity: account.identity, model, limit: 4096 },
      signal,
    );
    if (session.kind !== 'matching') throw new Error('Expected a session');
    let settled = false;
    const forgotten = logins.forget('usual', signal).finally(() => {
      settled = true;
    });
    // This directory has no Claude Code, so it cannot sign out.
    await nextImmediate();
    expect(settled).toBe(false);
    session.value.close();
    expect(await forgotten).toBe(false);
    expect(await folders.config('usual')).toBeDefined();
  } finally {
    vi.mocked(fork).mockReset();
    await rm(directory, { recursive: true, force: true });
  }
});
