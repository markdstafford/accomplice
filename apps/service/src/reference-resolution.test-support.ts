import { sql } from 'drizzle-orm';
import { Jobs } from '@accomplice/jobs';
import { Participants } from '@accomplice/participants';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
} from '@accomplice/store';
import { builtinDefinition, builtinKeys } from '@accomplice/views';

export const sourceId = 'fixture-source';
export const viewer = 'UFIXTURE';
export const workspace = 'TFIXTURE';
export const address = 'a'.repeat(43);
export const itemId = 'r-' + address;
export const now = 1_700_000_000_000;
const author = { sourceId, identifier: 'UALEX' };

export function referenceFixture(writer: ApplicationDatabase) {
  registerSourceChanges(writer);
  const jobs = new Jobs(writer);
  const properties = new Properties(writer, jobs);
  const records = new CommonRecords(writer, properties, jobs);
  const participants = new Participants(writer, properties, jobs, records);
  const accounts = ['account-alex', 'account-unnamed', 'account-other'];
  writer.transaction((tx) => {
    const { db } = tx;
    writeSlackConnection(
      tx,
      sourceId,
      {
        slackUserId: viewer,
        slackUserDisplayName: null,
        workspaceId: workspace,
        workspaceName: 'Fixture',
        workspaceDomain: 'fixture',
        appId: 'AFIXTURE',
        grantedScopes: [],
      },
      now,
      false,
    );
    writeSourceHealth(tx, sourceId, initialHealth(now), now);
    for (const [i, id] of accounts.entries()) {
      db.run(sql`INSERT INTO source_accounts (id, source_id, identifier, source_version, material_version, kind, name)
        VALUES (${id}, ${sourceId}, ${['UALEX', 'UUNNAMED', 'UOTHER'][i]}, '{}', 1, 'human', ${['Alex', null, 'Other'][i]})`);
      db.run(sql`INSERT INTO material_state (material_ref, source_id, current_version, accessible)
        VALUES (${'source-account:' + id}, ${sourceId}, 1, 1)`);
    }
    db.run(sql`INSERT INTO source_places (id, source_id, identifier, source_version, material_version, type, name)
      VALUES ('place-room', ${sourceId}, 'CROOM', '{}', 1, 'channel', 'room'),
        ('place-second', ${sourceId}, 'CSECOND', '{}', 1, 'channel', 'second'),
        ('place-third', ${sourceId}, 'CTHIRD', '{}', 1, 'channel', 'third'),
        ('place-reference', ${sourceId}, 'CREFERENCE', '{}', 1, 'private-channel', 'rollout')`);
    db.run(sql`INSERT INTO source_place_access (source_id, place, viewer, visible, source_version)
      VALUES (${sourceId}, 'CROOM', ${viewer}, 1, '{}'),
        (${sourceId}, 'CSECOND', ${viewer}, 1, '{}'),
        (${sourceId}, 'CTHIRD', ${viewer}, 1, '{}'),
        (${sourceId}, 'CREFERENCE', ${viewer}, 1, '{}')`);
    db.run(sql`INSERT INTO source_emoji (id, shortcode, workspace_id)
      VALUES ('emoji-id', 'shipit', ${workspace}), ('wrong-workspace', 'shipit', 'TOTHER')`);
    for (const key of builtinKeys) {
      const { id, ...saved } = builtinDefinition('local', key);
      db.run(
        sql`INSERT INTO views VALUES (${id}, 'local', ${key}, ${JSON.stringify(saved)})`,
      );
      db.run(sql`INSERT INTO view_projection_state VALUES (${id}, 1, 0, 0)`);
    }
    db.run(
      sql`INSERT INTO conversation_projected_rows VALUES (${viewer}, ${address}, 1, '[]')`,
    );
    db.run(
      sql`INSERT INTO view_membership VALUES ('local-all', 'conversation', ${itemId}, 0, 1)`,
    );
  });
  return { participants, records, properties, author };
}

export function addMessage(
  { db }: DatabaseTransaction,
  index: number,
  markdown: string | null,
  {
    place = 'CROOM',
    missing = false,
    deleted = false,
    day = 0,
    speaker = author,
  } = {},
) {
  const key = 'message-' + index;
  const at = now + index * 1000 + day * 86_400_000;
  const ts = (at / 1000).toFixed(6);
  db.run(sql`INSERT INTO source_messages
    (id, source_id, identifier, source_version, material_version, place_id, author, timestamp,
      source_time_ms, text, mentions, links, reactions, attachment_names, deleted, original_missing)
    VALUES (${key}, ${sourceId}, ${place + '/' + ts}, '{}', 1, ${place},
      ${JSON.stringify(speaker)}, ${ts}, ${at},
      'Raw Slack text <@UALEX>', '[]', '[]', '[]', '[]', ${+deleted}, ${+missing})`);
  db.run(sql`INSERT INTO conversation_projected_members
    VALUES (${viewer}, ${key}, ${address}, ${index}, NULL)`);
  if (markdown !== null)
    db.run(
      sql`INSERT INTO source_message_bodies VALUES (${key}, ${markdown}, '{}')`,
    );
  return { key, at };
}

export const repeatedBody =
  'Ask [old label](accomplice://accounts/account-alex) in [private label](accomplice://places/place-reference) ![:shipit:](accomplice://emoji/emoji-id)';
