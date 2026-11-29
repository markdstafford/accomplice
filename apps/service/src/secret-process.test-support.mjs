// Test only: a durable fake backend lets process-crash tests run without a
// login keychain or TCP listener. Fixture bytes live only in the fake Keychain.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { buildApp } from '../dist/app.js';
import { DatabaseWorker } from '../dist/database-client.js';
import { ManagedSecrets } from '../dist/managed-secrets.js';
import { readSettings } from '../dist/settings.js';

let syntheticValue;
const post = Worker.prototype.postMessage;
Worker.prototype.postMessage = function (message, ...rest) {
  if (syntheticValue && JSON.stringify(message).includes(syntheticValue))
    throw new Error('Test credential reached database-worker IPC');
  return post.call(this, message, ...rest);
};

class FakeKeychain {
  constructor(directory) {
    this.directory = directory;
  }
  async get(key) {
    try {
      return await readFile(join(this.directory, key), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  async has(key) {
    return (await this.get(key)) !== undefined;
  }
  async set(key, value) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFile(join(this.directory, key), value, {
      mode: 0o600,
      flag: 'wx',
    });
    if (key.startsWith('keychain-') && barrier === 'staged')
      await stopAtBarrier();
  }
  async delete(key) {
    await rm(join(this.directory, key), { force: true });
  }
}

let barrier;
async function stopAtBarrier() {
  process.send({ kind: barrier });
  await new Promise(() => {});
}

process.once('message', async ({ directory, bearer }) => {
  const worker = new DatabaseWorker(
    { filename: join(directory, 'db.sqlite'), composition: 'development' },
    () => process.exit(1),
  );
  if (await worker.ready) process.exit(1);
  const legacy = new FakeKeychain(join(directory, 'legacy'));
  const slots = new FakeKeychain(join(directory, 'slots'));
  const secrets = new ManagedSecrets(
    {
      locateSecret: (name) => worker.locateSecret(name),
      prepareSecret: (...args) => worker.prepareSecret(...args),
      async activateSecret(input) {
        const reply = await worker.activateSecret(input);
        if (barrier === 'committed' && reply.status < 300)
          await stopAtBarrier();
        return reply;
      },
      secretGarbage: (...args) => worker.secretGarbage(...args),
      finishSecretCleanup: (...args) => worker.finishSecretCleanup(...args),
    },
    legacy,
    slots,
    () => {},
  );
  const settings = readSettings({});
  let logs = '';
  const app = buildApp({
    settings,
    database: worker,
    secrets,
    lifecycle: { status: 'ready' },
    version: 'test',
    now: Date.now,
    accessSecret: Buffer.from(bearer, 'base64url'),
    logger: {
      level: 'trace',
      stream: {
        write: (line) => {
          logs += line;
        },
      },
    },
  });

  process.on('message', async (command) => {
    try {
      if (command.op === 'stop') {
        await app.close();
        await worker.close();
        process.disconnect();
      } else if (command.op === 'collect') {
        await secrets.collect();
        process.send({ kind: 'collected' });
      } else if (command.op === 'request') {
        barrier = command.barrier;
        syntheticValue = command.value;
        const put = command.value !== undefined;
        const result = await app.inject({
          url: '/v1/secrets/' + command.name,
          method: command.method,
          remoteAddress: '127.0.0.1',
          headers: {
            host: '127.0.0.1:' + settings.port,
            authorization: 'Bearer ' + bearer,
            'idempotency-key': command.identity,
          },
          ...(put ? { payload: { value: command.value } } : {}),
        });
        if (
          logs.includes(bearer) ||
          (syntheticValue && logs.includes(syntheticValue))
        )
          throw new Error('Test credential reached logs');
        syntheticValue = undefined;
        process.send({
          kind: 'response',
          status: result.statusCode,
          body: result.body,
        });
      }
    } catch {
      process.send({ kind: 'failed' });
    }
  });
  process.send({ kind: 'ready' });
});
