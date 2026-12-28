// Invented events only. No executable, SDK module, or provider request is started.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ClaudeFolders } from '../dist/claude-folders.js';
import { installedClaude } from '../dist/claude-runtime.js';

export const sentinels = [
  'invented-session-secret',
  'invented-event-secret',
  'arbitraryProviderField',
  'invented-account-secret',
  'invented-model-secret',
  'invented-prompt-secret',
  'invented-output-secret',
  'invented-sink-exception-secret',
  'invented-init-code-secret',
];

export function safeDiagnostics(output) {
  return sentinels.every((sentinel) => !output.includes(sentinel));
}

const model = 'claude-haiku-5-5';
const organization = 'Invented Team';
const session_id = 'invented-session-secret';
const guard = { name: 'cc-plugin-sec-default', path: 'builtin' };
const init = {
  type: 'system',
  subtype: 'init',
  model,
  claude_code_version: '12.10.1000',
  apiKeySource: 'oauth',
  tools: [],
  mcp_servers: [],
  plugins: [guard],
};
const start = {
  type: 'stream_event',
  event: { type: 'message_start', message: { model } },
};
const badStart = {
  type: 'stream_event',
  event: { type: 'message_start', message: { model: 'invented-model-secret' } },
};
const stop = {
  type: 'stream_event',
  event: { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
};
const success = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  stop_reason: 'end_turn',
  result: JSON.stringify({
    title: 'Synthetic Claude conversation',
    summary: 'Synthetic Claude summary.',
    state: 'Open',
    mover: [],
    outcome: null,
    progress: null,
  }),
  usage: {
    input_tokens: 8,
    output_tokens: 12,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  },
};
const assistantError = { type: 'assistant', error: 'billing_error' };
const rejectedResult = {
  ...success,
  result: '{"summary":"invented-output-secret"}',
};
const rejectedInit = [
  { ...init, model: 'invented-model-secret' },
  rejectedResult,
];
const cases = {
  'session-changed': [
    init,
    { ...badStart, session_id: 'invented-session-secret-other' },
  ],
  'invalid-init': rejectedInit,
  'invalid-init-post': [{ ...init, claude_code_version: '13.0.0' }, success],
  'invalid-init-post-absent': rejectedInit,
  'invalid-init-post-invalid': rejectedInit,
  'invalid-init-post-sink-failure': rejectedInit,
  'valid-none-init': [
    { ...init, apiKeySource: 'none', skills: [] },
    start,
    stop,
    success,
  ],
  'invalid-stream-model': [init, badStart],
  'invalid-stream-model-later': [
    init,
    start,
    { type: 'stream_event', event: { type: 'message_start' } },
  ],
  'invalid-content-block': [
    init,
    {
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        content_block: { type: 'tool_use' },
      },
    },
  ],
  'assistant-error': [init, assistantError, rejectedResult],
  'assistant-error-absent': [init, assistantError, rejectedResult],
  'assistant-error-invalid': [init, assistantError, rejectedResult],
  'assistant-error-sink-failure': [init, assistantError, rejectedResult],
  'invalid-assistant-payload': [
    init,
    { type: 'assistant', message: { model, content: [{ type: 'tool_use' }] } },
  ],
  'invalid-terminal-model-usage': [
    init,
    start,
    stop,
    { ...rejectedResult, modelUsage: { 'invented-model-secret': {} } },
  ],
  quota: [
    init,
    { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } },
    { type: 'result', is_error: true, num_turns: 0 },
  ],
  ambiguity: [init, { type: 'assistant', error: 'unrelated' }],
};

/** The accounts in `cutOff` cannot be reached, so work for them only waits. */
export const reachable = (runtime, cutOff) => ({
  logins: runtime.logins,
  inspect: async (login, signal) =>
    cutOff.has(login)
      ? { kind: 'unavailable' }
      : runtime.inspect(login, signal),
  prepare: async (login, expected, signal) =>
    cutOff.has(login)
      ? { kind: 'unavailable' }
      : runtime.prepare(login, expected, signal),
});

