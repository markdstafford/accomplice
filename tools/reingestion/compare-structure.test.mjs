import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { firstDifference, structure } from './compare-structure.mjs';

function fixture(suffix) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE sources(id, kind);
    CREATE TABLE slack_connections(source_id, workspace_id);
    CREATE TABLE source_messages(id, source_id, place_id, identifier, parent_id, timestamp);
    CREATE TABLE conversation_units(id, kind, structural_key, start, end);
    CREATE TABLE conversation_membership(message_id, conversation_id, unit_id, part);
    INSERT INTO sources VALUES ('source-${suffix}', 'slack');
    INSERT INTO slack_connections VALUES ('source-${suffix}', 'T1');
    INSERT INTO source_messages VALUES
      ('root-${suffix}', 'source-${suffix}', 'C1', 'C1/1.00', NULL, '1.00'),
      ('reply-${suffix}', 'source-${suffix}', 'C1', 'C1/2.00', 'C1/1.00', '2.00');
    INSERT INTO conversation_units VALUES ('unit-${suffix}', 'thread', 'C1/1.00', '1.00', '2.00');
    INSERT INTO conversation_membership VALUES
      ('root-${suffix}', 'conversation-${suffix}', 'unit-${suffix}', NULL),
      ('reply-${suffix}', 'conversation-${suffix}', 'unit-${suffix}', NULL);
  `);
  return db;
}

test('compares native membership and detects moved boundaries', () => {
  const a = fixture('first');
  const b = fixture('second');
  try {
    assert.equal(firstDifference(structure(a), structure(b)), undefined);
    b.exec(
      "UPDATE conversation_membership SET part = 'cut' WHERE message_id = 'reply-second'",
    );
    assert.equal(firstDifference(structure(a), structure(b))?.partition, 0);
    b.exec(
      "UPDATE conversation_membership SET conversation_id = 'other' WHERE message_id = 'reply-second'",
    );
    assert.equal(firstDifference(structure(a), structure(b))?.partition, 0);
    b.exec(
      "DELETE FROM conversation_membership WHERE message_id = 'reply-second'",
    );
    assert.throws(() => structure(b), /Missing placement/);
  } finally {
    a.close();
    b.close();
  }
});
