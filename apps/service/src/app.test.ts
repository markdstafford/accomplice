/// <reference lib="es2024.promise" />
import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  ApplicationDatabase,
  ConfigurationStore,
  LOCAL_ACCESS_ITEM,
  MemorySecretStore,
  SecretMetadata,
} from '@accomplice/store';
import { activateSecret, performAction } from './actions.js';
import { buildApp, type AppDependencies } from './app.js';
import { ManagedSecrets } from './managed-secrets.js';
import { StorageUnavailable } from './database-client.js';
import {
  appearanceKeys,
  appearanceSchemas,
  conversationPreferenceKeys,
  conversationPreferenceSchemas,
  servicePreferenceKeys,
  servicePreferenceSchemas,
  routes,
} from '@accomplice/contract';
import { LiveProviders } from './live/providers.js';
import { PublicationPermit } from './live/permit.js';
import { LiveTransport } from './live/transport.js';
import { encodeMarker } from './live/marker.js';
import { scratchProvider } from './dev/scratch/provider.js';
import { composeNamespaces } from './namespaces.js';
import { readSettings } from './settings.js';

let app: ReturnType<typeof buildApp>;
let db: ApplicationDatabase;
let deps: AppDependencies;
let bearer: string;
let legacy: MemorySecretStore;
let slots: MemorySecretStore;
let logs: string;
const credential = 'synthetic-credential-for-leak-check';
const host = 'localhost:43127';

beforeEach(async () => {
  db = new ApplicationDatabase(':memory:');
  db.migrate();
  const config = new ConfigurationStore(db, composeNamespaces('development'));
  legacy = new MemorySecretStore();
  slots = new MemorySecretStore();
  const metadata = new SecretMetadata(db);
  const secrets = new ManagedSecrets(
    {
      locateSecret: async (name) => metadata.locate(name),
      prepareSecret: async (action, needsSlot) =>
        metadata.prepare(action, needsSlot),
      activateSecret: async (input) => activateSecret(db, metadata, input),
      secretGarbage: async (kind, after) => metadata.garbage(kind, after),
      async finishSecretCleanup(kind, key) {
        metadata.finishCleanup(kind, key);
      },
    },
    legacy,
    slots,
    () => {},
  );
  const accessSecret = randomBytes(32);
  bearer = accessSecret.toString('base64url');
  logs = '';
  deps = {
    settings: readSettings({}),
    secrets,
    accessSecret,
    lifecycle: { status: 'starting' },
    now: () => 123,
    version: '1.0.0',
    database: {
      async probe() {
        return true;
      },
      async list(namespace) {
        return config.list(namespace);
      },
      async mutate(mutation) {
        return performAction(db, config, mutation);
      },
    },
    logger: {
      level: 'trace',
      stream: {
        write(line: string) {
          logs += line;
        },
      },
    },
  };
  app = buildApp(deps);
});
afterEach(async () => {
  await app.close();
  db.close();
  expect(logs.includes(credential) || logs.includes(bearer)).toBe(false);
});

type Options = import('fastify').InjectOptions;
async function request(url: string, options: Partial<Options> = {}) {
  const response = await app.inject({
    url,
    remoteAddress: '127.0.0.1',
    ...options,
    headers: {
      host,
      authorization: `Bearer ${bearer}`,
      ...((options.method === 'PUT' && url.startsWith('/v1/config/')) ||
      ((options.method === 'PUT' || options.method === 'DELETE') &&
        url.startsWith('/v1/secrets/'))
        ? { 'idempotency-key': randomUUID() }
        : {}),
      ...options.headers,
    },
  });
  expect(
    response.body.includes(credential) || response.body.includes(bearer),
  ).toBe(false);
  expect(response.headers['cache-control']).toBe('no-store');
  return response;
}

function checkError(
  response: Awaited<ReturnType<typeof request>>,
  status: number,
  code: string,
) {
  expect(response.statusCode).toBe(status);
  expect(response.json().error.code).toBe(code);
  expect(response.headers['access-control-allow-origin']).toBeUndefined();
}

