// Test-only composition: emitted writer, API, and broker, with no TCP listener,
// native login keychain, or real provider.
import { closeSync } from 'node:fs';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { sql } from 'drizzle-orm';
import { openCommittedReader, MemorySecretStore } from '@accomplice/store';
import { buildApp } from '../dist/app.js';
import { ConversationHttp } from '../dist/conversation-http.js';
import { PublicationPermit } from '../dist/live/permit.js';
import { DatabaseWorker } from '../dist/database-client.js';
import { AiHttp } from '../dist/ai-http.js';
import { apiAdapter, claudeAdapter } from '../dist/ai-adapters.js';
import { SendPermits } from '../dist/ai-send-permits.js';
import { claudeDiagnosticAppender } from '../dist/claude-diagnostics.js';
import {
  checkedClaudeFixture,
  fixtureLogins,
  reachable,
  safeDiagnostics,
} from './claude-events.test-support.mjs';
import { broker } from '../dist/ai-broker.js';
import { ManagedSecrets } from '../dist/managed-secrets.js';
import { openPrivateLog, readSettings } from '../dist/settings.js';

process.once('message', async (init) => {
  const { directory, bearer, fixture, trackedKeys, transfer, count, claude } =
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
  const permit = new PublicationPermit();
  const filename = join(directory, 'db.sqlite');
  const worker = new DatabaseWorker(
    {
      filename,
      composition: 'development',
      publicationGate: permit.buffer,
      ...(transfer && { downloadLocalModel: true }),
      ...(fixture && { jobFixture: fixture }),
      ...(claude && {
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
          : mode === 'route-summary'
            ? '{"title":"Synthetic API conversation","summary":"Synthetic API summary.","state":"Open","mover":[],"outcome":null,"progress":null}'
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
  /** Every prompt that left for a Claude account. */
  const claudeCalls = [];
  let prepares = 0;
  /** Hold the next session, permitted send or answer until it is released. */
  const held = {
    preparing: undefined,
    permitted: undefined,
    answer: undefined,
  };
  const hold = (point) =>
    new Promise((done) => {
      held[point] = done;
    });
  /** The step behind a prompt that is leaving, from its saved send. */
  const recipeOf = (login, prompt) => {
    const split = !!prompt?.includes('\nREVIEWED\n');
    const open = reader.readCommitted((db) =>
      db.all(sql`
        SELECT recipe FROM ai_subscription_calls
        WHERE status = 'possible' AND binding IN (
          SELECT revision FROM ai_subscription_bindings
          WHERE json_extract(binding, '$.login') = ${login}
        )
      `),
    );
    const send = open.find(
      ({ recipe }) => (recipe === 'grouping-split') === split,
    );
    if (!send) throw new Error('Prompt released without a saved send');
    return send.recipe;
  };
  const logPath = join(directory, 'service.log');
  let logFd = claude === 'installed' ? openPrivateLog(logPath) : undefined;
  let diagnosticAttempts = 0;
  const append = claudeDiagnosticAppender(() =>
    mode === 'invalid-init-post-sink-failure' ? -1 : logFd,
  );
  // A provider stays out of reach across a restart.
  const cutOffPath = join(directory, 'cut-off');
  const cutOff = new Set(
    await readFile(cutOffPath, 'utf8').then(JSON.parse, () => []),
  );
  const changed = new Set();
  const account = (login) => ({
    identity: changed.has(login) ? 'another-seat' : 'fixture-seat-' + login,
    label: 'Invented account',
    models: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
  });
  const look = (login) => ({ kind: 'matching', value: account(login) });
  const answer = async (recipe, { prompt, completionLimit }) => {
    if (recipe === 'grouping-split' && mode === 'split-truncated')
      return {
        kind: 'truncated',
        tokens: { output: completionLimit },
      };
    if (
      recipe === 'grouping-split' &&
      ['split-invalid', 'split-malformed', 'split-semantic'].includes(mode)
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
      recipe === 'grouping-split' &&
      ['split-large', 'split-multi', 'split-progress-fail'].includes(mode)
    ) {
      if (
        mode === 'split-progress-fail' &&
        claudeCalls.filter(({ recipe }) => recipe === 'grouping-split').length >
          1
      )
        return {
          kind: 'truncated',
          tokens: { output: completionLimit },
        };
      if (completionLimit < 5000)
        return {
          kind: 'truncated',
          tokens: { output: completionLimit },
        };
      const ids = reviewedIds(prompt);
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
    if (mode === 'barrier') await hold('answer');
    if (['quota', 'ambiguous', 'refused', 'truncated'].includes(mode))
      return { kind: mode };
    if (recipe === 'fixture')
      return { kind: 'complete', text: '{"same":true}' };
    return {
      kind: 'complete',
      text: JSON.stringify({
        title: 'Synthetic Claude conversation',
        summary: mode === 'invalid' ? '' : 'Synthetic Claude summary.',
        state: 'Open',
        mover: [],
        outcome: null,
        progress: null,
      }),
      tokens: { output: 7 },
    };
  };
  const scripted = {
    logins: fixtureLogins(directory),
    inspect: async (login) => look(login),
    async prepare(login) {
      prepares++;
      if (mode === 'prepare-barrier') await hold('preparing');
      return {
        kind: 'matching',
        value: {
          account: account(login),
          async submit(input) {
            const recipe = recipeOf(login, input.prompt);
            claudeCalls.push({ recipe, limit: input.completionLimit, login });
            return answer(
              input.prompt.startsWith('Synthetic fixture:')
                ? 'fixture'
                : recipe,
              input,
            );
          },
          close() {},
        },
      };
    },
  };
  const checked = checkedClaudeFixture(
    directory,
    () => mode,
    (login, limit) =>
      claudeCalls.push({ recipe: recipeOf(login), limit, login }),
  );
  const permits = new SendPermits();
  const adapters = Object.fromEntries(
    Object.entries({
      api: apiAdapter(secrets, provider, (credential) =>
        ai.credentialUnavailable(credential),
      ),
      'claude-subscription': claudeAdapter(
        reachable(claude === 'installed' ? checked : scripted, cutOff),
        claude === 'installed'
          ? async (record) => {
              diagnosticAttempts++;
              if (mode === 'assistant-error-sink-failure')
                throw new Error('invented-sink-exception-secret');
              append(record);
            }
          : undefined,
      ),
    }).map(([kind, adapter]) => [
      kind,
      {
        ...adapter,
        async prepare(...args) {
          const ready = await adapter.prepare(...args);
          if ('status' in ready) return ready;
          return {
            ...ready,
            async send(permit) {
              if (mode === 'permit-barrier') await hold('permitted');
              return ready.send(permit);
            },
          };
        },
      },
    ]),
  );
  const ai = new AiHttp(worker, secrets, reader, adapters, permits, provider);
  worker.attachBroker(broker(worker, adapters, permits), () =>
    ai.scheduleChecks(),
  );
  ai.scheduleChecks();
  worker.startEmbeddings();
  const settings = readSettings({});
  const app = buildApp({
    settings,
    accessSecret: Buffer.from(bearer, 'base64url'),
    database: worker,
    conversations: new ConversationHttp(permit, worker, {
      debug() {},
      warn() {},
    }),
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
        const fd = logFd;
        logFd = undefined;
        if (fd !== undefined) closeSync(fd);
        process.disconnect();
      } else if (command.op === 'conversation') {
        process.send({
          id: command.id,
          result: await worker.conversationFixture(command.command),
        });
      } else if (command.op === 'conversation-read') {
        const response = await app.inject({
          url:
            '/v1/conversations/' +
            encodeURIComponent(command.address) +
            '?properties=generated',
          remoteAddress: '127.0.0.1',
          headers: {
            authorization: 'Bearer ' + bearer,
            host: '127.0.0.1:' + settings.port,
          },
        });
        if (![200, 404].includes(response.statusCode))
          throw new Error(
            'Conversation fixture read refused: ' + response.statusCode,
          );
        process.send({ id: command.id, result: response.json() });
      } else if (command.op === 'state') {
        if (command.mode) mode = command.mode;
        if (command.release) {
          held[command.release]?.();
          held[command.release] = undefined;
        }
        if (command.cutOff) {
          cutOff.add(command.cutOff);
          await writeFile(cutOffPath, JSON.stringify([...cutOff]));
        }
        if (command.changeAccount) changed.add(command.changeAccount);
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
          claudeCalls,
          prepares,
          holding: Object.keys(held).filter((point) => held[point]),
          secretReads,
          presenceChecks,
          diagnosticAttempts,
          diagnosticSafe:
            safeDiagnostics(logs) &&
            (logFd === undefined ||
              safeDiagnostics(await readFile(logPath, 'utf8'))),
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
        error:
          safe(reason) && safeDiagnostics(reason) && !reason.includes(bearer)
            ? reason
            : 'redacted',
      });
    }
  });
  process.send({ id: init.id, ready: true });
});
