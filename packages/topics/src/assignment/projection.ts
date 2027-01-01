import { createHash } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { TopicBasis, TopicDecision } from '@accomplice/contract';
import {
  rowItemId,
  lastKnownProofs,
  conversationProjectedRows as projected,
  conversationProjectedMembers as members,
} from '@accomplice/conversations';
import {
  PropertyAccessError,
  readLastKnownMaterials,
} from '@accomplice/properties';
import { sourceMaterialPermissions } from '@accomplice/sources';
import type { Properties } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { topicMaterial, type TopicCatalog, type Topic } from '../catalog.js';
import {
  mappingProofs,
  mappingReader,
  type Mapping,
  type SourceBinding,
} from '../mappings.js';
import {
  personalTopicBases as bases,
  personalTopicChoices as choices,
  personalTopicChoiceMessages as scope,
  personalTopicPublished as published,
  personalTopicMappings as mappings,
  personalTopics,
} from '../schema/topics.js';
import { saveBasis } from './storage.js';
import { rowPageMembers, rowProof } from './rows.js';

export function reduceBases(
  available: readonly TopicBasis[],
): Omit<TopicDecision, 'topicId'> {
  const winner =
    available.find((b) => b.kind === 'choice') ??
    available.find((b) => b.kind === 'mapping') ??
    available.find((b) => b.kind === 'model' && b.positive) ??
    available.find((b) => b.kind === 'model') ??
    null;
  return {
    belongs: winner?.positive === true,
    winningBasis: winner,
    otherBases: available.filter((b) => winner !== b),
  };
}

/** Judgment bookkeeping stays in storage. The public contract rejects it. */
function publicBasis(basis: (typeof bases.$inferSelect)['basis']): TopicBasis {
  const provenance = { ...basis.provenance };
  delete provenance.recipe;
  delete provenance.inputFingerprint;
  return { ...basis, provenance };
}

function choiceBases(
  picked: readonly { choice: typeof choices.$inferSelect; message: string }[],
  add: (topicId: string, basis: TopicBasis) => void,
) {
  const proof = new Map<string, TopicBasis>();
  for (const { choice, message } of picked) {
    const prior = proof.get(choice.id);
    if (prior) prior.coveredMessageIds.push(message);
    else {
      const basis: TopicBasis = {
        kind: 'choice',
        positive: choice.choice === 'add',
        stale: false,
        reason: choice.choice === 'add' ? 'Added by you' : 'Removed by you',
        originalTopicId: choice.originalTopicId,
        coveredMessageIds: [message],
        citedMessageIds: [],
        provenance: { origin: 'user', at: choice.at },
      };
      proof.set(choice.id, basis);
      add(choice.topicId, basis);
    }
  }
}

export class Membership {
  constructor(
    private p: Properties,
    private catalog: TopicCatalog,
    private onChanged?: (tx: DatabaseTransaction, row: string) => void,
  ) {}

  decisions(
    db: ReadDatabase,
    viewer: string,
    address: string,
    live: SourceBinding,
  ) {
    return this.#current(db, viewer, address, live)?.decisions ?? [];
  }

