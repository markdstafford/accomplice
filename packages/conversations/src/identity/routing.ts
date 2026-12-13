import { sql } from 'drizzle-orm';
import { readSlackSource } from '@accomplice/sources';
import { readLogHead } from '@accomplice/store';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { placeKey } from '../units/partition.js';
import type { Delta, Proof } from '../visibility/facts.js';
import { messageRef } from './proof.js';
import type { Operation } from './storage.js';

export const browseRoutingFormat = 1;

type ArrayKey = {
  [K in keyof Delta]-?: NonNullable<Delta[K]> extends readonly unknown[]
    ? K
    : never;
}[keyof Delta];

export type RouteKind =
  | ArrayKey
  | 'tuning'
  | 'edge-members'
  | 'cut-members'
  | 'edge-proof'
  | 'cut-proof';
type Entry = [RouteKind, string | null, string | null, unknown];
type Link = [string, string];

export function browseCoverage(db: ReadDatabase) {
  return db.get<{
    through: number;
    operation: string | null;
    certification: string | null;
    pending: string | null;
  }>(sql`
    SELECT "through", operation, certification, pending FROM browse_routing_coverage
    WHERE format = ${browseRoutingFormat}
  `);
}

type RoutingOperation = Pick<Operation, 'sequence' | 'kind' | 'id' | 'delta'>;

export function describeBrowseRoutes(
  db: ReadDatabase,
  { sequence, delta, kind }: RoutingOperation,
) {
  if (
    !['placement', 'merge', 'split', 'link', 'visibility'].includes(kind) ||
    Object.keys(delta).some(
      (key) =>
        ![
          'imported',
          'cutVersion',
          'facts',
          'tuning',
          'opened',
          'closed',
          'modelCuts',
          'withdrawnCuts',
          'access',
          'proofs',
          'removedProofs',
        ].includes(key),
    )
  )
    throw new Error('Invalid Browse routing boundary');

  const entries: Entry[] = [];
  const links: Link[] = [];
  const latest = (lookup: string) =>
    db.get<{ place: string | null }>(sql`
      SELECT place FROM browse_routing_entries
      WHERE lookup = ${lookup} AND sequence < ${sequence}
      ORDER BY sequence DESC, ordinal DESC LIMIT 1
    `);
  const places = new Map<string, string>();
  const priorPlaces = new Map<string, string>();
  function relate(items: Iterable<string>) {
    const [first, ...rest] = new Set(items);
    if (!first) throw new Error('Missing Browse routing endpoint');
    for (const neighbor of rest)
      links.push([first, neighbor], [neighbor, first]);
    return first;
  }
  function endpoint(message: string) {
    const ref = messageRef(message);
    const place =
      places.get(message) ?? priorPlaces.get(message) ?? latest(ref)?.place;
    if (!place) throw new Error('Missing Browse routing endpoint');
    priorPlaces.set(message, place);
    return place;
  }
  for (const m of delta.facts ?? []) {
    const key = placeKey(m);
    const ref = messageRef(m.id);
    const before = places.get(m.id) ?? latest(ref)?.place;
    if (before && before !== key) relate([before, key]);
    places.set(m.id, key);
    entries.push(['facts', ref, key, m]);
  }
  if (delta.tuning)
    entries.push(['tuning', null, delta.tuning.key, delta.tuning]);
  function routeProof(
    kind: 'edge-proof' | 'cut-proof',
    place: string,
    proof: Proof,
  ) {
    if (!proof.length) throw new Error('Missing Browse routing proof');
    for (const [index, bundle] of proof.entries()) {
      if (!bundle.length) throw new Error('Missing Browse routing proof');
      for (let at = 0; at < bundle.length; at += 16)
        entries.push([kind, null, place, [index, bundle.slice(at, at + 16)]]);
    }
  }
  for (const edge of delta.opened ?? []) {
    if (!edge.left.length || !edge.right.length)
      throw new Error('Missing Browse routing endpoint');
    const place = relate([...edge.left, ...edge.right].map(endpoint));
    entries.push(['opened', 'edge:' + edge.id, place, edge.id]);
    for (const side of ['left', 'right'] as const)
      for (let at = 0; at < edge[side].length; at += 32)
        entries.push([
          'edge-members',
          null,
          place,
          [side, edge[side].slice(at, at + 32)],
        ]);
    routeProof('edge-proof', place, edge.proof);
  }
  for (const cut of delta.modelCuts ?? []) {
    const lookup = 'cut:' + cut.id;
    const before = latest(lookup)?.place;
    const place = relate([
      ...cut.cohort.map(endpoint),
      ...(before ? [before] : []),
    ]);
    entries.push(['modelCuts', lookup, place, cut.id]);
    for (let at = 0; at < cut.cohort.length; at += 32)
      entries.push(['cut-members', null, place, cut.cohort.slice(at, at + 32)]);
    routeProof('cut-proof', place, cut.proof);
  }
  for (const [action, prefix] of [
    ['closed', 'edge:'],
    ['withdrawnCuts', 'cut:'],
  ] as const) {
    for (const target of delta[action] ?? []) {
      const place = latest(prefix + target)?.place;
      if (!place) throw new Error('Missing Browse routing lifetime');
      entries.push([action, null, place, target]);
    }
  }
  for (const access of delta.access ?? [])
    entries.push(['access', null, access.key, access]);
  for (const proof of delta.proofs ?? [])
    entries.push(['proofs', proof.ref, null, proof]);
  for (const ref of delta.removedProofs ?? [])
    entries.push(['removedProofs', ref, null, ref]);

  return { entries, links };
}

