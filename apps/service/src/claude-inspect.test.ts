import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { claudeCandidate, claudeRuntime } from '@accomplice/ai';
import { installedClaude } from './claude-runtime.js';
import type { ClaudeBoundary } from './claude-inspect.js';

function fixture(beforeTerminal?: () => Promise<void>) {
  const account = {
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
  const frames = [
    {
      type: 'system',
      subtype: 'init',
      model: claudeCandidate,
      claude_code_version: claudeRuntime.code,
      apiKeySource: 'oauth',
      tools: [],
      mcp_servers: [],
      plugins: [],
    },
    ...[1, 2].flatMap(() => [
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { model: claudeCandidate } },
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
  const current = vi.fn<(model: string) => Promise<void>>(async () => {});
  const close = vi.fn();
  const spawn = vi.fn<ClaudeBoundary['spawn']>();
  const query = vi.fn<Awaited<ReturnType<ClaudeBoundary['sdk']>>['query']>(
    ({ prompt, options }) => {
      const run = options.spawnClaudeCodeProcess as (params: object) => void;
      run({
        command: options.pathToClaudeCodeExecutable,
        args: ['--model', claudeCandidate],
      });
      const stream = prompt[Symbol.asyncIterator]();
      const consumed = stream.next().then((turn) => {
        if (!turn.done) prompts(turn.value);
        return turn;
      });
      return {
        async accountInfo() {
          return account;
        },
        async supportedModels() {
          return [{ value: 'haiku', resolvedModel: claudeCandidate }];
        },
        async mcpServerStatus() {
          return [];
        },
        setModel: current,
        close,
        async *[Symbol.asyncIterator]() {
          if (!(await consumed).done) {
            await beforeTerminal?.();
            for (const frame of frames)
              yield { ...frame, session_id: 'fixture-session' };
          }
        },
      };
    },
  );
  const version = vi.fn(async () => '2.1.328 (Claude Code)');
  const boundary = {
    async isolated() {
      return true;
    },
    async account() {
      return auth;
    },
    sdk: vi.fn(async () => ({ version: claudeRuntime.sdk as string, query })),
    spawn,
    version,
  } satisfies ClaudeBoundary;
  return {
    auth,
    account,
    boundary,
    close,
    current,
    frames,
    prompts,
    query,
    spawn,
    version,
  };
}

test('installed adapter attests without a prompt and submits on exactly the checked session', async () => {
  const f = fixture();
  const temp = await mkdtemp(join(tmpdir(), 'claude-fixture-'));
  try {
    const installed = installedClaude(
      '/nonexistent-fixture-home',
      temp,
      f.boundary,
    );
    const check = await installed.inspect();
    expect(check).toMatchObject({
      isolation: true,
      sameContext: true,
      models: [claudeCandidate],
    });
    expect(f.prompts).not.toHaveBeenCalled();
    const seat = await installed.prepare(
      {
        ...claudeRuntime,
        identity: check!.identity,
        label: check!.label,
        plan: 'team',
        revision: 1,
        model: claudeCandidate,
      },
      new AbortController().signal,
      'grouping-split',
      16_384,
    );
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(f.current).toHaveBeenLastCalledWith(claudeCandidate);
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
      settings: {
        disableClaudeAiConnectors: true,
        disableAutoMode: 'disable',
        disableAllHooks: true,
      },
    });
    const [launch] = f.spawn.mock.calls[1]!;
    expect(launch.executable).toBe(
      '/nonexistent-fixture-home/.local/share/claude/versions/2.1.328',
    );
    expect(launch.cwd).toContain(temp + '/accomplice-claude-');
    expect(launch.env).toMatchObject({
      HOME: '/nonexistent-fixture-home',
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
      recipe: 'grouping-split',
    } as const;
    expect(await seat!.countInput(input)).toBeGreaterThan(
      Buffer.byteLength(input.prompt),
    );
    const signal = new AbortController().signal;
    expect(await seat!.submit(input, signal)).toEqual({
      kind: 'complete',
      text: '{"summary":"Synthetic"}',
      continuation: true,
      listPriceEligible: true,
      tokens: { input: 8, output: 10, cacheRead: null, cacheWrite: 0 },
    });
    expect(await seat!.submit(input, signal)).toEqual({ kind: 'pre-send' });
    expect(f.prompts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: { role: 'user', content: 'Synthetic input' },
      }),
    );
    seat!.close();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test.each([
  'CLI version',
  'SDK version',
  'SDK account',
  'workspace',
  'model selection',
] as const)(
  'installed adapter rejects %s disagreement before yielding a prompt',
  async (which) => {
    const f = fixture();
    if (which === 'CLI version')
      f.version.mockResolvedValueOnce('wrong version');
    if (which === 'SDK version')
      f.boundary.sdk.mockResolvedValueOnce({
        version: '0.0.0',
        query: f.query,
      });
    if (which === 'SDK account') f.account.apiKeySource = 'user';
    if (which === 'workspace') f.auth.orgName = 'Different team';
    if (which === 'model selection')
      f.current.mockRejectedValueOnce(new Error('Not acknowledged'));
    const temp = await mkdtemp(join(tmpdir(), 'claude-fixture-'));
    try {
      expect(
        await installedClaude(
          '/nonexistent-fixture-home',
          temp,
          f.boundary,
        ).inspect(),
      ).toBeNull();
      expect(f.prompts).not.toHaveBeenCalled();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);

test('abort does not prove that activity behind a confirmed handoff stopped', async () => {
  const upstream = Promise.withResolvers<void>();
  const lateRequest = vi.fn();
  const f = fixture(async () => {
    await upstream.promise;
    lateRequest();
  });
  const temp = await mkdtemp(join(tmpdir(), 'claude-fixture-'));
  try {
    const runtime = installedClaude(
      '/nonexistent-fixture-home',
      temp,
      f.boundary,
    );
    const check = (await runtime.inspect())!;
    const binding = {
      ...claudeRuntime,
      identity: check.identity,
      label: check.label,
      plan: 'team',
      revision: 1,
      model: claudeCandidate,
    } as const;
    const seat = (await runtime.prepare(
      binding,
      new AbortController().signal,
      'summary',
      4096,
    ))!;
    const permit = new AbortController();
    const result = seat.submit(
      { prompt: 'Synthetic input', recipe: 'summary', completionLimit: 4096 },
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
