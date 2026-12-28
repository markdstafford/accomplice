import {
  ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { chooseModel } from './ai-setup.test-support.js';
import { pruneAiState } from './ai-recover-dead.js';
import { aiIncompleteChecks } from '@accomplice/contract';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { countWaiting, readIncompleteChecks } from './ai-incomplete-checks.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import {
  addMessage,
  address,
  sourceId,
  viewer,
  referenceFixture,
} from './reference-resolution.test-support.js';

function insertCarrier(tx: DatabaseTransaction, id: number, key: string) {
  tx.db.run(sql`INSERT INTO jobs
    (id, type, key, payload, state, priority_class, base_priority, run_after,
      first_triggered_at, max_wait_until, last_trigger_seq, not_before, created_at, updated_at,
      execution_mode, blocked_reason)
    VALUES (${id}, 'fixture', ${key}, '{}', 'blocked', 'background', 0, 0, 0, 0,
      ${id}, 0, 0, 0, 'handler', 'ai-failed-input:fixture')`);
}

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
      for (const [i, owner] of [address, address, denied].entries()) {
        insertCarrier(tx, i + 1, 'fixture:' + i);
        tx.db
          .insert(aiCheckRetry)
          .values({
            logicalKey: 'check-' + i,
            input: 'synthetic-input',
            basis: '_basis-' + i,
            revision: 'synthetic-revision',
            task: 'conversation-properties',
            destination: 'synthetic-provider',
            binding: 'synthetic-binding',
            generation: 1,
            checkKind: 'details',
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
      }
      for (const [i, message] of [visible, hidden].entries()) {
        const materialRef = 'source-message:' + message.key;
        insertCarrier(tx, 10 + i, 'ownerless:' + i);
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

test('AI off, missing setup and local storage replace dates for conversation and ownerless checks', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    referenceFixture(db);
    const setup = chooseModel(db);
    const destination = setup.connection('scripted').id;
    db.transaction((tx) => {
      const message = addMessage(tx, 1, 'Synthetic visible text');
      const materialRef = 'source-message:' + message.key;
      tx.db.run(sql`INSERT INTO material_state
        (material_ref, source_id, current_version, accessible, access_epoch)
        VALUES (${materialRef}, ${sourceId}, 1, 1, 0)`);
      insertCarrier(tx, 1, 'fixture:summary');
      insertCarrier(tx, 2, 'fixture:grouping');
      const waiting = {
        input: 'input',
        revision: 'revision',
        viewer,
        source: sourceId,
        destination,
        binding: '2',
        generation: 1,
        sentAt: 1,
        changedAt: 1,
        dueAt: 1000,
        phase: 2,
        mode: 'initial',
        state: 'waiting',
        reason: 'timeout',
      } as const;
      tx.db
        .insert(aiCheckRetry)
        .values([
          {
            ...waiting,
            logicalKey: 'summary',
            basis: 'summary',
            task: 'conversation-properties',
            checkKind: 'details',
            recipe: 'properties',
            address,
            jobId: 1,
            trigger: 1,
            jobKey: 'fixture:summary',
          },
          {
            ...waiting,
            logicalKey: 'grouping',
            basis: 'grouping',
            task: 'grouping-judge',
            checkKind: 'grouping',
            recipe: 'grouping-pair',
            ownerProof: [{ materialRef, observedVersion: 1, accessEpoch: 0 }],
            jobId: 2,
            trigger: 2,
            jobKey: 'fixture:grouping',
          },
        ])
        .run();
    });
    const read = (storage: string[] = []) =>
      db.read((snapshot) =>
        aiIncompleteChecks.parse(
          readIncompleteChecks(
            snapshot,
            Buffer.alloc(32),
            25,
            undefined,
            100,
            storage,
          ).body,
        ),
      );
    const dated = { condition: 'dated', reason: 'timeout', retryAtMs: 1000 };
    expect(read()).toMatchObject({ items: [dated], other: [dated] });
    const pause = (value: string | null) =>
      db.transaction((tx) =>
        tx.db.run(sql`UPDATE ai_connections SET pause = ${value}`),
      );
    pause('{"reason":"review-required","call":"one"}');
    const review = { ...dated, condition: 'review', retryAtMs: null };
    expect(read()).toMatchObject({ items: [review], other: [review] });
    pause(null);
    setup.configure({ enabled: false });
    const off = { condition: 'off', reason: 'timeout', retryAtMs: null };
    expect(read()).toMatchObject({ items: [off], other: [off] });
    setup.configure({ main: null });
    const missing = {
      condition: 'setup',
      reason: 'needs-setup',
      retryAtMs: null,
    };
    expect(read()).toMatchObject({ items: [missing], other: [missing] });
    setup.configure({ main: 'scripted', enabled: true });
    db.transaction((tx) => {
      tx.db.run(
        sql`UPDATE ai_check_retry SET state = 'sending', reason = NULL`,
      );
    });
    const saving = { condition: 'storage', reason: 'storage', retryAtMs: null };
    expect(read([destination])).toMatchObject({
      items: [saving],
      other: [saving],
    });
    expect(read()).toEqual({ items: [], other: [], next: null });
  } finally {
    db.close();
  }
});

test('language execution exhaustion is a visible stop and bounded cleanup removes finished carriers', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    referenceFixture(db);
    db.transaction((tx) => {
      addMessage(tx, 1, 'Synthetic text');
      for (let i = 1; i <= 3; i++) {
        insertCarrier(tx, i, 'fixture:' + i);
        tx.db
          .insert(aiCheckRetry)
          .values({
            logicalKey: 'fixture-' + i,
            input: 'input',
            basis: 'basis-' + i,
            revision: 'revision',
            viewer,
            source: sourceId,
            address,
            task: 'attention',
            checkKind: 'new-requests',
            destination: 'fixture-endpoint',
            binding: 'fixture-endpoint',
            generation: 1,
            jobId: i,
            jobKey: 'fixture:' + i,
            trigger: i,
            sentAt: 0,
            changedAt: 10,
            phase: 0,
            mode: 'initial',
            state: i === 1 ? 'inline' : 'waiting',
            reason: i === 1 ? 'attempts-used-up' : 'timeout',
            dueAt: i === 1 ? null : 200,
          })
          .run();
      }
      tx.db
        .run(sql`UPDATE jobs SET state = 'dead', last_error = 'handler-failed',
        blocked_reason = NULL WHERE id = 1`);
      tx.db.run(
        sql`UPDATE jobs SET state = 'done', blocked_reason = NULL WHERE id > 1`,
      );
    });
    const read = () =>
      db.read((snapshot) =>
        aiIncompleteChecks.parse(
          readIncompleteChecks(snapshot, Buffer.alloc(32), 25, undefined, 100)
            .body,
        ),
      );
    expect(read().items).toMatchObject([
      { id: 'basis-1', condition: 'stopped', reason: 'attempts-used-up' },
    ]);
    expect(db.transaction((tx) => pruneAiState(tx, 1))).toBe(true);
    expect(db.read((r) => r.select().from(aiCheckRetry).all())).toHaveLength(2);
    expect(db.transaction((tx) => pruneAiState(tx, 1))).toBe(true);
    expect(db.transaction((tx) => pruneAiState(tx, 1))).toBe(false);
    expect(db.read((r) => r.select().from(aiCheckRetry).all())).toMatchObject([
      { state: 'stopped' },
    ]);
    expect(read().items).toHaveLength(1);
  } finally {
    db.close();
  }
});