  #current(
    db: ReadDatabase,
    viewer: string,
    address: string,
    live: SourceBinding,
  ) {
    const input = rowProof(db, this.p, live, address);
    if (!input) return;
    const visible = new Set(input.messages.map(({ id }) => id));
    // Resolve immutable scope through the current visible message intersection,
    // never through a saved address. Losing choices remain on the ledger.
    const picked = db
      .select({ choice: choices, message: scope.messageId })
      .from(scope)
      .innerJoin(
        choices,
        and(eq(scope.viewer, choices.viewer), eq(scope.choiceId, choices.id)),
      )
      .where(
        and(eq(scope.viewer, viewer), inArray(scope.messageId, [...visible])),
      )
      .orderBy(desc(choices.order), scope.messageId)
      .all();
    const all = new Map<string, TopicBasis[]>();
    const append = (topicId: string, basis: TopicBasis) => {
      const list = all.get(topicId);
      if (list) list.push(basis);
      else all.set(topicId, [basis]);
    };
    choiceBases(picked, append);
    const mapped = db
      .select()
      .from(mappings)
      .where(eq(mappings.viewer, viewer))
      .orderBy(mappings.id)
      .all();
    const byMapping = new Map<string, Mapping>(mapped.map((m) => [m.id, m]));
    const mappedBases = mappingProofs(
      db,
      this.p,
      mapped,
      input.messages,
      live,
    ).map(({ key, basis, support }) => ({
      viewer,
      address,
      topicId: byMapping.get(key.split(':')[0]!)!.topicId,
      originKey: key,
      basis,
      support,
      born: input.row.born,
      producerRevision: 1,
    }));
    for (const { topicId, basis } of mappedBases) append(topicId, basis);

    for (const b of db
      .select()
      .from(bases)
      .where(
        and(
          eq(bases.viewer, viewer),
          eq(bases.address, address),
          eq(bases.originKey, 'model'),
        ),
      )
      .orderBy(bases.topicId)
      .all()) {
      if (
        b.born !== input.row.born ||
        !b.basis.coveredMessageIds.every((id) => visible.has(id)) ||
        !this.p.materialSnapshotAccessible(db, b.support, {
          lastKnown: true,
        }) ||
        !this.p.materialSnapshotCurrent(db, b.support)
      )
        continue;
      append(b.topicId, publicBasis(b.basis));
    }
    const decisions = [...all.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([topicId, available]) => ({ topicId, ...reduceBases(available) }));
    return { decisions, mappedBases };
  }

  forRow(
    db: ReadDatabase,
    viewer: string,
    address: string,
    live: SourceBinding,
  ) {
    return this.decisions(db, viewer, address, live).flatMap((d) => {
      const topic = d.belongs && this.catalog.find(db, viewer, d.topicId);
      if (!topic || topic.mergedInto) return [];
      const { effectiveWeight, relationship } = this.catalog.summary(db, topic);
      return [{ topicId: d.topicId, effectiveWeight, relationship }];
    });
  }

  // Published cache contains only the comparison marker, never explanations.
  // REST and signals recheck the evidence instead of reading the cache.
  publish(
    tx: DatabaseTransaction,
    viewer: string,
    address: string,
    live: SourceBinding | undefined,
    priorityWithdrawal = false,
  ) {
    const before = tx.db
      .select()
      .from(published)
      .where(and(eq(published.viewer, viewer), eq(published.address, address)))
      .all();
    const prior = new Map(before.map((r) => [r.topicId, r]));
    const current = live && this.#current(tx.db, viewer, address, live);
    const next = current ? current.decisions : [];
    const mappingChanged = this.#publishMappingProofs(
      tx,
      viewer,
      address,
      current ? current.mappedBases : [],
    );
    let changed = false;
    const event = (topicId: string, kind: string, withdrawal: boolean) => {
      changed = true;
      tx.recordChange({
        kind,
        subjectKind: 'topic',
        subjectId: topicId,
        viewHints: ['personal-topics'],
        data: { row: rowItemId(address) },
        withdrawal,
      });
    };
    for (const decision of next) {
      const topic = this.catalog.find(tx.db, viewer, decision.topicId);
      if (!topic || topic.mergedInto) continue;
      const { effectiveWeight, relationship } = this.catalog.summary(
        tx.db,
        topic,
      );
      // Computation time is not a change to the visible basis or signal.
      const digest = createHash('sha256')
        .update(
          JSON.stringify(
            [
              decision,
              effectiveWeight,
              relationship,
              ...(decision.belongs ? [topic.name, topic.description] : []),
            ],
            (key, value) => (key === 'at' ? undefined : value),
          ),
        )
        .digest('hex');
      const prev = prior.get(decision.topicId);
      if (
        prev?.belongs !== decision.belongs &&
        (prev?.belongs || decision.belongs)
      )
        event(
          decision.topicId,
          decision.belongs
            ? 'topic.membership.added'
            : 'topic.membership.removed',
          !decision.belongs,
        );
      else if (prev?.digest !== digest)
        event(
          decision.topicId,
          'topic.basis.changed',
          !!prev && priorityWithdrawal,
        );
      prior.delete(decision.topicId);
      if (prev?.digest === digest) continue;
      const row = {
        viewer,
        address,
        topicId: decision.topicId,
        digest,
        belongs: decision.belongs,
      };
      tx.db
        .insert(published)
        .values(row)
        .onConflictDoUpdate({
          target: [published.viewer, published.address, published.topicId],
          set: row,
        })
        .run();
    }
    for (const old of prior.values()) {
      event(
        old.topicId,
        old.belongs ? 'topic.membership.removed' : 'topic.basis.changed',
        true,
      );
      tx.db
        .delete(published)
        .where(
          and(
            eq(published.viewer, viewer),
            eq(published.address, address),
            eq(published.topicId, old.topicId),
          ),
        )
        .run();
    }
    if (changed || mappingChanged) this.onChanged?.(tx, address);
    return mappingChanged;
  }

  #publishMappingProofs(
    tx: DatabaseTransaction,
    viewer: string,
    address: string,
    proofs: readonly (typeof bases.$inferInsert)[],
  ) {
    const key = and(eq(bases.viewer, viewer), eq(bases.address, address));
    const before = tx.db
      .select()
      .from(bases)
      .where(and(key, sql`${bases.originKey} != 'model'`))
      .all();
    const old = new Map(before.map((entry) => [entry.originKey, entry]));
    for (const proof of proofs) {
      const prior = old.get(proof.originKey);
      old.delete(proof.originKey);
      if (
        prior?.topicId === proof.topicId &&
        prior.born === proof.born &&
        JSON.stringify(prior.basis) === JSON.stringify(proof.basis) &&
        JSON.stringify(prior.support) === JSON.stringify(proof.support)
      )
        continue;
      if (prior && prior.topicId !== proof.topicId)
        tx.db
          .delete(bases)
          .where(
            and(
              key,
              eq(bases.originKey, proof.originKey),
              eq(bases.topicId, prior.topicId),
            ),
          )
          .run();
      saveBasis(tx, proof);
    }
    for (const lost of old.values())
      tx.db
        .delete(bases)
        .where(
          and(
            key,
            eq(bases.topicId, lost.topicId),
            eq(bases.originKey, lost.originKey),
          ),
        )
        .run();
    const previousTopics = new Set(before.map(({ topicId }) => topicId));
    const nextTopics = new Set(proofs.map(({ topicId }) => topicId));
    return (
      previousTopics.size !== nextTopics.size ||
      [...previousTopics].some((id) => !nextTopics.has(id))
    );
  }

  known(db: ReadDatabase, viewer: string, topic?: Topic) {
    return db
      .select({ address: published.address })
      .from(published)
      .where(
        and(
          eq(published.viewer, viewer),
          topic && eq(published.topicId, topic.topicId),
        ),
      )
      .groupBy(published.address)
      .orderBy(published.address)
      .all();
  }

  assigned(
    db: ReadDatabase,
    viewer: string,
    topic: Topic,
    live: SourceBinding,
    after: string,
    limit: number,
  ) {
    const result = [];
    const mappingInputs = mappingReader(db, topic, live);
    // Reads see current deterministic membership ahead of discovery. The
    // published marker is for invalidation only, not an authorization input.
    let cursor = after;
    const pageSize = 64;
    while (result.length < limit) {
      const rows = db
        .select()
        .from(projected)
        .where(
          and(eq(projected.viewer, live.viewer), gt(projected.address, cursor)),
        )
        .orderBy(projected.address)
        .limit(pageSize)
        .all();
      if (!rows.length) break;
      cursor = rows.at(-1)!.address;
      const byAddress = rowPageMembers(
        db,
        live,
        rows.map(({ address }) => address),
      );
      result.push(
        ...assignedPage(
          db,
          viewer,
          topic,
          live,
          rows,
          byAddress,
          mappingInputs,
        ).slice(0, limit - result.length),
      );
      if (rows.length < pageSize) break;
    }
    return result;
  }
}

