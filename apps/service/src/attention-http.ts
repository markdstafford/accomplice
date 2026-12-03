import type { FastifyReply } from 'fastify';
import {
  attentionActionResult,
  attentionTodo,
  routes,
  validateReply,
  type ContractReply,
  type ErrorCode,
} from '@accomplice/contract';
import {
  attentionActionReadable,
  attentionProjectionReadable,
  type AttentionCommand,
} from '@accomplice/attention';
import { readLogHead, type CommittedReader } from '@accomplice/store';
import { readSlackSource } from '@accomplice/sources';
import type {
  AttentionRead,
  AttentionReadRequest,
} from './database-protocol.js';
import { StorageUnavailable } from './database-client.js';
import type { PublicationPermit } from './live/permit.js';
import type { Input } from './http-contract.js';
import { actionIdentity, errorReply, type InFlightActions } from './actions.js';

export class AttentionHttp {
  constructor(
    private reader: CommittedReader,
    private permit: PublicationPermit,
    private worker: {
      attention(request: AttentionReadRequest): Promise<AttentionRead>;
    },
  ) {}

  async action(
    command: AttentionCommand,
    key: string,
    reply: FastifyReply,
    actions: InFlightActions,
    conflict: (code: ErrorCode) => void,
  ) {
    const identity = actionIdentity(
      key,
      command.route,
      command.params,
      command.body,
    );
    const result = await actions.run(
      identity,
      () => this.read({ kind: 'action', identity, command }, reply),
      conflict,
    );
    return reply.sent ? undefined : result;
  }

  async read(
    request: AttentionReadRequest,
    reply: FastifyReply,
  ): Promise<ContractReply> {
    const route =
      request.kind === 'action'
        ? routes[request.command.route]
        : request.kind === 'detail'
          ? routes.getItemAttention
          : request.kind === 'policy'
            ? routes.getAttentionPolicy
            : routes.getAttentionTodo;
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await this.worker.attention(request);
      const body = validateReply(
        route,
        result.reply,
        request.kind === 'detail' && request.extended
          ? { includeChoiceState: 'true' }
          : undefined,
      );
      const actionId =
        request.kind === 'action' && result.reply.status === 200
          ? attentionActionResult.parse(body).actionId
          : undefined;
      const items =
        result.reply.status !== 200
          ? []
          : request.kind === 'detail'
            ? [request.itemId]
            : request.kind === 'todo'
              ? attentionTodo.parse(body).items.map(({ itemId }) => itemId)
              : [];
      const rendered = JSON.stringify(body);
      const admitted = await this.permit.run(() => {
        if (reply.raw.destroyed || reply.raw.writableEnded) return true;
        const publication = this.reader.readCommitted((db) => {
          if (readLogHead(db).head !== result.head) return 'retry';
          if (actionId && !attentionActionReadable(db, actionId))
            return 'denied';
          if (items.length && !attentionProjectionReadable(db, items))
            return 'retry';
          if (result.sourceId === null) return 'admit';
          const source = readSlackSource(db);
          return source?.status === 'connected' &&
            !source.health.accessIssue &&
            source.id === result.sourceId
            ? 'admit'
            : 'retry';
        });
        if (publication === 'retry') return false;
        const denied =
          publication === 'denied' ? errorReply('not_found') : undefined;
        reply.hijack();
        reply.raw.writeHead(denied?.status ?? result.reply.status, {
          'Cache-Control': 'no-store',
          'Content-Type': 'application/json; charset=utf-8',
        });
        reply.raw.end(denied ? JSON.stringify(denied.body) : rendered);
        return true;
      });
      if (admitted) return result.reply;
    }
    throw new StorageUnavailable();
  }
}

export function attentionActionHandlers(
  resolve: () => AttentionHttp,
  actions: InFlightActions,
  conflict: (code: ErrorCode) => void,
) {
  const bind =
    <K extends AttentionCommand['route']>(route: K) =>
    ({ params, body, identity }: Input<K>, reply: FastifyReply) =>
      resolve().action(
        { route, params, body } as AttentionCommand,
        identity,
        reply,
        actions,
        conflict,
      );
  return {
    markItemDone: bind('markItemDone'),
    muteItem: bind('muteItem'),
    openItem: bind('openItem'),
    undoAttentionChoice: bind('undoAttentionChoice'),
  };
}
