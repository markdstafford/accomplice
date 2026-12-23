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
