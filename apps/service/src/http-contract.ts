import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  routes,
  emojiRequestLimit,
  validateReply,
  type ErrorResponse,
  type ContractReply,
  type OperationId,
  type RouteDefinition,
  type RouteInput,
} from '@accomplice/contract';

export class InvalidRequest extends Error {}

export interface Input<K extends OperationId> {
  params: RouteInput<K, 'params'>;
  query: RouteInput<K, 'query'>;
  body: RouteInput<K, 'body'>;
  identity: string;
}

function readRequest(route: RouteDefinition, request: FastifyRequest) {
  function parse(schema: RouteDefinition['body'], raw: unknown) {
    if (!schema) return undefined;
    const result = schema.safeParse(raw);
    if (!result.success) throw new InvalidRequest();
    return result.data;
  }
  if (
    !route.body &&
    (request.body !== undefined ||
      request.headers['transfer-encoding'] !== undefined ||
      (request.headers['content-length'] !== undefined &&
        request.headers['content-length'] !== '0'))
  )
    throw new InvalidRequest();
  if (!route.query && Object.keys(request.query as object).length)
    throw new InvalidRequest();

  let identity: string | undefined;
  if (route.headers) {
    const values =
      request.raw.headersDistinct?.['idempotency-key'] ??
      request.raw.rawHeaders.flatMap((value, index, headers) =>
        index % 2 === 0 && value.toLowerCase() === 'idempotency-key'
          ? [headers[index + 1]]
          : [],
      );
    if (values.length !== 1) throw new InvalidRequest();
    identity = (
      parse(route.headers, { 'idempotency-key': values[0] }) as Record<
        string,
        string
      >
    )['idempotency-key'];
  }
  return {
    params: parse(route.params, request.params),
    query: parse(route.query, request.query),
    body: parse(route.body, request.body),
    identity,
  };
}

export function registerRoutes(
  app: FastifyInstance,
  handlers: {
    [K in OperationId]: (
      input: Input<K>,
      reply: FastifyReply,
    ) => ContractReply | void | Promise<ContractReply | void>;
  },
  development: boolean,
) {
  function bind<K extends OperationId>(key: K) {
    const route: RouteDefinition = routes[key];
    if (route.availability === 'development' && !development) return;
    app.route({
      method: route.method,
      url: route.path,
      ...(key === 'readPreviewEmoji' && { bodyLimit: emojiRequestLimit }),
      async handler(request, reply) {
        const input = readRequest(route, request) as Input<K>;
        const result = await handlers[key](input, reply);
        if (!result) return;
        const body = validateReply(route, result, input.query);
        if (result.status === 409)
          app.log.debug(
            { code: (body as ErrorResponse).error.code },
            'action conflict',
          );
        return reply.code(result.status).send(body);
      },
    });
  }
  for (const key of Object.keys(routes) as OperationId[]) bind(key);
}
