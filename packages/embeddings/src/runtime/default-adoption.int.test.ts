import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import {
  defaultEmbeddingModel,
  defaultLocal,
  identityKey,
  revisionById,
  spaceMembership,
} from '@accomplice/ai';
import { ApplicationDatabase, type WriteDatabase } from '@accomplice/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderDefaultAdoption } from './default-adoption.js';

// A synthetic digest proves the migration gate, not a publisher identity or runtime readiness.
const v1Local = {
  ...defaultLocal,
  settings: {
    ...defaultLocal.settings,
    unitRecipeId: 'unit:v1',
    topicRecipeId: 'topic:v1',
  },
};
const fixtureDigest = '12'.repeat(32);
const fixtureChecksum = 'sha256:' + fixtureDigest;
const migrations = new URL('../../../store/migrations/', import.meta.url);
const all = JSON.parse(
  readFileSync(new URL('meta/_journal.json', migrations), 'utf8'),
) as {
  entries: { idx: number; when: number; tag: string }[];
};
const prior = all.entries.filter(({ idx }) => idx <= 8);

let folder: string;
let db: ApplicationDatabase;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'accomplice-default-adoption-'));
  db = new ApplicationDatabase(':memory:');
  mkdirSync(join(folder, 'meta'));
  for (const { tag } of prior)
    copyFileSync(new URL(tag + '.sql', migrations), join(folder, tag + '.sql'));
  journal();
});
afterEach(() => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

function journal(adoption?: 'fixture' | 'shipped'): void {
  const entries = [...prior];
  if (adoption === 'shipped') {
    const shipped = all.entries.find(
      ({ tag }) => tag === '0009_pin_default_embedding_model',
    )!;
    entries.push(shipped);
    copyFileSync(
      new URL(shipped.tag + '.sql', migrations),
      join(folder, shipped.tag + '.sql'),
    );
  } else if (adoption === 'fixture') {
    const tag = '0009_fixture';
    entries.push({ idx: 9, when: prior.at(-1)!.when + 1, tag });
    writeFileSync(
      join(folder, tag + '.sql'),
      renderDefaultAdoption(fixtureDigest),
    );
  }
  writeFileSync(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ entries }),
  );
}
const row = () =>
  db.readCommitted((db) =>
    db.get(
      sql`SELECT profile_id, version FROM ai_routes WHERE task = 'embedding'`,
    ),
  );
const registry = () =>
  db.readCommitted((db) => ({
    profiles: db.all(sql`SELECT * FROM ai_profiles ORDER BY id`),
    revisions: db.all(sql`SELECT * FROM ai_profile_revisions ORDER BY id`),
    spaces: db.all(sql`SELECT * FROM embedding_spaces ORDER BY id`),
    members: db.all(
      sql`SELECT * FROM ai_embedding_space_members ORDER BY revision_id`,
    ),
  }));
const old = () => db.readCommitted((db) => revisionById(db, 'local:1'));

test.each(['fresh', 'upgraded'])(
  'adopts only the untouched shipped default on a %s database',
  (kind) => {
    let historical: ReturnType<typeof old>;
    if (kind === 'upgraded') {
      db.migrate(folder);
      historical = old();
      db.transaction(({ db }) =>
        db.run(sql`UPDATE ai_routes SET version = 3 WHERE task = 'attention'`),
      );
    }
    journal('fixture');
    db.migrate(folder);
    db.migrate(folder);
    expect(row()).toEqual({ profile_id: 'local', version: 2 });
    expect(old()?.target).toMatchObject({ checksum: 'owner-pending-checksum' });
    if (kind === 'upgraded') expect(old()).toEqual(historical);
    db.readCommitted((db) => {
      expect(
        db.get(
          sql`SELECT current_revision_id FROM ai_profiles WHERE id = 'local'`,
        ),
      ).toEqual({ current_revision_id: 'local:2' });
      const pinned = revisionById(db, 'local:2')!;
      expect(pinned).toMatchObject({
        profileId: 'local',
        revisionNumber: 2,
        model: defaultLocal.model,
        settings: v1Local.settings,
        target: { ...defaultLocal.target, checksum: fixtureChecksum },
      });
      expect(spaceMembership(db, 'local:2')).toMatchObject({
        id: 'space:default-f16',
        status: 'building',
        identityKey: identityKey(pinned),
      });
      expect(spaceMembership(db, 'local:1')).toMatchObject({
        id: 'space:default',
        status: 'discarded',
        definingRevisionId: 'local:1',
      });
    });
  },
);