test('guards startup and ready requests, including unknown paths, methods, and invalid URLs', async () => {
  for (const state of ['starting', 'ready'] as const) {
    deps.lifecycle.status = state;
    checkError(
      await request('/health', {
        remoteAddress: '192.0.2.14',
        headers: {
          'x-forwarded-for': '127.0.0.1',
        },
      }),
      403,
      'forbidden',
    );
    checkError(
      await request('/health', {
        headers: { host: 'untrusted.example', 'x-forwarded-host': host },
      }),
      403,
      'forbidden',
    );
    for (const authorization of [
      '',
      'Basic bogus',
      'Bearer x',
      `Bearer ${'x'.repeat(43)}`,
    ]) {
      checkError(
        await request('/health', {
          headers: { authorization, origin: 'null' },
        }),
        401,
        'unauthorized',
      );
    }
    checkError(
      await request('/v1/secrets/%QQ', { headers: { authorization: '' } }),
      401,
      'unauthorized',
    );
    checkError(
      await request('/health', { headers: { origin: '' } }),
      403,
      'forbidden',
    );
    checkError(
      await request('/health', {
        method: 'OPTIONS',
        headers: {
          origin: 'https://localhost',
          'access-control-request-method': 'GET',
        },
      }),
      403,
      'forbidden',
    );
    const health = await request('/health', {
      headers: { host: '127.0.0.1:43127' },
    });
    expect(health.statusCode).toBe(state === 'ready' ? 200 : 503);
    expect(health.json()).toEqual({
      contractVersion: 1,
      status: state,
      database: state === 'starting' ? 'unavailable' : 'ok',
      version: '1.0.0',
    });

    const status = state === 'starting' ? 503 : 404;
    const code = state === 'starting' ? 'starting' : 'not_found';
    checkError(
      await request('/no-such-path', { method: 'PUT', payload: credential }),
      status,
      code,
    );
    checkError(await request('/health', { method: 'POST' }), status, code);
    expect((await request('/health', { method: 'HEAD' })).statusCode).toBe(
      status,
    );
  }
  deps.lifecycle.status = 'starting';
  checkError(
    await request('/v1/config/dev.test/key', {
      method: 'PUT',
      payload: '{oops',
      headers: {
        'content-type': 'application/json',
      },
    }),
    503,
    'starting',
  );
});

