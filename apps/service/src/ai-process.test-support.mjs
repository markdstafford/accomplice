// Test-only composition: emitted writer, API, and broker, with no TCP listener,
// native login keychain, or real provider.
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { openCommittedReader, MemorySecretStore } from '@accomplice/store';
import { buildApp } from '../dist/app.js';
import { DatabaseWorker } from '../dist/database-client.js';
import { AiHttp } from '../dist/ai-http.js';
import { broker } from '../dist/ai-broker.js';
import { ManagedSecrets } from '../dist/managed-secrets.js';
import { readSettings } from '../dist/settings.js';

process.once('message', async (init) => {
  const { directory, bearer, fixture, trackedKeys, transfer, count } = init;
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
    if (mode === 'echo-once' || mode === 'invalid-once') mode = 'ok';
    if (url.pathname.endsWith('/chat/completions'))
      return Response.json({
        choices: [
          {
            finish_reason: mode === 'length-always' ? 'length' : 'stop',
            message: { content },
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
      content: [{ type: 'text', text: content }],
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
  const ai = new AiHttp(worker, secrets, reader, provider);
  worker.attachBroker(
    broker(worker, secrets, provider, (credential) =>
      ai.credentialUnavailable(credential),
    ),
  );
  worker.startEmbeddings();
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
      } else if (command.op === 'state') {
        if (command.mode) mode = command.mode;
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
