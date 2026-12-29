import type { FastifyReply } from 'fastify';
import type { ConversationSelector } from '@accomplice/contract';
import { StorageUnavailable, type DatabaseWorker } from './database-client.js';
import type { PublicationPermit } from './live/permit.js';
import { socketOpen, submitReservation } from './reserved-publication.js';
import {
  ConversationReservation,
  conversationNow,
} from './conversation-reservation.js';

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
    const open = () => socketOpen(reply);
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
          const { outcome, claimedAt, submittedAt } = await submitReservation(
            this.permit,
            reservation,
            reply,
            result.status,
            result.body,
            signal,
            'conversation-reserved-response',
          );
          reason =
            outcome === 'permit_unavailable' ? outcome : 'handoff_expired';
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