test('a stop is listed when the same question was asked again before its answer', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    referenceFixture(db);
    db.transaction((tx) => {
      addMessage(tx, 1, 'Synthetic visible text');
      insertCarrier(tx, 1, 'fixture:summary');
      tx.db.run(
        sql`UPDATE jobs SET state = 'done', last_error = 'coalesced', blocked_reason = NULL WHERE id = 1`,
      );
      insertCarrier(tx, 2, 'fixture:summary');
      tx.db
        .insert(aiCheckRetry)
        .values({
          logicalKey: 'summary',
          input: 'input',
          basis: 'summary',
          revision: 'revision',
          task: 'conversation-properties',
          checkKind: 'details',
          viewer,
          source: sourceId,
          address,
          destination: 'synthetic-provider',
          binding: '1',
          generation: 1,
          jobId: 1,
          jobKey: 'fixture:summary',
          trigger: 1,
          sentAt: 1,
          changedAt: 1,
          phase: 0,
          mode: 'initial',
          state: 'stopped',
          reason: 'rejected',
        })
        .run();
    });
    const { body } = db.readCommitted((snapshot) =>
      readIncompleteChecks(snapshot, Buffer.alloc(32, 1), 10, undefined, 100),
    );
    expect(aiIncompleteChecks.parse(body).items).toMatchObject([
      { id: 'summary', condition: 'stopped', reason: 'rejected' },
    ]);
  } finally {
    db.close();
  }
});

