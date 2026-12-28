import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type SessionAccount,
  type SessionObservation,
  type Tokens,
} from '@accomplice/ai';
import { claudeAnswerCutoff } from './claude-deadline.js';
import { type ClaudeRejectionDiagnostic } from './claude-diagnostics.js';
import type { PrivateLogins } from './ai-adapters.js';
import { ClaudeFolders, UnsafeFolder } from './claude-folders.js';
import {
  checkedClaudeSession,
  claudeLaunch,
  installedBoundary,
  signOutOf,
  type ClaudeBoundary,
  type ClaudeCommand,
  type ClaudePrepared,
} from './claude-inspect.js';

export type ClaudeInput = {
  prompt: string;
  completionLimit: number;
};
type Reported = {
  tokens?: Partial<Tokens>;
  continuation?: boolean;
  listPriceEligible?: boolean;
};
export type ClaudeCompletion =
  | ({ kind: 'complete'; text: string } & Reported)
  | ({ kind: 'refused' | 'truncated' } & Reported)
  | { kind: 'input-too-long' }
  | {
      kind: 'pre-send' | 'ambiguous';
      handedOff?: boolean;
    }
  | {
      kind: 'quota';
      handedOff?: boolean;
      /** When a limit on the whole account ends, if Claude said so. */
      resetsAtMs?: number;
    }
  | {
      kind: 'identity-or-billing';
      handedOff?: boolean;
      diagnostic?: ClaudeRejectionDiagnostic;
    };

/** An open session that has proved its account and model, but sent nothing. */
export interface ClaudeSeat {
  account: SessionAccount;
  /** Starts one submission without switching or reopening the context. */
  submit(
    input: ClaudeInput,
    signal: AbortSignal,
    expiresAt?: number,
  ): Promise<ClaudeCompletion>;
  close(): void;
}
export type ExpectedSession = {
  identity: string;
  model: string;
  /** Longest answer this session may give, in tokens. */
  limit: number;
};
export type ClaudeSession =
  | { kind: 'matching'; value: ClaudeSeat }
  /** The right account, which no longer offers the model. */
  | { kind: 'model-unavailable'; value: SessionAccount }
  | Exclude<SessionObservation, { kind: 'matching' }>;
export interface ClaudeRuntime {
  /** Look at a sign-in. This sends no prompt. */
  inspect(login: string, signal: AbortSignal): Promise<SessionObservation>;
  prepare(
    login: string,
    expected: ExpectedSession,
    signal: AbortSignal,
  ): Promise<ClaudeSession>;
  /** Makes and ends sign-ins. Only the running service needs this. */
  logins?: PrivateLogins;
}

const unavailable = { kind: 'unavailable' } as const;

const signedOut = { kind: 'incompatible', reason: 'sign-in-required' } as const;

/** Each sign-in has a folder of its own under `dataDirectory`. */
export function installedClaude(
  home: string,
  dataDirectory: string,
  boundary?: ClaudeBoundary,
  /** Internal fixture seam; never sourced from the environment or settings. */
  fixtureHomebrew: string | null | undefined = boundary ? null : undefined,
): ClaudeRuntime & { logins: PrivateLogins } {
  const folders = new ClaudeFolders(dataDirectory);
  const fixtureArgs =
    fixtureHomebrew === undefined ? [] : [fixtureHomebrew ?? ''];
  /** Sessions that still use a folder. It stays until they have ended. */
  const sessions = new Map<string, Set<Promise<void>>>();
  async function open(
    login: string,
    signal: AbortSignal,
    expected?: ExpectedSession,
  ): Promise<ClaudeSession> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const using = sessions.get(login) ?? new Set();
    sessions.set(login, using.add(promise));
    const ended = () => {
      resolve();
      using.delete(promise);
    };
    try {
      return await start(ended, login, signal, expected);
    } catch (error) {
      ended();
      throw error;
    }
  }
  async function start(
    ended: () => void,
    login: string,
    signal: AbortSignal,
    expected?: ExpectedSession,
  ): Promise<ClaudeSession> {
    const config = await folders.config(login).catch((error: unknown) => {
      if (!(error instanceof UnsafeFolder)) throw error;
    });
    if (!config || boundary) {
      ended();
      return config && boundary
        ? checkedClaudeSession(
            home,
            config,
            dataDirectory,
            signal,
            expected,
            boundary,
            fixtureHomebrew,
          )
        : signedOut;
    }
    const cwd = await mkdtemp(
      join(dataDirectory, 'accomplice-claude-control-'),
    );
    const child = fork(
      fileURLToPath(new URL('./claude-inspect.js', import.meta.url)),
      ['--private-claude-worker', ...fixtureArgs],
      {
        cwd,
        env: {
          HOME: home,
          PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
          TMPDIR: cwd,
          CLAUDE_CONFIG_DIR: config,
        },
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    );
    let closed = false;
    const cleanup = () => {
      ended();
      void rm(cwd, { recursive: true, force: true }).catch(() => {});
    };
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
      const prepared = await exchange<ClaudePrepared>(
        { action: 'prepare', ...(expected && { expected }) },
        AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      );
      if (prepared?.kind !== 'matching') {
        close();
        return prepared ?? unavailable;
      }
      let submitted = false;
      const seat: ClaudeSeat = {
        account: prepared.value,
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
  return {
    async inspect(login, signal) {
      const found = await open(login, signal);
      if (found.kind === 'model-unavailable') return unavailable;
      if (found.kind !== 'matching') return found;
      found.value.close();
      return { kind: 'matching', value: found.value.account };
    },
    prepare: (login, expected, signal) => open(login, signal, expected),
    logins: {
      async signIn(login, expiresAt, signal) {
        const config = await folders.create(login);
        if (signal.aborted) return false;
        const cwd = folders.path(login);
        const running = await folders.handle(login);
        const child = fork(
          fileURLToPath(new URL('./claude-login.js', import.meta.url)),
          ['--private-claude-login', String(expiresAt), ...fixtureArgs],
          {
            cwd,
            env: {
              HOME: home,
              PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
              CLAUDE_CONFIG_DIR: config,
            },
            execArgv: [],
            stdio: ['ignore', 'ignore', 'ignore', 'ipc', running.fd],
          },
        );
        let signedIn = false;
        child.on('message', (message: { signedIn: boolean }) => {
          ({ signedIn } = message);
        });
        let kill: ReturnType<typeof setTimeout> | undefined;
        const end = () => {
          if (child.connected) child.disconnect();
          kill = setTimeout(() => child.kill('SIGKILL'), 3000);
        };
        const ended = new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
          child.once('error', () => resolve());
        });
        await running.close();
        if (signal.aborted) end();
        else signal.addEventListener('abort', end, { once: true });
        await ended;
        signal.removeEventListener('abort', end);
        clearTimeout(kill);
        return signedIn && !signal.aborted;
      },
      list: () => folders.list(),
      async forget(login, signal) {
        await Promise.all(sessions.get(login) ?? []);
        if (signal.aborted || (await folders.running(login))) return false;
        const config = await folders.config(login);
        if (config) {
          const context = claudeLaunch(
            home,
            config,
            folders.path(login),
            AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          );
          if (
            !(await signOutOf(
              context,
              boundary ?? installedBoundary,
              fixtureHomebrew,
            ))
          )
            return false;
        }
        await folders.remove(login);
        return true;
      },
    },
  };
}
