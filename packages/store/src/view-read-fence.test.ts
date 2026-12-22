import { sql } from 'drizzle-orm';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  ApplicationDatabase,
  readLogHead,
  readViewReadFence,
} from './index.js';

test('view fence advances only on actual guarded changes, including keys and NULLs', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    const fence = () => writer.read(readViewReadFence);
    const revision = () => BigInt(fence().revision);
    const execute = (command: string) =>
      writer.transaction(({ db }) => db.run(sql.raw(command)));
    expect(revision()).toBe(0n);
    execute("INSERT INTO views VALUES ('local-all', 'local', NULL, '{}')");
    expect(revision()).toBe(1n);
    expect(
      execute(
        "UPDATE views SET definition_json = '{}', builtin_key = NULL WHERE id = 'local-all'",
      ).changes,
    ).toBe(1);
    expect(revision()).toBe(1n);
    execute("UPDATE views SET builtin_key = 'all'");
    expect(revision()).toBe(2n);
    execute('UPDATE views SET builtin_key = NULL');
    expect(revision()).toBe(3n);
    execute("UPDATE views SET id = 'local-other'");
    expect(revision()).toBe(4n);
    execute("UPDATE views SET definition_json = '{ }'");
    expect(revision()).toBe(5n);
    expect(() =>
      writer.transaction(({ db }) => {
        db.run(sql`UPDATE views SET definition_json = '{}'`);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(revision()).toBe(5n);
    writer.transaction(({ db }) => {
      db.run(sql`DELETE FROM views`);
      db.run(
        sql`INSERT INTO views VALUES ('local-other', 'local', NULL, '{ }')`,
      );
    });
    expect(revision()).toBe(7n);

    const initial = fence();
    execute(
      "INSERT INTO conversation_replay (viewer, position, rows) VALUES ('fixture', 1, '[]')",
    );
    execute('UPDATE conversation_replay SET position = 2');
    execute(
      "INSERT INTO config_records VALUES ('ui', 'unrelated', 'true', 1, 0)",
    );
    expect(fence()).toEqual(initial);
    writer.changeLog.registerKind('fixture.changed', {});
    writer.transaction((tx) => {
      tx.db.run(sql`UPDATE views SET definition_json = definition_json`);
      tx.recordChange({
        kind: 'fixture.changed',
        subjectKind: 'fixture',
        subjectId: 'fixture',
        viewHints: null,
        data: {},
        withdrawal: false,
        requiresResnapshot: false,
      });
    });
    expect(revision()).toBe(7n);
    expect(fence().head).toBe(writer.read(readLogHead).head);
    expect(fence().head).toBeGreaterThan(initial.head);
  } finally {
    writer.close();
  }
});

test('view keysets seek the order indexes instead of scanning or sorting placements', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    const plan = (statement: string) =>
      writer
        .read((db) =>
          db.all<{ detail: string }>(
            sql.raw('EXPLAIN QUERY PLAN ' + statement),
          ),
        )
        .map(({ detail }) => detail)
        .join('\n');
    for (const [query, index] of [
      [
        "SELECT * FROM view_membership WHERE view_id = 'a' AND ordinal > 0 ORDER BY ordinal LIMIT 32",
        'view_membership_order',
      ],
      [
        "SELECT * FROM view_groups WHERE view_id = 'a' AND ordinal > 0 ORDER BY ordinal LIMIT 32",
        'view_group_order',
      ],
      [
        "SELECT * FROM view_group_membership WHERE view_id = 'a' AND group_id = 'b' AND ordinal > 0 ORDER BY ordinal LIMIT 32",
        'view_group_member_order',
      ],
      [
        "SELECT * FROM conversation_projected_members WHERE viewer = 'a' AND address = 'b' AND ordinal > 0 ORDER BY ordinal LIMIT 32",
        'conversation_projected_member_order',
      ],
      [
        "SELECT * FROM supporting_material WHERE scope = 'shared' AND property_ref = 'a' AND value_version = 1 AND slot = 'base' AND (material_ref, role, observed_version, access_epoch) > ('a', 'b', 0, 0) ORDER BY material_ref, role, observed_version, access_epoch LIMIT 32",
        'sqlite_autoindex_supporting_material_1',
      ],
    ]) {
      const detail = plan(query!);
      expect(detail).toContain(index);
      expect(detail).toContain('SEARCH');
      expect(detail).not.toMatch(/SCAN|TEMP B-TREE/);
    }
  } finally {
    writer.close();
  }
});

