import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  teamOutputLimit,
  sameRuntime,
  type Binding,
  type RuntimeCheck,
  type Recipe,
  type Tokens,
} from '@accomplice/ai';
import type { CallResult, DispatchIdentity, Inference } from './ai-jobs.js';
import type { DispatchDatabase } from './ai-broker.js';
import { claudeAnswerCutoff } from './claude-deadline.js';
import {
  validateClaudeRejection,
  type AppendClaudeRejection,
  type ClaudeRejectionDiagnostic,
} from './claude-diagnostics.js';
import {
  checkedClaudeSession,
  framedTokensUpperBound,
  type ClaudeBoundary,
  type ClaudeCommand,
} from './claude-inspect.js';

export type ClaudeInput = {
  prompt: string;
  completionLimit: number;
  recipe: Recipe;
};
type Reported = {
  tokens?: Partial<Tokens>;
  continuation?: boolean;
  listPriceEligible?: boolean;
};
export type ClaudeCompletion =
  | ({ kind: 'complete'; text: string } & Reported)
  | ({ kind: 'refused' | 'truncated' } & Reported)
  | {
      kind: 'quota' | 'pre-send' | 'ambiguous';
      handedOff?: boolean;
    }
  | {
      kind: 'identity-or-billing';
      handedOff?: boolean;
      diagnostic?: ClaudeRejectionDiagnostic;
    };

export interface ClaudeSeat {
  observation: RuntimeCheck;
  /** Exact model on this execution context, not merely in the model list. */
  model: string;
  countInput(input: ClaudeInput): Promise<number>;
  /** Starts one submission without switching or reopening the context. */
  submit(
    input: ClaudeInput,
    signal: AbortSignal,
    expiresAt?: number,
  ): Promise<ClaudeCompletion>;
  close(): void;
}
export interface ClaudeRuntime {
  inspect(): Promise<RuntimeCheck | null>;
  prepare(
    binding: Binding,
    signal: AbortSignal,
    recipe: Recipe,
    limit: number,
  ): Promise<ClaudeSeat | null>;
  inspectSession?(): Promise<ClaudeSessionResult<RuntimeCheck>>;
  prepareSession?(
    ...args: Parameters<ClaudeRuntime['prepare']>
  ): Promise<ClaudeSessionResult<ClaudeSeat>>;
}

export type ClaudeSessionResult<T> =
  | { kind: 'matching'; value: T }
  | { kind: 'incompatible' }
  | { kind: 'unavailable' };

const unavailable = { kind: 'unavailable' } as const;

