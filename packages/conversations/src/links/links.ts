import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import {
  canReadPlace,
  placeAccessEvidence,
  readSlackSource,
  sourceMessages,
  sourceReferences,
} from '@accomplice/sources';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  admitProof,
  InvalidConversationOperation,
  messageRef,
  captureProof,
} from '../identity/proof.js';
import {
  proofBundles,
  recordOperation,
  type StoredMessage,
} from '../identity/storage.js';
import {
  conversationLinks,
  conversationLinkEvidence,
} from '../schema/conversations.js';
import type { Proof } from '../visibility/facts.js';
import type { Row } from '../visibility/replay.js';

type Kind = 'mentioned_in' | 'related';
export interface LinkInput {
  kind: Kind;
  from: string;
  to: string;
  bundles: readonly (readonly MaterialEvidence[])[];
}
const messageIdentity = {
  id: sourceMessages.id,
  sourceId: sourceMessages.sourceId,
  placeId: sourceMessages.placeId,
  timestamp: sourceMessages.timestamp,
  deleted: sourceMessages.deleted,
};
type Anchor = Pick<StoredMessage, keyof typeof messageIdentity>;
function stored(db: ReadDatabase, id: string): Anchor | undefined {
  return db
    .select(messageIdentity)
    .from(sourceMessages)
    .where(eq(sourceMessages.id, id))
    .get();
}
function readable(
  db: ReadDatabase,
  row: Anchor | undefined,
  viewer: string,
  lastKnown = false,
): row is Anchor {
  if (!row || row.deleted) return false;
  const place = { sourceId: row.sourceId, identifier: row.placeId };
  return lastKnown
    ? placeAccessEvidence(db, place, viewer)?.visible === true
    : canReadPlace(db, place, viewer);
}
export function slackTarget(db: ReadDatabase, to: Anchor): string | undefined {
  const source = readSlackSource(db);
  if (!source || source.id !== to.sourceId) return;
  const domain = source.identity.workspaceDomain
    .toLowerCase()
    .replace(/\.slack\.com$/, '');
  return `${domain}.slack.com/${to.placeId}/${to.timestamp}`;
}
function cites(db: ReadDatabase, id: string, citation: string): boolean {
  return !!db
    .select({ id: sourceReferences.messageId })
    .from(sourceReferences)
    .where(
      and(
        eq(sourceReferences.messageId, id),
        eq(sourceReferences.namespace, 'slack'),
        eq(sourceReferences.identifier, citation),
      ),
    )
    .get();
}
function putProof(
  tx: DatabaseTransaction,
  id: string,
  proof: Proof,
  offset = 0,
  exact = false,
): void {
  for (const [bundle, items] of proof.entries())
    for (const evidence of items)
      tx.db
        .insert(conversationLinkEvidence)
        .values({
          linkId: id,
          bundle: offset + bundle,
          ref: evidence.materialRef,
          evidence,
          exact,
        })
        .run();
}

export function createLink(
  tx: DatabaseTransaction,
  properties: Properties,
  input: LinkInput,
  viewer: string,
  now: number,
  owned?: { judgment?: string; disclose: readonly string[] },
): string {
  const { kind } = input;
  if (kind !== 'related' && kind !== 'mentioned_in')
    throw new InvalidConversationOperation();
  const [from, to] =
    kind === 'related' && input.from > input.to
      ? [input.to, input.from]
      : [input.from, input.to];
  if (from === to) throw new InvalidConversationOperation();
  const a = stored(tx.db, from);
  const b = stored(tx.db, to);
  if (!readable(tx.db, a, viewer) || !readable(tx.db, b, viewer))
    throw new InvalidConversationOperation();
  const target =
    kind === 'mentioned_in' && a.sourceId === b.sourceId
      ? slackTarget(tx.db, b)
      : undefined;
  const claim = target && cites(tx.db, from, target) ? target : undefined;
  if (kind === 'mentioned_in' && !claim)
    throw new InvalidConversationOperation();
  const proof = admitProof(
    tx,
    properties,
    viewer,
    input.bundles,
    owned?.disclose,
  );
  if (claim)
    for (const items of proof)
      if (!items.some((ref) => ref.materialRef === messageRef(from)))
        items.push(properties.captureMaterial(tx, messageRef(from)));
  const prior = tx.db
    .select()
    .from(conversationLinks)
    .where(
      and(
        eq(conversationLinks.kind, kind),
        eq(conversationLinks.from, from),
        eq(conversationLinks.to, to),
      ),
    )
    .get();
  if (prior && prior.closed === null && !owned) return prior.id;
  const id = prior?.id ?? randomUUID();
  const op = recordOperation(
    tx,
    'link',
    'admitted',
    now,
    [id],
    {},
    proof.flat(),
    owned?.judgment,
  );
  if (prior?.closed === null) {
    const offset = nextBundle(tx.db, id);
    putProof(tx, id, proof, offset, true);
    return JSON.stringify([id, offset]);
  }
  if (prior)
    tx.db
      .update(conversationLinks)
      .set({ opened: op.sequence, closed: null, citation: claim ?? null })
      .where(eq(conversationLinks.id, id))
      .run();
  else
    tx.db
      .insert(conversationLinks)
      .values({
        id,
        kind,
        from,
        to,
        opened: op.sequence,
        citation: claim ?? null,
      })
      .run();
  putProof(tx, id, proof, 0, !!owned);
  return owned ? JSON.stringify([id, 0]) : id;
}

function getProof(db: ReadDatabase, id: string) {
  return proofBundles(
    db
      .select()
      .from(conversationLinkEvidence)
      .where(eq(conversationLinkEvidence.linkId, id))
      .all(),
  );
}

