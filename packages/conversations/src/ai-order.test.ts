import {
  registerSourceChanges,
  writeSlackConnection,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { captureOrder } from './ai-order.js';

test('a join takes the latest live trigger and the largest front credit; a split moves only the trigger', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    registerSourceChanges(db);
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        'fixture',
        {
          slackUserId: 'owner',
          workspaceId: 'TFIXTURE',
          workspaceName: 'Fixture',
          workspaceDomain: 'fixture',
          slackUserDisplayName: null,
          appId: 'APP',
          grantedScopes: [],
        },
        1,
        false,
      );
      for (const [message, address, at, elapsed] of [
        ['first-message', 'first', 1, 200],
        ['second-message', 'second', 2, 100],
      ] as const) {
        tx.db.run(sql`INSERT INTO source_messages
          (id,source_id,identifier,source_version,material_version,place_id,timestamp,source_time_ms,
            mentions,links,reactions,attachment_names,deleted,original_missing)
          VALUES (${message},'fixture',${message},'{}',1,'channel',${String(at)},${at},'[]','[]','[]','[]',0,0)`);
        tx.db.run(
          sql`INSERT INTO conversation_projected_rows VALUES ('owner', ${address}, 1, '[]')`,
        );
        tx.db.run(
          sql`INSERT INTO conversation_projected_members VALUES ('owner', ${message}, ${address}, 0, NULL)`,
        );
        tx.db.run(sql`INSERT INTO ai_conversation_order
          (viewer,address,live_message,live_sequence,latest_ms,front_ms,cohort)
          VALUES ('owner',${address},${message},${at},${at},${elapsed},${at})`);
      }
    });
    const ranks = () =>
      db.read((read) =>
        read.all(sql`
      SELECT address, live_sequence AS live, latest_ms AS latest, front_ms AS elapsed, cohort
      FROM ai_conversation_order ORDER BY address
    `),
      );
    db.transaction((tx) => {
      const join = captureOrder(
        tx,
        'owner',
        ['first', 'second'],
        [{ from: 'second', to: 'first', fullRetirement: true }],
      );
      tx.db
        .run(sql`UPDATE conversation_projected_members SET address = 'first', ordinal = 1
        WHERE address = 'second'`);
      tx.db.run(
        sql`DELETE FROM conversation_projected_rows WHERE address = 'second'`,
      );
      join(['first']);
    });
    expect(ranks()).toEqual([
      { address: 'first', live: 2, latest: 2, elapsed: 200, cohort: 1 },
    ]);
    db.transaction((tx) => {
      const split = captureOrder(tx, 'owner', ['first'], []);
      tx.db.run(
        sql`INSERT INTO conversation_projected_rows VALUES ('owner', 'second', 2, '[]')`,
      );
      tx.db
        .run(sql`UPDATE conversation_projected_members SET address = 'second', ordinal = 0
        WHERE message_id = 'second-message'`);
      split(['first', 'second']);
    });
    expect(ranks()).toEqual([
      { address: 'first', live: 0, latest: 1, elapsed: 200, cohort: 1 },
      { address: 'second', live: 2, latest: 2, elapsed: 0, cohort: null },
    ]);
  } finally {
    db.close();
  }
});