test('persists configuration and returns presence only, with fixed non-reflecting errors', async () => {
  deps.lifecycle.status = 'ready';
  const list = '/v1/config/dev.test';
  const record = `${list}/z`;
  const secret = '/v1/secrets/test';
  const reserved = `/v1/secrets/${LOCAL_ACCESS_ITEM}`;
  expect((await request(list)).json()).toEqual({
    namespace: 'dev.test',
    records: [],
  });
  checkError(
    await request('/v1/config/not-registered'),
    404,
    'unknown_namespace',
  );
  checkError(
    await request('/v1/config/not-registered/key', {
      method: 'PUT',
      payload: { value: null },
    }),
    404,
    'unknown_namespace',
  );
  checkError(
    await request(record, {
      method: 'PUT',
      payload: { value: null, extra: credential },
    }),
    400,
    'invalid_request',
  );
  checkError(
    await request(`${list}/${'a'.repeat(65)}`, {
      method: 'PUT',
      payload: { value: null },
    }),
    400,
    'invalid_request',
  );
  checkError(await request('/v1/secrets/%QQ'), 400, 'invalid_request');
  checkError(
    await request(secret, {
      method: 'PUT',
      payload: { value: credential.repeat(80_000) },
    }),
    413,
    'payload_too_large',
  );

  expect((await request(secret)).json()).toEqual({
    name: 'test',
    present: false,
  });
  expect(
    (
      await request(secret, { method: 'PUT', payload: { value: credential } })
    ).json(),
  ).toEqual({ name: 'test', present: true });
  expect((await request(secret)).json()).toEqual({
    name: 'test',
    present: true,
  });
  for (const method of ['GET', 'DELETE', 'PUT'] as const) {
    const options =
      method === 'PUT'
        ? { method, payload: { value: credential } }
        : { method };
    checkError(await request(reserved, options), 403, 'reserved_secret');
  }
  const value = { enabled: true, credential: { secretRef: 'test' } };
  const put = () => request(record, { method: 'PUT', payload: { value } });
  const saved = {
    namespace: 'dev.test',
    key: 'z',
    value,
    revision: 2,
    updatedAtMs: 123,
  };
  expect((await put()).json().revision).toBe(1);
  expect((await put()).json()).toEqual(saved);
  checkError(
    await request(record, {
      method: 'PUT',
      payload: { value: { enabled: true, credential } },
    }),
    400,
    'invalid_config',
  );
  expect((await request(list)).json()).toEqual({
    namespace: 'dev.test',
    records: [saved],
  });
  expect((await request(secret, { method: 'DELETE' })).body).toBe('');
  expect((await request(secret, { method: 'DELETE' })).statusCode).toBe(204);
  expect((await request(secret)).json().present).toBe(false);

  vi.spyOn(legacy, 'has').mockRejectedValueOnce(new Error(credential));
  checkError(await request(secret + '-unbound'), 503, 'storage_unavailable');
  vi.spyOn(deps.database, 'list').mockRejectedValueOnce(
    new StorageUnavailable(credential),
  );
  checkError(await request(list), 503, 'storage_unavailable');
  vi.spyOn(deps.database, 'list').mockRejectedValueOnce(new Error(credential));
  checkError(await request(list), 500, 'internal_error');
  vi.spyOn(deps.database, 'probe').mockRejectedValueOnce(new Error(credential));
  const unavailable = await request('/health');
  expect(unavailable.statusCode).toBe(503);
  expect(unavailable.json()).toEqual({
    contractVersion: 1,
    status: 'error',
    version: '1.0.0',
    database: 'unavailable',
    reason: 'startup_failed',
  });
  expect((await request('/health')).json().status).toBe('ready');
});

test('health uses the committed probe without joining the writer mailbox', async () => {
  deps.lifecycle.status = 'ready';
  const writer = vi.spyOn(deps.database, 'probe');
  deps.probeDatabase = () => true;
  expect((await request('/health')).json().database).toBe('ok');
  deps.probeDatabase = () => false;
  expect((await request('/health')).statusCode).toBe(503);
  expect(writer).not.toHaveBeenCalled();
});

test('migration failure remains authenticated and does not open product routes', async () => {
  deps.lifecycle = { status: 'error', reason: 'migration_failed' };
  const health = await request('/health');
  expect(health.statusCode).toBe(503);
  expect(health.headers['cache-control']).toBe('no-store');
  expect(health.json()).toEqual({
    version: '1.0.0',
    contractVersion: 1,
    status: 'error',
    database: 'unavailable',
    reason: 'migration_failed',
  });
  checkError(await request('/v1/config/dev.test'), 503, 'storage_unavailable');
  checkError(
    await request('/health', { headers: { authorization: '' } }),
    401,
    'unauthorized',
  );
});

