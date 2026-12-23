import type { FastifyReply } from 'fastify';
import type { ConversationSelector } from '@accomplice/contract';
import { StorageUnavailable, type DatabaseWorker } from './database-client.js';
import {
  PublicationUnavailable,
  type PublicationPermit,
} from './live/permit.js';
import {
  ConversationReservation,
  conversationNow,
} from './conversation-reservation.js';

const headers = {
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
};

export class ConversationHttp {
  readonly #draining = new AbortController();

  constructor(
    private permit: PublicationPermit,
    private worker: Pick<DatabaseWorker, 'conversation'>,
    private log: {
      debug(fields: object, message: string): void;
      warn(fields: object, message: string): void;
    },
  ) {}

  beginDrain(): void {
    this.#draining.abort();
  }

  async read(
    address: string,
    reply: FastifyReply,
    selector?: ConversationSelector,
  ): Promise<void> {
    const started = conversationNow();
    const disconnected = new AbortController();
    const signal = AbortSignal.any([
      disconnected.signal,
      this.#draining.signal,
    ]);
    const close = () => disconnected.abort();
    const open = () =>
      !reply.raw.destroyed &&
      !reply.raw.writableEnded &&
      !reply.raw.socket?.destroyed;
    reply.raw.once('close', close);
    let reason = 'projection_unavailable';
    let phases = {};
    let attempts = 0;
    try {
      for (; attempts < 2 && open() && !signal.aborted;) {
        attempts++;
        const reservation = new ConversationReservation();
        try {
          const result = await this.worker.conversation(
            address,
            selector,
            reservation,
            attempts === 2,
            signal,
          );
          if (!open() || signal.aborted) break;
          if (!result) {
            reason = 'projection_unavailable';
            continue;
          }

          const {
            start,
            handoffStart,
            sourceCommitAt,
            checkingStoredAt,
            ...durations
          } = result.timings;
          let claimedAt: number | undefined;
          let submittedAt: number | undefined;
          const expiry = new AbortController();
          const timer = setTimeout(
            () => expiry.abort(),
            Math.ceil(reservation.remaining()),
          );
          let outcome: 'submitted' | 'lost' | 'closed';
          try {
            outcome = await this.permit.run(
              () => {
                if (!open() || signal.aborted) return 'closed' as const;
                if (!reservation.claim()) return 'lost' as const;
                claimedAt = conversationNow();
                try {
                  reply.hijack();
                  reply.raw.writeHead(result.status, headers);
                  reply.raw.end(result.body);
                  submittedAt = conversationNow();
                } catch {
                  // Never append an error or repeat bytes once submission starts.
                  reply.raw.destroy();
                  return 'closed' as const;
                }
                return 'submitted' as const;
              },
              AbortSignal.any([signal, expiry.signal]),
            );
            reason = 'handoff_expired';
          } catch (error) {
            if (!(error instanceof PublicationUnavailable)) throw error;
            reason =
              reservation.remaining() > 0
                ? 'permit_unavailable'
                : 'handoff_expired';
            outcome = 'lost';
          } finally {
            clearTimeout(timer);
          }
          const finished = conversationNow();
          phases = {
            ...durations,
            handoffMs: (claimedAt ?? finished) - handoffStart,
            ...(submittedAt !== undefined && {
              holdMs: submittedAt - start,
              submissionMs: submittedAt - claimedAt!,
            }),
          };
          if (outcome === 'closed') return;
          if (outcome === 'submitted') {
            this.log.debug(
              {
                code: 'conversation_admitted',
                attempts,
                workMs: finished - started,
                ...phases,
                ...(checkingStoredAt !== undefined && {
                  checkingStoreToReadMs: Math.max(
                    0,
                    Date.now() - checkingStoredAt,
                  ),
                }),
                ...(sourceCommitAt !== null && {
                  sourceCommitToReadMs: Math.max(
                    0,
                    Date.now() - sourceCommitAt,
                  ),
                }),
              },
              'conversation read',
            );
            return;
          }
        } catch (error) {
          if (!(error instanceof StorageUnavailable)) throw error;
          reason = 'worker_unavailable';
          break;
        } finally {
          reservation.cancel();
        }
      }
      if (!open() || disconnected.signal.aborted) return;
      if (this.#draining.signal.aborted) {
        reason = 'worker_unavailable';
        reply.header('Connection', 'close');
      }
      this.log.warn(
        {
          code: reason,
          attempts,
          workMs: conversationNow() - started,
          ...phases,
        },
        'conversation read unavailable',
      );
      throw new StorageUnavailable();
    } finally {
      reply.raw.removeListener('close', close);
    }
  }
}