function assignedPage(
  db: ReadDatabase,
  viewer: string,
  topic: Topic,
  live: SourceBinding,
  rows: readonly (typeof projected.$inferSelect)[],
  byAddress: ReturnType<typeof rowPageMembers>,
  mappingInputs: ReturnType<typeof mappingReader>,
) {
  const result = [];
  const addresses = rows.map(({ address }) => address);
  const visible = new Map(
    [...byAddress].map(([address, messages]) => [
      address,
      new Set(messages.map(({ id }) => id)),
    ]),
  );
  const proofs = mappingInputs(byAddress);
  const picked = db
    .select({
      address: members.address,
      choice: choices,
      message: scope.messageId,
    })
    .from(members)
    .innerJoin(
      scope,
      and(eq(scope.viewer, viewer), eq(scope.messageId, members.messageId)),
    )
    .innerJoin(
      choices,
      and(eq(choices.viewer, scope.viewer), eq(choices.id, scope.choiceId)),
    )
    .where(
      and(
        eq(members.viewer, live.viewer),
        inArray(members.address, addresses),
        eq(choices.topicId, topic.topicId),
      ),
    )
    .orderBy(desc(choices.order), scope.messageId)
    .all();
  const byRow = new Map<string, typeof picked>();
  for (const entry of picked) {
    if (!visible.get(entry.address)?.has(entry.message)) continue;
    const group = byRow.get(entry.address) ?? [];
    group.push(entry);
    byRow.set(entry.address, group);
  }
  const models = new Map(
    db
      .select()
      .from(bases)
      .where(
        and(
          eq(bases.viewer, viewer),
          eq(bases.topicId, topic.topicId),
          inArray(bases.address, addresses),
          eq(bases.originKey, 'model'),
        ),
      )
      .all()
      .map((model) => [model.address, model]),
  );
  const topology = rows.flatMap((row) => row.explanations.flat());
  const material = readLastKnownMaterials(db, [
    ...topology.map((edge) => edge.materialRef),
    ...[...proofs.values()].flatMap((items) =>
      items.flatMap((input) => input.refs),
    ),
    ...[...models.values()].flatMap(({ support }) =>
      support.map(({ materialRef }) => materialRef),
    ),
  ]);
  const admit = lastKnownProofs(db, live.viewer, topology, material);
  const modelAccess = sourceMaterialPermissions(
    db,
    live,
    [...models.values()].flatMap(({ support }) =>
      support.map(({ materialRef }) => materialRef),
    ),
  );
  const grants = new Map<string, boolean>();
  const accessible = (ref: string) => {
    if (!grants.has(ref)) {
      try {
        material.capture(ref);
        grants.set(ref, true);
      } catch (error) {
        if (!(error instanceof PropertyAccessError)) throw error;
        grants.set(ref, false);
      }
    }
    return grants.get(ref)!;
  };
  for (const row of rows) {
    const messages = byAddress.get(row.address);
    if (
      !messages?.some((message) => !message.deleted) ||
      !row.explanations.every((bundle) => bundle.every(admit))
    )
      continue;
    const available: TopicBasis[] = [];
    choiceBases(byRow.get(row.address) ?? [], (_topicId, basis) =>
      available.push(basis),
    );
    for (const input of proofs.get(row.address) ?? [])
      if (input.refs.every(accessible)) available.push(input.basis);
    const model = models.get(row.address);
    if (
      model?.born === row.born &&
      model.basis.coveredMessageIds.every((id) =>
        visible.get(row.address)?.has(id),
      ) &&
      model.support.every(
        (edge) => material.current(edge) && modelAccess(edge.materialRef),
      )
    )
      available.push(publicBasis(model.basis));
    const decision = reduceBases(available);
    if (!decision.belongs) continue;
    result.push({
      address: row.address,
      decision: { topicId: topic.topicId, ...decision },
    });
  }
  return result;
}

