import {
  routes,
  validateReply,
  type ContractReply,
} from '@accomplice/contract';
import type { CoveredOffer, CoveredRequest } from './database-protocol.js';

export function coveredRoute(input: CoveredRequest) {
  if (input.family !== 'attention') return input.request.route;
  switch (input.request.kind) {
    case 'action':
      return input.request.command.route;
    case 'detail':
      return 'getItemAttention';
    case 'todo':
      return 'getAttentionTodo';
    case 'policy':
      return 'getAttentionPolicy';
  }
}

export function encodeCoveredReply(
  input: CoveredRequest,
  reply: ContractReply,
  gate?: CoveredOffer['gate'],
): CoveredOffer {
  const route = coveredRoute(input);
  const body = validateReply(
    routes[route],
    reply,
    route === 'getItemAttention' &&
      input.family === 'attention' &&
      input.request.kind === 'detail' &&
      input.request.extended
      ? { includeChoiceState: 'true' }
      : undefined,
  );
  if (
    body &&
    typeof body === 'object' &&
    'nextCursor' in body &&
    typeof body.nextCursor === 'string'
  )
    return {
      status: reply.status,
      page: body as Record<string, unknown> & { nextCursor: string },
    };
  return {
    status: reply.status,
    ...(body !== undefined && {
      body: new TextEncoder().encode(JSON.stringify(body)),
    }),
    ...(gate && { gate }),
  };
}
