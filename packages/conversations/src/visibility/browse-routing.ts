import { eq, sql } from 'drizzle-orm';
import {
  placeAccessEvidence,
  sourceEvidence,
  sourceMessages,
} from '@accomplice/sources';
import {
  PropertyAccessError,
  readMaterialEvidence,
} from '@accomplice/properties';
import {
  readLogHead,
  type ReadDatabase,
  type BrowseInputLookup,
} from '@accomplice/store';
import {
  browseCoverage,
  browseRoutingFormat,
  type RouteKind,
} from '../identity/routing.js';
import { messageIdOf, messageRef, metadataScope } from '../identity/proof.js';
import { placeKey } from '../units/partition.js';
import type { Operation } from '../identity/storage.js';
import type {
  Delta,
  MessageFact,
  Proof,
  ProofMaterial,
  VisibleFact,
} from './facts.js';
import {
  currentConversationAddress,
  type ConversationBinding,
} from './read-port.js';
import { sortSteps } from '../units/steps.js';
import { projectionPosition, replayBrowseSlice } from './replay.js';

export class UnprovedBrowseProjection extends Error {
  constructor() {
    super('Unproved Browse projection');
  }
}
const unproved = (): never => {
  throw new UnprovedBrowseProjection();
};

type Scope = () => ReadDatabase;
type Cohort = { address: string; members: readonly string[] };
export type BrowseCohorts = ReadonlyMap<string, readonly Cohort[]>;

function currentMessage(
  db: ReadDatabase,
  id: string,
  lookup?: BrowseInputLookup,
) {
  lookup?.('message', id);
  return db
    .select({
      sourceId: sourceMessages.sourceId,
      placeId: sourceMessages.placeId,
      deleted: sourceMessages.deleted,
      version: sourceMessages.materialVersion,
    })
    .from(sourceMessages)
    .where(eq(sourceMessages.id, id))
    .get();
}

function accessAt(
  db: ReadDatabase,
  binding: ConversationBinding,
  place: string,
  lookup?: BrowseInputLookup,
) {
  lookup?.('grant', binding.sourceId, binding.viewer, place);
  return placeAccessEvidence(
    db,
    { sourceId: binding.sourceId, identifier: place },
    binding.viewer,
  );
}

function materialAuthority(
  db: ReadDatabase,
  binding: ConversationBinding,
  ref: string,
  lookup?: BrowseInputLookup,
) {
  const readMaterial: Parameters<typeof readMaterialEvidence>[5] = (key) =>
    lookup?.('material', key);
  const id = messageIdOf(ref);
  if (id !== undefined) {
    const row = currentMessage(db, id, lookup);
    const access =
      row?.sourceId === binding.sourceId &&
      accessAt(db, binding, row.placeId, lookup);
    let readable = !!access && access.visible;
    let evidence: ReturnType<typeof readMaterialEvidence> | undefined;
    if (readable && !row!.deleted) {
      try {
        evidence = readMaterialEvidence(
          db,
          ref,
          false,
          true,
          undefined,
          readMaterial,
        );
      } catch (error) {
        if (!(error instanceof PropertyAccessError)) throw error;
        readable = false;
      }
    }
    return {
      readable,
      version:
        evidence?.observedVersion === row?.version
          ? evidence?.observedVersion
          : undefined,
      stamp: JSON.stringify([row, readable, access && access.epoch, evidence]),
    };
  }
  // A readable edit is not a withdrawal. For CommonRecords evidence, its
  // original scope remains useful even when a newer fact replaced this one.
  if (ref.startsWith('source-evidence:')) lookup?.('evidence', ref.slice(16));
  const fact = ref.startsWith('source-evidence:')
    ? db
        .select({
          sourceId: sourceEvidence.sourceId,
          visibility: sourceEvidence.visibility,
          current: sourceEvidence.current,
          grouping: sql<number>`json_extract(${sourceEvidence.assertion}, '$.value.kind') = 'grouping'`,
        })
        .from(sourceEvidence)
        .where(eq(sourceEvidence.id, ref.slice(16)))
        .get()
    : undefined;
  const scope = fact
    ? undefined
    : metadataScope(db, ref, binding.viewer, true, lookup);
  const place = fact?.visibility.place?.identifier ?? scope?.placeId;
  const access =
    place == null ? undefined : accessAt(db, binding, place, lookup);
  const readable =
    (fact
      ? fact.sourceId === binding.sourceId &&
        (fact.visibility.viewer === binding.viewer ||
          (fact.visibility.viewer === 'local' && fact.grouping !== 1)) &&
        (!fact.visibility.place ||
          fact.visibility.place.sourceId === binding.sourceId)
      : scope?.sourceId === binding.sourceId) &&
    (place == null || access?.visible === true);
  let version: number | undefined;
  let evidence: ReturnType<typeof readMaterialEvidence> | undefined;
  if (readable && fact?.current !== false) {
    try {
      evidence = readMaterialEvidence(
        db,
        ref,
        false,
        true,
        undefined,
        readMaterial,
      );
      version = evidence.observedVersion;
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
    }
  }
  return {
    readable,
    version,
    epoch: evidence?.accessEpoch,
    stamp: JSON.stringify([fact, scope, access?.epoch, readable, evidence]),
  };
}