test.each(['fresh', 'upgraded'])(
  'the checked-in migration selects the publisher pin on a %s database',
  (installation) => {
    if (installation === 'upgraded') db.migrate(folder);
    journal('shipped');
    db.migrate(folder);
    expect(row()).toEqual({ profile_id: 'local', version: 2 });
    expect(old()?.target).toMatchObject({ checksum: 'owner-pending-checksum' });
    expect(
      readFileSync(
        new URL('0009_pin_default_embedding_model.sql', migrations),
        'utf8',
      ),
    ).toBe(renderDefaultAdoption(defaultEmbeddingModel.sha256));
    db.readCommitted((db) => {
      expect(
        db.get(
          sql`SELECT current_revision_id FROM ai_profiles WHERE id = 'local'`,
        ),
      ).toEqual({ current_revision_id: 'local:2' });
      const pinned = revisionById(db, 'local:2')!;
      expect(pinned).toMatchObject(v1Local);
      expect(pinned.target).toMatchObject({
        checksum:
          'sha256:421a27e58d165478cc7acb984a688c2aa41404968b0203e7cd743ece44c54340',
        fileName: 'Qwen3-Embedding-0.6B-f16.gguf',
      });
      expect(pinned.settings).toMatchObject({
        dimension: 1024,
        unitRecipeId: 'unit:v1',
        topicRecipeId: 'topic:v1',
      });
      expect(spaceMembership(db, pinned.id)).toMatchObject({
        id: 'space:default-f16',
        status: 'building',
        identityKey: identityKey(pinned),
      });
      expect(
        db.get(
          sql`SELECT status, reason FROM ai_target_checks WHERE revision_id = ${pinned.id}`,
        ),
      ).toEqual({ status: 'pending-download', reason: 'model-file-missing' });
    });
  },
);

const customize = {
  'custom local revision': (db: WriteDatabase) => {
    db.run(sql`INSERT INTO ai_profile_revisions
  (id, profile_id, revision_number, name, created_at_ms, model, settings, target)
SELECT 'local:2', 'local', 2, 'Custom', 1, model, settings,
       json_set(target, '$.checksum', ${defaultLocal.target.checksum})
FROM ai_profile_revisions WHERE id = 'local:1'`);
    db.run(
      sql`UPDATE ai_profiles SET current_revision_id = 'local:2' WHERE id = 'local'`,
    );
  },
  'reselected local route': (db: WriteDatabase) => {
    db.run(sql`UPDATE ai_routes SET version = 3 WHERE task = 'embedding'`);
  },
  'remote route': (db: WriteDatabase) => {
    db.run(sql`PRAGMA defer_foreign_keys = ON`);
    db.run(sql`INSERT INTO ai_endpoints (id, name, protocol, base_address)
      VALUES ('fixture-endpoint', 'Remote', 'openai-compatible', 'https://example.test/v1')`);
    db.run(
      sql`INSERT INTO ai_profiles VALUES ('fixture', 'embedding', 'fixture:1')`,
    );
    db.run(sql`INSERT INTO ai_profile_revisions
  (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
SELECT 'fixture:1', 'fixture', 1, 'Remote', 1, 'fixture-model', settings,
       '{"kind":"remote","endpointId":"fixture-endpoint","protocol":"openai-compatible","baseAddress":"https://example.test/v1","credentialId":null,"allowInsecureLoopback":false}',
       'fixture-endpoint'
FROM ai_profile_revisions WHERE id = 'local:1'`);
    db.run(
      sql`UPDATE embedding_spaces SET status = 'discarded' WHERE id = 'space:default'`,
    );
    db.run(sql`INSERT INTO embedding_spaces (id, identity_key, defining_revision_id, created_at_ms, status)
      VALUES ('space:fixture', 'fixture-key', 'fixture:1', 1, 'serving')`);
    db.run(
      sql`INSERT INTO ai_embedding_space_members VALUES ('fixture:1', 'space:fixture')`,
    );
    db.run(
      sql`UPDATE ai_routes SET version = 2, profile_id = 'fixture' WHERE task = 'embedding'`,
    );
  },
};

test.each(Object.entries(customize))('preserves a %s', (_name, change) => {
  db.migrate(folder);
  db.transaction(({ db }) => change(db));
  const before = registry();
  const route = row();
  journal('shipped');
  db.migrate(folder);
  expect(registry()).toEqual(before);
  expect(row()).toEqual(route);
});

test('will not render with an unpinned or malformed digest', () => {
  expect(() => renderDefaultAdoption('owner-pending-checksum')).toThrow(
    'SHA-256',
  );
  expect(() => renderDefaultAdoption(fixtureDigest + "'")).toThrow('SHA-256');
});
