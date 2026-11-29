import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  ApplicationDatabase,
  ConfigurationStore,
  LOCAL_ACCESS_ITEM,
  MemorySecretStore,
} from '@accomplice/store';
import { buildApp, type AppDependencies } from './app.js';
import { StorageUnavailable } from './database-client.js';
import { composeNamespaces } from './namespaces.js';
import { readSettings } from './settings.js';

let app: ReturnType<typeof buildApp>;
let db: ApplicationDatabase;
let deps: AppDependencies;
let bearer: string;
let logs: string;
const credential = 'synthetic-credential-for-leak-check';
const host = 'localhost:43127';

beforeEach(async () => {
  db = new ApplicationDatabase(':memory:');
  db.migrate();
  const config = new ConfigurationStore(db, composeNamespaces('development'));
  const accessSecret = randomBytes(32);
  bearer = accessSecret.toString('base64url');
  logs = '';
  deps = {
    settings: readSettings({}),
    secrets: new MemorySecretStore(),
    accessSecret,
    lifecycle: { status: 'starting' },
    now: () => 123,
    version: '1.test',
    database: {
      async probe() {
        return true;
      },
      async list(namespace) {
        return config.list(namespace);
      },
      async put(...args) {
        return config.put(...args);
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
    headers: { host, authorization: `Bearer ${bearer}`, ...options.headers },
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
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({
      status: state,
      database: state === 'starting' ? 'unavailable' : 'ok',
      version: '1.test',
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

  vi.spyOn(deps.secrets, 'has').mockRejectedValueOnce(new Error(credential));
  checkError(await request(secret), 503, 'storage_unavailable');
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
    status: 'ready',
    version: '1.test',
    database: 'unavailable',
  });
  expect((await request('/health')).json().status).toBe('ready');
});