test('the migration preserves existing occurrence order even when IDs sort differently', () => {
  const original = new URL('../migrations/', import.meta.url);
  const folder = mkdtempSync(join(tmpdir(), 'view-read-upgrade-'));
  const writer = new ApplicationDatabase(':memory:');
  try {
    cpSync(original, folder, { recursive: true });
    const journal = join(folder, 'meta/_journal.json');
    const history = JSON.parse(readFileSync(journal, 'utf8')) as {
      entries: { tag: string }[];
    };
    const fenceIndex = history.entries.findIndex(
      ({ tag }) => tag === '0033_view_read_fence',
    );
    expect(fenceIndex).toBeGreaterThan(0);
    history.entries = history.entries.slice(0, fenceIndex);
    writeFileSync(journal, JSON.stringify(history));
    writer.migrate(folder);
    writer.transaction(({ db }) => {
      db.run(sql`INSERT INTO views VALUES ('local-all', 'local', 'all', '{}')`);
      db.run(sql`INSERT INTO view_groups VALUES ('local-all', 'group', 0)`);
      db.run(sql`INSERT INTO view_membership VALUES
        ('local-all', 'conversation', 'last-id', 7, 0),
        ('local-all', 'conversation', 'first-id', 30, 0)`);
      db.run(sql`INSERT INTO view_group_membership VALUES
        ('local-all', 'group', 'conversation', 'first-id'),
        ('local-all', 'group', 'conversation', 'last-id')`);
    });
    writer.migrate();
    expect(
      writer.read((db) =>
        db.all(
          sql`SELECT item_id, ordinal FROM view_group_membership ORDER BY ordinal`,
        ),
      ),
    ).toEqual([
      { item_id: 'last-id', ordinal: 0 },
      { item_id: 'first-id', ordinal: 1 },
    ]);
    expect(writer.read(readViewReadFence).revision).toBe('0');
  } finally {
    writer.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('preview fence covers paired Markdown, emoji scope and exact-account permits without fencing evidence', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    const execute = (command: string) =>
      writer.transaction(({ db }) => db.run(sql.raw(command)));
    execute(
      "INSERT INTO sources (id, kind, display_name, status, created_at_ms) VALUES ('source', 'slack', 'fixture', 'connected', 0)",
    );
    execute(`INSERT INTO source_messages
      (id, source_id, identifier, source_version, material_version, place_id, timestamp, source_time_ms,
       mentions, links, reactions, attachment_names, deleted)
      VALUES ('message', 'source', 'identifier', '{}', 1, 'place', '1.000000', 1000, '[]', '[]', '[]', '[]', 0)`);
    execute(`INSERT INTO source_places
      (id, source_id, identifier, source_version, material_version, type)
      VALUES ('place-id', 'source', 'place', '{}', 1, 'channel')`);
    const initial = writer.read(readViewReadFence);
    for (const command of [
      "INSERT INTO source_message_bodies VALUES ('message', 'paired', '{}')",
      "UPDATE source_message_bodies SET markdown = 'edited'",
      'DELETE FROM source_message_bodies',
      "INSERT INTO source_emoji (id, shortcode, workspace_id) VALUES ('emoji', 'shipit', 'team')",
      "UPDATE source_emoji SET shortcode = 'launch'",
      'DELETE FROM source_emoji',
      "INSERT INTO participant_binding_access VALUES ('source', 1)",
      "UPDATE participant_binding_access SET visible = 0 WHERE source_id = 'source'",
      "INSERT INTO material_source_gate (source_id, held, generation) VALUES ('source', 1, 1)",
      "UPDATE source_places SET reference_only = 1 WHERE id = 'place-id'",
      "UPDATE material_source_gate SET held = 0 WHERE source_id = 'source'",
    ]) {
      const before = writer.read(readViewReadFence);
      execute(command);
      const after = writer.read(readViewReadFence);
      expect(after.head).toBe(initial.head);
      expect(BigInt(after.revision)).toBe(BigInt(before.revision) + 1n);
    }
    execute(
      "INSERT INTO source_message_bodies VALUES ('message', 'paired', '{}')",
    );
    const stable = writer.read(readViewReadFence);
    execute(
      'UPDATE source_message_bodies SET markdown = markdown, evidence = \'{"changed":true}\'',
    );
    execute('UPDATE participant_binding_access SET visible = visible');
    expect(() =>
      writer.transaction(({ db }) => {
        db.run(sql`DELETE FROM source_message_bodies`);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(writer.read(readViewReadFence)).toEqual(stable);
  } finally {
    writer.close();
  }
});
