/** The prompt-free CLI check and the SDK session use the same isolated launch policy. */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  claudeRuntime,
  type PauseReason,
  type SessionAccount,
} from '@accomplice/ai';
import {
  claudeInitCheckCodes,
  claudeRejection,
  incrementObservedStreamStarts,
  validateClaudeRejection,
  type ClaudeInitCheckCode,
} from './claude-diagnostics.js';
import { claudeAnswerCutoff } from './claude-deadline.js';
import {
  fixtureHomebrewCandidate,
  resolveClaudeExecutable,
  type ClaudeExecutable,
} from './claude-installation.js';
import type {
  ClaudeCompletion,
  ClaudeInput,
  ClaudeSeat,
  ClaudeSession,
  ExpectedSession,
} from './claude-runtime.js';

/**
 * The plans that Claude Code names for an account. All are paid. It names none
 * for a free account, and shows a key that it would use as a fallback.
 */
const paidPlans = ['pro', 'max', 'team', 'enterprise'] as const;
const cliAccount = z.object({
  loggedIn: z.literal(true),
  apiProvider: z.literal('firstParty'),
  subscriptionType: z.string().toLowerCase().pipe(z.enum(paidPlans)),
  apiKeySource: z.literal('none').nullish(),
  authMethod: z.enum(['claude.ai', 'oauth', 'claudeAi']),
  email: z.email().max(256),
  orgId: z.string().min(1).max(256),
  orgName: z.string().trim().min(1).max(256),
});
const sdkAccount = z.object({
  apiProvider: z.literal('firstParty'),
  subscriptionType: z.string().max(64).nullish(),
  email: z.email().max(256),
  organization: z.string().trim().min(1).max(256),
  apiKeySource: z.literal('none').nullish(),
});
/**
 * The sign-in status proves the plan. The session's label is for display and
 * can be any text the server sends, such as `Claude Team Premium`. Only a
 * built-in label for something else contradicts the status.
 */
function contradictsPlan(plan: string, label: string | null | undefined) {
  const named = label
    ?.trim()
    .toLowerCase()
    .replace(/^claude /, '');
  return (
    named !== undefined &&
    named !== plan &&
    ['api', 'free', ...paidPlans].includes(named)
  );
}
const sameEmail = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
// Claude Code can supply this guard even in safe mode. The control
// response attests its source. The turn's init event only promises name/path.
const guardSource = z.literal('cc-plugin-sec-default@builtin');
const guard = z.strictObject({
  name: z.literal('cc-plugin-sec-default'),
  path: z.literal('builtin'),
  source: guardSource.optional(),
});
/** Built-ins of known versions. Later ones are found by `extraBuiltIns`. */
const knownExtras = [
  'cc-plugin-agents-md@builtin',
  'cc-plugin-privacy@builtin',
  'cc-plugin-plugin-authoring@builtin',
  'cc-plugin-flag-gate@builtin',
  'cc-plugin-flag@builtin',
  'cc-plugin-verbs@builtin',
];
const builtIn = z
  .strictObject({
    name: z.string().regex(/^[\w-]+$/),
    path: z.literal('builtin'),
    source: z.string(),
    version: z.string().optional(),
  })
  .refine(({ name, source }) => source === name + '@builtin');
/**
 * What to turn off in a new session, when every plugin that this one reports
 * is a built-in and some are not the guard. This never accepts a session.
 */
function extraBuiltIns(status: unknown): string[] {
  const listed = z
    .object({ plugins: z.array(builtIn).max(64) })
    .safeParse(status);
  return (listed.data?.plugins ?? [])
    .map(({ source }) => source)
    .filter((source) => source !== guardSource.value);
}
const emptyList = z.array(z.unknown()).max(0);
const pluginStatus = z.object({
  held: z.literal(false).optional(),
  plugins: z.array(guard.extend({ source: guardSource })).max(1),
  commands: emptyList,
  mcpServers: emptyList,
  error_count: z.literal(0),
});
// Unknown fields pass, here and above: a newer Claude Code may add some.
const skillStatus = z.object({
  held: z.literal(false).optional(),
  skills: emptyList,
});

const modelId = z
  .string()
  .min(1)
  .refine((id) => id.trim() === id);