test('validates action identity, reserves concurrent work, and replays the validated result', async () => {
  deps.lifecycle.status = 'ready';
  const url = '/v1/config/dev.test/key';
  const value = { enabled: true, credential: { secretRef: 'fixture' } };
  const put = (
    identity: string | string[],
    body: unknown = value,
    path = url,
  ) =>
    request(path, {
      method: 'PUT',
      payload: { value: body },
      headers: { 'idempotency-key': identity },
    });
  checkError(await put(''), 400, 'invalid_request');
  checkError(await put(['repeat', 'repeat']), 400, 'invalid_request');
  checkError(await put('white space'), 400, 'invalid_request');

  const originalMutate = deps.database.mutate;
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.spyOn(deps.database, 'mutate').mockImplementationOnce(async (input) => {
    entered.resolve();
    await resume.promise;
    return originalMutate(input);
  });
  const work = put('logical_action');
  await entered.promise;
  try {
    const reordered = { credential: { secretRef: 'fixture' }, enabled: true };
    checkError(
      await put('logical_action', reordered),
      409,
      'idempotency_in_progress',
    );
    checkError(
      await put('logical_action', { ...value, enabled: false }),
      409,
      'idempotency_key_reused',
    );
  } finally {
    resume.resolve();
  }
  const first = await work;
  expect(first.statusCode).toBe(200);
  expect((await put('logical_action')).json()).toEqual(first.json());
  checkError(
    await put('logical_action', value, url + '2'),
    409,
    'idempotency_key_reused',
  );
  expect((await put('another')).json().revision).toBe(2);
});

test('rejects invalid internal replies, stray input, and unavailable views after the guards', async () => {
  deps.lifecycle.status = 'ready';
  vi.spyOn(deps.database, 'list').mockResolvedValueOnce({
    ok: true,
    value: [
      {
        namespace: 'dev.test',
        key: 'bad',
        value: null,
        revision: 0,
        updatedAtMs: 0,
      },
    ],
  });
  checkError(await request('/v1/config/dev.test'), 500, 'internal_error');
  checkError(await request('/v1/views/scratch/snapshot'), 404, 'not_found');
  checkError(await request('/v1/stream?views=scratch'), 404, 'not_found');
  checkError(
    await request('/v1/stream?views=scratch,scratch'),
    400,
    'invalid_request',
  );
  checkError(
    await request('/v1/stream?views=scratch&after=invalid'),
    400,
    'invalid_request',
  );
  checkError(
    await request('/v1/stream?views=scratch', {
      headers: { authorization: '' },
    }),
    401,
    'unauthorized',
  );
  checkError(
    await request('/v1/dev/scratch/items', { method: 'POST' }),
    404,
    'not_found',
  );
  checkError(
    await request('/v1/secrets/test', { method: 'DELETE', payload: {} }),
    400,
    'invalid_request',
  );
});

test('snapshot and terminal SSE are published through guarded Fastify replies', async () => {
  deps.lifecycle.status = 'ready';
  deps.live = new LiveTransport(
    db,
    new PublicationPermit(),
    new LiveProviders([scratchProvider]),
    10,
    app.log,
  );
  const result = await request('/v1/views/scratch/snapshot');
  expect(result.statusCode).toBe(200);
  expect(
    routes.getViewSnapshot.responses[200].schema.parse(result.json()),
  ).toMatchObject({
    viewId: 'scratch',
    count: 0,
    items: [],
  });
  const foreign = encodeMarker('foreign-database', 0);
  const rejected = await request('/v1/stream?views=scratch&after=' + foreign);
  expect(rejected.statusCode).toBe(200);
  expect(rejected.headers['content-type']).toBe('text/event-stream');
  expect(rejected.body).toBe(
    'data: ' +
      JSON.stringify({
        position: 0,
        type: 'snapshot-required',
        reason: 'unknown-database',
      }) +
      '\n\n',
  );
});

test('an expired snapshot work budget fails closed even when storage is ready', async () => {
  deps.lifecycle.status = 'ready';
  let calls = 0;
  deps.live = new LiveTransport(
    db,
    new PublicationPermit(),
    new LiveProviders([scratchProvider]),
    10,
    app.log,
    undefined,
    () => (calls++ === 0 ? 0 : 25),
  );
  checkError(
    await request('/v1/views/scratch/snapshot'),
    503,
    'storage_unavailable',
  );
  expect(logs).toContain('"code":"snapshot_work_budget_exceeded"');
});

