import { execFile, type ChildProcess } from 'node:child_process';
import { readdirSync } from 'node:fs';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { promisify } from 'node:util';
import { afterEach, expect, test, vi } from 'vitest';
import { claudeRuntime } from '@accomplice/ai';
import { ClaudeFolders } from './claude-folders.js';
import { installedClaude } from './claude-runtime.js';
import {
  initRejectionCodes,
  installedBoundary,
  type ClaudeBoundary,
} from './claude-inspect.js';
import { incrementObservedStreamStarts } from './claude-diagnostics.js';

vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, userInfo: vi.fn(os.userInfo) };
});

afterEach(() => {
  vi.mocked(userInfo).mockReset();
  vi.unstubAllEnvs();
});

const fixtureVersion = '12.10.1000';
const model = 'claude-haiku-5-5';
const other = 'claude-sonnet-5-6';
const live = () => new AbortController().signal;
const incompatible = (reason: string) => ({ kind: 'incompatible', reason });
const guard = { name: 'cc-plugin-sec-default', path: 'builtin' };
const checkedGuard = { ...guard, source: 'cc-plugin-sec-default@builtin' };
const builtIn = (name: string) => ({
  name,
  path: 'builtin',
  source: name + '@builtin',
});
const knownOff = {
  'cc-plugin-agents-md@builtin': false,
  'cc-plugin-privacy@builtin': false,
  'cc-plugin-plugin-authoring@builtin': false,
  'cc-plugin-flag-gate@builtin': false,
  'cc-plugin-flag@builtin': false,
  'cc-plugin-verbs@builtin': false,
};

function fixture({
  beforeTerminal,
  beforeTurn,
  childReady,
  beforePrompt = false,
}: {
  beforeTerminal?: () => Promise<void>;
  beforeTurn?: () => Promise<void>;
  childReady?: (child: unknown) => Promise<unknown>;
  beforePrompt?: boolean;
} = {}) {
  const account: {
    apiProvider: string;
    email: string;
    organization: string;
    apiKeySource: string;
    subscriptionType?: string | null;
  } = {
    apiProvider: 'firstParty',
    email: 'sample@example.test',
    organization: 'Sample team',
    apiKeySource: 'none',
  };
  const auth = {
    ...account,
    orgId: 'fixture-id',
    orgName: account.organization,
    authMethod: 'oauth',
    subscriptionType: 'Team',
    loggedIn: true,
  };
  const frames: Record<string, unknown>[] = [
    {
      type: 'system',
      subtype: 'init',
      model,
      claude_code_version: fixtureVersion,
      apiKeySource: 'oauth',
      tools: [],
      mcp_servers: [],
      plugins: [guard],
    },
    ...[1, 2].flatMap(() => [
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { model } },
      },
      {
        type: 'stream_event',
        event: { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      },
    ]),
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '{"summary":"Synthetic"}',
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 8,
        output_tokens: 10,
        cache_creation_input_tokens: 0,
      },
    },
  ];
  const prompts = vi.fn();
  const reads: Promise<unknown>[] = [];
  const current = vi.fn<(model: string) => Promise<void>>(async () => {});
  const supportedModels = vi.fn(async () => [
    { value: 'haiku', resolvedModel: model },
    { value: model },
    { value: other },
  ]);
  const status = {
    plugins: [checkedGuard],
    commands: [],
    mcpServers: [],
    error_count: 0,
  };
  const skillStatus = { skills: [] };
  const close = vi.fn();
  const spawn = vi.fn<ClaudeBoundary['spawn']>();
  const query = vi.fn<Awaited<ReturnType<ClaudeBoundary['sdk']>>['query']>(
    ({ prompt, options }) => {
      const run = options.spawnClaudeCodeProcess as (params: object) => unknown;
      const child = run({
        command: options.pathToClaudeCodeExecutable,
        args: ['--model', model],
        env: { USER: 'fake-sdk-user', ANTHROPIC_API_KEY: 'fixture-sdk-key' },
      });
      const ready = childReady?.(child);
      const stream = prompt[Symbol.asyncIterator]();
      const consumed = beforePrompt
        ? undefined
        : (async () => {
            await beforeTurn?.();
            const turn = await stream.next();
            if (!turn.done) prompts(turn.value);
            return turn;
          })();
      if (consumed) reads.push(consumed);
      return {
        async accountInfo() {
          await ready;
          return account;
        },
        supportedModels,
        async supportedCommands() {
          return [];
        },
        async reloadPlugins() {
          return status;
        },
        async reloadSkills() {
          return skillStatus;
        },
        async mcpServerStatus() {
          return [];
        },
        setModel: current,
        close,
        async *[Symbol.asyncIterator]() {
          if (!consumed || !(await consumed).done) {
            await beforeTerminal?.();
            for (const frame of frames)
              yield { session_id: 'fixture-session', ...frame };
          }
        },
      };
    },
  );
  const version = vi.fn<ClaudeBoundary['version']>(
    async () => fixtureVersion + ' (Claude Code)',
  );
  const boundary = {
    async isolated() {
      return true;
    },
    signOut: vi.fn(async () => {}),
    account: vi.fn<ClaudeBoundary['account']>(async () => auth),
    sdk: vi.fn(async () => ({ version: claudeRuntime.sdk as string, query })),
    spawn,
    version,
  } satisfies ClaudeBoundary;
  return {
    status,
    skillStatus,
    auth,
    account,
    boundary,
    close,
    current,
    frames,
    prompts,
    query,
    settlePrompts: () => Promise.all(reads),
    spawn,
    supportedModels,
    version,
  };
}

/** A data directory with one private sign-in, named `usual`. */
async function signedInFolder(install = true) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'claude-fixture-')));
  await new ClaudeFolders(temp).create('usual');
  if (install) {
    const bin = join(temp, '.local/bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'claude'), '#!/bin/sh\nexit 99\n', {
      mode: 0o700,
    });
  }
  return temp;
}

function fixtureExit(child: ChildProcess) {
  return new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
    error?: string;
  }>((resolve) => {
    let error: string | undefined;
    const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.on('error', (cause) => {
      error = cause.message;
    });
    child.once('close', (code, signal) => {
      clearTimeout(deadline);
      resolve({ code, signal, ...(error && { error }) });
    });
  });
}

