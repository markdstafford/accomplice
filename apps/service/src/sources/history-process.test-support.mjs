// Test-only process driver. Use the emitted app and writer without a TCP
// listener or a login Keychain. Only the fake Keychain receives fixture tokens.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  createSlackReadTransport,
  createSlackValidator,
} from '@accomplice/source-slack';
import {
  MemorySecretStore,
  openCommittedReader,
  readLogHead,
} from '@accomplice/store';
import { buildApp } from '../../dist/app.js';
import { DatabaseWorker } from '../../dist/database-client.js';
import { ManagedSecrets } from '../../dist/managed-secrets.js';
import { AiHttp } from '../../dist/ai-http.js';
import { AttentionHttp } from '../../dist/attention-http.js';
import { attentionLive } from '../../dist/attention-live.js';
import { PublicationPermit } from '../../dist/live/permit.js';
import { LiveProviders } from '../../dist/live/providers.js';
import { LiveTransport } from '../../dist/live/transport.js';
import { acquireLocks } from '../../dist/lock.js';
import { readSettings } from '../../dist/settings.js';
import { SourceCoordinator } from '../../dist/sources/coordinator.js';

class FixtureKeychain {
  constructor(root) {
    this.root = root;
  }
  async get(slot) {
    try {
      return await readFile(join(this.root, slot), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  async has(slot) {
    return (await this.get(slot)) !== undefined;
  }
  async set(slot, value) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeFile(join(this.root, slot), value, { mode: 0o600, flag: 'wx' });
  }
  async delete(slot) {
    await rm(join(this.root, slot), { force: true });
  }
}

process.once('message', async (input) => {
  const { filename, bearer, hold, appId, participants } = input;
  const release = acquireLocks(dirname(filename), dirname(filename));
  const providers = new Map();
  let next = 0;
  const fetchFromFixture = (input, init) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const cancel = () => {
        providers.delete(id);
        reject(new Error('Fixture request cancelled'));
      };
      init.signal.throwIfAborted();
      init.signal.addEventListener('abort', cancel, { once: true });
      providers.set(id, (response) => {
        init.signal.removeEventListener('abort', cancel);
        resolve(
          new Response(response.body, {
            status: response.status,
            headers: response.headers,
          }),
        );
      });
      // The parent already owns the test provider. Do not send an Authorization
      // header back when making a simulated provider request.
      process.send({
        kind: 'slack',
        id,
        url: String(input),
        body: init.body ? String(init.body) : undefined,
      });
    });
  const slots = new FixtureKeychain(
    join(dirname(filename), 'fixture-keychain'),
  );
  const read = createSlackReadTransport(
    (slot) => slots.get(slot),
    fetchFromFixture,
  );
  let held = false;
  const releasePage = Promise.withResolvers();
  const permit = new PublicationPermit();
  const worker = new DatabaseWorker(
    {
      filename,
      composition: 'development',
      publicationGate: permit.buffer,
      slackHistoryTestSpeed: 1000,
      conversationFixture: true,
      ...(participants ? { syntheticParticipantDirectory: true } : {}),
    },
    () => process.exit(1),
    (event) => {
      if (hold && event.writerTurn)
        process.send({ kind: 'writer-turn', event });
    },
    undefined,
    async (request, slot, signal) => {
      const result = await read(request, slot, signal);
      if (
        hold &&
        !held &&
        request.method === 'conversations.history' &&
        request.cursor &&
        result.kind === 'page'
      ) {
        held = true;
        process.send({ kind: 'held', request });
        const abort = releasePage.resolve;
        signal.addEventListener('abort', abort, { once: true });
        try {
          await releasePage.promise;
        } finally {
          signal.removeEventListener('abort', abort);
        }
      }
      return result;
    },
    (event) => process.send({ kind: 'history-event', event }),
  );
  const failure = await worker.ready;
  if (failure) {
    process.stderr.write(
      'History fixture worker startup failed: ' + failure + '\n',
    );
    process.exit(1);
  }
  const secrets = new ManagedSecrets(
    worker,
    new MemorySecretStore(),
    slots,
    () => {},
  );
  const sources = new SourceCoordinator(
    worker,
    secrets,
    createSlackValidator({
      fetch: fetchFromFixture,
      probe: async () => ({
        type: 'hello',
        connection_info: { app_id: appId },
      }),
    }),
    Date.now,
    () => {},
  );
  const settings = readSettings({});
  const reader = openCommittedReader(filename);
  const ai = new AiHttp(worker, secrets, reader, undefined, permit);
  const live = new LiveTransport(
    reader,
    permit,
    new LiveProviders([attentionLive]),
    settings.replayLimit,
    {
      debug() {},
      warn({ code }) {
        process.send({ kind: 'snapshot-warning', code });
      },
    },
  );
  const app = buildApp({
    settings,
    database: worker,
    probeDatabase: () =>
      worker.running && Boolean(reader.readCommitted(readLogHead)),
    sources,
    secrets,
    ai,
    attention: new AttentionHttp(reader, permit, worker),
    live,
    now: Date.now,
    accessSecret: Buffer.from(bearer, 'base64url'),
    lifecycle: { status: 'ready' },
    version: 'test',
    logger: { level: 'silent' },
  });
  let draining;
  function stop() {
    return (draining ??= (async () => {
      sources.beginDrain();
      secrets.beginDrain();
      await app.close();
      ai.close();
      reader.close();
      await sources.close();
      await secrets.close();
      await worker.close();
      release();
      process.disconnect();
    })());
  }
  process.once('SIGTERM', () => void stop().catch(() => process.exit(1)));
  process.on('message', async (message) => {
    try {
      if (message.op === 'provider') {
        providers.get(message.id)?.(message.response);
        providers.delete(message.id);
      } else if (message.op === 'stop') {
        await stop();
      } else if (message.op === 'originals') {
        const value = await worker.fetchSlackOriginals(message.request);
        process.send({ kind: 'result', id: message.id, value });
      } else if (message.op === 'history-admission') {
        const value = await worker.setHistoryAdmissionFixture(
          message.admission,
        );
        releasePage.resolve();
        process.send({ kind: 'result', id: message.id, value });
      } else if (message.op === 'grouping-inputs') {
        const value = await worker.conversationFixture({
          kind: 'grouping-inputs',
          access: message.access,
        });
        process.send({ kind: 'result', id: message.id, value });
      } else if (message.op === 'fixture-binding') {
        const value = await worker.conversationFixture({
          kind: 'topic-binding',
          viewer: message.viewer,
        });
        process.send({ kind: 'result', id: message.id, value });
      } else if (message.op === 'request') {
        const result = await app.inject({
          url: message.url,
          method: message.method,
          remoteAddress: '127.0.0.1',
          headers: {
            host: '127.0.0.1:' + settings.port,
            authorization: 'Bearer ' + bearer,
            'idempotency-key': message.identity,
          },
          ...(message.payload ? { payload: message.payload } : {}),
        });
        process.send({
          kind: 'result',
          id: message.id,
          value: {
            status: result.statusCode,
            body: result.body ? result.json() : undefined,
          },
        });
      }
    } catch {
      process.send({ kind: 'result', id: message.id, failed: true });
    }
  });
  process.send({ kind: 'ready' });
});
