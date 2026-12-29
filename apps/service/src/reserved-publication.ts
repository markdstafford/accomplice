import type { FastifyReply } from 'fastify';
import type { ConversationReservation } from './conversation-reservation.js';
import { conversationNow } from './conversation-reservation.js';
import {
  PublicationUnavailable,
  type PublicationPermit,
  type ReaderKind,
} from './live/permit.js';

export function socketOpen(reply: FastifyReply) {
  return (
    !reply.raw.destroyed &&
    !reply.raw.writableEnded &&
    !reply.raw.socket?.destroyed
  );
}

export async function submitReservation(
  permit: PublicationPermit,
  reservation: ConversationReservation,
  reply: FastifyReply,
  status: number,
  body: Uint8Array | undefined,
  signal: AbortSignal,
  kind: ReaderKind,
  current?: () => boolean,
  now = conversationNow,
) {
  const expiry = new AbortController();
  const timer = setTimeout(
    () => expiry.abort(),
    Math.ceil(reservation.remaining()),
  );
  let claimedAt: number | undefined;
  let submittedAt: number | undefined;
  try {
    const outcome = await permit.run(
      () => {
        if (!socketOpen(reply) || signal.aborted) return 'closed' as const;
        if (!reservation.remaining()) return 'handoff_expired' as const;
        if (current && !current()) return 'permission_changed' as const;
        if (!reservation.claim()) return 'handoff_expired' as const;
        claimedAt = now();
        try {
          reply.hijack();
          reply.raw.writeHead(status, {
            'Cache-Control': 'no-store',
            ...(body !== undefined && {
              'Content-Type': 'application/json; charset=utf-8',
            }),
          });
          reply.raw.end(body);
          submittedAt = now();
          return 'submitted' as const;
        } catch {
          // Submission is irreversible. Do not retry or append a second body.
          reply.raw.destroy();
          return 'closed' as const;
        }
      },
      AbortSignal.any([signal, expiry.signal]),
      kind,
    );
    return { outcome, claimedAt, submittedAt };
  } catch (error) {
    if (!(error instanceof PublicationUnavailable)) throw error;
    const outcome =
      reservation.remaining() > 0
        ? ('permit_unavailable' as const)
        : ('handoff_expired' as const);
    return { outcome, claimedAt, submittedAt };
  } finally {
    clearTimeout(timer);
  }
}
