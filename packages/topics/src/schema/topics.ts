import { sql } from 'drizzle-orm';
import {
  check,
  type AnySQLiteColumn,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';
import type { TopicBasis } from '@accomplice/contract';
import type { MaterialEvidence } from '@accomplice/properties';

const owner = () => ({
  viewer: text().notNull(),
  topicId: text('topic_id').notNull(),
});
const revision = () => integer().notNull().default(1);

export const personalTopics = sqliteTable(
  'personal_topics',
  {
    ...owner(),
    name: text().notNull(),
    description: text().notNull().default(''),
    status: text({ enum: ['active', 'upcoming', 'archived'] })
      .notNull()
      .default('active'),
    mergedInto: text('merged_into'),
    revision: revision(),
    semanticsRevision: integer('semantics_revision').notNull().default(1),
    embeddingRevision: integer('embedding_revision').notNull().default(1),
    peopleFingerprint: text('people_fingerprint').notNull().default('[]'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.topicId] }),
    foreignKey({
      columns: [t.viewer, t.mergedInto],
      foreignColumns: [t.viewer, t.topicId],
    }).onDelete('cascade'),
    check(
      'personal_topics_name',
      sql`length(trim(${t.name})) BETWEEN 1 AND 128`,
    ),
    check(
      'personal_topics_status',
      sql`${t.status} IN ('active','upcoming','archived')`,
    ),
  ],
);

const topicFK = (t: { viewer: AnySQLiteColumn; topicId: AnySQLiteColumn }) =>
  foreignKey({
    columns: [t.viewer, t.topicId],
    foreignColumns: [personalTopics.viewer, personalTopics.topicId],
  }).onDelete('cascade');

export const personalTopicPeople = sqliteTable(
  'personal_topic_people',
  {
    ...owner(),
    participantId: text('participant_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.topicId, t.participantId] }),
    topicFK(t),
  ],
);

export const personalTopicRelationships = sqliteTable(
  'personal_topic_relationships',
  {
    ...owner(),
    originalTopicId: text('original_topic_id').notNull(),
    label: text({ enum: ['owner', 'contributor', 'following'] }).notNull(),
    action: text().notNull(),
    at: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.topicId, t.label, t.originalTopicId] }),
    topicFK(t),
    check(
      'personal_topic_relationships_label',
      sql`${t.label} IN ('owner','contributor','following')`,
    ),
  ],
);

export const personalTopicWeight = sqliteTable(
  'personal_topic_weight',
  {
    ...owner(),
    value: text({ enum: ['low', 'medium', 'high'] }).notNull(),
    action: text().notNull(),
    at: integer().notNull(),
    order: integer('committed_order').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.topicId] }),
    topicFK(t),
    check(
      'personal_topic_weight_value',
      sql`${t.value} IN ('low','medium','high')`,
    ),
  ],
);

export const personalTopicMappings = sqliteTable(
  'personal_topic_mappings',
  {
    ...owner(),
    id: text('mapping_id').notNull(),
    originalTopicId: text('original_topic_id').notNull(),
    sourceId: text('source_id').notNull(),
    kind: text('target_kind', {
      enum: ['place', 'grouping', 'work_item'],
    }).notNull(),
    targetId: text('target_id').notNull(),
    revision: revision(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.id] }),
    topicFK(t),
    index('personal_topic_mappings_topic').on(t.viewer, t.topicId),
    index('personal_topic_mappings_target').on(
      t.viewer,
      t.sourceId,
      t.kind,
      t.targetId,
    ),
    check(
      'personal_topic_mappings_kind',
      sql`${t.kind} IN ('place','grouping','work_item')`,
    ),
  ],
);

export const personalTopicChoices = sqliteTable(
  'personal_topic_choices',
  {
    ...owner(),
    id: text('choice_id').notNull(),
    originalTopicId: text('original_topic_id').notNull(),
    choice: text({ enum: ['add', 'remove'] }).notNull(),
    address: text().notNull(),
    action: text().notNull(),
    at: integer().notNull(),
    order: integer('committed_order').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.id] }),
    topicFK(t),
    index('personal_topic_choices_topic').on(t.viewer, t.topicId),
    check(
      'personal_topic_choices_choice',
      sql`${t.choice} IN ('add','remove')`,
    ),
  ],
);
export const personalTopicChoiceMessages = sqliteTable(
  'personal_topic_choice_messages',
  {
    viewer: text().notNull(),
    choiceId: text('choice_id').notNull(),
    messageId: text('message_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.choiceId, t.messageId] }),
    foreignKey({
      columns: [t.viewer, t.choiceId],
      foreignColumns: [personalTopicChoices.viewer, personalTopicChoices.id],
    }).onDelete('cascade'),
    index('personal_topic_choice_messages_reverse').on(
      t.viewer,
      t.messageId,
      t.choiceId,
    ),
  ],
);
type StoredTopicBasis = TopicBasis & {
  provenance: TopicBasis['provenance'] & {
    recipe?: string;
    inputFingerprint?: string;
  };
};

export const personalTopicBases = sqliteTable(
  'personal_topic_bases',
  {
    ...owner(),
    address: text().notNull(),
    originKey: text('origin_key').notNull(),
    basis: text({ mode: 'json' }).$type<StoredTopicBasis>().notNull(),
    support: text({ mode: 'json' }).$type<MaterialEvidence[]>().notNull(),
    producerRevision: integer('producer_revision').notNull(),
    born: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.address, t.topicId, t.originKey] }),
    topicFK(t),
    index('personal_topic_bases_topic').on(t.viewer, t.topicId, t.address),
  ],
);
export const personalTopicPublished = sqliteTable(
  'personal_topic_published',
  {
    ...owner(),
    address: text().notNull(),
    digest: text().notNull(),
    belongs: integer({ mode: 'boolean' }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.viewer, t.address, t.topicId] }),
    index('personal_topic_published_topic').on(t.viewer, t.topicId),
  ],
);

export const topicEmbeddingVersions = sqliteTable(
  'personal_topic_embedding_versions',
  {
    kind: text({ enum: ['unit', 'topic'] }).notNull(),
    id: text().notNull(),
    position: integer().notNull(),
    removed: integer({ mode: 'boolean' }).notNull(),
    fingerprint: text(),
    mode: text({
      enum: ['refresh', 'keep-assignments', 'reconsider'],
    }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.id, t.position] })],
);

export const personalTopicBasisSupport = sqliteTable(
  'personal_topic_basis_support',
  {
    ...owner(),
    address: text().notNull(),
    originKey: text('origin_key').notNull(),
    ref: text('material_ref').notNull(),
  },
  (t) => [
    primaryKey({
      columns: [t.viewer, t.address, t.topicId, t.originKey, t.ref],
    }),
    foreignKey({
      columns: [t.viewer, t.address, t.topicId, t.originKey],
      foreignColumns: [
        personalTopicBases.viewer,
        personalTopicBases.address,
        personalTopicBases.topicId,
        personalTopicBases.originKey,
      ],
    }).onDelete('cascade'),
    index('personal_topic_basis_support_reverse').on(
      t.ref,
      t.viewer,
      t.address,
    ),
  ],
);

export const personalTopicEvaluations = sqliteTable(
  'personal_topic_evaluations',
  {
    viewer: text().notNull(),
    address: text().notNull(),
    born: integer().notNull(),
    roster: text().notNull(),
    fingerprint: text(),
  },
  (t) => [primaryKey({ columns: [t.viewer, t.address] })],
);
