import { createHash, randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import {
  topicLabel,
  topicStatus,
  topicWeight,
  type TopicSummary,
  type RouteInput,
} from '@accomplice/contract';
import type {
  Properties,
  PropertyDefinitionInput,
} from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  personalTopics as topics,
  personalTopicPeople as people,
  personalTopicRelationships as labels,
  personalTopicWeight as overrides,
  personalTopicBases as bases,
  personalTopicMappings as mappings,
  personalTopicChoices as choices,
} from './schema/topics.js';
import { weights } from './weight.js';

export type Topic = typeof topics.$inferSelect;
export type Fields = Omit<RouteInput<'updateTopic', 'body'>, 'revision'>;
export type Person = { id: string; name: string; material: string[] };
export type PersonLookup = (db: ReadDatabase, id: string) => Person | undefined;
export type Edit = { at: number; action: string };

export class TopicError extends Error {
  constructor(readonly code: 'not_found' | 'topic_conflict') {
    super(code);
  }
}
const missing = () => new TopicError('not_found');
const conflict = () => new TopicError('topic_conflict');
const key = (viewer: string, topicId: string) =>
  and(eq(topics.viewer, viewer), eq(topics.topicId, topicId));
const owner = <
  T extends
    | typeof people
    | typeof labels
    | typeof overrides
    | typeof bases
    | typeof mappings
    | typeof choices,
>(
  table: T,
  row: Pick<Topic, 'viewer' | 'topicId'>,
) => and(eq(table.viewer, row.viewer), eq(table.topicId, row.topicId));

export const topicMaterial = (id: string) => 'personal-topic:' + id;
export const semanticsMaterial = (id: string) =>
  'personal-topic-semantics:' + id;
export const embeddingMaterial = (id: string) => 'personal-topic-input:' + id;
export const topicItem = (id: string) => ({ itemKind: 'topic', itemId: id });
export const conversationTopicProperty = {
  itemKind: 'conversation',
  name: 'topics',
  origin: 'rule',
  scope: 'personal',
  kind: 'reference',
  targetKind: 'topic',
  multiple: true,
} as const satisfies PropertyDefinitionInput;
export function defineTopicProperties(p: Properties) {
  const topic = { itemKind: 'topic', scope: 'personal' } as const;
  p.registerItemKind(topic.itemKind, ({ itemId }) => topicMaterial(itemId));
  for (const name of ['name', 'description'])
    p.defineProperty({ ...topic, name, origin: 'user', kind: 'text' });
  p.defineProperty({
    ...topic,
    name: 'status',
    origin: 'user',
    kind: 'choice',
    choices: topicStatus.options,
  });
  p.defineProperty({
    ...topic,
    name: 'people',
    origin: 'user',
    kind: 'reference',
    targetKind: 'participant',
    multiple: true,
  });
  p.defineProperty({
    ...topic,
    name: 'relationship',
    origin: 'user',
    kind: 'labels',
    labels: topicLabel.options,
  });
  for (const name of ['computedWeight', 'effectiveWeight'])
    p.defineProperty({
      ...topic,
      name,
      origin: 'rule',
      kind: 'choice',
      choices: topicWeight.options,
    });
  p.defineProperty(conversationTopicProperty);
}

export class TopicCatalog {
  constructor(
    private p: Properties,
    private person: PersonLookup,
  ) {}

  list(db: ReadDatabase, viewer: string, after = '', limit = 200) {
    return db
      .select()
      .from(topics)
      .where(
        and(
          eq(topics.viewer, viewer),
          isNull(topics.mergedInto),
          gt(topics.topicId, after),
        ),
      )
      .orderBy(topics.topicId)
      .limit(limit)
      .all();
  }

  find(db: ReadDatabase, viewer: string, id: string) {
    return db.select().from(topics).where(key(viewer, id)).get();
  }

  resolve(db: ReadDatabase, viewer: string, id: string) {
    const seen = new Set<string>();
    let row = this.find(db, viewer, id);
    while (row?.mergedInto) {
      if (seen.has(row.topicId)) throw new Error('Invalid topic alias');
      seen.add(row.topicId);
      row = this.find(db, viewer, row.mergedInto);
    }
    return row;
  }

  expected(db: ReadDatabase, viewer: string, id: string, revision: number) {
    const row = this.find(db, viewer, id);
    if (!row) throw missing();
    if (row.mergedInto || row.revision !== revision) throw conflict();
    return row;
  }

  people(db: ReadDatabase, row: Topic) {
    return this.#peopleIds(db, row)
      .map((id) => this.person(db, id))
      .filter((person): person is Person => person !== undefined);
  }