type Authority = ReturnType<typeof materialAuthority>;

export function browsePlacementCandidates(
  db: ReadDatabase,
  binding: ConversationBinding,
  after: string,
) {
  return db.all<{ address: string; candidate: number }>(sql`
    WITH page AS MATERIALIZED (
      SELECT address, explanations FROM conversation_projected_rows
      WHERE viewer = ${binding.viewer} AND address > ${after}
      ORDER BY address LIMIT 128
    )
    SELECT address,
      CASE WHEN length(CAST(explanations AS BLOB)) > 65536 OR NOT json_valid(explanations) THEN 1
        WHEN json_type(explanations) <> 'array' THEN 1
        ELSE json_array_length(explanations) > 0 END AS candidate
    FROM page ORDER BY address
  `);
}

function candidateProof(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
) {
  // Bound the single scalar sent to JS. Oversize proof cannot safely
  // authorize any ordinary response via this path.
  const row = db.get<{ proof: string | null }>(sql`
    SELECT CASE WHEN length(CAST(explanations AS BLOB)) <= 65536 THEN explanations END AS proof
    FROM conversation_projected_rows
    WHERE viewer = ${binding.viewer} AND address = ${address}
  `);
  if (row?.proof === null) return unproved();
  if (!row) return [];
  try {
    const parsed: unknown = JSON.parse(row.proof);
    return Array.isArray(parsed) ? (parsed as Proof) : unproved();
  } catch {
    return unproved();
  }
}

function* proofDenied(
  db: Scope,
  binding: ConversationBinding,
  address: string,
  authority: (ref: string) => Authority,
): Generator<void, boolean> {
  const proof = candidateProof(db(), binding, address);
  yield;
  let lost = false;
  for (const bundle of proof) {
    if (!Array.isArray(bundle) || !bundle.length) return unproved();
    for (const input of bundle) {
      if (
        !input ||
        typeof input.materialRef !== 'string' ||
        !Number.isSafeInteger(input.accessEpoch) ||
        input.accessEpoch < 0 ||
        !Number.isSafeInteger(input.observedVersion) ||
        input.observedVersion < 0
      )
        return unproved();
      const { materialRef, accessEpoch } = input;
      let current: Authority;
      try {
        current = authority(materialRef);
      } catch (error) {
        if (error instanceof TypeError) return unproved();
        throw error;
      }
      if (
        !current.readable ||
        (materialRef.startsWith('participant-account-access:') &&
          current.epoch !== accessEpoch)
      )
        lost = true;
      yield;
    }
  }
  // One readable bundle in flat published explanations cannot prove all
  // edges. Reconstruction applies bundles per original edge.
  return lost;
}

function* candidates(
  db: Scope,
  binding: ConversationBinding,
): Generator<string | undefined> {
  let after = '';
  for (;;) {
    const page = browsePlacementCandidates(db(), binding, after);
    yield;
    if (!page.length) return;
    for (const { address, candidate } of page) {
      if (candidate) yield address;
      after = address;
    }
  }
}

/** Run the original placement predicate on one named candidate, observing
 * successful and missing input lookups alike. No cached authority is implied. */
