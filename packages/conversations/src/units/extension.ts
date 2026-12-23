import { and, eq, isNull, sql } from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';
import {
  conversationMembership,
  conversations,
} from '../schema/conversations.js';

// Explicit covering indexes keep the negative probes bounded even when the
// entire membership table is one unit or one conversation.
export function extensionProbes(unit: string, owner: string) {
  const byUnit = sql`FROM ${conversationMembership}
    INDEXED BY conversation_membership_unit_part_conversation WHERE unit_id = ${unit}`;
  const byOwner = sql`FROM ${conversationMembership}
    INDEXED BY conversation_membership_conversation_unit WHERE conversation_id = ${owner}`;
  return [
    sql`SELECT 1 ${byUnit} AND part IS NOT NULL LIMIT 1`,
    sql`SELECT 1 ${byUnit} AND part IS NULL AND conversation_id < ${owner} LIMIT 1`,
    sql`SELECT 1 ${byUnit} AND part IS NULL AND conversation_id > ${owner} LIMIT 1`,
    sql`SELECT 1 ${byOwner} AND unit_id < ${unit} LIMIT 1`,
    sql`SELECT 1 ${byOwner} AND unit_id > ${unit} LIMIT 1`,
  ];
}

export function closedUncutOwner(db: ReadDatabase, unit: string) {
  const witness = db.get<{ conversation_id: string }>(
    sql`SELECT conversation_id FROM ${conversationMembership}
      INDEXED BY conversation_membership_unit_part_conversation
      WHERE unit_id = ${unit} AND part IS NULL LIMIT 1`,
  );
  if (!witness) return;
  const owner = witness.conversation_id;
  if (extensionProbes(unit, owner).some((probe) => db.get(probe))) return;
  return db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.id, owner), isNull(conversations.retired)))
    .get()?.id;
}