type RoutePlan = ReturnType<typeof describeBrowseRoutes>;

export function writeBrowseRouteBatch(
  tx: DatabaseTransaction,
  sequence: number,
  plan: RoutePlan,
  start: number,
) {
  const db = tx.db;
  const entries = plan.entries.slice(start, start + 32);
  if (entries.length) {
    const data = JSON.stringify(entries);
    db.run(sql`
      INSERT OR IGNORE INTO browse_routing_entries (sequence, ordinal, kind, lookup, place, payload)
      SELECT ${sequence}, ${start} + key, value->>0, value->>1, value->>2, value->3
      FROM json_each(${data})
    `);
    return;
  }
  const linkStart = start - Math.ceil(plan.entries.length / 32) * 32;
  const links = plan.links.slice(linkStart, linkStart + 32);
  if (links.length) {
    const data = JSON.stringify(links);
    db.run(sql`
      INSERT OR IGNORE INTO browse_routing_links (place, sequence, neighbor)
      SELECT value->>0, ${sequence}, value->>1 FROM json_each(${data})
    `);
  }
}

export function browseRouteBatches(plan: RoutePlan) {
  return (
    Math.ceil(plan.entries.length / 32) + Math.ceil(plan.links.length / 32)
  );
}

export function finishBrowseRoutes(
  tx: DatabaseTransaction,
  { sequence, id }: RoutingOperation,
) {
  const result = tx.db.run(sql`
    UPDATE browse_routing_coverage
    SET "through" = ${sequence}, operation = ${id}, pending = NULL
    WHERE format = ${browseRoutingFormat} AND "through" = ${sequence - 1}
  `);
  if (result.changes !== 1) throw new Error('Invalid Browse routing boundary');
}

export function routeOperation(
  tx: DatabaseTransaction,
  operation: RoutingOperation,
) {
  const coverage = browseCoverage(tx.db);
  if (!coverage) return;
  if (coverage.pending || coverage.through !== operation.sequence - 1)
    throw new Error('Invalid Browse routing boundary');
  const plan = describeBrowseRoutes(tx.db, operation);
  for (let batch = 0; batch < browseRouteBatches(plan); batch++)
    writeBrowseRouteBatch(tx, operation.sequence, plan, batch * 32);
  finishBrowseRoutes(tx, operation);
}

export function browseLedgerBoundary(db: ReadDatabase) {
  const ledger = db.get<{ sequence: number; id: string }>(sql`
    SELECT sequence, id FROM conversation_history ORDER BY sequence DESC LIMIT 1
  `);
  const schema = db.get<{ hash: string }>(sql`
    SELECT hash FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1
  `);
  return {
    through: ledger?.sequence ?? 0,
    operation: ledger?.id ?? null,
    schema: schema?.hash,
  };
}

export function browsePublicationBoundary(db: ReadDatabase) {
  // Only the bound Slack viewer can serve Browse. Retained generations for a
  // previous viewer are not a second publication. Keep the same key while a
  // source is disconnected or has an access issue.
  const viewer = readSlackSource(db)?.identity.slackUserId;
  return db.all<{ viewer: string; position: number }>(sql`
    SELECT viewer, position FROM conversation_projection_generation
    ${viewer === undefined ? sql`` : sql`WHERE viewer = ${viewer}`}
    ORDER BY viewer LIMIT 2
  `);
}

export function browseCertification(db: ReadDatabase) {
  const { schema } = browseLedgerBoundary(db);
  const published = browsePublicationBoundary(db);
  // Without a source binding, do not infer a single publication from
  // multiple retained generations.
  if (!schema || published.length > 1) return;
  return JSON.stringify([readLogHead(db).databaseId, schema, published]);
}

export function certifyBrowseRouting(tx: DatabaseTransaction) {
  const boundary = browseLedgerBoundary(tx.db);
  const coverage = browseCoverage(tx.db);
  if (
    coverage?.through !== boundary.through ||
    coverage.operation !== boundary.operation ||
    coverage.pending !== null ||
    browsePublicationBoundary(tx.db).some(
      ({ position }) => position > coverage.through,
    )
  )
    throw new Error('Incomplete Browse routing');
  const certification = browseCertification(tx.db);
  if (!certification) throw new Error('Unsupported Browse store');
  tx.db.run(sql`
    UPDATE browse_routing_coverage SET certification = ${certification}
    WHERE format = ${browseRoutingFormat}
  `);
}

export function browseRoutingCertified(db: ReadDatabase) {
  const coverage = browseCoverage(db);
  const boundary = browseLedgerBoundary(db);
  return (
    !!coverage &&
    coverage.through === boundary.through &&
    coverage.operation === boundary.operation &&
    coverage.pending === null &&
    coverage.certification === browseCertification(db) &&
    browsePublicationBoundary(db).every(
      ({ position }) => position <= coverage.through,
    )
  );
}