export function proveBrowsePlacement(
  db: ReadDatabase,
  binding: ConversationBinding,
  address: string,
  check: () => void,
  lookup: BrowseInputLookup,
) {
  lookup('row', binding.viewer, address);
  const work = proofDenied(
    () => db,
    binding,
    address,
    (ref) => materialAuthority(db, binding, ref, lookup),
  );
  for (;;) {
    check();
    const step = work.next();
    if (step.done) {
      if (step.value) unproved();
      return;
    }
  }
}

/** Stream admission never does historical work. An empty delta does not
 * invoke this predicate at all. */
export function assertBrowsePlacements(
  db: ReadDatabase,
  binding: ConversationBinding,
  check: () => void,
  first?: string,
) {
  const seen = new Map<string, Authority>();
  function assertProof(address: string) {
    const work = proofDenied(
      () => db,
      binding,
      address,
      (ref) => {
        let proof = seen.get(ref);
        if (!proof) {
          proof = materialAuthority(db, binding, ref);
          seen.set(ref, proof);
        }
        return proof;
      },
    );
    for (;;) {
      check();
      const step = work.next();
      if (step.done) {
        if (step.value) unproved();
        break;
      }
    }
  }
  if (first !== undefined) assertProof(first);
  for (const address of candidates(() => db, binding)) {
    check();
    if (address !== undefined && address !== first) assertProof(address);
  }
}

type Route = {
  id?: string;
  operationKind?: Operation['kind'];
  sequence: number;
  ordinal: number;
  kind: RouteKind;
  payload: string | null;
};
function sideInput(db: ReadDatabase, ref: string, p: number) {
  return db.get<Route>(sql`
    SELECT sequence, ordinal, kind, CASE WHEN length(payload) <= 65536 THEN payload END AS payload
    FROM browse_routing_entries WHERE lookup = ${ref} AND sequence <= ${p}
    ORDER BY sequence DESC, ordinal DESC LIMIT 1
  `);
}
const decode = (row: Route): unknown =>
  row.payload === null ? unproved() : JSON.parse(row.payload);

function* projectedMembers(
  db: Scope,
  binding: ConversationBinding,
  address: string,
) {
  let after = -1;
  for (;;) {
    const page = db().all<{ id: string; ordinal: number }>(sql`
      SELECT message_id AS id, ordinal FROM conversation_projected_members
      WHERE viewer = ${binding.viewer} AND address = ${address} AND ordinal > ${after}
      ORDER BY ordinal LIMIT 32
    `);
    yield page;
    if (page.length < 32) return;
    after = page.at(-1)!.ordinal;
  }
}

type ReplayOp = Pick<Operation, 'sequence' | 'id' | 'kind' | 'delta'>;
function add(delta: Delta, row: Route) {
  const value = decode(row);
  switch (row.kind) {
    case 'opened':
      (delta.opened ??= []).push({
        id: value as string,
        left: [],
        right: [],
        proof: [],
      });
      break;
    case 'modelCuts':
      (delta.modelCuts ??= []).push({
        id: value as string,
        cohort: [],
        proof: [],
      });
      break;
    case 'edge-members': {
      const [side, members] = value as ['left' | 'right', string[]];
      (delta.opened?.at(-1) ?? unproved())[side].push(...members);
      break;
    }
    case 'cut-members':
      (delta.modelCuts?.at(-1) ?? unproved()).cohort.push(
        ...(value as string[]),
      );
      break;
    case 'edge-proof':
    case 'cut-proof': {
      const latest =
        row.kind === 'edge-proof'
          ? delta.opened?.at(-1)
          : delta.modelCuts?.at(-1);
      const proof = (latest ?? unproved()).proof;
      const [index, entries] = value as [number, ProofMaterial[]];
      (proof[index] ??= []).push(...entries);
      break;
    }
    case 'tuning':
      delta.tuning = value as NonNullable<Delta['tuning']>;
      break;
    default: {
      const entries = (delta[row.kind] ??= []) as unknown[];
      entries.push(value);
    }
  }
}

/** Content-free measurements for the synthetic cold-read fixtures. */
export type BrowseReconstruction = {
  places: number;
  routes: number;
  structuralOperations: number;
  historicalLinks: number;
  authorityReads: number;
  placementReads: number;
};

