import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { ApplicationDatabase } from '@accomplice/store';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { Topics } from './topics.js';
import {
  personalTopics,
  personalTopicChoices,
  personalTopicChoiceMessages,
} from './schema/topics.js';

test('fresh topics are empty, personal references are scoped, and unset description persists as empty', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const jobs = new Jobs(db);
    const properties = new Properties(db, jobs);
    properties.registerItemKind(
      'conversation',
      ({ itemId }) => 'conversation-row:' + itemId,
    );
    properties.registerItemKind(
      'participant',
      ({ itemId }) => 'participant-view:' + itemId,
    );
    const topics = new Topics(db, properties, jobs, {
      viewer: 'local',
      now: () => 100,
      author: () => undefined,
      person: () => undefined,
      scope: () => ({ kind: 'not_found' }),
      prepare: () => false,
      generate: async () => ({ kind: 'finished' }),
    });
    properties.seal();
    const chosen = db.transaction((tx) => {
      expect(topics.list(tx, '', 50)).toEqual([]);
      const topic = topics.create(
        tx,
        { name: 'Hiring', status: 'upcoming' },
        { at: 100, action: 'create' },
      );
      expect(topic.description).toBe('');
      expect(topics.catalog.summary(tx.db, topic)).toMatchObject({
        relationship: [],
        effectiveWeight: 'low',
      });
      return topic;
    });
    db.transaction((tx) => {
      tx.db
        .insert(personalTopics)
        .values({
          viewer: 'other',
          topicId: randomUUID(),
          name: 'Other',
          createdAt: 1,
          updatedAt: 1,
        })
        .run();
      expect(
        topics.catalog.resolve(tx.db, 'other', chosen.topicId),
      ).toBeUndefined();
      expect(() =>
        tx.db
          .insert(personalTopicChoices)
          .values({
            viewer: 'other',
            topicId: chosen.topicId,
            originalTopicId: chosen.topicId,
            id: randomUUID(),
            choice: 'add',
            address: 'row',
            action: 'choice',
            at: 100,
            order: 1,
          })
          .run(),
      ).toThrow(/FOREIGN KEY/);
      expect(() =>
        tx.db
          .insert(personalTopicChoiceMessages)
          .values({
            viewer: 'other',
            choiceId: randomUUID(),
            messageId: randomUUID(),
          })
          .run(),
      ).toThrow(/FOREIGN KEY/);
      expect(
        tx.db
          .select()
          .from(personalTopics)
          .where(
            and(
              eq(personalTopics.viewer, 'local'),
              eq(personalTopics.topicId, chosen.topicId),
            ),
          )
          .get()?.description,
      ).toBe('');
      expect(
        properties.readValue(
          tx,
          { itemKind: 'topic', itemId: chosen.topicId },
          'effectiveWeight',
        ),
      ).toMatchObject({ state: 'set', value: 'low' });
    });
  } finally {
    db.close();
  }
});