test('waiting work is counted once per check and once per conversation', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    referenceFixture(db);
    const setup = chooseModel(db);
    setup.connect('second');
    setup.configure({ checks: { properties: 'second' } });
    const main = setup.connection('scripted').id;
    const second = setup.connection('second').id;
    const denied = 'b'.repeat(43);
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
      for (const { key } of [visible, hidden])
        tx.db.run(sql`INSERT INTO material_state
          (material_ref, source_id, current_version, accessible, access_epoch)
          VALUES (${'source-message:' + key}, ${sourceId}, 1, 1, 0)`);
      const proof = (key: number | string) => [
        {
          materialRef: 'source-message:' + key,
          observedVersion: 1,
          accessEpoch: 0,
        },
      ];
      let id = 0;
      const save = (
        name: string,
        value: Partial<typeof aiCheckRetry.$inferInsert>,
      ) => {
        insertCarrier(tx, ++id, 'fixture:' + name);
        tx.db
          .insert(aiCheckRetry)
          .values({
            logicalKey: name,
            input: 'input',
            basis: name,
            revision: 'revision',
            task: 'conversation-properties',
            recipe: 'properties',
            viewer,
            source: sourceId,
            // Saved before the owner chose another provider for this step.
            destination: main,
            binding: '1',
            generation: 1,
            jobId: id,
            jobKey: 'fixture:' + name,
            trigger: id,
            sentAt: 1,
            changedAt: 1,
            dueAt: 1000,
            phase: 1,
            mode: 'initial',
            state: 'waiting',
            reason: 'connection',
            ...value,
          })
          .run();
      };
      save('summary', { address });
      save('outcome', { address, recipe: 'outcome-evidence' });
      save('hidden', { address: denied });
      save('refused', { address, state: 'stopped', reason: 'refusal' });
      save('sending', { address, state: 'sending' });
      save('search', { recipe: null, ownerProof: proof(visible.key) });
      save('pair', {
        recipe: 'grouping-pair',
        ownerProof: proof(visible.key),
      });
      save('hidden-pair', {
        recipe: 'grouping-pair',
        ownerProof: proof(hidden.key),
      });
      save('superseded', { address, trigger: 999 });
      // Its job gave up, so it is a stop and not work that waits.
      for (const name of ['given-up', 'given-up-pair']) {
        save(
          name,
          name === 'given-up'
            ? { address, reason: 'attempts-used-up' }
            : { recipe: 'grouping-pair', ownerProof: proof(visible.key) },
        );
        tx.db.run(sql`UPDATE jobs SET state = 'dead',
          last_error = 'handler-failed', blocked_reason = NULL WHERE id = ${id}`);
      }
    });
    const count = () => {
      const { checks, conversations } = db.read(countWaiting);
      return { checks: Object.fromEntries(checks), conversations };
    };
    expect(count()).toEqual({
      checks: { [main]: 2, [second]: 1 },
      conversations: 1,
    });

    // A step without a model has only its job to show that it waits.
    db.transaction((tx) => {
      for (const [id, key, owner] of [
        [50, 'topic', address],
        [51, 'hidden-topic', denied],
      ] as const) {
        insertCarrier(tx, id, 'fixture:' + key);
        tx.db.run(sql`UPDATE jobs SET
          payload = ${JSON.stringify({ address: owner })},
          blocked_reason = 'needs-setup:check:topic-assignment' WHERE id = ${id}`);
      }
      tx.db.run(sql`DELETE FROM ai_check_retry`);
    });
    expect(count()).toEqual({ checks: { [main]: 1 }, conversations: 1 });
    setup.configure({ main: null });
    expect(count()).toEqual({ checks: {}, conversations: 1 });
  } finally {
    db.close();
  }
});