function* reconstruct(
  db: Scope,
  binding: ConversationBinding,
  p: number,
  seed: string,
  auth: (ref: string, onRead?: () => void) => Authority,
  dependencies: Map<string, string>,
  report?: (sample: BrowseReconstruction) => void,
): Generator<void, BrowseCohorts> {
  const places = new Set<string>();
  const seeds: string[] = [];
  let historicalLinks = 0;
  let authorityReads = 0;
  let placementReads = 0;
  const markRead = () => authorityReads++;
  const depend = (ref: string) => {
    const current = auth(ref, markRead);
    dependencies.set(ref, current.stamp);
    return current;
  };
  const permission = new Map<string, boolean>();
  const placeAccess = (fact: VisibleFact) => {
    if (fact.sourceId !== binding.sourceId) return false;
    if (fact.placeId === null) return true;
    const ref = JSON.stringify([fact.sourceId, fact.placeId]);
    let allowed = permission.get(ref);
    if (allowed === undefined) {
      authorityReads++;
      const access = accessAt(db(), binding, fact.placeId);
      allowed = access?.visible === true;
      dependencies.set(ref, JSON.stringify([allowed, access?.epoch]));
      permission.set(ref, allowed);
    }
    return allowed;
  };
  for (const page of projectedMembers(db, binding, seed)) {
    yield;
    for (const { id } of page) {
      const fact = sideInput(db(), messageRef(id), p);
      if (fact?.kind !== 'facts') return unproved();
      const key = placeKey(decode(fact) as MessageFact);
      if (!places.has(key)) seeds.push(key);
      places.add(key);
      yield;
    }
  }
  if (!seeds.length) return unproved();
  const routes: Route[] = [];
  for (const place of seeds) {
    let sequence = 0;
    let neighbor = '';
    for (;;) {
      const page = db().all<{ sequence: number; neighbor: string }>(sql`
        SELECT sequence, neighbor FROM browse_routing_links
        WHERE place = ${place} AND sequence <= ${p} AND (sequence, neighbor) > (${sequence}, ${neighbor})
        ORDER BY sequence, neighbor LIMIT 32
      `);
      yield;
      if (!page.length) break;
      historicalLinks += page.length;
      for (const link of page) {
        if (!places.has(link.neighbor)) seeds.push(link.neighbor);
        places.add(link.neighbor);
        ({ sequence, neighbor } = link);
      }
    }
    sequence = 0;
    let ordinal = -1;
    for (;;) {
      const page = db().all<Route>(sql`
        WITH page AS MATERIALIZED (
          SELECT sequence, ordinal, kind, CASE WHEN length(payload) <= 65536 THEN payload END AS payload
          FROM browse_routing_entries WHERE place = ${place} AND sequence <= ${p}
            AND (sequence, ordinal) > (${sequence}, ${ordinal})
          ORDER BY sequence, ordinal LIMIT 32
        )
        SELECT page.*, history.id, history.kind AS operationKind
        FROM page LEFT JOIN conversation_history AS history USING (sequence)
        ORDER BY page.sequence, page.ordinal
      `);
      yield;
      if (!page.length) break;
      routes.push(...page);
      ({ sequence, ordinal } = page.at(-1)!);
    }
  }
  const ops: ReplayOp[] = [];
  let op: ReplayOp | undefined;
  const messages = new Map<string, MessageFact>();
  const refs = new Set<string>();
  for (const route of yield* sortSteps(
    routes,
    (a, b) => a.sequence - b.sequence || a.ordinal - b.ordinal,
    true,
  )) {
    if (!op || op.sequence !== route.sequence) {
      if (!route.id || !route.operationKind) return unproved();
      op = {
        id: route.id,
        kind: route.operationKind,
        sequence: route.sequence,
        delta: {},
      };
      ops.push(op);
    }
    add(op.delta, route);
    yield;
  }
  let structuralOperations = 0;
  for (const { delta } of ops) {
    if (
      delta.tuning ||
      delta.facts?.length ||
      delta.opened?.length ||
      delta.closed?.length ||
      delta.modelCuts?.length ||
      delta.withdrawnCuts?.length
    )
      structuralOperations++;
    for (const fact of delta.facts ?? []) {
      messages.set(fact.id, fact);
      yield;
    }
    for (const effects of [delta.opened ?? [], delta.modelCuts ?? []])
      for (const { proof } of effects)
        for (const bundle of proof)
          for (const { materialRef } of bundle) {
            refs.add(materialRef);
            yield;
          }
  }
  const side = new Map<string, VisibleFact>();
  for (const ref of refs) {
    const current = depend(ref);
    const entry = sideInput(db(), ref, p);
    if (entry && (entry.kind === 'facts' || entry.kind === 'proofs')) {
      const fact = decode(entry) as VisibleFact;
      if (
        current.version === fact.version &&
        (!('accessEpoch' in fact) || current.epoch === fact.accessEpoch)
      )
        side.set(ref, fact);
    }
    yield;
  }
  const usable = new Set<VisibleFact>();
  for (const fact of messages.values()) {
    if (fact.deletion !== 'inferred' && placeAccess(fact)) usable.add(fact);
    yield;
  }
  for (const fact of side.values()) {
    if (fact.deletion !== 'inferred' && placeAccess(fact)) usable.add(fact);
    yield;
  }
  const replayed = yield* replayBrowseSlice(
    ops,
    binding.viewer,
    side,
    (fact) => usable.has(fact),
    (ref) => side.has(ref),
  );

  const affected = new Map<string, string[]>();
  const owner = new Map<string, string>();
  // Every placed member in the closed structural timeline is accounted for
  // under current access. The final check below proves disjoint refinement.
  for (const id of messages.keys()) {
    const ref = messageRef(id);
    const current = depend(ref);
    placementReads++;
    const address = currentConversationAddress(db(), binding, id);
    dependencies.set('placement:' + id, address ?? '');
    if (address) {
      let cohort = affected.get(address);
      if (!cohort) affected.set(address, (cohort = []));
      cohort.push(id);
      if (current.version !== undefined) owner.set(id, address);
    }
    yield;
  }
  if (!affected.has(seed)) return unproved();
  for (const [address, ids] of affected) {
    const accounted = new Set<string>();
    for (const id of ids) {
      accounted.add(id);
      yield;
    }
    for (const page of projectedMembers(db, binding, address)) {
      yield;
      for (const { id } of page) {
        if (!accounted.delete(id)) return unproved();
        yield;
      }
    }
    if (accounted.size) return unproved();
  }
  const result = new Map<string, Cohort[]>();
  const addresses = new Set<string>();
  for (const row of replayed) {
    const live: string[] = [];
    let parent: string | undefined;
    for (const id of row.members) {
      const origin = owner.get(id);
      if (origin !== undefined) {
        if (parent !== undefined && parent !== origin) return unproved();
        parent = origin;
        owner.delete(id);
        live.push(id);
      }
      yield;
    }
    if (parent === undefined) continue;
    if (
      addresses.has(row.id) ||
      (row.id !== parent &&
        db().get(sql`
        SELECT 1 FROM conversation_projected_rows
        WHERE viewer = ${binding.viewer} AND address = ${row.id}
      `))
    )
      return unproved();
    addresses.add(row.id);
    let replacements = result.get(parent);
    if (!replacements) result.set(parent, (replacements = []));
    replacements.push({ address: row.id, members: live });
    yield;
  }
  if (owner.size) return unproved();
  // Unchanged cohorts in the closed component can use stored view values.
  for (const [address, ids] of affected) {
    const replacement = result.get(address);
    const same =
      replacement?.length === 1 &&
      replacement[0]!.address === address &&
      replacement[0]!.members.length === ids.length;
    if (same) result.delete(address);
    else if (!replacement) result.set(address, []);
    yield;
  }
  report?.({
    places: places.size,
    routes: routes.length,
    structuralOperations,
    historicalLinks,
    authorityReads,
    placementReads,
  });
  return result;
}

