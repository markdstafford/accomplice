import type { FastifyReply } from 'fastify';
import { routes, validateReply, type ViewPatch } from '@accomplice/contract';
import {
  readLogHead,
  type ActionIdentity,
  type CommittedReader,
} from '@accomplice/store';
import { StorageUnavailable, type DatabaseWorker } from './database-client.js';
import type { PublicationPermit } from './live/permit.js';
import { conversationViewReads } from './view-reads.js';

export class ViewsHttp {
  constructor(
    private reader: CommittedReader,
    private permit: PublicationPermit,
    private worker: Pick<DatabaseWorker, 'preview' | 'patchView'>,
  ) {}
  patch(action: ActionIdentity, viewId: string, patch: ViewPatch) {
    return this.worker.patchView(action, viewId, patch);
  }
  async preview(
    viewId: string,
    id: string,
    reply: FastifyReply,
  ): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await this.worker.preview(viewId, id);
      const response = validateReply(routes.getItemPreview, result.reply);
      const json = JSON.stringify(response);
      const admitted = await this.permit.run(() => {
        if (reply.raw.destroyed || reply.raw.writableEnded) return true;
        const current = this.reader.readCommitted(
          (db) =>
            readLogHead(db).head === result.head &&
            (result.reply.status !== 200 ||
              conversationViewReads(db).visible({
                itemKind: 'conversation',
                itemId: id,
              })),
        );
        if (!current) return false;
        reply.hijack();
        reply.raw.writeHead(result.reply.status, {
          'Cache-Control': 'no-store',
          'Content-Type': 'application/json; charset=utf-8',
        });
        reply.raw.end(json);
        return true;
      });
      if (admitted) return;
    }
    throw new StorageUnavailable();
  }
}
