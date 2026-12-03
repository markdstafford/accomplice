import type { FastifyReply } from 'fastify';
import { routes, validateReply } from '@accomplice/contract';
import { readLogHead, type CommittedReader } from '@accomplice/store';
import { readSlackSource } from '@accomplice/sources';
import type {
  AttentionRead,
  AttentionReadRequest,
} from './database-protocol.js';
import { StorageUnavailable } from './database-client.js';
import type { PublicationPermit } from './live/permit.js';

export class AttentionHttp {
  constructor(
    private reader: CommittedReader,
    private permit: PublicationPermit,
    private worker: {
      attention(request: AttentionReadRequest): Promise<AttentionRead>;
    },
  ) {}

  async read(request: AttentionReadRequest, reply: FastifyReply) {
    const route =
      request.kind === 'detail'
        ? routes.getItemAttention
        : request.kind === 'policy'
          ? routes.getAttentionPolicy
          : routes.getAttentionTodo;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await this.worker.attention(request);
      const body = JSON.stringify(validateReply(route, result.reply));
      const admitted = await this.permit.run(() => {
        if (reply.raw.destroyed || reply.raw.writableEnded) return true;
        if (
          !this.reader.readCommitted((db) => {
            if (readLogHead(db).head !== result.head) return false;
            if (result.sourceId === null) return true;
            const source = readSlackSource(db);
            return (
              source?.status === 'connected' &&
              !source.health.accessIssue &&
              source.id === result.sourceId
            );
          })
        )
          return false;
        reply.hijack();
        reply.raw.writeHead(result.reply.status, {
          'Cache-Control': 'no-store',
          'Content-Type': 'application/json; charset=utf-8',
        });
        reply.raw.end(body);
        return true;
      });
      if (admitted) return;
    }
    throw new StorageUnavailable();
  }
}