type Plan = {
  key: string;
  seed: string;
  cohorts: BrowseCohorts;
  dependencies: Map<string, string>;
  size: number;
};
const plans = new Set<Plan>();
const maxCacheBytes = 8 * 1024 * 1024;
let cacheBytes = 0;

function sizeOf(value: string) {
  return Buffer.byteLength(value) + 8;
}

export function* resolveBrowseCohorts(
  db: Scope,
  binding: ConversationBinding,
  requested?: string,
  report?: (sample: BrowseReconstruction) => void,
): Generator<void, BrowseCohorts> {
  const p = projectionPosition(db(), binding.viewer);
  const coverage = browseCoverage(db());
  if (!coverage || coverage.through < p) return unproved();
  const key = JSON.stringify([
    readLogHead(db()).databaseId,
    binding.viewer,
    binding.sourceId,
    browseRoutingFormat,
    p,
  ]);
  const memo = new Map<string, Authority>();
  const auth = (ref: string, onRead?: () => void) => {
    let result = memo.get(ref);
    if (!result) {
      onRead?.();
      result = materialAuthority(db(), binding, ref);
      memo.set(ref, result);
    }
    return result;
  };
  const seen = new Set<string>();
  function* seeds(): Generator<string | undefined> {
    if (requested !== undefined) {
      yield requested;
      // Historical membership points to a *candidate*, never a redirect or
      // grant. Only the replayed requested address may open a preview.
      const hint = db().get<{ address: string }>(sql`
        WITH hints AS MATERIALIZED (
          SELECT old.viewer, old.message_id FROM conversation_addresses AS alias
          JOIN conversation_address_members AS old
            ON old.viewer = alias.viewer AND old.address = alias.address
            AND old.position = alias.retired
          WHERE alias.viewer = ${binding.viewer} AND alias.address = ${requested}
          LIMIT 32
        )
        SELECT current.address FROM hints
        JOIN conversation_projected_members AS current
          ON current.viewer = hints.viewer AND current.message_id = hints.message_id
        LIMIT 1
      `);
      if (hint) yield hint.address;
    }
    yield* candidates(db, binding);
  }
  const corrected = new Map<string, readonly Cohort[]>();
  for (const seed of seeds()) {
    yield;
    if (seed === undefined || seen.has(seed)) continue;
    seen.add(seed);
    if (corrected.has(seed) || !(yield* proofDenied(db, binding, seed, auth)))
      continue;
    let hit: Plan | undefined;
    for (const candidate of [...plans]) {
      if (
        candidate.key !== key ||
        (candidate.seed !== seed && !candidate.cohorts.has(seed))
      )
        continue;
      let matches = true;
      for (const [ref, stamp] of candidate.dependencies) {
        let actual: string;
        if (ref.startsWith('[')) {
          const [, place] = JSON.parse(ref) as [string, string];
          const access = accessAt(db(), binding, place);
          actual = JSON.stringify([access?.visible === true, access?.epoch]);
        } else if (ref.startsWith('placement:')) {
          actual =
            currentConversationAddress(db(), binding, ref.slice(10)) ?? '';
        } else actual = auth(ref).stamp;
        yield;
        if (actual !== stamp) {
          matches = false;
          break;
        }
      }
      if (plans.delete(candidate)) cacheBytes -= candidate.size;
      if (matches) {
        plans.add(candidate);
        cacheBytes += candidate.size;
        hit = candidate;
        break;
      }
    }
    let cohorts = hit?.cohorts;
    if (!cohorts) {
      const dependencies = new Map<string, string>();
      cohorts = yield* reconstruct(
        db,
        binding,
        p,
        seed,
        auth,
        dependencies,
        report,
      );
      let size = sizeOf(key) + sizeOf(seed);
      for (const [ref, stamp] of dependencies) {
        size += sizeOf(ref) + sizeOf(stamp);
        yield;
      }
      for (const [parent, replacements] of cohorts) {
        size += sizeOf(parent);
        for (const { address, members } of replacements) {
          size += sizeOf(address);
          for (const member of members) {
            size += sizeOf(member);
            yield;
          }
        }
      }
      if (size <= maxCacheBytes) {
        while (plans.size >= 16 || cacheBytes + size > maxCacheBytes) {
          const oldest = plans.values().next().value!;
          cacheBytes -= oldest.size;
          plans.delete(oldest);
        }
        plans.add({ key, seed, cohorts, dependencies, size });
        cacheBytes += size;
      }
    }
    for (const [address, replacements] of cohorts) {
      corrected.set(address, replacements);
      yield;
    }
    if (requested !== undefined) {
      if (corrected.has(requested)) return corrected;
      for (const replacements of cohorts.values())
        for (const replacement of replacements) {
          if (replacement.address === requested) return corrected;
          yield;
        }
    }
  }
  return corrected;
}