/** Current owner proof for the wire-only topic labels, not the published
 * membership digest. No model or Properties writer runs in this read. */
export function viewTopicNames(
  db: ReadDatabase,
  ids: readonly string[],
  viewer = 'local',
) {
  const rows = db
    .select()
    .from(personalTopics)
    .where(
      and(
        eq(personalTopics.viewer, viewer),
        isNull(personalTopics.mergedInto),
        inArray(personalTopics.topicId, ids),
      ),
    )
    .all();
  const materials = readLastKnownMaterials(
    db,
    rows.map(({ topicId }) => topicMaterial(topicId)),
  );
  return rows.flatMap(({ topicId, name }) => {
    try {
      materials.capture(topicMaterial(topicId));
      return [{ id: topicId, name }];
    } catch (error) {
      if (!(error instanceof PropertyAccessError)) throw error;
      return [];
    }
  });
}

export function viewTopicAssignments(
  db: ReadDatabase,
  live: SourceBinding,
  addresses: readonly string[],
  viewer = 'local',
) {
  const steps = topicAssignmentSteps(() => db, live, addresses, viewer);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/** The same read, pausing after each topic because its cost grows with the catalog. */
export function* topicAssignmentSteps(
  db: () => ReadDatabase,
  live: SourceBinding,
  addresses: readonly string[],
  viewer = 'local',
) {
  const results = new Map<string, { itemKind: 'topic'; itemId: string }[]>();
  const topics = db()
    .select()
    .from(personalTopics)
    .where(
      and(eq(personalTopics.viewer, viewer), isNull(personalTopics.mergedInto)),
    )
    .orderBy(personalTopics.topicId)
    .all();
  if (!topics.length || !addresses.length) return results;
  const rows = db()
    .select()
    .from(projected)
    .where(
      and(
        eq(projected.viewer, live.viewer),
        inArray(projected.address, addresses),
      ),
    )
    .all();
  if (!rows.length) return results;
  const byAddress = rowPageMembers(db(), live, addresses);
  yield;
  for (const topic of topics) {
    for (const { address } of assignedPage(
      db(),
      viewer,
      topic,
      live,
      rows,
      byAddress,
      mappingReader(db(), topic, live),
    )) {
      const refs = results.get(address) ?? [];
      refs.push({ itemKind: 'topic', itemId: topic.topicId });
      results.set(address, refs);
    }
    yield;
  }
  return results;
}