export function maintainLinks(
  tx: DatabaseTransaction,
  message: StoredMessage,
  now: number,
): void {
  const db = tx.db;
  const ref = messageRef(message.id);
  const supporting = db
    .selectDistinct({ id: conversationLinkEvidence.linkId })
    .from(conversationLinkEvidence)
    .where(eq(conversationLinkEvidence.ref, ref))
    .all()
    .map(({ id }) => id);
  const candidates = db
    .select()
    .from(conversationLinks)
    .where(
      and(
        isNull(conversationLinks.closed),
        or(
          eq(conversationLinks.from, message.id),
          eq(conversationLinks.to, message.id),
          inArray(conversationLinks.id, supporting),
        ),
      ),
    )
    .all();
  for (const link of candidates) {
    if (message.sourceVersion.kind === 'inferred-deleted') continue;
    const entries = tx.db
      .select()
      .from(conversationLinkEvidence)
      .where(
        and(
          eq(conversationLinkEvidence.linkId, link.id),
          eq(conversationLinkEvidence.exact, false),
        ),
      )
      .all();
    for (const bundle of new Set(entries.map((row) => row.bundle))) {
      const items = entries.filter((row) => row.bundle === bundle);
      if (
        (message.deleted &&
          (link.from === message.id ||
            link.to === message.id ||
            items.some((item) => item.ref === ref))) ||
        (link.citation &&
          link.from === message.id &&
          !cites(db, link.from, link.citation))
      ) {
        retireBundle(tx, link.id, bundle, now);
      } else
        for (const item of items)
          if (
            item.ref === ref &&
            item.evidence.observedVersion !== message.materialVersion
          )
            db.update(conversationLinkEvidence)
              .set({
                evidence: {
                  ...item.evidence,
                  observedVersion: message.materialVersion,
                },
              })
              .where(
                and(
                  eq(conversationLinkEvidence.linkId, link.id),
                  eq(conversationLinkEvidence.bundle, bundle),
                  eq(conversationLinkEvidence.ref, ref),
                ),
              )
              .run();
    }
  }
}

function nextBundle(db: ReadDatabase, id: string) {
  const rows = db
    .select({ bundle: conversationLinkEvidence.bundle })
    .from(conversationLinkEvidence)
    .where(eq(conversationLinkEvidence.linkId, id))
    .all();
  return rows.reduce((max, r) => Math.max(max, r.bundle + 1), 0);
}
function retireBundle(
  tx: DatabaseTransaction,
  id: string,
  bundle: number,
  now: number,
) {
  const removed = tx.db
    .delete(conversationLinkEvidence)
    .where(
      and(
        eq(conversationLinkEvidence.linkId, id),
        eq(conversationLinkEvidence.bundle, bundle),
      ),
    )
    .run();
  if (!removed.changes) return;
  const left = getProof(tx.db, id);
  const op = recordOperation(
    tx,
    'link',
    left.length ? 'proof-revised' : 'last-support-removed',
    now,
    [id],
    {},
  );
  if (!left.length)
    tx.db
      .update(conversationLinks)
      .set({ closed: op.sequence })
      .where(eq(conversationLinks.id, id))
      .run();
}
export function retireOwnedLink(
  tx: DatabaseTransaction,
  owned: string,
  now: number,
) {
  const [id, bundle] = JSON.parse(owned) as [string, number];
  retireBundle(tx, id, bundle, now);
}
export function retireLinkProof(
  tx: DatabaseTransaction,
  ref: string,
  now: number,
) {
  const rows = tx.db
    .selectDistinct({
      id: conversationLinkEvidence.linkId,
      bundle: conversationLinkEvidence.bundle,
    })
    .from(conversationLinkEvidence)
    .where(
      and(
        eq(conversationLinkEvidence.ref, ref),
        eq(conversationLinkEvidence.exact, false),
      ),
    )
    .all();
  for (const { id, bundle } of rows) retireBundle(tx, id, bundle, now);
}

export function visibleLinks(
  tx: DatabaseTransaction,
  row: Row,
  rows: Row[],
  viewer: string,
  properties: Properties,
) {
  const db = tx.db;
  const membership = new Map(
    rows.flatMap((r) => r.members.map((id) => [id, r.id] as const)),
  );
  const links = db
    .select()
    .from(conversationLinks)
    .where(
      and(
        isNull(conversationLinks.closed),
        or(
          inArray(conversationLinks.from, row.members),
          inArray(conversationLinks.to, row.members),
        ),
      ),
    )
    .all();
  const result = new Map<
    string,
    { kind: Kind; address: string; support: MaterialEvidence[] }
  >();
  for (const link of links) {
    const from = membership.get(link.from);
    const to = membership.get(link.to);
    if (
      !from ||
      !to ||
      from === to ||
      (link.kind === 'mentioned_in' && to !== row.id)
    )
      continue;
    const address = from === row.id ? to : from;
    if (
      !readable(db, stored(db, link.from), viewer, true) ||
      !readable(db, stored(db, link.to), viewer, true)
    )
      continue;
    const support = new Map<string, MaterialEvidence>();
    for (const bundle of getProof(db, link.id)) {
      const admitted: MaterialEvidence[] = [];
      let complete = true;
      for (const item of bundle) {
        const proof = captureProof(tx, properties, viewer, item, true);
        if (!proof) {
          complete = false;
          break;
        }
        if (item.disclose !== false) admitted.push(proof);
      }
      if (complete)
        for (const item of admitted) support.set(item.materialRef, item);
    }
    if (support.size)
      result.set(`${link.kind}:${address}`, {
        kind: link.kind,
        address,
        support: [...support.values()],
      });
  }
  return [...result.values()];
}