/** Real folders, and a browser that signs in at once. */
export function fixtureLogins(directory) {
  const folders = new ClaudeFolders(directory);
  return {
    signIn: async (login) => !!(await folders.create(login)),
    list: () => folders.list(),
    async forget(login) {
      await folders.remove(login);
      return true;
    },
  };
}

/** The real session checks over invented events, with an account for each login. */
export function checkedClaudeFixture(directory, getMode, onSubmission) {
  const accounts = new Map();
  const at = (login) => {
    if (!accounts.has(login))
      accounts.set(
        login,
        checkedAccount(
          directory,
          `invented-account-secret-${login}@example.test`,
          getMode,
          (limit) => onSubmission(login, limit),
        ),
      );
    return accounts.get(login);
  };
  const bin = join(directory, '.local/bin');
  let installed;
  const install = () =>
    (installed ??= mkdir(bin, { recursive: true }).then(() =>
      writeFile(join(bin, 'claude'), '#!/bin/sh\nexit 99\n', { mode: 0o700 }),
    ));
  return {
    logins: fixtureLogins(directory),
    async inspect(login, signal) {
      await install();
      return at(login).inspect(login, signal);
    },
    async prepare(login, expected, signal) {
      await install();
      const session = await at(login).prepare(login, expected, signal);
      if (session.kind !== 'matching') return session;
      return { ...session, value: faulty(session.value, getMode) };
    },
  };
}

function checkedAccount(directory, email, getMode, onSubmission) {
  return installedClaude(directory, directory, {
    async version() {
      return '12.10.1000 (Claude Code)';
    },
    async account() {
      return {
        loggedIn: true,
        apiProvider: 'firstParty',
        subscriptionType: 'team',
        authMethod: 'oauth',
        email,
        orgId: 'invented-org',
        orgName: organization,
      };
    },
    spawn() {},
    async signOut() {},
    async sdk() {
      return {
        version: '0.3.346',
        query({ prompt, options }) {
          options.spawnClaudeCodeProcess({
            command: options.pathToClaudeCodeExecutable,
            args: [],
          });
          return {
            async accountInfo() {
              return { email, apiProvider: 'firstParty', organization };
            },
            async supportedModels() {
              return [{ value: model }];
            },
            async supportedCommands() {
              return [];
            },
            async reloadPlugins() {
              return {
                plugins: [
                  { ...guard, source: 'cc-plugin-sec-default@builtin' },
                ],
                commands: [],
                mcpServers: [],
                error_count: 0,
              };
            },
            async reloadSkills() {
              return { skills: [] };
            },
            async mcpServerStatus() {
              return [];
            },
            async setModel(exact) {
              if (exact !== model) throw new Error('Fixture model mismatch');
            },
            close() {},
            async *[Symbol.asyncIterator]() {
              const mode = getMode();
              // Make the first invalid init occur before the SDK consumes the prompt.
              if (
                mode !== 'invalid-init' &&
                (await prompt[Symbol.asyncIterator]().next()).done
              )
                throw new Error('Fixture missing handoff');
              onSubmission(+options.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS);
              for (const frame of cases[mode] ?? [
                init,
                start,
                stop,
                start,
                stop,
                success,
              ])
                yield {
                  session_id,
                  arbitraryProviderField: 'invented-event-secret',
                  ...frame,
                };
            },
          };
        },
      };
    },
  });
}

/** Damage a reply between the session and the adapter. */
function faulty(seat, getMode) {
  return {
    ...seat,
    async submit(...params) {
      const mode = getMode();
      const result = await seat.submit(...params);
      if (
        mode === 'assistant-error-absent' ||
        mode === 'invalid-init-post-absent'
      )
        return { kind: result.kind, handedOff: result.handedOff };
      if (mode === 'invalid-init-post-invalid')
        return {
          ...result,
          diagnostic: {
            ...result.diagnostic,
            initCheckCodes: ['invented-init-code-secret'],
          },
        };
      if (mode === 'assistant-error-invalid')
        return {
          ...result,
          diagnostic: { ...result.diagnostic, observedStreamStarts: '0' },
        };
      if (mode === 'lost-reply')
        throw new Error('Fixture transport lost the reply');
      return result;
    },
  };
}
