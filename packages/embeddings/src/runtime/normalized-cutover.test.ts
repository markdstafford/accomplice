import { sql } from 'drizzle-orm';
import {
  activeSpaces,
  identityKey,
  revisionById,
  supportsEmbeddingSettings,
} from '@accomplice/ai';
import { ApplicationDatabase } from '@accomplice/store';
import { expect, test } from 'vitest';
import { fileURLToPath } from 'node:url';

const migrations = fileURLToPath(
  new URL('../../../store/migrations/', import.meta.url),
);

test.each([false, true])(
  'cuts over immutable revisions and active spaces (existing serving: %s)',
  (existing) => {
    const db = new ApplicationDatabase(':memory:');
    try {
      db.migrate(migrations, 45);
      if (existing)
        db.transaction(({ db }) =>
          db.run(
            sql`UPDATE embedding_spaces SET status = 'serving' WHERE status = 'building'`,
          ),
        );
      db.migrate(migrations);
      db.migrate(migrations);
      db.readCommitted((reader) => {
        const active = activeSpaces(reader);
        expect(active).toHaveLength(1);
        const space = active[0]!;
        expect(space.status).toBe('building');
        const prior = revisionById(reader, 'local:2')!;
        const next = revisionById(reader, space.definingRevisionId)!;
        expect(supportsEmbeddingSettings(prior.settings)).toBe(false);
        expect(supportsEmbeddingSettings(next.settings)).toBe(true);
        expect(next.target).toEqual(prior.target);
        expect(next.model).toBe(prior.model);
        expect(space.identityKey).toBe(identityKey(next));
        expect(
          reader.get(
            sql`SELECT version FROM ai_routes WHERE task = 'embedding'`,
          ),
        ).toEqual({ version: 3 });
      });
    } finally {
      db.close();
    }
  },
);

// Offline restore migrates a backup copy again and compares every row with the
// live store, so the cutover may only write values derived from stored rows.
test('writes the same rows whenever and wherever the cutover runs', () => {
  const cutover = () => {
    const db = new ApplicationDatabase(':memory:');
    try {
      db.migrate(migrations, 45);
      // Revisions made in Settings do not have the seeded ids.
      db.transaction(({ db }) => {
        db.run(sql`
          INSERT INTO ai_profile_revisions
            (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
          SELECT 'custom:3', profile_id, 3, name, 5000, model, settings, target, endpoint_id
          FROM ai_profile_revisions WHERE id = 'local:2'
        `);
        db.run(
          sql`UPDATE ai_profiles SET current_revision_id = 'custom:3' WHERE id = 'local'`,
        );
      });
      db.migrate(migrations);
      return db.readCommitted((reader) => ({
        revisions: reader.all(
          sql`SELECT * FROM ai_profile_revisions ORDER BY id`,
        ),
        spaces: reader.all(sql`SELECT * FROM embedding_spaces ORDER BY id`),
        members: reader.all(
          sql`SELECT * FROM ai_embedding_space_members ORDER BY revision_id`,
        ),
      }));
    } finally {
      db.close();
    }
  };
  const first = cutover();
  expect(cutover()).toEqual(first);
  expect(first.revisions).toContainEqual(
    expect.objectContaining({
      id: 'normalized-v2:custom:3',
      created_at_ms: 5000,
    }),
  );
  expect(first.spaces).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'space:normalized-v2:custom:3',
        created_at_ms: 5000,
        status: 'building',
      }),
      expect.objectContaining({
        id: 'space:default-f16',
        created_at_ms: 0,
        cleanup_after_ms: 0,
        status: 'discarded',
      }),
    ]),
  );
});
