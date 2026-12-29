import type { FastifyReply } from 'fastify';
import {
  routes,
  validateReply,
  type ContractReply,
} from '@accomplice/contract';
import { slackAccessAt } from '@accomplice/sources';
import {
  ConversationReservation,
  conversationNow,
} from './conversation-reservation.js';
import { StorageUnavailable, type DatabaseWorker } from './database-client.js';
import type { CoveredAction, CoveredRequest } from './database-protocol.js';
import { coveredRoute } from './covered-reply.js';
import type { PublicationPermit } from './live/permit.js';
import { socketOpen, submitReservation } from './reserved-publication.js';

type Clock = {
  now(): number;
  reservation(): ConversationReservation;
  gate(
    gate: NonNullable<import('./database-protocol.js').CoveredOffer['gate']>,
  ): boolean;
};
const clock: Clock = {
  now: conversationNow,
  reservation: () => new ConversationReservation(),
  gate: (gate) =>
    slackAccessAt(
      gate,
      Date.now(),
      Number(process.hrtime.bigint() / 1_000_000n),
    ),
};

type SignPage = (
  page: Record<string, unknown> & { nextCursor: string },
) => unknown;

export class CoveredHttp {
  readonly #draining = new AbortController();

  constructor(
    private readonly permit: PublicationPermit,
    private readonly worker: Pick<DatabaseWorker, 'covered'>,
    private readonly log: {
      debug(fields: object, message: string): void;
      warn(fields: object, message: string): void;
    },
    private readonly time: Clock = clock,
  ) {}

  beginDrain() {
    this.#draining.abort();
  }

  async publish(
    input: CoveredRequest,
    reply: FastifyReply,
    sign?: SignPage,
  ): Promise<ContractReply> {
    const disconnected = new AbortController();
    const signal = AbortSignal.any([
      disconnected.signal,
      this.#draining.signal,
    ]);
    const close = () => disconnected.abort();
    const open = () => socketOpen(reply) && !disconnected.signal.aborted;
    reply.raw.once('close', close);
    const operation = coveredRoute(input);
    let attempts = 0;
    let action: CoveredAction | undefined;
    let reason = 'seal_unavailable';
    try {
      while (attempts < 2 && open() && !signal.aborted) {
        attempts++;
        const reservation = this.time.reservation();
        const turn = this.worker.covered(
          input,
          reservation,
          attempts === 2,
          signal,
          action,
        );
        let outcome: string = 'seal_unavailable';
        let offeredAt: number | undefined;
        let renderedAt: number | undefined;
        let claimedAt: number | undefined;
        let submittedAt: number | undefined;
        let status: number | undefined;
        try {
          const offer = await turn.offer;
          offeredAt = this.time.now();
          if (!open() || signal.aborted) outcome = 'cancelled';
          else if (offer) {
            status = offer.status;
            let body = offer.body;
            if (offer.page) {
              if (!sign) throw new Error('Cursor signer unavailable');
              body = new TextEncoder().encode(
                JSON.stringify(
                  validateReply(routes[operation], {
                    status,
                    body: sign(offer.page),
                  }),
                ),
              );
            }
            renderedAt = this.time.now();
            const gate = offer.gate;
            ({ outcome, claimedAt, submittedAt } = await submitReservation(
              this.permit,
              reservation,
              reply,
              status,
              body,
              signal,
              'covered-reserved-response',
              gate && (() => this.time.gate(gate)),
              this.time.now,
            ));
          }
        } catch (error) {
          outcome =
            !open() || signal.aborted
              ? 'cancelled'
              : error instanceof StorageUnavailable
                ? 'worker_unavailable'
                : 'publication_failed';
        } finally {
          reservation.cancel();
        }
        const released = await turn.released;
        if (released) {
          const phase = released.timings;
          const holdMs =
            Math.max(phase.released, submittedAt ?? 0) - phase.start;
          const fields = {
            operation,
            attempt: attempts,
            outcome,
            holdMs,
            ...(phase.postedAt !== undefined && {
              mailboxMs: phase.start - phase.postedAt,
            }),
            prepareMs: phase.settled - phase.start,
            ...(phase.permitMs !== undefined && { permitMs: phase.permitMs }),
            sealMs: phase.sealed - phase.settled,
            encodingMs: phase.encoded - phase.sealed,
            offerMs: phase.offered - phase.start,
            ...(offeredAt !== undefined &&
              renderedAt !== undefined && { renderMs: renderedAt - offeredAt }),
            ...(claimedAt !== undefined &&
              renderedAt !== undefined && { fifoMs: claimedAt - renderedAt }),
            ...(submittedAt !== undefined && {
              submissionMs: submittedAt - claimedAt!,
            }),
            releaseMs: phase.released - phase.start,
          };
          // Numeric timings only; preparation time is never a refusal or a work budget.
          if (holdMs > 250)
            this.log.warn(
              { code: 'hold_over_250_ms', ...fields },
              'covered reply hold',
            );
          this.log.debug(fields, 'covered reply turn');
          action = released.action;
        }
        if (outcome === 'submitted') return { status: status! };
        if (outcome === 'closed' || !open()) {
          reply.hijack();
          return { status: 204 };
        }
        reason = !released || released.failed ? 'worker_unavailable' : outcome;
        if (reason === 'worker_unavailable' || reason === 'publication_failed')
          break;
      }
      if (!open()) {
        reply.hijack();
        return { status: 204 };
      }
      if (this.#draining.signal.aborted) {
        reason = 'shutdown';
        reply.header('Connection', 'close');
      }
      this.log.warn(
        { operation, attempts, code: reason },
        'covered reply unavailable',
      );
      throw new StorageUnavailable();
    } finally {
      reply.raw.removeListener('close', close);
    }
  }
}
