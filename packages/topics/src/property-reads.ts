import { and, eq } from 'drizzle-orm';
import { personalTopicEvaluations as evaluations } from './schema/topics.js';
import type {
  Properties,
  PropertyValue,
  PublishedValue,
} from '@accomplice/properties';
import type { ReadDatabase } from '@accomplice/store';
import { topicMaterial, type TopicCatalog, type Topic } from './catalog.js';
import type { Membership } from './assignment/projection.js';
import { rowProof } from './assignment/rows.js';
import { binding, permit } from './mappings.js';

const pending = (
  pendingReason: 'never-computed' | 'withdrawn',
): PropertyValue => ({
  state: 'pending',
  pendingReason,
  stale: false,
  provenance: null,
});
const set = (
  value: Extract<PublishedValue, { state: 'set' }>['value'],
): PublishedValue => ({ state: 'set', value });
const empty = { state: 'empty' } as const;

export const topicRoster = (rows: readonly Topic[]) =>
  JSON.stringify(
    rows.map(({ topicId, semanticsRevision }) => [topicId, semanticsRevision]),
  );

export function registerTopicReads(
  p: Properties,
  catalog: TopicCatalog,
  membership: Membership,
  viewer: string,
) {
  for (const name of [
    'name',
    'description',
    'status',
    'people',
    'relationship',
    'computedWeight',
    'effectiveWeight',
  ] as const) {
    p.registerPersonalRead('topic', name, (db, { itemId }) => {
      const row = catalog.resolve(db, viewer, itemId);
      if (!row) return pending('withdrawn');
      const summary = catalog.summary(db, row);
      const people = name === 'people' ? catalog.people(db, row) : [];
      const support = permit(db, p, [
        topicMaterial(row.topicId),
        ...people.flatMap((p) => p.material),
      ]);
      if (!support) return pending('withdrawn');
      const values = {
        name: set(row.name),
        description: set(row.description),
        status: set(row.status),
        people: people.length
          ? set(
              people.map(({ id }) => ({ itemKind: 'participant', itemId: id })),
            )
          : empty,
        relationship: summary.relationship.length
          ? set(summary.relationship)
          : empty,
        computedWeight: set(summary.computedWeight),
        effectiveWeight: set(summary.effectiveWeight),
      };
      const rule = name === 'computedWeight' || name === 'effectiveWeight';
      return {
        ...values[name],
        stale: false,
        provenance: {
          ...(rule
            ? {
                origin: 'rule' as const,
                details: { ruleId: 'topic-weight', ruleVersion: 1 },
              }
            : { origin: 'user' as const, details: { setAt: row.updatedAt } }),
          computedAt: rule ? row.updatedAt : null,
          valueVersion: row.revision,
          support: support.map((edge) => ({
            ...edge,
            role: 'direct',
            contentVersion: null,
          })),
        },
      };
    });
  }
  p.registerPersonalRead(
    'conversation',
    'topics',
    (db: ReadDatabase, { itemId }) => {
      const live = binding(db);
      const address = itemId.startsWith('r-') && itemId.slice(2);
      const proof = live && address && rowProof(db, p, live, address);
      if (!live || !address || !proof) return pending('withdrawn');
      const evaluated = db
        .select()
        .from(evaluations)
        .where(
          and(eq(evaluations.viewer, viewer), eq(evaluations.address, address)),
        )
        .get();
      const roster = catalog.list(db, viewer, '', -1);
      const decisions = membership.decisions(db, viewer, address, live);
      const members = decisions
        .filter((d) => d.belongs)
        .map(({ topicId }) => ({ itemKind: 'topic', itemId: topicId }));
      // This projection deliberately does not union alternative proofs. Its
      // reader has already validated each basis, and Topics owns its invalidation.
      return members.length
        ? { ...set(members), stale: false, provenance: null }
        : decisions.length ||
            !roster.length ||
            (evaluated?.born === proof.row.born &&
              evaluated.roster === topicRoster(roster))
          ? { ...empty, stale: false, provenance: null }
          : pending('never-computed');
    },
  );
}
