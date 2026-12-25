import { ApplicationDatabase } from '@accomplice/store';
import { aiIncompleteChecks } from '@accomplice/contract';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { readIncompleteChecks } from './ai-incomplete-checks.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import {
  addMessage,
  address,
  sourceId,
  viewer,
  referenceFixture,
} from './reference-resolution.test-support.js';

test('seek applies access before stopped ordering, limit and lookahead', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    referenceFixture(db);
    const denied = 'b'.repeat(43);
    const cursorKey = Buffer.alloc(32, 1);
    db.transaction((tx) => {
      const visible = addMessage(tx, 1, 'Synthetic visible text');
      const hidden = addMessage(tx, 2, 'Synthetic hidden text', {
        place: 'CSECOND',
      });
      tx.db.run(
        sql`INSERT INTO conversation_projected_rows VALUES (${viewer}, ${denied}, 1, '[]')`,
      );
      tx.db
        .run(sql`UPDATE conversation_projected_members SET address = ${denied}
        WHERE message_id = ${hidden.key}`);
      tx.db.run(
        sql`UPDATE source_place_access SET visible = 0 WHERE place = 'CSECOND'`,
      );
      for (const [i, owner] of [address, address, denied].entries())
        tx.db
          .insert(aiCheckRetry)
          .values({
            logicalKey: 'check-' + i,
            input: 'synthetic-input',
            basis: '_basis-' + i,
            revision: 'synthetic-revision',
            task: 'conversation-summary',
            destination: 'synthetic-provider',
            binding: 'synthetic-binding',
            generation: 1,
            checkKind: 'summary',
            viewer,
            source: sourceId,
            address: owner,
            jobId: i + 1,
            jobKey: 'fixture:' + i,
            trigger: i + 1,
            sentAt: 1,
            changedAt: i + 2,
            dueAt: i === 0 ? 1000 : null,
            phase: 0,
            mode: 'initial',
            state: i === 0 ? 'waiting' : 'stopped',
            reason: i === 0 ? 'unreadable' : 'refusal',
          })
          .run();
      for (const [i, message] of [visible, hidden].entries()) {
        const materialRef = 'source-message:' + message.key;
        tx.db.run(sql`INSERT INTO material_state
          (material_ref, source_id, current_version, accessible, access_epoch)
          VALUES (${materialRef}, ${sourceId}, 1, 1, 0)`);
        tx.db
          .insert(aiCheckRetry)
          .values({
            logicalKey: 'ownerless-' + i,
            input: 'synthetic-proof',
            basis: 'synthetic-ownerless-' + i,
            revision: 'synthetic-vector',
            task: 'embedding',
            checkKind: 'search',
            viewer,
            source: sourceId,
            ownerProof: [{ materialRef, observedVersion: 1, accessEpoch: 0 }],
            destination: 'synthetic-provider',
            binding: 'synthetic-binding',
            generation: 1,
            jobId: 10 + i,
            jobKey: 'ownerless:' + i,
            trigger: 10 + i,
            sentAt: 1,
            changedAt: 2,
            dueAt: i === 0 ? 1500 : 10,
            phase: 1,
            mode: 'initial',
            state: 'waiting',
            reason: 'connection',
          })
          .run();
      }
    });
    const read = (cursor?: string, key = cursorKey) =>
      db.readCommitted((snapshot) =>
        readIncompleteChecks(snapshot, key, 1, cursor, 100),
      );
    const first = aiIncompleteChecks.parse(read().body);
    expect(first.items).toMatchObject([
      {
        id: '_basis-1',
        condition: 'stopped',
        conversation: { id: 'r-' + address, label: 'Conversation' },
      },
    ]);
    expect(first.next).not.toBeNull();
    expect(first.other).toEqual([
      {
        check: 'search',
        reason: 'connection',
        condition: 'dated',
        retryAtMs: 1500,
        team: false,
      },
    ]);
    const second = aiIncompleteChecks.parse(read(first.next!).body);
    expect(second.items).toMatchObject([
      { id: '_basis-0', condition: 'dated', retryAtMs: 1000 },
    ]);
    expect(second.next).toBeNull();
    expect(read(first.next!, Buffer.alloc(32, 2)).status).toBe(400);
    db.transaction((tx) =>
      tx.db.run(sql`UPDATE source_place_access
      SET visible = 0 WHERE place = 'CROOM'`),
    );
    expect(read(first.next!).status).toBe(400);
    expect(read().body).toEqual({ items: [], next: null, other: [] });
  } finally {
    db.close();
  }
});