test('installed auth-status and SDK children use the OS username without caller overrides', async () => {
  const username = userInfo().username;
  const wrongUser = username + '-fixture';
  const temp = await signedInFolder();
  const home = join(temp, 'home');
  const bin = join(home, '.local/bin');
  const executable = join(bin, 'claude');
  let sdkExit: ReturnType<typeof fixtureExit> | undefined;
  const f = fixture({
    childReady: (child) => (sdkExit = fixtureExit(child as ChildProcess)),
  });
  f.account.subscriptionType = 'Claude Team';
  try {
    await mkdir(bin, { recursive: true });
    await copyFile(
      new URL('./claude-inspect.test-fixture.sh', import.meta.url),
      executable,
    );
    await chmod(executable, 0o700);
    await writeFile(join(bin, 'expected-user'), username + '\n');

    const runFile = promisify(execFile);
    for (const user of [undefined, wrongUser]) {
      await expect(
        runFile(
          executable,
          ['--setting-sources', '', 'auth', 'status', '--json'],
          {
            env: {
              PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
              ...(user === undefined ? {} : { USER: user }),
            },
            timeout: 5000,
            killSignal: 'SIGKILL',
          },
        ),
      ).rejects.toMatchObject({ code: 64 });
    }

    for (const [name, value] of Object.entries({
      USER: wrongUser,
      LOGNAME: wrongUser,
      ANTHROPIC_API_KEY: 'fixture-api-key',
      ANTHROPIC_AUTH_TOKEN: 'fixture-auth-token',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CONFIG_DIR: '/nonexistent-fixture-config',
      ANTHROPIC_BASE_URL: 'https://endpoint.example.test',
      HTTP_PROXY: 'http://proxy.example.test',
      HTTPS_PROXY: 'http://proxy.example.test',
      ALL_PROXY: 'http://proxy.example.test',
      DISABLE_AUTOUPDATER: '1',
      DISABLE_UPDATES: '1',
    }))
      vi.stubEnv(name, value);

    const boundary = {
      ...installedBoundary,
      isolated: f.boundary.isolated,
      sdk: f.boundary.sdk,
    };
    vi.mocked(userInfo).mockClear();
    const check = await installedClaude(home, temp, boundary).inspect(
      'usual',
      live(),
    );
    await f.settlePrompts();
    expect(check).toMatchObject({
      kind: 'matching',
      value: {
        label: 'sample@example.test · Sample team',
        models: [model, other],
      },
    });
    expect(userInfo).toHaveBeenCalledOnce();
    expect(await sdkExit).toEqual({ code: 0, signal: null });
    for (const mode of ['auth', 'sdk']) {
      expect(await readFile(join(bin, mode + '-user'), 'utf8')).toBe(
        username + '\n',
      );
    }
    expect(f.prompts).not.toHaveBeenCalled();
  } finally {
    await sdkExit;
    await rm(temp, { recursive: true, force: true });
  }
});