export function installedClaude(
  home: string,
  tempParent: string,
  boundary?: ClaudeBoundary,
): ClaudeRuntime {
  type Expected = NonNullable<
    Extract<ClaudeCommand, { action: 'prepare' }>['expected']
  >;
  async function open(
    signal: AbortSignal,
    expected?: Expected,
  ): Promise<ClaudeSessionResult<ClaudeSeat>> {
    if (boundary) {
      let incompatible = false;
      const seat = await checkedClaudeSession(
        home,
        tempParent,
        signal,
        expected,
        boundary,
        () => {
          incompatible = true;
        },
      );
      return seat
        ? { kind: 'matching', value: seat }
        : incompatible
          ? { kind: 'incompatible' }
          : unavailable;
    }
    const cwd = await mkdtemp(join(tempParent, 'accomplice-claude-control-'));
    const child = fork(
      fileURLToPath(new URL('./claude-inspect.js', import.meta.url)),
      ['--private-claude-worker'],
      {
        cwd,
        env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: cwd },
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    );
    let closed = false;
    const cleanup = () =>
      void rm(cwd, { recursive: true, force: true }).catch(() => {});
    child.on('error', () => {
      close();
      cleanup();
    });
    child.once('exit', cleanup);
    const close = () => {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', close);
      if (child.connected) child.disconnect();
      const kill = setTimeout(() => child.kill('SIGKILL'), 500);
      kill.unref();
    };
    signal.addEventListener('abort', close, { once: true });

    function exchange<T>(
      command: ClaudeCommand,
      deadline: AbortSignal,
    ): Promise<T | null> {
      if (closed || deadline.aborted) return Promise.resolve(null);
      return new Promise((resolve) => {
        const lost = () => finish(null);
        const finish = (message: unknown) => {
          child.off('message', finish);
          child.off('exit', lost);
          child.off('disconnect', lost);
          deadline.removeEventListener('abort', lost);
          resolve(message as T | null);
        };
        child.once('message', finish);
        child.once('exit', lost);
        child.once('disconnect', lost);
        deadline.addEventListener('abort', lost, { once: true });
        child.send(command, (error) => {
          if (error) lost();
        });
      });
    }
    try {
      const prepared = await exchange<
        | {
            observation: RuntimeCheck;
            model: string;
          }
        | { kind: 'incompatible' }
      >(
        { action: 'prepare', ...(expected && { expected }) },
        AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      );
      if (!prepared) {
        close();
        return unavailable;
      }
      if ('kind' in prepared) {
        close();
        return { kind: 'incompatible' };
      }
      let submitted = false;
      const seat: ClaudeSeat = {
        ...prepared,
        async countInput(input) {
          return framedTokensUpperBound(input.prompt);
        },
        async submit(input, active, expiresAt = Infinity) {
          if (submitted || closed || active.aborted || expiresAt <= Date.now())
            return { kind: 'pre-send' };
          const answerBy = claudeAnswerCutoff(expiresAt);
          submitted = true;
          try {
            return (
              (await exchange<ClaudeCompletion>(
                {
                  action: 'submit',
                  input,
                  expiresAt: answerBy,
                },
                AbortSignal.any([
                  active,
                  AbortSignal.timeout(Math.max(0, answerBy - Date.now())),
                ]),
              )) ?? { kind: 'ambiguous' }
            );
          } finally {
            close();
          }
        },
        close,
      };
      return { kind: 'matching', value: seat };
    } catch {
      close();
      return unavailable;
    }
  }
  const inspectSession = async (): Promise<
    ClaudeSessionResult<RuntimeCheck>
  > => {
    const prepared = await open(new AbortController().signal);
    if (prepared.kind !== 'matching') return prepared;
    const seat = prepared.value;
    try {
      return { kind: 'matching', value: seat.observation };
    } finally {
      seat.close();
    }
  };
  const prepareSession = (
    binding: Binding,
    signal: AbortSignal,
    recipe: Recipe,
    limit: number,
  ) => open(signal, { binding, recipe, limit });
  return {
    inspectSession,
    prepareSession,
    async inspect() {
      const result = await inspectSession();
      return result.kind === 'matching' ? result.value : null;
    },
    async prepare(...args) {
      const result = await prepareSession(...args);
      return result.kind === 'matching' ? result.value : null;
    },
  };
}

export class ClaudeHandoff {
  #tail: Promise<void> = Promise.resolve();
  readonly #active = new Map<
    AbortController,
    { generation: number; task: string; profileId?: string }
  >();
  #closedGeneration = -1;

  constructor(private readonly appendDiagnostic?: AppendClaudeRejection) {}

