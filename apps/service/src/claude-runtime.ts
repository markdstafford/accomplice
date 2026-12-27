import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ClaudeBinding,
  type RuntimeCheck,
  type Recipe,
  type Tokens,
} from '@accomplice/ai';
import { claudeAnswerCutoff } from './claude-deadline.js';
import { type ClaudeRejectionDiagnostic } from './claude-diagnostics.js';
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
    binding: ClaudeBinding,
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
    binding: ClaudeBinding,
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
