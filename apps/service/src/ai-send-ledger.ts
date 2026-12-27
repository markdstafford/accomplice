import { aiSubscriptionCalls } from '@accomplice/ai';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';

const hour = 3_600_000;
/** Phase 0 is the initial unanswered send; phase 1 is the prompt retry. */
export function unansweredDeadline(phase: number, sentAt: number) {
  return sentAt + (phase === 0 ? 0 : hour * Math.min(2 ** (phase - 1), 24));
}

type Send = typeof aiSubscriptionCalls.$inferSelect;
/** What is known about a send that has ended. */
export type Delivery = Partial<Pick<Send, 'handoff' | 'continuation'>>;

/** Commit that a send may happen. It is saved before the send can start. */
export function openSend(
  tx: DatabaseTransaction,
  send: Omit<Send, 'handoff' | 'continuation' | 'status'>,
) {
  tx.db
    .insert(aiSubscriptionCalls)
    .values({ ...send, status: 'possible' })
    .run();
}
/** Record how a send ended. Better evidence may still replace a guess. */
export function closeSend(
  tx: DatabaseTransaction,
  id: string,
  delivery: Delivery = { handoff: 'indeterminate' },
  held = false,
) {
  const send = tx.db
    .select()
    .from(aiSubscriptionCalls)
    .where(eq(aiSubscriptionCalls.id, id))
    .get();
  if (!send || (send.status !== 'possible' && send.handoff !== 'indeterminate'))
    return;
  tx.db
    .update(aiSubscriptionCalls)
    .set({
      ...delivery,
      ...(send.status === 'possible' && {
        status: held ? ('held' as const) : ('settled' as const),
      }),
    })
    .where(eq(aiSubscriptionCalls.id, id))
    .run();
}
/** Sends on a connection that have not ended. */
export const possibleSends = (db: ReadDatabase, connectionId?: string) =>
  db
    .select({
      id: aiSubscriptionCalls.id,
      connectionId: aiSubscriptionCalls.connectionId,
    })
    .from(aiSubscriptionCalls)
    .where(
      and(
        eq(aiSubscriptionCalls.status, 'possible'),
        connectionId === undefined
          ? undefined
          : eq(aiSubscriptionCalls.connectionId, connectionId),
      ),
    )
    .all();
/** This exact request may already be with a provider, or waits for review. */
export const inputOpen = (db: ReadDatabase, input: string) =>
  !!db
    .select({ id: aiSubscriptionCalls.id })
    .from(aiSubscriptionCalls)
    .where(
      and(
        eq(aiSubscriptionCalls.input, input),
        ne(aiSubscriptionCalls.status, 'settled'),
      ),
    )
    .get();
/** Its caller is gone, so what the provider charged is unknown. */
export function abandonUsage(tx: DatabaseTransaction, id: string, now: number) {
  tx.db.run(sql`UPDATE ai_usage
    SET outcome = 'indeterminate', finished_at_ms = ${now}
    WHERE id = ${id} AND outcome = 'started'`);
}
/** When a question whose sends went unanswered may be asked again. */
export function unansweredUntil(db: ReadDatabase, input: string) {
  const sends = db.all<{ handoff: Send['handoff']; at: number }>(sql`
    SELECT c.handoff, u.started_at_ms AS at FROM ai_subscription_calls c
    JOIN ai_usage u ON u.id = c.id
    WHERE c.input = ${input} AND c.handoff IS NOT 'not-sent'
    ORDER BY u.started_at_ms DESC`);
  const answered = sends.findIndex(({ handoff }) => handoff === 'confirmed');
  const unknown = answered < 0 ? sends.length : answered;
  return unknown ? unansweredDeadline(unknown - 1, sends[0]!.at) : 0;
}
