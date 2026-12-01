import type { FastifyReply } from 'fastify';
import {
  conversationResponse,
  conversationGeneratedResponse,
  routes,
  validateReply,
} from '@accomplice/contract';
import { readLogHead, type CommittedReader } from '@accomplice/store';
import { readSlackSource, slackAccessOpen } from '@accomplice/sources';
import type { ConversationRead } from './database-protocol.js';
import { StorageUnavailable } from './database-client.js';
import type { PublicationPermit } from './live/permit.js';

export class ConversationHttp {
  constructor(
    private reader: CommittedReader,
    private permit: PublicationPermit,
    private worker: {
      conversation(
        address: string,
        generated?: boolean,
      ): Promise<ConversationRead>;
    },
    private log: { debug(fields: object, message: string): void },
  ) {}

  async read(
    address: string,
    reply: FastifyReply,
    generated = false,
  ): Promise<void> {
    const started = performance.now();
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await this.worker.conversation(address, generated);
      const body = JSON.stringify(
        result.reply.status === 200
          ? (generated
              ? conversationGeneratedResponse
              : conversationResponse
            ).parse(result.reply.body)
          : validateReply(routes.getConversation, result.reply),
      );
      const admitted = await this.permit.run(() => {
        if (reply.raw.destroyed || reply.raw.writableEnded)
          return 'closed' as const;
        const current = this.reader.readCommitted((db) => {
          if (readLogHead(db).head !== result.head) return false;
          if (result.sourceId === null) return true;
          const source = readSlackSource(db);
          return (
            source?.id === result.sourceId &&
            source.status === 'connected' &&
            !source.health.accessIssue &&
            slackAccessOpen(db, source.id)
          );
        });
        if (!current) return false;
        reply.hijack();
        reply.raw.writeHead(result.reply.status, {
          'Cache-Control': 'no-store',
          'Content-Type': 'application/json; charset=utf-8',
        });
        reply.raw.end(body);
        return true;
      });
      if (admitted === 'closed') return;
      if (admitted) {
        this.log.debug(
          {
            code: 'conversation_admitted',
            workMs: performance.now() - started,
            projectionMs: result.timings.projectionMs,
            seedMs: result.timings.seedMs,
            replayBacklogMs: result.timings.replayBacklogMs,
            ...(result.timings.sourceCommitAt !== null
              ? {
                  sourceCommitToReadMs: Math.max(
                    0,
                    Date.now() - result.timings.sourceCommitAt,
                  ),
                }
              : {}),
          },
          'conversation read',
        );
        return;
      }
    }
    throw new StorageUnavailable();
  }
}
