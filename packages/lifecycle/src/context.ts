import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  conversationServingRows as rows,
  rowItemId,
  type conversationProjectedRows,
} from '@accomplice/conversations';
import type { DomainGuards } from '@accomplice/jobs';
import { readSlackSource } from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import type { Binding } from './inputs.js';
import { lifecycleRows as metadata } from './schema/lifecycle.js';

export const names = {
  evidence: 'outcomeEvidence',
  status: 'outcomeStatus',
  date: 'lastQualifyingActivityAt',
  state: 'lifecycleState',
  fidelity: 'fidelity',
} as const;
export const item = (address: string) => ({
  itemKind: 'conversation',
  itemId: rowItemId(address),
});
export const freshness = (address: string) => 'lifecycle-input:' + address;
export const sourceRef = (id: string) => 'lifecycle-source:' + id;
export const addressSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const payload = z.strictObject({ address: addressSchema });
export const work = (type: string, address: string) => ({
  type,
  key: type + ':' + address,
  payload: { address },
});
export const idle: DomainGuards = {
  accessIntact: () => true,
  inputsUnchanged: () => true,
  notSuperseded: () => true,
};
export const retry = {
  kind: 'safe',
  maxAttempts: 4,
  baseDelayMs: 1000,
} as const;
export function binding(db: ReadDatabase): Binding | undefined {
  const source = readSlackSource(db);
  if (source?.status === 'connected' && !source.health.accessIssue)
    return { sourceId: source.id, viewer: source.identity.slackUserId };
}
export const row = (
  db: ReadDatabase,
  viewer: string,
  address: string,
): typeof conversationProjectedRows.$inferSelect | undefined =>
  db
    .select()
    .from(rows)
    .where(and(eq(rows.viewer, viewer), eq(rows.address, address)))
    .get();
export const fences = (db: ReadDatabase, address: string) =>
  db.select().from(metadata).where(eq(metadata.address, address)).get();
