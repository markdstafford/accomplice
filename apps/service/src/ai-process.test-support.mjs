// Test-only composition: emitted writer, API, and broker, with no TCP listener,
// native login keychain, or real provider.
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { sql } from 'drizzle-orm';
import { openCommittedReader, MemorySecretStore } from '@accomplice/store';
import { buildApp } from '../dist/app.js';
import { DatabaseWorker } from '../dist/database-client.js';
import { AiHttp } from '../dist/ai-http.js';
import { ClaudeHandoff, installedClaude } from '../dist/claude-runtime.js';
import { broker } from '../dist/ai-broker.js';
import { ManagedSecrets } from '../dist/managed-secrets.js';
import { readSettings } from '../dist/settings.js';

process.once('message', async (init) => {
  const { directory, bearer, fixture, trackedKeys, transfer, count, team } =
    init;
  const safe = (value) =>
    !trackedKeys.some((key) => JSON.stringify(value).includes(key));
  // Say why before exiting; the parent prints stderr when its test fails.
  const exit = (reason) => {
    process.stderr.write(`AI test service: ${reason}\n`);
    process.exit(1);
  };
  let leaked = false;
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (!safe(message)) {
      leaked = true;
      throw new Error('Credential in worker message');
    }
    return post.call(this, message, ...rest);
  };
  const filename = join(directory, 'db.sqlite');
  const worker = new DatabaseWorker(
    {
      filename,
      composition: 'development',
      ...(transfer && { downloadLocalModel: true }),
      ...(fixture && { jobFixture: fixture }),
      ...(team && {
        conversationFixture: true,
        conversationFixtureClock: true,
      }),
      ...(count !== undefined && {
        aiFixtureCount: count,
        conversationFixtureClock: true,
      }),
    },
    () => exit('database worker exited'),
  );
  const startupFailure = await worker.ready;
  if (startupFailure) exit(`database worker failed at ${startupFailure}`);
  const reader = openCommittedReader(filename);
  const slotsPath = join(directory, 'fake-keychain');
  let failStage = false;
  let failPresenceSlot;
  let secretReads = 0;
  let presenceChecks = 0;
  const slots = {
    async get(key) {
      secretReads++;
      try {
        return await readFile(join(slotsPath, key), 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    },
    async has(key) {
      presenceChecks++;
      if (key === failPresenceSlot)
        throw new Error('Test Keychain unavailable');
      try {
        await access(join(slotsPath, key));
        return true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return false;
      }
    },
    async set(key, value) {
      if (failStage) throw new Error('Test stage failure');
      await mkdir(slotsPath, { recursive: true, mode: 0o700 });
      await writeFile(join(slotsPath, key), value, { mode: 0o600, flag: 'wx' });
    },
    async delete(key) {
      await rm(join(slotsPath, key), { force: true });
    },
  };
  const calls = [];
  let mode = 'ok';
  let elapsed = 0;
  const models = [
    'claude-haiku-4-5-20251001',
    'claude-sonnet-4-6',
    'fixture-embed',
    'fixture-chat',
  ];
  const reviewedIds = (prompt) =>
    JSON.parse(
      prompt
        .split('\nREVIEWED\n')
        .at(-1)
        .split(
          '\nReturn one complete JSON value without Markdown. Match this schema:',
          1,
        )[0],
    ).map(({ id }) => id);
  const provider = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init.headers);
    const key = headers.get('x-api-key');
    const data = init.body ? JSON.parse(init.body) : undefined;
    const isProbe = data?.messages?.some(
      (message) => message.content === 'Return exactly {"ok":true} as JSON.',
    );
    calls.push({
      host: url.host,
      path: url.pathname,
      model: data?.model ?? null,
      outputLimit: data?.max_completion_tokens ?? data?.max_tokens ?? null,
      ...(count !== undefined && {
        probe: !!isProbe,
        time: Date.now() + elapsed,
      }),
    });
    if (
      url.protocol === 'http:' &&
      (headers.has('authorization') ||
        headers.has('x-api-key') ||
        headers.has('cookie'))
    )
      throw new Error('Credentials in loopback request');
    if (url.protocol === 'https:' && (!key || key.includes('initial-rejected')))
      return Response.json({ error: { message: key } }, { status: 401 });
    if (url.pathname.endsWith('/models')) {
      return Response.json({
        data: models.map((id) => ({
          id,
          capabilities: { embeddings: id === 'fixture-embed' },
        })),
        has_more: false,
        object: 'list',
      });
    }
    if (mode === 'prompt-too-long' || mode === 'unknown-model') {
      const code =
        mode === 'prompt-too-long'
          ? 'context_length_exceeded'
          : 'model_not_found';
      return Response.json(
        { error: { type: 'invalid_request_error', code, message: key } },
        { status: 400 },
      );
    }
    if (mode === 'quota')
      return Response.json({ error: { message: key } }, { status: 402 });
    if (mode === 'bare-400')
      return Response.json({ error: { message: key } }, { status: 400 });
    if (mode === 'fail-once' || mode === 'held') {
      mode = 'held';
      return Response.json({ error: { message: key } }, { status: 502 });
    }
    const content = isProbe
      ? '{"ok":true}'
      : mode === 'echo-once'
        ? JSON.stringify({ same: key })
        : mode === 'invalid' || mode === 'invalid-once'
          ? '{"same":"not boolean"}'
          : '{"same":true}';
    const prompt = data?.messages?.find(({ role }) => role === 'user')?.content;
    const output =
      mode === 'split-remote' &&
      typeof prompt === 'string' &&
      prompt.includes('\nREVIEWED\n')
        ? JSON.stringify({
            segments: [
              {
                messageIds: reviewedIds(prompt),
                outcome: 'Synthetic remote partition',
              },
            ],
          })
        : content;
    if (mode === 'echo-once' || mode === 'invalid-once') mode = 'ok';
    if (url.pathname.endsWith('/chat/completions'))
      return Response.json({
        choices: [
          {
            finish_reason: mode === 'length-always' ? 'length' : 'stop',
            message: { content: output },
          },
        ],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 4,
          prompt_tokens_details: { cached_tokens: 2 },
          ...(mode === 'length-always' && {
            completion_tokens_details: { reasoning_tokens: 3 },
          }),
        },
        reported_cost: { amount_millionths: 130, currency: 'EUR' },
      });
    return Response.json({
      id: 'message',
      type: 'message',
      role: 'assistant',
      stop_reason: mode === 'length-always' ? 'max_tokens' : 'end_turn',
      content: [{ type: 'text', text: output }],
      usage: {
        input_tokens: 20,
        output_tokens: 10,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 2,
      },
    });
  };
  let logs = '';
  const secrets = new ManagedSecrets(
    worker,
    new MemorySecretStore(),
    slots,
    () => {},
  );
  const teamCalls = [];
  const teamRuntime = { prepares: 0, inputCounts: 0 };
  const teamReview = {
    identity: 'fixture-seat',
    label: 'Invented Team',
    models: ['claude-haiku-5-5'],
    code: '2.1.328',
    sdk: '0.3.346',
    isolation: true,
    sameContext: true,
    recipes: Object.fromEntries(
      [
        'grouping-pair',
        'grouping-split',
        'grouping-cut-recheck',
        'properties',
        'summary',
        'outcome-evidence',
        'topic-assignment',
        'ask-generation',
        'ask-reply',
        'unstructured-rules',
      ].map((name) => [
        name,
        {
          completion: name === 'grouping-split' ? 16384 : 8192,
          context: 65536,
        },
      ]),
    ),
  };
  let releaseTeam;
  let releasePreparation;
  const checkedRuntime = installedClaude(directory, directory, {
    async version() {
      return '2.1.328 (Claude Code)';
    },
    async account() {
      return {
        loggedIn: true,
        apiProvider: 'firstParty',
        subscriptionType: 'team',
        authMethod: 'oauth',
        email: 'invented@example.test',
        orgId: 'invented-org',
        orgName: 'Invented Team',
      };
    },
    spawn() {
      /* No executable or provider is started in this fixture. */
    },
    async sdk() {
      return {
        version: '0.3.346',
        query({ prompt, options }) {
          options.spawnClaudeCodeProcess({
            command: options.pathToClaudeCodeExecutable,
            args: [],
          });
          const model = 'claude-haiku-5-5';
          return {
            async accountInfo() {
              return {
                email: 'invented@example.test',
                apiProvider: 'firstParty',
                organization: 'Invented Team',
              };
            },
            async supportedModels() {
              return [{ value: model }];
            },
            async mcpServerStatus() {
              return [];
            },
            async setModel(exact) {
              if (exact !== model) throw new Error('Fixture model mismatch');
            },
            close() {},
            async *[Symbol.asyncIterator]() {
              const turn = await prompt[Symbol.asyncIterator]().next();
              if (turn.done) throw new Error('Fixture missing handoff');
              const session_id = 'synthetic-checked-session';
              const reserved = reader.readCommitted((db) =>
                db.get(sql`
                SELECT id FROM ai_subscription_calls WHERE recipe = 'summary' AND status = 'possible'
              `),
              );
              if (!reserved)
                throw new Error('Handoff without a committed possible send');
              teamCalls.push({
                recipe: 'summary',
                limit: +options.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS,
              });
              yield {
                type: 'system',
                subtype: 'init',
                session_id,
                model,
                claude_code_version: '2.1.328',
                apiKeySource: 'oauth',
                tools: [],
                mcp_servers: [],
              };
              for (let i = 0; i < 2; i++) {
                yield {
                  type: 'stream_event',
                  session_id,
                  event: { type: 'message_start', message: { model } },
                };
                yield {
                  type: 'stream_event',
                  session_id,
                  event: {
                    type: 'message_delta',
                    delta: { stop_reason: 'end_turn' },
                  },
                };
              }
              yield {
                type: 'result',
                session_id,
                subtype: 'success',
                is_error: false,
                stop_reason: 'end_turn',
                result: '{"summary":"Synthetic Team summary."}',
                usage: {
                  input_tokens: 8,
                  output_tokens: 12,
                  cache_creation_input_tokens: 0,
                  cache_read_input_tokens: 0,
                },
              };
            },
          };
        },
      };
    },
  });
  const claude = team
    ? {
        handoff: new ClaudeHandoff(),
        runtime:
          team === 'installed'
            ? checkedRuntime
            : {
                async inspect() {
                  return teamReview;
                },
                async prepare() {
                  teamRuntime.prepares++;
                  const observation = structuredClone(teamReview);
                  if (mode === 'prepare-barrier')
                    await new Promise((done) => {
                      releasePreparation = done;
                    });
                  if (mode === 'account-changed')
                    observation.identity = 'different-fixture-seat';
                  return {
                    observation,
                    model: teamReview.models[0],
                    async countInput(input) {
                      teamRuntime.inputCounts++;
                      return Buffer.byteLength(input.prompt);
                    },
                    async submit(input) {
                      teamCalls.push({
                        recipe: input.recipe,
                        limit: input.completionLimit,
                      });
                      if (
                        input.recipe === 'grouping-split' &&
                        mode === 'split-truncated'
                      )
                        return {
                          kind: 'truncated',
                          tokens: { output: input.completionLimit },
                        };
                      if (
                        input.recipe === 'grouping-split' &&
                        [
                          'split-invalid',
                          'split-malformed',
                          'split-semantic',
                        ].includes(mode)
                      )
                        return {
                          kind: 'complete',
                          text:
                            mode === 'split-malformed'
                              ? '{'
                              : mode === 'split-semantic'
                                ? '{"segments":[{"messageIds":["wrong-id"],"outcome":"Synthetic"}]}'
                                : '{"segments":[]}',
                          tokens: { output: 7 },
                        };
                      if (
                        input.recipe === 'grouping-split' &&
                        [
                          'split-large',
                          'split-multi',
                          'split-progress-fail',
                        ].includes(mode)
                      ) {
                        if (
                          mode === 'split-progress-fail' &&
                          teamCalls.filter(
                            ({ recipe }) => recipe === 'grouping-split',
                          ).length > 1
                        )
                          return {
                            kind: 'truncated',
                            tokens: { output: input.completionLimit },
                          };
                        if (input.completionLimit < 5000)
                          return {
                            kind: 'truncated',
                            tokens: { output: input.completionLimit },
                          };
                        const ids = reviewedIds(input.prompt);
                        const segments =
                          mode === 'split-multi'
                            ? [
                                {
                                  messageIds: ids.slice(0, 2),
                                  outcome: 'First sample outcome',
                                },
                                {
                                  messageIds: ids.slice(2),
                                  outcome: 'Second sample outcome',
                                  relation: 'unrelated',
                                  supportingMessageIds: [],
                                },
                              ]
                            : [
                                {
                                  messageIds: ids,
                                  outcome: 'Synthetic partition',
                                },
                              ];
                        return {
                          kind: 'complete',
                          text: JSON.stringify({ segments }),
                          tokens: { output: 5000 },
                        };
                      }
                      if (mode === 'barrier' || mode === 'drop-barrier') {
                        const completion =
                          mode === 'drop-barrier'
                            ? { kind: 'ambiguous' }
                            : undefined;
                        await new Promise((done) => {
                          releaseTeam = done;
                        });
                        if (completion) return completion;
                      }
                      if (
                        ['quota', 'ambiguous', 'refused', 'truncated'].includes(
                          mode,
                        )
                      )
                        return { kind: mode };
                      return {
                        kind: 'complete',
                        text: JSON.stringify({
                          summary:
                            mode === 'invalid' ? '' : 'Synthetic Team summary.',
                        }),
                        tokens: { output: 7 },
                      };
                    },
                    close() {},
                  };
                },
              },
      }
    : undefined;
  const ai = new AiHttp(worker, secrets, reader, provider, undefined, claude);
  worker.attachBroker(
    broker(
      worker,
      secrets,
      provider,
      (credential) => ai.credentialUnavailable(credential),
      claude,
    ),
  );
  worker.startEmbeddings();
  void ai.recoverSubscription(Buffer.from(bearer, 'base64url'));
  const settings = readSettings({});
  const app = buildApp({
    settings,
    accessSecret: Buffer.from(bearer, 'base64url'),
    database: worker,
    secrets,
    ai,
    lifecycle: { status: 'ready' },
    version: 'fixture',
    now: Date.now,
    logger: {
      level: 'trace',
      stream: {
        write(line) {
          logs += line;
        },
      },
    },
  });

  process.on('message', async (command) => {
    try {
      if (command.op === 'stop') {
        await app.close();
        ai.close();
        await secrets.close();
        await worker.close();
        reader.close();
        process.disconnect();
      } else if (command.op === 'conversation') {
        process.send({
          id: command.id,
          result: await worker.conversationFixture(command.command),
        });
      } else if (command.op === 'conversation-read') {
        process.send({
          id: command.id,
          result: (await worker.conversation(command.address, 'generated'))
            .reply.body,
        });
      } else if (command.op === 'state') {
        if (command.mode) mode = command.mode;
        if (command.releaseTeam) releaseTeam?.();
        if (command.releasePreparation) releasePreparation?.();
        if (command.failStage !== undefined) failStage = command.failStage;
        if (command.failPresenceFor !== undefined) {
          failPresenceSlot =
            command.failPresenceFor === null
              ? undefined
              : (await worker.locateSecret('ai:' + command.failPresenceFor))
                  .key;
        }
        if (command.advance !== undefined) {
          elapsed += command.advance;
          await worker.advanceConversationFixtureClock(command.advance);
        }
        process.send({
          id: command.id,
          calls,
          teamCalls,
          teamRuntime,
          preparing: !!releasePreparation,
          secretReads,
          presenceChecks,
          safe: !leaked && safe(logs) && !logs.includes(bearer),
        });
      } else {
        const result = await app.inject({
          remoteAddress: '127.0.0.1',
          url: command.url,
          method: command.method,
          headers: { ...command.headers, host: '127.0.0.1:' + settings.port },
          ...(command.payload && { payload: command.payload }),
        });
        if (leaked || !safe(result.body) || !safe(logs))
          throw new Error('Credential escaped');
        process.send({
          id: command.id,
          status: result.statusCode,
          body: result.body,
        });
      }
    } catch (error) {
      const reason = String(error?.stack ?? error);
      process.send({
        id: command.id,
        failed: true,
        error: safe(reason) && !reason.includes(bearer) ? reason : 'redacted',
      });
    }
  });
  process.send({ id: init.id, ready: true });
});
