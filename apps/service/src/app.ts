import Fastify, {
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import type { ZodType } from 'zod';
import {
  configBody,
  configKeyParams,
  configListResponse,
  configNamespaceParams,
  configRecordResponse,
  errorResponse,
  healthResponse,
  secretBody,
  secretParams,
  secretResponse,
  secretSetResponse,
  type ConfigBody,
  type ConfigKeyParams,
  type ConfigNamespaceParams,
  type ErrorResponse,
  type HealthResponse,
  type SecretBody,
  type SecretParams,
} from '@accomplice/contract';
import {
  LOCAL_ACCESS_ITEM,
  type ConfigRecord,
  type SecretStore,
} from '@accomplice/store';
import { validBearer } from './access.js';
import { StorageUnavailable } from './database-client.js';
import type { DatabaseFacade } from './database-protocol.js';
import { LOOPBACK, type Settings } from './settings.js';

type ErrorCode = ErrorResponse['error']['code'];
const errors = {
  forbidden: [403, 'Request forbidden'],
  unauthorized: [401, 'Unauthorized'],
  starting: [503, 'Service is starting'],
  not_found: [404, 'Not found'],
  reserved_secret: [403, 'Secret name is reserved'],
  invalid_request: [400, 'Invalid request'],
  invalid_config: [400, 'Invalid configuration'],
  payload_too_large: [413, 'Payload too large'],
  unknown_namespace: [404, 'Unknown configuration namespace'],
  storage_unavailable: [503, 'Storage unavailable'],
  internal_error: [500, 'Internal error'],
} as const satisfies Record<ErrorCode, readonly [number, string]>;

function fail(reply: FastifyReply, code: ErrorCode) {
  const [status, message] = errors[code];
  return reply
    .code(status)
    .send(errorResponse.parse({ error: { code, message } }));
}

const unavailableDuringBoot: DatabaseFacade = {
  async probe() {
    return false;
  },
  async list() {
    throw new StorageUnavailable();
  },
  async put() {
    throw new StorageUnavailable();
  },
};

export interface AppDependencies {
  settings: Settings;
  secrets: SecretStore;
  accessSecret: Buffer;
  database: DatabaseFacade;
  now: () => number;
  lifecycle: { status: HealthResponse['status'] };
  version: string;
  logger?: FastifyServerOptions['logger'];
}

export { unavailableDuringBoot };

function recordResponse({
  namespace,
  key,
  value,
  revision,
  updatedAtMs,
}: ConfigRecord) {
  return { namespace, key, value, revision, updatedAtMs };
}

export function buildApp(deps: AppDependencies) {
  const hosts = new Set([
    `${LOOPBACK}:${deps.settings.port}`,
    `localhost:${deps.settings.port}`,
  ]);

  function guard(
    request: FastifyRequest,
    reply: FastifyReply,
    health = false,
  ): boolean {
    reply.header('Cache-Control', 'no-store');
    const distinct = request.raw.headersDistinct;
    if (
      request.raw.socket.remoteAddress !== LOOPBACK ||
      !hosts.has(request.headers.host ?? '') ||
      (distinct?.host?.length ?? 1) !== 1
    ) {
      fail(reply, 'forbidden');
    } else if (
      (distinct?.authorization?.length ?? 1) !== 1 ||
      !validBearer(request.headers.authorization, deps.accessSecret)
    ) {
      fail(reply, 'unauthorized');
    } else if (Object.hasOwn(request.headers, 'origin')) {
      fail(reply, 'forbidden');
    } else if (!health && deps.lifecycle.status === 'starting') {
      fail(reply, 'starting');
    } else {
      return true;
    }
    return false;
  }

  const app = Fastify({
    bodyLimit: 1024 * 1024,
    disableRequestLogging: true,
    exposeHeadRoutes: false,
    logger: deps.logger ?? false,
    requestIdHeader: false,
    trustProxy: false,
    // Route matching can reject malformed escapes before onRequest runs.
    frameworkErrors: (_error, request, reply) => {
      if (guard(request, reply)) fail(reply, 'invalid_request');
    },
    // Node limits the request line; leave identifier validation to Zod.
    routerOptions: { maxParamLength: Number.MAX_SAFE_INTEGER },
  });

  app.setValidatorCompiler(({ schema }) => (data) => {
    const result = (schema as ZodType).safeParse(data);
    return result.success
      ? { value: result.data }
      : { error: new Error('Invalid request') };
  });
  app.setSerializerCompiler(
    ({ schema }) =>
      (data) =>
        JSON.stringify((schema as ZodType).parse(data)),
  );

  app.addHook('onRequest', async (request, reply) => {
    guard(
      request,
      reply,
      request.method === 'GET' && request.routeOptions.url === '/health',
    );
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof Error) {
      const code = 'code' in error ? error.code : undefined;
      if (code === 'FST_ERR_CTP_BODY_TOO_LARGE')
        return fail(reply, 'payload_too_large');
      if (
        code === 'FST_ERR_VALIDATION' ||
        (typeof code === 'string' && code.startsWith('FST_ERR_CTP_'))
      ) {
        return fail(reply, 'invalid_request');
      }
    }
    if (error instanceof StorageUnavailable) {
      app.log.warn({ stage: 'storage' }, 'storage unavailable');
      return fail(reply, 'storage_unavailable');
    }
    app.log.error({ stage: 'request' }, 'request failed');
    return fail(reply, 'internal_error');
  });

  app.setNotFoundHandler((_request, reply) => fail(reply, 'not_found'));

  app.get(
    '/health',
    { schema: { response: { 200: healthResponse, 503: healthResponse } } },
    async (_request, reply) => {
      const status = deps.lifecycle.status;
      if (status === 'starting')
        return { status, version: deps.version, database: 'unavailable' };
      const ok = await deps.database.probe().catch(() => false);
      if (!ok) app.log.warn({ stage: 'probe' }, 'database unavailable');
      return reply.code(ok ? 200 : 503).send({
        status,
        version: deps.version,
        database: ok ? 'ok' : 'unavailable',
      });
    },
  );

  app.get<{ Params: ConfigNamespaceParams }>(
    '/v1/config/:namespace',
    {
      schema: {
        params: configNamespaceParams,
        response: { 200: configListResponse },
      },
    },
    async (request, reply) => {
      const { namespace } = request.params;
      const result = await deps.database.list(namespace);
      return result.ok
        ? { namespace, records: result.value.map(recordResponse) }
        : fail(reply, result.code);
    },
  );

  app.put<{ Params: ConfigKeyParams; Body: ConfigBody }>(
    '/v1/config/:namespace/:key',
    {
      schema: {
        params: configKeyParams,
        body: configBody,
        response: { 200: configRecordResponse },
      },
    },
    async (request, reply) => {
      const { namespace, key } = request.params;
      const result = await deps.database.put(
        namespace,
        key,
        request.body.value,
        deps.now(),
      );
      return result.ok
        ? recordResponse(result.value)
        : fail(reply, result.code);
    },
  );

  async function useSecret<T>(
    reply: FastifyReply,
    name: string,
    fn: () => Promise<T>,
  ) {
    if (name === LOCAL_ACCESS_ITEM) return fail(reply, 'reserved_secret');
    try {
      return await fn();
    } catch {
      throw new StorageUnavailable();
    }
  }

  app.get<{ Params: SecretParams }>(
    '/v1/secrets/:name',
    {
      schema: { params: secretParams, response: { 200: secretResponse } },
    },
    (request, reply) => {
      const { name } = request.params;
      return useSecret(reply, name, async () => ({
        name,
        present: await deps.secrets.has(name),
      }));
    },
  );

  app.put<{ Params: SecretParams; Body: SecretBody }>(
    '/v1/secrets/:name',
    {
      schema: {
        params: secretParams,
        body: secretBody,
        response: { 200: secretSetResponse },
      },
    },
    (request, reply) => {
      const { name } = request.params;
      return useSecret(reply, name, async () => {
        await deps.secrets.set(name, request.body.value);
        return { name, present: true };
      });
    },
  );

  app.delete<{ Params: SecretParams }>(
    '/v1/secrets/:name',
    {
      schema: { params: secretParams },
    },
    (request, reply) => {
      const { name } = request.params;
      return useSecret(reply, name, async () => {
        await deps.secrets.delete(name);
        return reply.code(204).send();
      });
    },
  );

  return app;
}
