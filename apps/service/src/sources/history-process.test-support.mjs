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
import { SendPermits } from '../../dist/ai-send-permits.js';
import { attentionLive } from '../../dist/attention-live.js';
import { PublicationPermit } from '../../dist/live/permit.js';
import { LiveProviders } from '../../dist/live/providers.js';
import { LiveTransport } from '../../dist/live/transport.js';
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
  const permit = new PublicationPermit();
  let live;
  const worker = new DatabaseWorker(
    {
      filename,
      composition: 'development',
      publicationGate: permit.buffer,
      slackHistoryTestSpeed: 1000,
      ...(participants ? { syntheticParticipantDirectory: true } : {}),
    },
    () => process.exit(1),
    undefined,
    {
      wake: () => live?.wake(),
      writerWait() {},
      gateTimeout() {},
    },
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
        await new Promise((resolve) =>
          signal.addEventListener('abort', resolve, { once: true }),
        );
      }
      return result;
    },
    (event) => process.send({ kind: 'history-event', event }),
  );
  if (await worker.ready) process.exit(1);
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
  const ai = new AiHttp(
    worker,
    secrets,
    reader,
    {},
    new SendPermits(),
    undefined,
    permit,
  );
  // Send each warning's code to the parent, which prints them if the test
  // fails, so a refused read names its cause (for example a view read refused
  // as an unsafe projection rather than a missed deadline).
  const diagnostic = (entry, detail) => {
    if (typeof entry?.code === 'string')
      process.send({ kind: 'diagnostic', code: entry.code, detail });
  };
  live = new LiveTransport(
    reader,
    permit,
    new LiveProviders([attentionLive]),
    settings.replayLimit,
    {
      debug() {},
      // The transport's own fields say which views were behind and why.
      warn({ code, ...detail }) {
        diagnostic({ code }, detail);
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
    live,
    now: Date.now,
    accessSecret: Buffer.from(bearer, 'base64url'),
    lifecycle: { status: 'ready' },
    version: '0.0.0',
    logger: {
      level: 'warn',
      stream: {
        write(line) {
          try {
            diagnostic(JSON.parse(line));
          } catch {
            // Only structured warnings are forwarded.
          }
        },
      },
    },
  });
  process.on('message', async (message) => {
    try {
      if (message.op === 'provider') {
        providers.get(message.id)?.(message.response);
        providers.delete(message.id);
      } else if (message.op === 'stop') {
        sources.beginDrain();
        secrets.beginDrain();
        await app.close();
        live = undefined;
        ai.close();
        reader.close();
        await sources.close();
        await secrets.close();
        await worker.close();
        process.disconnect();
      } else if (message.op === 'originals') {
        const value = await worker.fetchSlackOriginals(message.request);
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