test('secret routes enforce action identity, never expose slots, and distinguish pending work from a mismatch', async () => {
  deps.lifecycle.status = 'ready';
  const url = '/v1/secrets/test';
  const secretRequest = (
    method: 'PUT' | 'DELETE',
    key: string | string[],
    value = credential,
  ) =>
    request(url, {
      method,
      headers: { 'idempotency-key': key },
      ...(method === 'PUT' ? { payload: { value } } : {}),
    });
  checkError(await secretRequest('PUT', ''), 400, 'invalid_request');
  checkError(
    await secretRequest('DELETE', ['same', 'same']),
    400,
    'invalid_request',
  );
  const entered = Promise.withResolvers<string>();
  const resume = Promise.withResolvers<void>();
  const originalSet = slots.set.bind(slots);
  vi.spyOn(slots, 'set').mockImplementationOnce(async (slot, value) => {
    entered.resolve(slot);
    await resume.promise;
    await originalSet(slot, value);
  });
  const work = secretRequest('PUT', 'active-request');
  const slot = await entered.promise;
  const collect = deps.secrets!.collect();
  try {
    checkError(
      await secretRequest('PUT', 'active-request'),
      409,
      'idempotency_in_progress',
    );
    checkError(
      await secretRequest('PUT', 'active-request', credential + '-new'),
      409,
      'idempotency_key_reused',
    );
    checkError(
      await secretRequest('DELETE', 'active-request'),
      409,
      'idempotency_key_reused',
    );
  } finally {
    resume.resolve();
  }
  expect((await work).statusCode).toBe(200);
  await collect;
  expect((await request('/v1/secrets/' + slot)).json().present).toBe(false);
  expect((await slots.get(slot)) === credential).toBe(true);
  checkError(
    await request('/v1/config/dev.test/key', {
      method: 'PUT',
      headers: { 'idempotency-key': 'active-request' },
      payload: { value: { enabled: true } },
    }),
    409,
    'idempotency_key_reused',
  );
  const key = 'delete-it';
  const removed = await secretRequest('DELETE', key);
  expect([removed.statusCode, removed.body]).toEqual([204, '']);
  const retried = await secretRequest('DELETE', key);
  expect([retried.statusCode, retried.body]).toEqual([204, '']);
  expect((await request(url)).json().present).toBe(false);
});

test('cleanup retries a failed legacy deletion without reviving it', async () => {
  deps.lifecycle.status = 'ready';
  const path = '/v1/secrets/supersede';
  await legacy.set('supersede', credential + '-legacy');
  expect((await request(path)).json().present).toBe(true);
  vi.spyOn(legacy, 'delete').mockRejectedValueOnce(new Error(credential));
  expect((await request(path, { method: 'DELETE' })).statusCode).toBe(204);
  await deps.secrets!.collect();
  expect(await legacy.has('supersede')).toBe(true);
  expect((await request(path)).json().present).toBe(false);
  await deps.secrets!.collect();
  expect(await legacy.has('supersede')).toBe(false);
});

test('a missing active slot never falls back to the legacy value', async () => {
  deps.lifecycle.status = 'ready';
  await legacy.set('missing', credential + '-legacy');
  const set = vi.spyOn(slots, 'set');
  const path = '/v1/secrets/missing';
  expect(
    (await request(path, { method: 'PUT', payload: { value: credential } }))
      .statusCode,
  ).toBe(200);
  const slot = set.mock.calls[0]![0];
  await slots.delete(slot);
  expect((await request(path)).json().present).toBe(false);
  expect(await legacy.has('missing')).toBe(true);
});

test('a failed stage leaves no success receipt and permits the same action to finish later', async () => {
  deps.lifecycle.status = 'ready';
  const path = '/v1/secrets/staged';
  const stage = vi
    .spyOn(slots, 'set')
    .mockRejectedValueOnce(new Error(credential));
  const attempt = () =>
    request(path, {
      method: 'PUT',
      payload: { value: credential },
      headers: { 'idempotency-key': 'retry-failed-stage' },
    });
  checkError(await attempt(), 503, 'storage_unavailable');
  expect((await request(path)).json().present).toBe(false);
  expect((await attempt()).statusCode).toBe(200);
  expect(stage.mock.calls).toHaveLength(2);
  expect((await request(path)).json().present).toBe(true);
});