const modelInfo = z.array(
  z.object({
    value: modelId,
    resolvedModel: modelId.optional(),
  }),
);
const success = z.object({
  type: z.literal('result'),
  subtype: z.literal('success'),
  is_error: z.literal(false),
  result: z.string().max(1_000_000),
  stop_reason: z.enum(['end_turn', 'max_tokens', 'refusal']).nullish(),
  terminal_reason: z.literal('completed').nullish(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
  permission_denials: z.array(z.unknown()).max(0).optional(),
  usage: z
    .object({
      input_tokens: z.unknown().optional(),
      output_tokens: z.unknown().optional(),
      cache_read_input_tokens: z.unknown().optional().optional(),
      cache_creation_input_tokens: z.unknown().optional().optional(),
      cache_creation: z
        .object({
          ephemeral_1h_input_tokens: z.unknown().optional().optional(),
        })
        .nullish(),
    })
    .optional(),
});
const event = z
  .object({
    type: z.string(),
    subtype: z.string().optional(),
    session_id: z.string().optional(),
    // Only closed fields below cross the runtime boundary.
  })
  .passthrough();
const count = (n: unknown): number | null =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
const minimum = claudeRuntime.minimumCode.split('.').map(BigInt);

function meetsMinimum(version: string): boolean {
  const parts = version.split('.').map(BigInt);
  for (const [i, part] of minimum.entries()) {
    if (parts[i] !== part) return parts[i]! > part;
  }
  return true;
}
/** A conservative limit for every model, not a claim about its window. */
export const claudeContextBytes = 256 * 1024;
const envelope = 4096; // Reserve framing beyond the whole UTF-8 prompt and fixed system instruction.

/** A local byte guard, not a claim that the model has enough tokens. */
export const framedBytes = (prompt: string, answer: number) =>
  Buffer.byteLength(prompt, 'utf8') + envelope + answer;

const unavailable = { kind: 'unavailable' } as const;

type UserTurn = {
  type: 'user';
  parent_tool_use_id: null;
  session_id: '';
  message: { role: 'user'; content: string };
};
type Session = AsyncIterable<unknown> & {
  accountInfo(): Promise<unknown>;
  supportedModels(): Promise<unknown>;
  supportedCommands(): Promise<unknown>;
  reloadPlugins(options: {
    holdOnCacheImpact: true;
    refuseIfBusy: true;
  }): Promise<unknown>;
  reloadSkills(): Promise<unknown>;
  mcpServerStatus(): Promise<unknown[]>;
  setModel(model: string): Promise<void>;
  close(): void;
};
type LaunchContext = {
  cwd: string;
  env: Record<string, string>;
  signal: AbortSignal;
};
export type Launch = LaunchContext & ClaudeExecutable;
type Query = (input: {
  prompt: AsyncIterable<UserTurn>;
  options: Record<string, unknown>;
}) => Session;
/** Only injected by tests. Installed composition supplies neither commands nor environment. */
export interface ClaudeBoundary {
  version(launch: Launch): Promise<string>;
  account(launch: Launch): Promise<unknown>;
  sdk(): Promise<{ version: string; query: Query }>;
  spawn(launch: Launch, args: readonly string[]): unknown;
  isolated?(home: string): Promise<boolean>;
  /** End the sign-in that this folder holds. */
  signOut(launch: Launch): Promise<void>;
}

const runFile = promisify(execFile);
const absence = async (path: string) => {
  try {
    await lstat(path);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
};
/** The service-private installed methods are also composed by process fixtures. */
export const installedBoundary: ClaudeBoundary = {
  async isolated() {
    // Managed code/config can outlive settingSources:[]. Do not run against
    // a filesystem-managed installation that this adapter has not qualified.
    const settings = '/Library/Application Support/ClaudeCode';
    const deny = [
      'managed-settings.json',
      'managed-settings.d',
      'managed-mcp.json',
    ];
    return (
      await Promise.all(deny.map((name) => absence(join(settings, name))))
    ).every(Boolean);
  },
  async version({ executable, cwd, env, signal }) {
    return (
      await runFile(executable, ['--version'], {
        cwd,
        env,
        signal,
        maxBuffer: 4096,
      })
    ).stdout.trim();
  },
  async account({ executable, cwd, env, signal }) {
    const { stdout } = await runFile(
      executable,
      ['--setting-sources', '', 'auth', 'status', '--json'],
      { cwd, env, signal, maxBuffer: 16_384 },
    ).catch((error: { code?: unknown; stdout?: string }) => {
      // This is how it exits when no one is signed in.
      if (error.code !== 1 || !error.stdout) throw error;
      return { stdout: error.stdout };
    });
    return JSON.parse(stdout) as unknown;
  },
  async signOut({ executable, cwd, env, signal }) {
    await runFile(executable, ['auth', 'logout'], {
      cwd,
      env,
      signal,
      maxBuffer: 16_384,
    });
  },
  async sdk() {
    const entry = createRequire(import.meta.url).resolve(
      '@anthropic-ai/claude-agent-sdk',
    );
    const manifest = z
      .object({ version: z.literal(claudeRuntime.sdk) })
      .parse(
        JSON.parse(
          await readFile(join(dirname(entry), 'package.json'), 'utf8'),
        ),
      );
    const { query } = (await import(pathToFileURL(entry).href)) as {
      query?: Query;
    };
    if (typeof query !== 'function') throw new Error('Unsupported Claude SDK');
    return { version: manifest.version, query };
  },
  spawn({ executable, cwd, env, signal }, args) {
    return spawn(executable, args, {
      cwd,
      env,
      signal,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  },
};

function wait<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return fn();
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

function isObservedStart(frame: unknown): boolean {
  try {
    // Observe only the discriminator, without reading the message or invoking an accessor.
    return (
      typeof frame === 'object' &&
      frame !== null &&
      Object.getOwnPropertyDescriptor(frame, 'type')?.value === 'message_start'
    );
  } catch {
    return false; // Observation must not affect classification.
  }
}

const initCheckByField = new Map<string, ClaudeInitCheckCode>([
  ['session_id', 'session-id'],
  ['claude_code_version', 'claude-code-version'],
  ['model', 'model'],
  ['apiKeySource', 'api-key-source'],
  ['tools', 'tools'],
  ['mcp_servers', 'mcp-servers'],
  ['plugins', 'plugins'],
  ['plugin_errors', 'plugins'],
  ['skills', 'skills'],
]);

/** Map paths from the original parse only. Read the issues inside the diagnostic guard. */
export function initRejectionCodes(
  duplicate: boolean,
  readIssues?: () => readonly { path: readonly PropertyKey[] }[],
): ClaudeInitCheckCode[] {
  const codes = new Set<ClaudeInitCheckCode>();
  if (duplicate) codes.add('duplicate-init');
  if (readIssues) {
    try {
      const issues = readIssues();
      if (issues.length === 0) codes.add('unknown-init-check');
      for (const issue of issues) {
        const path = issue.path;
        const field = path.length === 1 ? path[0] : undefined;
        const code =
          typeof field === 'string' ? initCheckByField.get(field) : undefined;
        codes.add(code ?? 'unknown-init-check');
      }
    } catch {
      return duplicate
        ? ['duplicate-init', 'unknown-init-check']
        : ['unknown-init-check'];
    }
  }
  return claudeInitCheckCodes.filter((code) => codes.has(code));
}

/** What every Claude process gets. It never sees the usual sign-in. */
export function claudeLaunch(
  home: string,
  config: string,
  cwd: string,
  signal: AbortSignal,
  settings: Record<string, string> = {},
): LaunchContext {
  const { username } = userInfo();
  if (!username?.trim()) throw new Error('No username');
  // Without a folder, Claude Code would use this Mac's usual sign-in.
  if (!config) throw new Error('No private folder');
  return {
    cwd,
    env: {
      HOME: home,
      USER: username,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: cwd,
      CLAUDE_CONFIG_DIR: config,
      DISABLE_TELEMETRY: '1',
      ...settings,
    },
    signal,
  };
}
/** Check the installed program without asking the SDK to resolve it. */
export async function checkInstallation(
  context: LaunchContext,
  boundary: ClaudeBoundary,
  homebrew?: string | null,
): Promise<
  | { kind: 'ready'; launch: Launch; version: string }
  | { kind: 'incompatible'; reason: PauseReason }
> {
  const { signal, env } = context;
  if (
    boundary.isolated &&
    !(await wait(() => boundary.isolated!(env.HOME!), signal))
  )
    return { kind: 'incompatible', reason: 'isolation-unverified' };
  const selected = await wait(
    () => resolveClaudeExecutable(env.HOME!, signal, homebrew),
    signal,
  );
  signal.throwIfAborted();
  if (!selected) return { kind: 'incompatible', reason: 'version-unsupported' };
  const launch = { ...context, ...selected };
  const output = await invoke(launch, () => boundary.version(launch));
  signal.throwIfAborted();
  const version = /^(\d+\.\d+\.\d+) \(Claude Code\)$/.exec(output)?.[1];
  if (!version) throw new Error('Unrecognized Claude Code version');
  if (!meetsMinimum(version))
    return { kind: 'incompatible', reason: 'version-unsupported' };
  return { kind: 'ready', launch, version };
}

function invoke<T>(launch: Launch, run: () => Promise<T>): Promise<T> {
  return wait(() => {
    launch.assertCurrent();
    return run();
  }, launch.signal);
}

/** Sign this folder out, and prove it with the same executable. */
export async function signOutOf(
  context: LaunchContext,
  boundary: ClaudeBoundary,
  homebrew?: string | null,
) {
  const installation = await checkInstallation(context, boundary, homebrew);
  if (installation.kind !== 'ready') return false;
  const { launch } = installation;
  await invoke(launch, () => boundary.signOut(launch));
  return signedOut(await invoke(launch, () => boundary.account(launch)));
}
const signedOut = (status: unknown) =>
  z.object({ loggedIn: z.literal(false) }).safeParse(status).success;

/**
 * A limit on the whole account. One model's limit, or extra usage, says
 * nothing about the account's other models. Claude gives the time in seconds.
 */
const accountLimit = z.object({
  status: z.literal('rejected'),
  rateLimitType: z.enum(['five_hour', 'seven_day']),
  resetsAt: z.number(),
});

async function terminal(
  session: Session,
  model: string,
  guards: number,
  version: string,
  signal: AbortSignal,
  handed: () => boolean,
): Promise<ClaudeCompletion> {
  let sessionId: string | undefined;
  let streams = 0;
  let observedStreamStarts: number | null = 0;
  let quota = false;
  let invalidRequest = false;
  let resetsAtMs: number | undefined;
  let lastStop: string | undefined;
  const ambiguous = () => ({ kind: 'ambiguous' as const, handedOff: handed() });
  const reject = (
    reason: Parameters<typeof claudeRejection>[0],
  ): ClaudeCompletion => {
    const handedOff = handed();
    return {
      kind: 'identity-or-billing',
      handedOff,
      diagnostic: claudeRejection(reason, handedOff, observedStreamStarts),
    };
  };
  try {
    for await (const raw of session) {
      if (signal.aborted) return ambiguous();
      const item = event.safeParse(raw);
      if (!item.success) return ambiguous();
      const m = item.data;
      if (m.type === 'stream_event' && isObservedStart(m.event))
        observedStreamStarts =
          incrementObservedStreamStarts(observedStreamStarts);
      if (m.session_id && sessionId && m.session_id !== sessionId)
        return reject('session-changed');
      if (m.type === 'system' && m.subtype === 'init') {
        const init = z
          .object({
            session_id: z.string().min(1),
            claude_code_version: z.literal(version),
            model: z.literal(model),
            apiKeySource: z.enum(['none', 'oauth']),
            tools: z.array(z.unknown()).max(0),
            mcp_servers: z.array(z.unknown()).max(0),
            plugins: z
              .array(z.unknown())
              .refine(
                (items) =>
                  items.length === guards &&
                  items.every((item) => guard.safeParse(item).success),
              ),
            plugin_errors: emptyList.optional(),
            skills: emptyList.optional(),
          })
          .safeParse(raw);
        if (!init.success || sessionId) {
          const handedOff = handed();
          const rejection: Extract<
            ClaudeCompletion,
            { kind: 'identity-or-billing' }
          > = { kind: 'identity-or-billing', handedOff };
          try {
            rejection.diagnostic = {
              reasonCode: 'invalid-init',
              stage: 'init',
              handoffObserved: handedOff,
              observedStreamStarts,
              initCheckCodes: initRejectionCodes(
                Boolean(sessionId),
                init.success ? undefined : () => init.error.issues,
              ),
            };
          } catch {
            // Failure to build even the fallback doesn't change the rejection.
          }
          return rejection;
        }
        sessionId = init.data.session_id;
      }
      if (m.type === 'stream_event') {
        const stream = event.safeParse(m.event);
        if (!stream.success || !sessionId || m.session_id !== sessionId)
          return ambiguous();
        const frame = stream.data;
        if (frame.type === 'message_start') {
          if (
            !z.object({ model: z.literal(model) }).safeParse(frame.message)
              .success
          )
            return reject('invalid-stream-model');
          streams++;
          lastStop = undefined;
        } else if (frame.type === 'message_delta') {
          const delta = z
            .object({ stop_reason: z.string().nullish() })
            .safeParse(frame.delta);
          if (delta.success && delta.data.stop_reason)
            lastStop = delta.data.stop_reason;
        } else if (frame.type === 'content_block_start') {
          const block = event.safeParse(frame.content_block);
          if (
            !block.success ||
            !['thinking', 'redacted_thinking', 'text'].includes(block.data.type)
          )
            return reject('invalid-content-block');
        }
      }
      if (m.type === 'assistant') {
        if (
          [
            'authentication_failed',
            'oauth_org_not_allowed',
            'billing_error',
            'model_not_found',
          ].includes(String(m.error))
        )
          return reject('assistant-error');
        if (
          m.error &&
          m.error !== 'invalid_request' &&
          m.error !== 'max_output_tokens' &&
          m.error !== 'rate_limit'
        )
          return ambiguous();
        if (m.error === 'rate_limit') quota = true;
        if (m.error === 'invalid_request') invalidRequest = true;
        if (
          !m.error &&
          !z
            .object({
              model: z.literal(model),
              content: z.array(
                z.object({
                  type: z.enum(['thinking', 'redacted_thinking', 'text']),
                }),
              ),
            })
            .safeParse(m.message).success
        )
          return reject('invalid-assistant-payload');
      }
      if (
        m.type === 'rate_limit_event' &&
        z
          .object({ status: z.enum(['rejected', 'blocked']) })
          .safeParse(m.rate_limit_info).success
      ) {
        quota = true;
        const limit = accountLimit.safeParse(m.rate_limit_info);
        if (limit.success)
          resetsAtMs = Math.max(resetsAtMs ?? 0, limit.data.resetsAt * 1000);
      }
      if (m.type !== 'result') continue;
      if (!sessionId || m.session_id !== sessionId || !handed())
        return ambiguous();
      if (quota && streams === 0 && m.is_error === true && m.num_turns === 0)
        return {
          kind: 'quota',
          handedOff: true,
          ...(resetsAtMs !== undefined && { resetsAtMs }),
        };

      // Only the CLI's typed terminal reason classifies a length
      // rejection. Neither assistant content nor the errors array is evidence.
      if (
        streams === 0 &&
        m.subtype === 'error_during_execution' &&
        m.is_error === true &&
        m.terminal_reason === 'prompt_too_long'
      )
        return { kind: 'input-too-long' };
      if (invalidRequest) return ambiguous();

      const end = success.safeParse(raw);
      if (!end.success || streams < 1) return ambiguous();
      const stop = end.data.stop_reason ?? lastStop;
      if (
        !stop ||
        (lastStop && stop !== lastStop) ||
        !['end_turn', 'max_tokens', 'refusal'].includes(stop)
      )
        return ambiguous();
      const models = Object.entries(end.data.modelUsage ?? {});
      if (
        models.some(
          ([used, details]) =>
            used !== model || typeof details !== 'object' || details === null,
        )
      )
        return reject('invalid-terminal-model-usage');
      const usage = end.data.usage;
      // The terminal SDK aggregate is already cumulative and includes
      // thinking in output. Do not add partial-stream counters to it.
      const tokens = {
        input: count(usage?.input_tokens),
        output: count(usage?.output_tokens),
        cacheRead: count(usage?.cache_read_input_tokens),
        cacheWrite: count(usage?.cache_creation_input_tokens),
      };
      const continuation = streams > 1;
      const longCacheWrite = count(
        usage?.cache_creation?.ephemeral_1h_input_tokens,
      );
      const accounting = {
        tokens,
        continuation,
        listPriceEligible: longCacheWrite === 0 || tokens.cacheWrite === 0,
      };
      if (stop === 'max_tokens') return { kind: 'truncated', ...accounting };
      if (stop === 'refusal') return { kind: 'refused', ...accounting };
      if (!end.data.result.trim())
        return { kind: 'complete', text: '', ...accounting };
      return { kind: 'complete', text: end.data.result, ...accounting };
    }
  } catch {
    // A closed stream, on its own, proves neither a reply nor non-consumption.
  }
  return ambiguous();
}

/**
 * Claude Code updates itself, and a new version may add built-in plugins. When
 * they are all that is extra, open one new session with them turned off. That
 * session has to pass every check itself.
 */
export async function checkedClaudeSession(
  home: string,
  config: string,
  tempParent: string,
  signal: AbortSignal,
  expected?: ExpectedSession,
  boundary: ClaudeBoundary = installedBoundary,
  homebrew?: string | null,
): Promise<ClaudeSession> {
  const prepareBy = Date.now() + 10_000; // For both sessions together.
  const open = (turnedOff: readonly string[]) =>
    openSession(
      home,
      config,
      tempParent,
      signal,
      expected,
      boundary,
      homebrew,
      turnedOff,
      prepareBy,
    );
  const first = await open(knownExtras);
  if (first.kind !== 'extra-built-ins') return first;
  const second = await open([...knownExtras, ...first.extras]);
  return second.kind === 'extra-built-ins'
    ? { kind: 'incompatible', reason: 'isolation-unverified' }
    : second;
}

async function openSession(
  home: string,
  config: string,
  tempParent: string,
  signal: AbortSignal,
  expected: ExpectedSession | undefined,
  boundary: ClaudeBoundary,
  homebrew: string | null | undefined,
  turnedOff: readonly string[],
  prepareBy: number,
): Promise<ClaudeSession | { kind: 'extra-built-ins'; extras: string[] }> {
  const incompatible = (reason: PauseReason) =>
    ({ kind: 'incompatible', reason }) as const;
  const cwd = await mkdtemp(join(tempParent, 'accomplice-claude-'));
  const abort = new AbortController();
  const stop = AbortSignal.any([signal, abort.signal]);
  const prepareTimeout = setTimeout(
    () => abort.abort(),
    Math.max(0, prepareBy - Date.now()),
  );
  let session: Session | undefined;
  let accepted = false;
  const prompt = Promise.withResolvers<{
    text: string;
    expiry: number;
    signal: AbortSignal;
  } | null>();
  let handedOff = false;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(prepareTimeout);
    prompt.resolve(null);
    abort.abort();
    try {
      session?.close();
    } catch {
      /* Already closed. */
    }
    void rm(cwd, { recursive: true, force: true }).catch(() => {});
  };
  try {
    const limit = expected?.limit ?? 4096;
    const context = claudeLaunch(home, config, cwd, stop, {
      CLAUDE_AGENT_SDK_CLIENT_APP: 'Accomplice',
      CLAUDE_AGENT_SDK_VERSION: claudeRuntime.sdk,
      CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(limit),
      CLAUDE_CODE_MAX_RETRIES: '0',
      CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_COMPACT: '1',
    });
    const installation = await checkInstallation(context, boundary, homebrew);
    if (installation.kind !== 'ready') return installation;
    const { launch, version } = installation;
    const { executable, env } = launch;
    const status = await invoke(launch, () => boundary.account(launch));
    if (signedOut(status)) return incompatible('sign-in-required');
    const signedIn = cliAccount.safeParse(status);
    if (!signedIn.success) return incompatible('account-unverified');
    const cli = signedIn.data;
    const sdk = await wait(() => boundary.sdk(), stop);
    if (sdk.version !== claudeRuntime.sdk) return unavailable;
    let spawned = false;
    const checked = sdk.query({
      prompt: (async function* () {
        const input = await prompt.promise;
        if (input && !input.signal.aborted && input.expiry > Date.now()) {
          try {
            launch.assertCurrent();
          } catch {
            // End even if the SDK would otherwise wait for a first turn.
            abort.abort();
            return;
          }
          handedOff = true;
          yield {
            type: 'user',
            parent_tool_use_id: null,
            session_id: '',
            message: { role: 'user', content: input.text },
          };
        }
      })(),
      options: {
        ...(expected && { model: expected.model }),
        cwd,
        env,
        abortController: abort,
        pathToClaudeCodeExecutable: executable,
        spawnClaudeCodeProcess(options: { command: string; args: string[] }) {
          const { command, args } = options;
          if (
            spawned ||
            command !== executable ||
            args.some((arg) =>
              /^--(fallback-model|continue|resume|plugin-dir|dangerously-skip-permissions)(=|$)/.test(
                arg,
              ),
            )
          )
            throw new Error('Unexpected Claude process');
          launch.assertCurrent();
          spawned = true;
          return boundary.spawn(launch, args);
        },
        tools: [],
        allowedTools: [],
        mcpServers: {},
        strictMcpConfig: true,
        plugins: [],
        skills: [],
        hooks: {},
        settingSources: [],
        persistSession: false,
        permissionMode: 'dontAsk',
        permissionPrompts: 'none',
        promptSuggestions: false,
        maxTurns: 1,
        includePartialMessages: true,
        thinking: { type: 'adaptive' },
        effort: 'medium',
        systemPrompt: 'Return only the requested data.',
        extraArgs: { 'safe-mode': null, 'disable-slash-commands': null },
        settingsDelivery: 'initialize',
        settings: {
          syncClaudeAiPlugins: false,
          syncClaudeAiSkills: false,
          disableBundledSkills: true,
          enabledPlugins: Object.fromEntries(
            turnedOff.map((source) => [source, false]),
          ),
          disableClaudeAiConnectors: true,
          disableAutoMode: 'disable',
          disableAllHooks: true,
        },
        stderr: () => {},
      },
    });
    session = checked;
    const reported = sdkAccount.safeParse(
      await wait(() => checked.accountInfo(), stop),
    );
    if (
      !reported.success ||
      !sameEmail(reported.data.email, cli.email) ||
      reported.data.organization !== cli.orgName ||
      contradictsPlan(cli.subscriptionType, reported.data.subscriptionType)
    )
      return incompatible('account-unverified');
    const found = {
      identity: createHash('sha256')
        .update(JSON.stringify([cli.email.toLowerCase(), cli.orgId]))
        .digest('hex'),
      label: (cli.email + ' · ' + cli.orgName).slice(0, 256),
      // Aliases such as `default` can name a model that is also listed itself.
      models: [
        ...new Set(
          modelInfo
            .parse(await wait(() => checked.supportedModels(), stop))
            .map((m) => m.resolvedModel ?? m.value),
        ),
      ],
    } satisfies SessionAccount;
    if (expected && expected.identity !== found.identity)
      return incompatible('account-changed');
    if (expected && !found.models.includes(expected.model))
      return { kind: 'model-unavailable', value: found };
    if (!spawned) return unavailable;
    // Verify the actual session before releasing any input. A held reload
    // describes stale state. Neither a missing control nor an error is proof.
    const plugins = await wait(
      () =>
        checked.reloadPlugins({ holdOnCacheImpact: true, refuseIfBusy: true }),
      stop,
    );
    if (z.object({ held: z.literal(true) }).safeParse(plugins).success)
      return unavailable;
    const extras = extraBuiltIns(plugins);
    if (extras.length) return { kind: 'extra-built-ins', extras };
    const listed = pluginStatus.safeParse(plugins);
    const guards = listed.data?.plugins.length ?? 0;
    if (
      !listed.success ||
      // Team always has the guard. Other plans may have it or no plugin.
      (cli.subscriptionType === 'team' && guards !== 1) ||
      !emptyList.safeParse(await wait(() => checked.mcpServerStatus(), stop))
        .success ||
      !emptyList.safeParse(await wait(() => checked.supportedCommands(), stop))
        .success ||
      !skillStatus.safeParse(await wait(() => checked.reloadSkills(), stop))
        .success
    )
      return incompatible('isolation-unverified');
    // The model listing is not the selection. Require an exact, acknowledged
    // set_model on this context, before permitting the first user turn.
    if (expected) await wait(() => checked.setModel(expected.model), stop);
    clearTimeout(prepareTimeout);
    accepted = true;
    let used = false;
    const onAbort = () => close();
    signal.addEventListener('abort', onAbort, { once: true });
    const seat: ClaudeSeat = {
      account: found,
      async submit(input, permitSignal, expiresAt = Infinity) {
        if (
          used ||
          !expected ||
          input.completionLimit !== limit ||
          permitSignal.aborted ||
          stop.aborted ||
          expiresAt <= Date.now() ||
          framedBytes(input.prompt, limit) > claudeContextBytes
        )
          return { kind: 'pre-send' };
        used = true;
        const answerBy = claudeAnswerCutoff(expiresAt);
        const done = AbortSignal.any([
          stop,
          permitSignal,
          AbortSignal.timeout(Math.max(0, answerBy - Date.now())),
        ]);
        try {
          launch.assertCurrent();
          prompt.resolve({
            text: input.prompt,
            expiry: answerBy,
            signal: done,
          });
          return await wait(
            () =>
              terminal(
                checked,
                expected.model,
                guards,
                version,
                done,
                () => handedOff,
              ),
            done,
          );
        } catch {
          return handedOff
            ? { kind: 'ambiguous', handedOff: true }
            : { kind: 'pre-send' };
        } finally {
          close();
        }
      },
      close() {
        signal.removeEventListener('abort', onAbort);
        close();
      },
    };
    return { kind: 'matching', value: seat };
  } catch {
    return unavailable;
  } finally {
    if (!accepted) close();
  }
}

export type ClaudeCommand =
  | {
      action: 'prepare';
      expected?: ExpectedSession;
    }
  | { action: 'submit'; input: ClaudeInput; expiresAt: number | null };

/** What the child found, without the seat it keeps. */
export type ClaudePrepared =
  | Exclude<ClaudeSession, { kind: 'matching' }>
  | { kind: 'matching'; value: SessionAccount };

/** Existing worker protocol; fixture children can serve it without launching the SDK. */
export function serveClaudeWorker(
  prepare: (
    signal: AbortSignal,
    expected: ExpectedSession | undefined,
  ) => Promise<ClaudeSession>,
): void {
  const stop = new AbortController();
  let seat: ClaudeSeat | null = null;
  let prepared = false;
  process.once('disconnect', () => {
    stop.abort();
    seat?.close();
  });
  process.on('message', (message: ClaudeCommand) => {
    void (async () => {
      if (message.action === 'prepare' && !prepared) {
        prepared = true;
        const found = await prepare(stop.signal, message.expected);
        let reply: ClaudePrepared;
        if (found.kind === 'matching') {
          seat = found.value;
          reply = { kind: 'matching', value: seat.account };
        } else reply = found;
        process.send?.(reply);
      } else if (message.action === 'submit' && seat) {
        const result = await seat.submit(
          message.input,
          stop.signal,
          message.expiresAt ?? Infinity,
        );
        let reply = result;
        if (result.kind === 'identity-or-billing') {
          const { kind, handedOff } = result;
          const rejection: Extract<
            ClaudeCompletion,
            { kind: 'identity-or-billing' }
          > = { kind, ...(handedOff !== undefined && { handedOff }) };
          try {
            const diagnostic = validateClaudeRejection(
              result.diagnostic,
              handedOff,
            );
            if (diagnostic) rejection.diagnostic = diagnostic;
          } catch {
            // Deliver the original completion without the diagnostic.
          }
          reply = rejection;
        }
        process.send?.(reply);
      }
    })().catch(() => process.disconnect?.());
  });
}

if (process.argv[2] === '--private-claude-worker' && process.send) {
  const home = process.env.HOME!;
  const config = process.env.CLAUDE_CONFIG_DIR!;
  const temp = process.cwd();
  serveClaudeWorker((signal, expected) =>
    checkedClaudeSession(
      home,
      config,
      temp,
      signal,
      expected,
      installedBoundary,
      fixtureHomebrewCandidate(process.argv[3]),
    ),
  );
}