  #recordRejection(metadata: () => unknown, handedOff: unknown): void {
    const append = this.appendDiagnostic;
    if (!append) return;
    try {
      const record = validateClaudeRejection(metadata(), handedOff);
      if (record)
        setImmediate(() => {
          void Promise.resolve()
            .then(() => append(record))
            .catch(() => {});
        });
    } catch {
      // A malformed injected reply cannot affect the original outcome.
    }
  }

  /** Serialize writer configuration commits with final admission and handoff,
   * not preparation, inference, or database transactions across I/O. */
  serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(fn);
    this.#tail = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  cancel(scope?: { task?: string; profileId?: string }) {
    for (const [active, permit] of this.#active)
      if (
        !scope ||
        (scope.task && permit.task === scope.task) ||
        (scope.profileId && permit.profileId === scope.profileId)
      )
        active.abort();
  }

  async call(
    database: DispatchDatabase,
    runtime: ClaudeRuntime,
    request: DispatchIdentity,
    inference: Inference,
    check: {
      binding: Binding;
      generation: number;
      check: RuntimeCheck;
      recipe: Recipe;
    },
    revision: { settings: object; profileId?: string },
    signal: AbortSignal,
  ): Promise<CallResult> {
    if (
      request.task === 'embedding' ||
      inference.kind !== 'language' ||
      request.probe
    )
      return { status: 'stopped' };
    const stopped: CallResult = {
      status: 'blocked',
      reason: 'needs-setup:route:' + request.task,
    };
    const limit = teamOutputLimit(request.task, check.recipe);
    if (inference.outputLimit !== undefined && inference.outputLimit !== limit)
      return stopped;
    const explicit =
      'maxOutputTokens' in revision.settings
        ? revision.settings.maxOutputTokens
        : undefined;
    if (explicit !== undefined && explicit !== limit) return stopped;
    const capability = check.check.recipes[check.recipe];
    if (!capability || capability.completion < limit) return stopped;
    const input = {
      prompt:
        inference.prompt +
        '\nReturn one complete JSON value without Markdown. Match this schema:\n' +
        JSON.stringify(inference.jsonSchema),
      completionLimit: limit,
      recipe: check.recipe,
    };
    const failed = (
      subscriptionFailure: NonNullable<
        Extract<CallResult, { status: 'failure' }>['subscriptionFailure']
      >,
    ): CallResult => {
      if (subscriptionFailure === 'identity-or-billing') {
        this.#closedGeneration = Math.max(
          this.#closedGeneration,
          check.generation,
        );
        for (const [active, permit] of this.#active)
          if (permit.generation <= check.generation) active.abort();
      }
      return {
        status: 'failure',
        subscriptionFailure,
        subscriptionGeneration: check.generation,
        finishedAtMs: Date.now(),
      };
    };
    const args = [check.binding, signal, check.recipe, limit] as const;
    const prepared = await (
      runtime.prepareSession?.(...args) ??
      runtime
        .prepare(...args)
        .then((seat): ClaudeSessionResult<ClaudeSeat> =>
          seat ? { kind: 'matching', value: seat } : unavailable,
        )
    ).catch(() => unavailable);
    const seat = prepared.kind === 'matching' ? prepared.value : null;
    const close = () => {
      try {
        seat?.close();
      } catch {
        /* A close error cannot rewrite the observed outcome. */
      }
    };
    if (signal.aborted) {
      close();
      return { status: 'stopped' };
    }
    if (!seat)
      return failed(
        prepared.kind === 'incompatible' ? 'identity-or-billing' : 'pre-send',
      );
    const abort = new AbortController();
    const abortSignal = AbortSignal.any([signal, abort.signal]);
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (
        seat.model !== check.binding.model ||
        !sameRuntime(check.binding, seat.observation) ||
        JSON.stringify(seat.observation) !== JSON.stringify(check.check)
      )
        return failed('identity-or-billing');
      const size = await seat.countInput(input).catch(() => NaN);
      if (!Number.isSafeInteger(size) || size < 1) return failed('pre-send');
      if (size + limit > capability.context) return failed('input-too-long');
      const handed = await this.serialize(async () => {
        if (abortSignal.aborted)
          return { stop: { status: 'stopped' } as CallResult };
        if (check.generation <= this.#closedGeneration)
          return { stop: stopped };
        const admission = await database.aiBegin({
          request,
          observed: {
            endpointVersion: 0,
            credentialVersion: null,
            keyPresent: false,
            subscription: {
              binding: check.binding.revision,
              generation: check.generation,
              check: seat.observation,
            },
          },
        });
        if (admission.status === 'inspect')
          throw new Error('Invalid subscription admission');
        if (admission.status !== 'dispatch') return { stop: admission };
        if (
          abortSignal.aborted ||
          check.generation <= this.#closedGeneration ||
          admission.subscriptionExpiresAt === undefined ||
          (admission.subscriptionExpiresAt !== null &&
            admission.subscriptionExpiresAt <= Date.now())
        )
          return { stop: failed('withdrawn-before-send') };
        const permitExpiry = admission.subscriptionExpiresAt ?? Infinity;
        const expiry = claudeAnswerCutoff(permitExpiry);
        expiryTimer = setTimeout(
          () => abort.abort(),
          Math.max(0, expiry - Date.now()),
        );
        this.#active.set(abort, {
          generation: check.generation,
          task: request.task,
          ...(revision.profileId && { profileId: revision.profileId }),
        });
        // Do not await inference in the handoff lock.
        try {
          return {
            expiry,
            answerLimited: expiry < permitExpiry,
            completion: seat
              .submit(input, abortSignal, expiry)
              .catch((): ClaudeCompletion => ({ kind: 'ambiguous' })),
          };
        } catch {
          return { stop: failed('ambiguous') };
        }
      });
      if ('stop' in handed && handed.stop) return handed.stop;
      const result = await handed.completion!;
      if (!result || typeof result !== 'object') return failed('ambiguous');
      if (
        Date.now() >= handed.expiry! &&
        result.kind !== 'pre-send' &&
        result.kind !== 'identity-or-billing' &&
        result.kind !== 'quota'
      ) {
        return {
          ...failed(handed.answerLimited ? 'timeout' : 'ambiguous'),
          teamHandoff:
            'handedOff' in result && result.handedOff === false
              ? 'not-sent'
              : result.kind === 'ambiguous' && result.handedOff !== true
                ? 'indeterminate'
                : 'confirmed',
        } as CallResult;
      }
      if (
        result.kind === 'ambiguous' ||
        result.kind === 'identity-or-billing' ||
        result.kind === 'quota' ||
        result.kind === 'pre-send'
      ) {
        const { kind } = result;
        // Only affirmative identity/billing evidence closes the generation.
        const recordRejection =
          kind === 'identity-or-billing' &&
          !abortSignal.aborted &&
          Date.now() < handed.expiry!;
        const failure = failed(kind);
        const { handedOff } = result;
        const outcome = {
          ...failure,
          teamHandoff:
            handedOff === true || kind === 'quota'
              ? 'confirmed'
              : kind === 'pre-send' || handedOff === false
                ? 'not-sent'
                : 'indeterminate',
        } as CallResult;
        if (recordRejection)
          this.#recordRejection(() => result.diagnostic, handedOff);
        return outcome;
      }
      if (
        result.kind !== 'refused' &&
        result.kind !== 'truncated' &&
        (result.kind !== 'complete' || typeof result.text !== 'string')
      )
        return failed('ambiguous');
      if (Date.now() >= handed.expiry!) return failed('ambiguous');
      const counters = 'tokens' in result ? result.tokens : undefined;
      const counter = (n: unknown) =>
        typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
      return {
        status: 'response',
        teamHandoff: 'confirmed',
        ...('continuation' in result &&
          result.continuation !== undefined && {
            continuation: result.continuation,
          }),
        ...('listPriceEligible' in result &&
          result.listPriceEligible === true && { listPriceEligible: true }),
        finishedAtMs: Date.now(),
        subscriptionGeneration: check.generation,
        body: result.kind === 'complete' ? result.text : null,
        tokens: {
          input: counter(counters?.input),
          output: counter(counters?.output),
          cacheRead: counter(counters?.cacheRead),
          cacheWrite: counter(counters?.cacheWrite),
        },
        diagnostics: {
          effectiveOutputLimit: limit,
          reasoningOutputTokens: null,
          ...(result.kind === 'refused'
            ? { invalidOutputReason: 'refusal' }
            : result.kind === 'truncated'
              ? { invalidOutputReason: 'truncated' }
              : { invalidOutputReason: null }),
        },
      };
    } finally {
      clearTimeout(expiryTimer);
      this.#active.delete(abort);
      close();
    }
  }
}