test.each([
  ['throws', new Error('OS account unavailable')],
  ['is missing', {}],
  ['is empty', { username: '' }],
  ['is whitespace', { username: ' \t' }],
] as const)(
  'fails closed when the OS username lookup %s',
  async (_, result) => {
    const f = fixture();
    const temp = await signedInFolder(false);
    let workDirs: string[] = [];
    vi.stubEnv('USER', 'parent-user');
    vi.stubEnv('LOGNAME', 'parent-user');
    vi.mocked(userInfo).mockImplementationOnce(() => {
      workDirs = readdirSync(temp).sort();
      if (result instanceof Error) throw result;
      return result as ReturnType<typeof userInfo>;
    });
    try {
      const check = await installedClaude(temp, temp, f.boundary).inspect(
        'usual',
        live(),
      );
      await f.settlePrompts();
      expect(check).toEqual({ kind: 'unavailable' });
      expect(userInfo).toHaveBeenCalledOnce();
      expect(workDirs).toEqual([
        expect.stringMatching(/^accomplice-claude-/),
        'claude-sign-ins',
      ]);
      expect(f.version).not.toHaveBeenCalled();
      expect(f.boundary.account).not.toHaveBeenCalled();
      expect(f.boundary.sdk).not.toHaveBeenCalled();
      expect(f.spawn).not.toHaveBeenCalled();
      expect(f.prompts).not.toHaveBeenCalled();
      await vi.waitFor(
        async () => expect(await readdir(temp)).toEqual(['claude-sign-ins']),
        { timeout: 5000 },
      );
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test.each([
  ['mixed-case Claude Team', { subscriptionType: 'cLaUdE tEaM' }, true],
  ['bare Team', { subscriptionType: 'Team' }, true],
  ['absent plan', {}, true],
  ['null plan', { subscriptionType: null }, true],
  ['unrelated plan', { subscriptionType: 'Pro' }, false],
  ['longer plan name', { subscriptionType: 'Claude Team Plus' }, true],
  ['padded plan', { subscriptionType: ' Claude Team ' }, true],
  ['padded other plan', { subscriptionType: ' Claude Max ' }, false],
  ['no plan', { subscriptionType: 'Claude API' }, false],
  [
    'wrong seat',
    { subscriptionType: 'Team', email: 'other@example.test' },
    false,
  ],
  [
    'wrong org',
    { subscriptionType: 'Team', organization: 'Other team' },
    false,
  ],
  [
    'wrong provider',
    { subscriptionType: 'Team', apiProvider: 'bedrock' },
    false,
  ],
  ['API key', { subscriptionType: 'Team', apiKeySource: 'user' }, false],
] as const)('checks SDK account evidence: %s', async (_, sdk, accepted) => {
  const f = fixture();
  Object.assign(f.account, sdk);
  const temp = await signedInFolder();
  try {
    const check = await installedClaude(temp, temp, f.boundary).inspect(
      'usual',
      live(),
    );
    await f.settlePrompts();
    expect(f.query).toHaveBeenCalledOnce();
    if (accepted) {
      expect(check).toMatchObject({
        kind: 'matching',
        value: { models: [model, other] },
      });
    } else {
      expect(check).toEqual({
        kind: 'incompatible',
        reason: 'account-unverified',
      });
      expect(f.supportedModels).not.toHaveBeenCalled();
    }
    // Looking at an account never selects a model.
    expect(f.current).not.toHaveBeenCalled();
    expect(f.prompts).not.toHaveBeenCalled();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

const bare: Record<string, unknown> = { plugins: [] };
test.each([
  ['Pro', { subscriptionType: 'pro' }, 'Claude Pro', bare, true],
  ['Max', { subscriptionType: 'max' }, 'Claude Max 20x', bare, true],
  ['Max with the guard', { subscriptionType: 'max' }, 'Claude Max', {}, true],
  ['Enterprise', { subscriptionType: 'enterprise' }, null, bare, true],
  ['Team', {}, 'Claude Team', {}, true],
  ['Team with its own name', {}, 'Claude Team Premium', {}, true],
  [
    'Pro with free text',
    { subscriptionType: 'pro' },
    'Claude 2.0+',
    bare,
    true,
  ],
  ['Pro without a prefix', { subscriptionType: 'pro' }, 'Pro', bare, true],
  ['no subscription in the session', {}, 'Claude API', {}, false],
  ['a free session', { subscriptionType: 'pro' }, 'Claude Free', bare, false],
  ['another plan without a prefix', {}, 'enterprise', {}, false],
  ['free', { subscriptionType: null }, 'Claude API', bare, false],
  ['missing', { subscriptionType: undefined }, null, bare, false],
  ['unknown', { subscriptionType: 'trial' }, null, bare, false],
  ['conflicting', { subscriptionType: 'pro' }, 'Claude Max', bare, false],
  [
    'fallback key',
    { subscriptionType: 'max', apiKeySource: 'ANTHROPIC_API_KEY' },
    null,
    bare,
    false,
  ],
  ['Team without the guard', {}, null, bare, 'isolation'],
  [
    'Pro without plugin evidence',
    { subscriptionType: 'pro' },
    null,
    { plugins: undefined },
    'isolation',
  ],
  [
    'Pro with another plugin',
    { subscriptionType: 'pro' },
    null,
    { plugins: [{ ...checkedGuard, name: 'other' }] },
    'isolation',
  ],
] as const)(
  'accepts only a paid plan with known plugins: %s',
  async (_, cli, sdkPlan, plugins, accepted) => {
    const f = fixture();
    Object.assign(f.auth, { apiKeySource: undefined }, cli);
    f.account.subscriptionType = sdkPlan;
    Object.assign(f.status, plugins);
    const temp = await signedInFolder();
    try {
      const runtime = installedClaude(temp, temp, f.boundary);
      const seen = await runtime.inspect('usual', live());
      if (accepted === true) expect(seen.kind).toBe('matching');
      else
        expect(seen).toEqual(
          incompatible(
            accepted === 'isolation'
              ? 'isolation-unverified'
              : 'account-unverified',
          ),
        );
      await f.settlePrompts();
      expect(f.prompts).not.toHaveBeenCalled();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test.each([
  ['Pro without a plugin', 'pro', [], [], true],
  ['Pro whose guard is missing later', 'pro', [checkedGuard], [], false],
  ['Pro whose guard appears later', 'pro', [], [guard], false],
  ['Pro without evidence later', 'pro', [], undefined, false],
] as const)(
  'a send checks the plugins again as it starts: %s',
  async (_, plan, before, started, accepted) => {
    const f = fixture();
    f.auth.subscriptionType = plan;
    Object.assign(f.status, { plugins: before });
    Object.assign(f.frames[0]!, { plugins: started });
    const reply = await submitFrames(f);
    expect(reply.kind).toBe(accepted ? 'complete' : 'identity-or-billing');
  },
);

test('an account is the same however its email is written', async () => {
  const f = fixture();
  const temp = await signedInFolder();
  try {
    const runtime = installedClaude(temp, temp, f.boundary);
    const before = await runtime.inspect('usual', live());
    f.auth.email = 'Sample@Example.test';
    const after = await runtime.inspect('usual', live());
    if (before.kind !== 'matching' || after.kind !== 'matching')
      throw new Error('Expected an account');
    expect(after.value.identity).toBe(before.value.identity);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('a missing or unsafe folder is signed out and starts nothing', async () => {
  const f = fixture();
  const temp = await signedInFolder();
  try {
    const runtime = installedClaude(temp, temp, f.boundary);
    const signedOut = incompatible('sign-in-required');
    const expected = { identity: 'any', model, limit: 4096 };
    await chmod(join(temp, 'claude-sign-ins', 'usual', 'config'), 0o755);
    for (const login of ['usual', 'missing', '../usual']) {
      expect(await runtime.inspect(login, live())).toEqual(signedOut);
      expect(await runtime.prepare(login, expected, live())).toEqual(signedOut);
    }
    expect(f.version).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

const signedOutScript = `#!/bin/sh
case "$*" in
  --version) printf '%s\n' '${fixtureVersion} (Claude Code)' ;;
  'auth logout') exit 0 ;;
  '--setting-sources  auth status --json') echo '{"loggedIn":false}'; exit 1 ;;
  *) exit 63 ;;
esac
`;

test('Claude Code that reports no sign-in with an exit code is signed out', async () => {
  const f = fixture();
  const temp = await signedInFolder();
  const bin = join(temp, '.local/bin');
  try {
    await mkdir(bin, { recursive: true });
    const executable = join(bin, 'claude');
    await writeFile(executable, signedOutScript);
    await chmod(executable, 0o700);
    const { isolated, sdk } = f.boundary;
    const runtime = installedClaude(temp, temp, {
      ...installedBoundary,
      isolated,
      sdk,
    });
    expect(await runtime.inspect('usual', live())).toEqual(
      incompatible('sign-in-required'),
    );
    expect(sdk).not.toHaveBeenCalled();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('missing installations stop, but failed version probes are unavailable', async () => {
  const f = fixture();
  const temp = await signedInFolder(false);
  const bin = join(temp, '.local/bin');
  const executable = join(bin, 'claude');
  const { isolated, sdk } = f.boundary;
  const runtime = installedClaude(temp, temp, {
    ...installedBoundary,
    isolated,
    sdk,
  });
  const folders = new ClaudeFolders(temp);
  const look = (signal = live()) => runtime.inspect('usual', signal);
  const install = async (script: string) => {
    await writeFile(executable, script);
    await chmod(executable, 0o700);
  };
  const missing = incompatible('version-unsupported');
  const unavailable = { kind: 'unavailable' };
  try {
    expect(await look()).toEqual(missing);
    expect(
      await runtime.prepare(
        'usual',
        { identity: 'any', model, limit: 4096 },
        live(),
      ),
    ).toEqual(missing);
    // A program not named by a launcher is ignored.
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, '2.1.327'), '');
    expect(await look()).toEqual(missing);
    expect(await look(AbortSignal.abort())).toEqual(unavailable);

    await install('#!/bin/sh\necho unexpected\n');
    expect(await look()).toEqual(unavailable);
    await install('#!/bin/sh\nkill -KILL $$\n');
    expect(await look()).toEqual(unavailable);
    await install('#!/nonexistent-fixture-shell\n');
    expect(await look()).toEqual(unavailable);
    const stop = new AbortController();
    await install('#!/bin/sh\necho > "$HOME/started"\nexec sleep 30\n');
    const slow = look(stop.signal);
    await vi.waitFor(() => readFile(join(temp, 'started')), 10_000);
    stop.abort();
    expect(await slow).toEqual(unavailable);

    // Without the program it cannot sign out, so the sign-in is kept.
    await rm(executable);
    expect(await runtime.logins.forget('usual', live())).toBe(false);
    expect(await folders.config('usual')).toBeDefined();
    await writeFile(executable, signedOutScript);
    await chmod(executable, 0o700);
    expect(await look()).toEqual(incompatible('sign-in-required'));
    expect(await runtime.logins.forget('usual', live())).toBe(true);
    expect(await folders.config('usual')).toBeUndefined();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('a dangling first launcher permits Homebrew but an unusable present launcher does not', async () => {
  const f = fixture();
  const temp = await signedInFolder();
  const first = join(temp, '.local/bin/claude');
  const brew = join(temp, 'brew-claude');
  const runtime = installedClaude(temp, temp, f.boundary, brew);
  const look = () => runtime.inspect('usual', live());
  try {
    await writeFile(brew, '', { mode: 0o700 });
    await rm(first);
    await symlink(join(temp, 'not-present'), first);
    expect(await look()).toMatchObject({ kind: 'matching' });
    expect(f.version).toHaveBeenLastCalledWith(
      expect.objectContaining({ executable: brew }),
    );

    f.version.mockClear();
    await rm(first);
    await mkdir(first);
    expect(await look()).toEqual(incompatible('version-unsupported'));
    await rm(first, { recursive: true });
    await writeFile(first, '', { mode: 0o600 });
    expect(await look()).toEqual(incompatible('version-unsupported'));
    await chmod(first, 0o722);
    expect(await look()).toEqual(incompatible('version-unsupported'));
    expect(f.version).not.toHaveBeenCalled();

    await chmod(first, 0o700);
    f.version.mockResolvedValueOnce('2.1.327 (Claude Code)');
    expect(await look()).toEqual(incompatible('version-unsupported'));
    f.version.mockRejectedValueOnce(
      Object.assign(new Error('spawn'), { code: 'ENOENT' }),
    );
    expect(await look()).toEqual({ kind: 'unavailable' });
    expect(f.version.mock.calls.map(([launch]) => launch.executable)).toEqual([
      first,
      first,
    ]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test.each(['version probe', 'account probe'] as const)(
  'loss of the selected file after the %s prevents the next invocation',
  async (stage) => {
    const f = fixture();
    const temp = await signedInFolder();
    const executable = join(temp, '.local/bin/claude');
    try {
      if (stage === 'version probe')
        f.version.mockImplementationOnce(async () => {
          await rm(executable);
          return fixtureVersion + ' (Claude Code)';
        });
      else
        f.boundary.account.mockImplementationOnce(async () => {
          await rm(executable);
          return f.auth;
        });
      const runtime = installedClaude(temp, temp, f.boundary);
      expect(await runtime.inspect('usual', live())).toEqual({
        kind: 'unavailable',
      });
      expect(f.boundary.account).toHaveBeenCalledTimes(
        Number(stage === 'account probe'),
      );
      expect(f.spawn).not.toHaveBeenCalled();
      expect(f.prompts).not.toHaveBeenCalled();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test.each(['retarget only', 'pruned', 'replaced', 'permissions'] as const)(
  'an updater that leaves the selected executable %s never mixes files in one session',
  async (change) => {
    const f = fixture();
    const temp = await signedInFolder();
    const launcher = join(temp, '.local/bin/claude');
    const old = join(temp, 'old-claude');
    const current = join(temp, 'current-claude');
    const newVersion = '13.0.1';
    const runtime = installedClaude(temp, temp, f.boundary);
    const input = { prompt: 'Synthetic input', completionLimit: 4096 };
    try {
      await rm(launcher);
      for (const file of [old, current])
        await writeFile(file, '', { mode: 0o700 });
      await symlink(old, launcher);
      const binding = await runtime.inspect('usual', live());
      if (binding.kind !== 'matching') throw new Error('Expected an account');
      const opened = await runtime.prepare(
        'usual',
        { identity: binding.value.identity, model, limit: 4096 },
        live(),
      );
      if (opened.kind !== 'matching') throw new Error('Expected a session');
      await rm(launcher);
      await symlink(current, launcher);
      if (change === 'pruned' || change === 'replaced') await rm(old);
      if (change === 'replaced')
        await writeFile(old, 'Different file', { mode: 0o700 });
      if (change === 'permissions') await chmod(old, 0o722);
      const result = await opened.value.submit(input, live());
      expect(result.kind).toBe(
        change === 'retarget only' ? 'complete' : 'pre-send',
      );
      expect(f.prompts).toHaveBeenCalledTimes(
        change === 'retarget only' ? 1 : 0,
      );
      for (const calls of [
        f.version.mock.calls,
        f.boundary.account.mock.calls,
        f.spawn.mock.calls,
      ])
        expect(calls.map(([launch]) => launch.executable)).toEqual([old, old]);

      f.version.mockResolvedValue(newVersion + ' (Claude Code)');
      f.frames[0]!.claude_code_version = newVersion;
      const next = await runtime.prepare(
        'usual',
        { identity: binding.value.identity, model, limit: 4096 },
        live(),
      );
      if (next.kind !== 'matching')
        throw new Error('Expected the updated session');
      expect(next.value.account).toEqual(binding.value);
      expect((await next.value.submit(input, live())).kind).toBe('complete');
      for (const call of [f.version, f.boundary.account, f.spawn])
        expect(call.mock.lastCall?.[0]).toMatchObject({
          executable: current,
          env: {
            CLAUDE_CONFIG_DIR: join(temp, 'claude-sign-ins/usual/config'),
          },
        });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test('the selected file is still checked when the SDK eventually asks for the prompt', async () => {
  const pulling = Promise.withResolvers<void>();
  const f = fixture({ beforeTurn: () => pulling.promise });
  const temp = await signedInFolder();
  try {
    const seat = await openSeat(f, temp);
    const completed = seat.submit(
      { prompt: 'Synthetic input', completionLimit: 4096 },
      live(),
    );
    // submit has accepted the input, but the SDK has not pulled it yet.
    await rm(join(temp, '.local/bin/claude'));
    pulling.resolve();
    expect(await completed).toEqual({ kind: 'pre-send' });
    expect(f.prompts).not.toHaveBeenCalled();
  } finally {
    pulling.resolve();
    await f.settlePrompts();
    await rm(temp, { recursive: true, force: true });
  }
});

test('installed adapter attests without a prompt and submits on exactly the checked session', async () => {
  const f = fixture();
  const temp = await signedInFolder();
  try {
    const installed = installedClaude(temp, temp, f.boundary);
    const check = await installed.inspect('usual', live());
    if (check.kind !== 'matching') throw new Error('Expected an account');
    await f.settlePrompts();
    expect(f.prompts).not.toHaveBeenCalled();
    const { identity } = check.value;
    const opened = await installed.prepare(
      'usual',
      { identity, model, limit: 16_384 },
      live(),
    );
    if (opened.kind !== 'matching') throw new Error('Expected a session');
    const seat = opened.value;
    expect(seat.account).toEqual(check.value);
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(f.current).toHaveBeenLastCalledWith(model);
    expect(f.prompts).not.toHaveBeenCalled();
    const { options } = f.query.mock.calls[1]![0];
    expect(options).toMatchObject({
      tools: [],
      skills: [],
      plugins: [],
      hooks: {},
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      mcpServers: {},
      permissionMode: 'dontAsk',
      thinking: { type: 'adaptive' },
      effort: 'medium',
      extraArgs: { 'safe-mode': null, 'disable-slash-commands': null },
      settings: {
        syncClaudeAiPlugins: false,
        syncClaudeAiSkills: false,
        disableBundledSkills: true,
        enabledPlugins: knownOff,
        disableClaudeAiConnectors: true,
        disableAutoMode: 'disable',
        disableAllHooks: true,
      },
    });
    const [launch] = f.spawn.mock.calls[1]!;
    expect(launch.executable).toBe(join(temp, '.local/bin/claude'));
    expect(launch.cwd).toContain(temp + '/accomplice-claude-');
    expect(launch.env).toMatchObject({
      HOME: temp,
      CLAUDE_CONFIG_DIR: join(temp, 'claude-sign-ins', 'usual', 'config'),
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '16384',
    });
    for (const forbidden of [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_BASE_URL',
      'HTTPS_PROXY',
      'NODE_OPTIONS',
    ])
      expect(launch.env).not.toHaveProperty(forbidden);
    const input = {
      prompt: 'Synthetic input',
      completionLimit: 16_384,
    };
    const signal = new AbortController().signal;
    expect(await seat.submit(input, signal)).toEqual({
      kind: 'complete',
      text: '{"summary":"Synthetic"}',
      continuation: true,
      listPriceEligible: true,
      tokens: { input: 8, output: 10, cacheRead: null, cacheWrite: 0 },
    });
    expect(await seat.submit(input, signal)).toEqual({ kind: 'pre-send' });
    expect(f.prompts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: { role: 'user', content: 'Synthetic input' },
      }),
    );
    seat.close();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test.each([
  ['CLI version', incompatible('version-unsupported')],
  ['signed out', incompatible('sign-in-required')],
  ['CLI plan', incompatible('account-unverified')],
  ['SDK version', { kind: 'unavailable' }],
  ['SDK account', incompatible('account-unverified')],
  ['workspace', incompatible('account-unverified')],
  ['another account', incompatible('account-changed')],
  ['missing model', { kind: 'model-unavailable' }],
  ['malformed model', { kind: 'unavailable' }],
  ['model selection', { kind: 'unavailable' }],
] as const)(
  'installed adapter rejects %s disagreement before yielding a prompt',
  async (which, outcome) => {
    const f = fixture();
    const temp = await signedInFolder();
    try {
      const runtime = installedClaude(temp, temp, f.boundary);
      const seen = await runtime.inspect('usual', live());
      if (seen.kind !== 'matching') throw new Error('Expected an account');
      f.boundary.sdk.mockClear();
      if (which === 'CLI version')
        f.version.mockResolvedValueOnce('2.1.327 (Claude Code)');
      if (which === 'signed out') f.auth.loggedIn = false;
      if (which === 'CLI plan') f.auth.subscriptionType = 'Claude Team';
      if (which === 'SDK version')
        f.boundary.sdk.mockResolvedValueOnce({
          version: '0.0.0',
          query: f.query,
        });
      if (which === 'SDK account') f.account.apiKeySource = 'user';
      if (which === 'workspace') f.auth.orgName = 'Different team';
      if (which === 'another account') f.auth.orgId = 'other-fixture-id';
      if (which === 'missing model')
        f.supportedModels.mockResolvedValueOnce([{ value: other }]);
      if (which === 'malformed model')
        f.supportedModels.mockResolvedValueOnce([
          { value: model, resolvedModel: '' },
        ]);
      if (which === 'model selection')
        f.current.mockRejectedValueOnce(new Error('Not acknowledged'));
      expect(
        await runtime.prepare(
          'usual',
          { identity: seen.value.identity, model, limit: 4096 },
          live(),
        ),
      ).toMatchObject(outcome);
      await f.settlePrompts();
      if (which === 'CLI plan' || which === 'signed out')
        expect(f.boundary.sdk).not.toHaveBeenCalled();
      expect(f.prompts).not.toHaveBeenCalled();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);

/** The session that a real call opens after its account was checked. */
async function openSeat(f: ReturnType<typeof fixture>, temp: string) {
  const runtime = installedClaude(temp, temp, f.boundary);
  const check = await runtime.inspect('usual', live());
  if (check.kind !== 'matching') throw new Error('Expected an account');
  const { identity } = check.value;
  const opened = await runtime.prepare(
    'usual',
    { identity, model, limit: 4096 },
    live(),
  );
  if (opened.kind !== 'matching') throw new Error('Expected a session');
  return opened.value;
}

test('abort does not prove that activity behind a confirmed handoff stopped', async () => {
  const upstream = Promise.withResolvers<void>();
  const lateRequest = vi.fn();
  const f = fixture({
    async beforeTerminal() {
      await upstream.promise;
      lateRequest();
    },
  });
  const temp = await signedInFolder();
  try {
    const seat = await openSeat(f, temp);
    const permit = new AbortController();
    const result = seat.submit(
      { prompt: 'Synthetic input', completionLimit: 4096 },
      permit.signal,
    );
    await vi.waitFor(() => expect(f.prompts).toHaveBeenCalledOnce());
    permit.abort();
    expect(await result).toEqual({ kind: 'ambiguous', handedOff: true });
    upstream.resolve();
    await vi.waitFor(() => expect(lateRequest).toHaveBeenCalledOnce());
    seat.close();
  } finally {
    upstream.resolve();
    await rm(temp, { recursive: true, force: true });
  }
});

const startWithoutMessage = {
  type: 'stream_event',
  event: { type: 'message_start' },
};
const rejectedBlock = {
  type: 'stream_event',
  event: { type: 'content_block_start', content_block: { type: 'tool_use' } },
};
const badUsage = { 'invented-model': {} };

async function submitFrames(f: ReturnType<typeof fixture>) {
  const temp = await signedInFolder();
  try {
    const seat = await openSeat(f, temp);
    try {
      return await seat.submit(
        { prompt: 'Invented prompt', completionLimit: 4096 },
        live(),
      );
    } finally {
      seat.close();
      await f.settlePrompts();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

test.each([
  ['prompt_too_long', { kind: 'input-too-long' }],
  ['api_error', { kind: 'ambiguous', handedOff: true }],
] as const)(
  'uses typed terminal length evidence, not a textual claim (%s)',
  async (terminal_reason, expected) => {
    const f = fixture();
    f.frames.splice(
      1,
      f.frames.length - 1,
      { type: 'assistant', error: 'invalid_request' },
      {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        terminal_reason,
        errors: ['prompt_too_long'],
      },
    );
    expect(await submitFrames(f)).toEqual(expected);
  },
);

test.each([
  [
    'session-changed',
    'session',
    0,
    true,
    ([init]: Record<string, unknown>[]) => [
      init,
      { ...init, session_id: 'other', model: 'also-invalid' },
    ],
  ],
  [
    'session-changed',
    'session',
    1,
    true,
    ([init]: Record<string, unknown>[]) => [
      init,
      { ...startWithoutMessage, session_id: 'other' },
    ],
  ],
  [
    'invalid-init',
    'init',
    0,
    false,
    ([init]: Record<string, unknown>[]) => [{ ...init, model: 'wrong' }],
    ['model'],
  ],
  [
    'invalid-init',
    'init',
    0,
    true,
    ([init]: Record<string, unknown>[]) => [init, init, startWithoutMessage],
    ['duplicate-init'],
  ],
  [
    'invalid-stream-model',
    'stream',
    1,
    true,
    ([init]: Record<string, unknown>[]) => [init, startWithoutMessage],
  ],
  [
    'invalid-stream-model',
    'stream',
    2,
    true,
    ([init, accepted]: Record<string, unknown>[]) => [
      init,
      accepted,
      startWithoutMessage,
    ],
  ],
  [
    'invalid-content-block',
    'stream',
    0,
    true,
    ([init]: Record<string, unknown>[]) => [init, rejectedBlock],
  ],
  [
    'assistant-error',
    'assistant',
    0,
    true,
    ([init]: Record<string, unknown>[]) => [
      init,
      { type: 'assistant', error: 'oauth_org_not_allowed' },
    ],
  ],
  [
    'invalid-assistant-payload',
    'assistant',
    0,
    true,
    ([init]: Record<string, unknown>[]) => [
      init,
      {
        type: 'assistant',
        message: { model, content: [{ type: 'tool_use' }] },
      },
    ],
  ],
  [
    'invalid-terminal-model-usage',
    'result',
    2,
    true,
    (frames: Record<string, unknown>[]) => [
      ...frames.slice(0, -1),
      { ...frames.at(-1), modelUsage: badUsage },
    ],
  ],
] as const)(
  '%s at %s logs %i observed starts and handoff %s',
  async (
    ...[
      reasonCode,
      stage,
      observedStreamStarts,
      handedOff,
      frames,
      initCheckCodes,
    ]
  ) => {
    const f = fixture({ beforePrompt: !handedOff });
    f.frames.splice(
      0,
      f.frames.length,
      ...frames(f.frames).map((frame) => ({
        ...frame,
        arbitraryProviderField: 'invented-event-secret',
      })),
    );
    const reply = await submitFrames(f);
    expect(JSON.stringify(reply).includes('invented-event-secret')).toBe(false);
    expect(reply).toEqual({
      kind: 'identity-or-billing',
      handedOff,
      diagnostic: {
        reasonCode,
        stage,
        handoffObserved: handedOff,
        observedStreamStarts,
        ...(initCheckCodes && { initCheckCodes }),
      },
    });
    expect(f.prompts).toHaveBeenCalledTimes(Number(handedOff));
  },
);

test.each([
  ['session-id', { session_id: '' }],
  ['session-id', { session_id: undefined }],
  ['claude-code-version', { claude_code_version: 'invented-version-secret' }],
  ['model', { model: 'invented-model-secret' }],
  ['api-key-source', { apiKeySource: 'invented-source-secret' }],
  ['tools', { tools: ['invented-tool-secret'] }],
  ['mcp-servers', { mcp_servers: ['invented-mcp-secret'] }],
  ['plugins', { plugins: ['invented-plugin-secret'] }],
  ['plugins', { plugin_errors: ['invented-plugin-secret'] }],
  ['plugins', { plugins: [] }],
  ['plugins', { plugins: undefined }],
  ['plugins', { plugins: [guard, guard] }],
  ['plugins', { plugins: [{ ...guard, path: 'invented-plugin-secret' }] }],
  ['plugins', { plugins: [{ ...guard, source: 'invented-plugin-secret' }] }],
  ['plugins', { plugins: [{ ...guard, name: 'invented-plugin-secret' }] }],
  ['skills', { skills: ['invented-skill-secret'] }],
] as const)('init failure maps to %s', async (code, fields) => {
  const f = fixture();
  Object.assign(f.frames[0]!, fields);
  const reply = await submitFrames(f);
  expect(/invented-[\w-]+-secret/.test(JSON.stringify(reply))).toBe(false);
  expect(reply).toEqual({
    kind: 'identity-or-billing',
    handedOff: true,
    diagnostic: {
      reasonCode: 'invalid-init',
      stage: 'init',
      handoffObserved: true,
      observedStreamStarts: 0,
      initCheckCodes: [code],
    },
  });
});

test('invalid same-session init records failed fields before the duplicate check', async () => {
  const f = fixture();
  f.frames.splice(1, 0, { ...f.frames[0], skills: ['unused'], model: 'wrong' });
  expect(await submitFrames(f)).toEqual({
    kind: 'identity-or-billing',
    handedOff: true,
    diagnostic: {
      reasonCode: 'invalid-init',
      stage: 'init',
      handoffObserved: true,
      observedStreamStarts: 0,
      initCheckCodes: ['model', 'skills', 'duplicate-init'],
    },
  });
});

test('init issue mapping deduplicates and orders exact single-field paths', () => {
  const issues = [
    { path: ['skills'] },
    { path: ['model', 0] },
    { path: [] },
    { path: ['invented-path-secret'] },
    { path: ['skills'] },
    { path: ['claude_code_version'], message: 'invented-message-secret' },
  ];
  for (const order of [issues, [...issues].reverse()]) {
    expect(initRejectionCodes(true, () => order)).toEqual([
      'claude-code-version',
      'skills',
      'duplicate-init',
      'unknown-init-check',
    ]);
  }
  expect(initRejectionCodes(false, () => [])).toEqual(['unknown-init-check']);
  expect(
    initRejectionCodes(true, () => [
      {
        get path(): string[] {
          throw new Error('invented-issue-exception-secret');
        },
      },
    ]),
  ).toEqual(['duplicate-init', 'unknown-init-check']);
});

test.each(['none', 'oauth'] as const)(
  'valid %s init still completes',
  async (apiKeySource) => {
    const f = fixture();
    Object.assign(f.frames[0]!, {
      apiKeySource,
      plugins: [apiKeySource === 'none' ? checkedGuard : guard],
      skills: apiKeySource === 'none' ? [] : undefined,
    });
    const reply = await submitFrames(f);
    expect(reply).toMatchObject({
      kind: 'complete',
      text: '{"summary":"Synthetic"}',
    });
    expect(reply).not.toHaveProperty('diagnostic');
  },
);

test('an init with a non-string session ID fails the outer parse', async () => {
  const f = fixture();
  f.frames[0]!.session_id = 123;
  expect(await submitFrames(f)).toEqual({ kind: 'ambiguous', handedOff: true });
});

test('an earlier malformed success is ambiguous even with invalid model usage', async () => {
  const f = fixture();
  Object.assign(f.frames.at(-1)!, {
    modelUsage: badUsage,
    permission_denials: [{}],
  });
  expect(await submitFrames(f)).toEqual({ kind: 'ambiguous', handedOff: true });
});

test('a malformed outer stream frame is not a rejection diagnostic', async () => {
  const f = fixture();
  f.frames[1] = { ...startWithoutMessage, session_id: 123 };
  expect(await submitFrames(f)).toEqual({ kind: 'ambiguous', handedOff: true });
});

test('quota after zero accepted starts is not a rejection diagnostic', async () => {
  const f = fixture();
  f.frames.splice(
    1,
    f.frames.length - 1,
    { type: 'assistant', error: 'rate_limit' },
    { type: 'result', is_error: true, num_turns: 0 },
  );
  expect(await submitFrames(f)).toEqual({ kind: 'quota', handedOff: true });
});

test.each([
  ['five_hour', 'rejected', 1_900_000_000_000],
  ['seven_day', 'rejected', 1_900_000_000_000],
  ['seven_day_opus', 'rejected', undefined],
  ['seven_day_sonnet', 'rejected', undefined],
  ['overage', 'rejected', undefined],
  [undefined, 'rejected', undefined],
  ['five_hour', 'blocked', undefined],
])(
  'a %s limit that is %s says when the account is usable again: %s',
  async (rateLimitType, status, resetsAtMs) => {
    const f = fixture();
    f.frames.splice(
      1,
      f.frames.length - 1,
      {
        type: 'rate_limit_event',
        rate_limit_info: { status, rateLimitType, resetsAt: 1_900_000_000 },
      },
      { type: 'result', is_error: true, num_turns: 0 },
    );
    expect(await submitFrames(f)).toEqual({
      kind: 'quota',
      handedOff: true,
      ...(resetsAtMs && { resetsAtMs }),
    });
  },
);

test('the observational count becomes and stays unknown after overflow', () => {
  expect(incrementObservedStreamStarts(0)).toBe(1);
  expect(incrementObservedStreamStarts(Number.MAX_SAFE_INTEGER - 1)).toBe(
    Number.MAX_SAFE_INTEGER,
  );
  expect(incrementObservedStreamStarts(Number.MAX_SAFE_INTEGER)).toBeNull();
  expect(incrementObservedStreamStarts(null)).toBeNull();
});

test('unknown fields in the isolation replies still connect', async () => {
  const f = fixture();
  Object.assign(f.status, { added_later: true });
  Object.assign(f.skillStatus, { added_later: ['anything'] });
  const temp = await signedInFolder();
  try {
    expect(
      await installedClaude(temp, temp, f.boundary).inspect('usual', live()),
    ).toMatchObject({ kind: 'matching' });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test.each([
  { plugins: [] },
  { plugins: [guard] },
  { plugins: undefined },
  { commands: undefined },
  { mcpServers: undefined },
  { plugins: [{ ...checkedGuard, source: 'other@builtin' }] },
  { plugins: [{ ...checkedGuard, path: 'other' }] },
  { plugins: [{ ...checkedGuard, name: 'other' }] },
  { commands: ['other'] },
  { mcpServers: ['other'] },
  { error_count: 1 },
  { held: true },
  { skills: ['other'] },
  { skills: undefined },
  { skills: [], held: true },
])('blocks unexpected extensions before handoff %#', async (change) => {
  const f = fixture();
  if ('skills' in change) Object.assign(f.skillStatus, change);
  else Object.assign(f.status, change);
  const temp = await signedInFolder();
  try {
    expect(
      await installedClaude(temp, temp, f.boundary).inspect('usual', live()),
    ).toEqual(
      'held' in change && !('skills' in change)
        ? { kind: 'unavailable' }
        : incompatible('isolation-unverified'),
    );
    await f.settlePrompts();
    expect(f.prompts).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledOnce();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

/** What each session was told to turn off, oldest first. */
const turnedOff = (f: ReturnType<typeof fixture>) =>
  f.query.mock.calls.map(
    ([{ options }]) =>
      (options.settings as { enabledPlugins: Record<string, boolean> })
        .enabledPlugins,
  );

test('new built-in plugins are turned off in a new session, which alone gets the prompt', async () => {
  const f = fixture();
  const all = [
    checkedGuard,
    builtIn('cc-plugin-new'),
    { ...builtIn('cc-plugin-2'), version: '1.0.0' },
  ];
  const off = {
    ...knownOff,
    'cc-plugin-new@builtin': false,
    'cc-plugin-2@builtin': false,
  };
  const sessions: { prompts: number; closed: boolean }[] = [];
  const query = f.query.getMockImplementation()!;
  f.query.mockImplementation(({ prompt, options }) => {
    const seen = { prompts: 0, closed: false };
    sessions.push(seen);
    const counted = (async function* () {
      for await (const turn of prompt) {
        seen.prompts++;
        yield turn;
      }
    })();
    const session = query({ prompt: counted, options });
    const { enabledPlugins } = options.settings as {
      enabledPlugins: Record<string, boolean>;
    };
    return Object.assign(session, {
      reloadPlugins: async () => ({
        ...f.status,
        plugins: all.filter(({ source }) => enabledPlugins[source] !== false),
      }),
      close: () => {
        seen.closed = true;
      },
    });
  });
  const temp = await signedInFolder();
  try {
    const seat = await openSeat(f, temp);
    // The look and the send each needed two sessions.
    expect(turnedOff(f)).toEqual([knownOff, off, knownOff, off]);
    expect(sessions.map(({ closed }) => closed)).toEqual([
      true,
      true,
      true,
      false,
    ]);
    const reply = await seat.submit(
      { prompt: 'Synthetic input', completionLimit: 4096 },
      live(),
    );
    expect(reply.kind).toBe('complete');
    await f.settlePrompts();
    expect(sessions.map(({ prompts }) => prompts)).toEqual([0, 0, 0, 1]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

const added = builtIn('cc-plugin-new');
test.each([
  ['stays on', [checkedGuard, added], [checkedGuard, added], 2],
  ['is replaced', [checkedGuard, added], [checkedGuard, builtIn('newer')], 2],
  ['hides a missing guard', [added], [], 2],
  ['turns off the guard too', [checkedGuard, added], [], 2],
  ['comes with an outside plugin', [checkedGuard, added, guard], [], 1],
  [
    'has another source',
    [checkedGuard, { ...added, source: 'cc-plugin-new@other' }],
    [checkedGuard],
    1,
  ],
  [
    'has another path',
    [checkedGuard, { ...added, path: '/plugins/new' }],
    [checkedGuard],
    1,
  ],
  [
    'has an unknown field',
    [checkedGuard, { ...added, scope: 'managed' }],
    [checkedGuard],
    1,
  ],
] as const)(
  'a new built-in plugin still blocks when it %s',
  async (_, before, after, count) => {
    const f = fixture();
    const reloads = vi
      .fn()
      .mockResolvedValue({ ...f.status, plugins: after })
      .mockResolvedValueOnce({ ...f.status, plugins: before });
    const query = f.query.getMockImplementation()!;
    f.query.mockImplementation((input) =>
      Object.assign(query(input), { reloadPlugins: reloads }),
    );
    const temp = await signedInFolder();
    try {
      expect(
        await installedClaude(temp, temp, f.boundary).inspect('usual', live()),
      ).toEqual(incompatible('isolation-unverified'));
      await f.settlePrompts();
      expect(f.prompts).not.toHaveBeenCalled();
      expect(f.close).toHaveBeenCalledTimes(count);
      expect(turnedOff(f)).toHaveLength(count);
      for (const off of turnedOff(f))
        expect(off).not.toHaveProperty([checkedGuard.source]);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test('a second session has to pass every check itself', async () => {
  const f = fixture();
  Object.assign(f.status, { plugins: [checkedGuard, added] });
  const query = f.query.getMockImplementation()!;
  f.query.mockImplementation((input) => {
    if (f.query.mock.calls.length === 2)
      Object.assign(f.status, { plugins: [checkedGuard], commands: ['other'] });
    return query(input);
  });
  const temp = await signedInFolder();
  try {
    expect(
      await installedClaude(temp, temp, f.boundary).inspect('usual', live()),
    ).toEqual(incompatible('isolation-unverified'));
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(f.boundary.account).toHaveBeenCalledTimes(2);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