test('a timed-out stage releases the secret queue and cannot activate an orphan', async () => {
  deps.lifecycle.status = 'ready';
  const entered = Promise.withResolvers<void>();
  const timeout = Promise.withResolvers<void>();
  vi.spyOn(slots, 'set').mockImplementationOnce(async () => {
    entered.resolve();
    await timeout.promise; // The native adapter test exercises the real deadline.
  });
  const path = '/v1/secrets/stalled';
  const staged = request(path, {
    method: 'PUT',
    payload: { value: credential },
  });
  await entered.promise;
  const read = request(path);
  timeout.reject(new Error('Keychain operation timed out'));
  checkError(await staged, 503, 'storage_unavailable');
  expect((await read).json()).toEqual({ name: 'stalled', present: false });
  await deps.secrets!.close();
});

test('draining secrets prevents queued cleanup or requests from starting helpers', async () => {
  deps.lifecycle.status = 'ready';
  const entered = Promise.withResolvers<void>();
  const timeout = Promise.withResolvers<void>();
  vi.spyOn(slots, 'set').mockImplementationOnce(async () => {
    entered.resolve();
    await timeout.promise;
  });
  const probe = vi.spyOn(legacy, 'has');
  const remove = vi.spyOn(slots, 'delete');
  const staged = request('/v1/secrets/stalled', {
    method: 'PUT',
    payload: { value: credential },
  });
  await entered.promise;
  const queuedRead = request('/v1/secrets/queued');
  const collecting = deps.secrets!.collect();
  const drained = deps.secrets!.close();
  timeout.reject(new Error('Keychain operation timed out'));
  checkError(await staged, 503, 'storage_unavailable');
  checkError(await queuedRead, 503, 'storage_unavailable');
  await Promise.all([drained, collecting]);
  expect(probe).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

test('appearance settings use strict per-key schemas and ordinary action receipts', async () => {
  deps.lifecycle.status = 'ready';
  const path = '/v1/config/ui';
  const put = (key: string, value: unknown, identity = randomUUID()) =>
    request(path + '/' + key, {
      method: 'PUT',
      payload: { value },
      headers: { 'idempotency-key': identity },
    });
  expect((await request(path)).json()).toEqual({
    namespace: 'ui',
    records: [],
  });
  const committed = [];
  const keys = [
    ...appearanceKeys,
    ...conversationPreferenceKeys,
    ...servicePreferenceKeys,
  ];
  const schemas = {
    ...appearanceSchemas,
    ...conversationPreferenceSchemas,
    ...servicePreferenceSchemas,
  };
  for (const key of keys) {
    let last: unknown;
    const schema = schemas[key];
    const values = 'options' in schema ? schema.options : [true, false];
    for (const [index, value] of values.entries()) {
      const identity = randomUUID();
      const saved = await put(key, value, identity);
      expect(saved.statusCode).toBe(200);
      last = saved.json();
      expect(last).toEqual({
        namespace: 'ui',
        key,
        value,
        revision: index + 1,
        updatedAtMs: 123,
      });
      expect((await put(key, value, identity)).json()).toEqual(last);
    }
    for (const invalid of [
      null,
      {},
      ['system'],
      1,
      'SYSTEM',
      'system ',
      'false',
    ])
      checkError(await put(key, invalid), 400, 'invalid_config');
    if ('options' in schema)
      checkError(await put(key, false), 400, 'invalid_config');
    committed.push(last);
  }
  checkError(await put('previewWidth', 'compact'), 400, 'invalid_config');
  checkError(await put('motion', 'calm'), 400, 'invalid_config');
  expect((await request(path)).json().records).toEqual(
    expect.arrayContaining(committed),
  );
  expect((await request(path)).json().records).toHaveLength(keys.length);
});