  #peopleIds(db: ReadDatabase, row: Topic) {
    return db
      .select({ id: people.participantId })
      .from(people)
      .where(owner(people, row))
      .orderBy(people.participantId)
      .all()
      .map(({ id }) => id);
  }

  #labels(db: ReadDatabase, row: Topic) {
    const selected = new Set(
      db
        .select({ label: labels.label })
        .from(labels)
        .where(owner(labels, row))
        .all()
        .map(({ label }) => label),
    );
    return topicLabel.options.filter((label) => selected.has(label));
  }

  #override(db: ReadDatabase, row: Topic) {
    return db.select().from(overrides).where(owner(overrides, row)).get();
  }

  summary(db: ReadDatabase, row: Topic): TopicSummary {
    const relationship = this.#labels(db, row);
    return {
      id: row.topicId,
      status: row.status,
      revision: row.revision,
      name: row.name,
      relationship,
      ...weights(
        row.status,
        relationship,
        this.#override(db, row)?.value ?? null,
      ),
    };
  }

  #checkPeople(db: ReadDatabase, ids: readonly string[] | undefined) {
    if (ids?.some((id) => !this.person(db, id))) throw missing();
  }

  create(
    tx: DatabaseTransaction,
    viewer: string,
    fields: Fields & { name: string },
    edit: Edit,
  ) {
    this.#checkPeople(tx.db, fields.peopleIds);
    const row = tx.db
      .insert(topics)
      .values({
        viewer,
        topicId: randomUUID(),
        name: fields.name,
        description: fields.description ?? '',
        peopleFingerprint: this.#fingerprint(tx.db, fields.peopleIds ?? []),
        status: fields.status ?? 'active',
        createdAt: edit.at,
        updatedAt: edit.at,
      })
      .returning()
      .get();
    this.#apply(tx, row, fields, edit);
    for (const [ref, version] of [
      [topicMaterial(row.topicId), row.revision],
      [semanticsMaterial(row.topicId), row.semanticsRevision],
      [embeddingMaterial(row.topicId), row.embeddingRevision],
    ] as const) {
      this.p.materialChanged(tx, ref, version);
      this.p.materialAccessGained(tx, [ref]);
    }
    return row;
  }

  #apply(tx: DatabaseTransaction, row: Topic, fields: Fields, edit: Edit) {
    const { viewer, topicId } = row;
    if (fields.peopleIds !== undefined) {
      tx.db.delete(people).where(owner(people, row)).run();
      if (fields.peopleIds.length)
        tx.db
          .insert(people)
          .values(
            fields.peopleIds.map((participantId) => ({
              viewer,
              topicId,
              participantId,
            })),
          )
          .run();
    }
    if (fields.relationship !== undefined) {
      const before = this.#labels(tx.db, row);
      for (const label of before)
        if (!fields.relationship.includes(label))
          tx.db
            .delete(labels)
            .where(and(owner(labels, row), eq(labels.label, label)))
            .run();
      for (const label of fields.relationship)
        if (!before.includes(label))
          tx.db
            .insert(labels)
            .values({
              viewer,
              topicId,
              label,
              originalTopicId: topicId,
              ...edit,
            })
            .run();
    }
    if (fields.weightOverride !== undefined) {
      const before = this.#override(tx.db, row)?.value ?? null;
      if (before !== fields.weightOverride) {
        tx.db.delete(overrides).where(owner(overrides, row)).run();
        if (fields.weightOverride !== null)
          tx.db
            .insert(overrides)
            .values({
              viewer,
              topicId,
              value: fields.weightOverride,
              ...edit,
              order: tx.recordChange({
                kind: 'topic.edited',
                subjectKind: 'topic',
                subjectId: topicId,
                viewHints: ['personal-topics'],
                data: {},
              }),
            })
            .run();
      }
    }
  }

  update(tx: DatabaseTransaction, row: Topic, fields: Fields, edit: Edit) {
    this.#checkPeople(tx.db, fields.peopleIds);
    const before = this.summary(tx.db, row);
    const name = fields.name ?? row.name;
    const description = fields.description ?? row.description;
    const status = fields.status ?? row.status;
    const peopleChanged =
      fields.peopleIds !== undefined &&
      JSON.stringify([...fields.peopleIds].sort()) !==
        JSON.stringify(this.#peopleIds(tx.db, row));
    const semantics = peopleChanged || description !== row.description;
    const embedding = semantics || name !== row.name;
    const weightsChanged =
      status !== row.status ||
      (fields.weightOverride !== undefined &&
        fields.weightOverride !== before.weightOverride) ||
      (fields.relationship !== undefined &&
        (fields.relationship.length !== before.relationship.length ||
          fields.relationship.some(
            (label) => !before.relationship.includes(label),
          )));
    if (!embedding && !weightsChanged)
      return { row, semantics, embedding, weightsChanged };
    this.#apply(tx, row, fields, edit);
    const saved = tx.db
      .update(topics)
      .set({
        name,
        description,
        status,
        updatedAt: edit.at,
        revision: row.revision + 1,
        semanticsRevision: row.semanticsRevision + Number(semantics),
        embeddingRevision: row.embeddingRevision + Number(embedding),
        peopleFingerprint: peopleChanged
          ? this.#fingerprint(tx.db, fields.peopleIds ?? [])
          : row.peopleFingerprint,
      })
      .where(key(row.viewer, row.topicId))
      .returning()
      .get();
    if (semantics) {
      this.p.materialChanged(
        tx,
        semanticsMaterial(row.topicId),
        saved.semanticsRevision,
      );
      tx.db.delete(bases).where(owner(bases, row)).run();
    }
    if (embedding)
      this.p.materialChanged(
        tx,
        embeddingMaterial(row.topicId),
        saved.embeddingRevision,
      );
    return { row: saved, semantics, embedding, weightsChanged };
  }

  #fingerprint(db: ReadDatabase, ids: readonly string[]) {
    if (!ids.length) return '[]';
    return createHash('sha256')
      .update(
        JSON.stringify([...ids].sort().map((id) => this.person(db, id) ?? id)),
      )
      .digest('hex');
  }

  refreshPeople(tx: DatabaseTransaction, row: Topic) {
    const peopleFingerprint = this.#fingerprint(
      tx.db,
      this.#peopleIds(tx.db, row),
    );
    if (peopleFingerprint === row.peopleFingerprint) return;
    const saved = tx.db
      .update(topics)
      .set({
        peopleFingerprint,
        semanticsRevision: row.semanticsRevision + 1,
        embeddingRevision: row.embeddingRevision + 1,
      })
      .where(key(row.viewer, row.topicId))
      .returning()
      .get();
    this.p.materialChanged(
      tx,
      semanticsMaterial(row.topicId),
      saved.semanticsRevision,
    );
    this.p.materialChanged(
      tx,
      embeddingMaterial(row.topicId),
      saved.embeddingRevision,
    );
    tx.db.delete(bases).where(owner(bases, row)).run();
    return saved;
  }

  bump(tx: DatabaseTransaction, row: Topic, at: number) {
    return tx.db
      .update(topics)
      .set({ revision: row.revision + 1, updatedAt: at })
      .where(key(row.viewer, row.topicId))
      .returning()
      .get();
  }

  remove(tx: DatabaseTransaction, row: Topic) {
    this.p.materialAccessLost(tx, [
      topicMaterial(row.topicId),
      semanticsMaterial(row.topicId),
      embeddingMaterial(row.topicId),
    ]);
    tx.db.delete(topics).where(key(row.viewer, row.topicId)).run();
  }

  merge(tx: DatabaseTransaction, target: Topic, source: Topic, at: number) {
    if (target.topicId === source.topicId) throw conflict();
    tx.db
      .update(labels)
      .set({ topicId: target.topicId })
      .where(owner(labels, source))
      .run();
    tx.db
      .update(mappings)
      .set({ topicId: target.topicId })
      .where(owner(mappings, source))
      .run();
    tx.db
      .update(choices)
      .set({ topicId: target.topicId })
      .where(owner(choices, source))
      .run();
    const from = this.#override(tx.db, source);
    const into = this.#override(tx.db, target);
    if (from && (!into || from.order > into.order)) {
      tx.db.delete(overrides).where(owner(overrides, target)).run();
      tx.db
        .update(overrides)
        .set({ topicId: target.topicId })
        .where(owner(overrides, source))
        .run();
    }
    tx.db.delete(overrides).where(owner(overrides, source)).run();
    tx.db.delete(bases).where(owner(bases, source)).run();
    tx.db
      .update(bases)
      .set({ basis: sql`json_set(${bases.basis}, '$.stale', json('true'))` })
      .where(and(owner(bases, target), eq(bases.originKey, 'model')))
      .run();
    tx.db
      .update(topics)
      .set({
        mergedInto: target.topicId,
        revision: source.revision + 1,
        updatedAt: at,
      })
      .where(key(source.viewer, source.topicId))
      .run();
    return this.bump(tx, target, at);
  }
}
