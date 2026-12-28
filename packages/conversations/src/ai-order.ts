import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';

/** Historical browse fixtures can project before 0051 has been applied. */
export const hasAiOrder = (db: ReadDatabase) =>
  !!db.get(sql`
  SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'ai_conversation_order'
`);

export function noteLiveMessage(
  tx: DatabaseTransaction,
  viewer: string,
  message: string,
  sequence: number,
) {
  tx.db.run(sql`
    INSERT INTO ai_conversation_order (viewer, address, live_message, live_sequence)
    SELECT ${viewer}, coalesce(p.address, m.conversation_id), m.message_id, ${sequence}
    FROM conversation_membership m
    LEFT JOIN conversation_projected_members p ON p.viewer = ${viewer} AND p.message_id = m.message_id
    WHERE m.message_id = ${message}
    ON CONFLICT (viewer, address) DO UPDATE SET live_message = excluded.live_message,
      live_sequence = excluded.live_sequence
    WHERE excluded.live_sequence > ai_conversation_order.live_sequence
  `);
}

/** Capture the old slice before replacement. Map a live trigger by its message,
 * not its old address; move elapsed grace only from fully absorbed rows. */
export function captureOrder(
  tx: DatabaseTransaction,
  viewer: string,
  addresses: string[],
  joins: readonly { from: string; to: string; fullRetirement?: true }[],
): (changed: string[]) => void {
  if (!hasAiOrder(tx.db)) return () => {};
  const absorbed = new Map(
    joins
      .filter((move) => move.fullRetirement)
      .map(({ from, to }) => [from, to]),
  );
  const scope = JSON.stringify(addresses);
  const before = tx.db.all<{
    address: string;
    message: string | null;
    sequence: number;
    frontMs: number;
    cohort: number | null;
  }>(sql`
    SELECT r.address, r.live_message AS message, r.live_sequence AS sequence, r.front_ms AS frontMs,
      r.cohort
    FROM ai_conversation_order r WHERE r.viewer = ${viewer}
      AND r.address IN (SELECT value FROM json_each(${scope}))
  `);
  return (changed: string[]) => {
    if (!before.length && !changed.length) return;
    const updated = JSON.stringify(changed);
    tx.db.run(sql`
      DELETE FROM ai_conversation_order WHERE viewer = ${viewer}
        AND address IN (SELECT value FROM json_each(${scope}))
    `);
    tx.db.run(sql`
      INSERT INTO ai_conversation_order (viewer, address, latest_ms)
      SELECT ${viewer}, p.address, max(s.source_time_ms)
      FROM conversation_projected_members p
      LEFT JOIN source_messages s ON s.id = p.message_id AND s.deleted = 0
      WHERE p.viewer = ${viewer} AND p.address IN (SELECT value FROM json_each(${updated}))
      GROUP BY p.address
      ON CONFLICT (viewer, address) DO UPDATE SET latest_ms = excluded.latest_ms
    `);
    // A live create accepted during delayed projection can initially name its
    // canonical component. Bring its trigger to the current readable row.
    tx.db.run(sql`
      INSERT INTO ai_conversation_order (viewer, address, live_message, live_sequence)
      SELECT p.viewer, p.address, p.message_id, r.live_sequence
      FROM conversation_projected_members p
      JOIN conversation_membership m ON m.message_id = p.message_id
      JOIN ai_conversation_order r ON r.viewer = p.viewer AND r.address = m.conversation_id
        AND r.live_message = p.message_id AND r.address <> p.address
      WHERE p.viewer = ${viewer} AND p.address IN (SELECT value FROM json_each(${updated}))
      ON CONFLICT (viewer, address) DO UPDATE SET live_message = excluded.live_message,
        live_sequence = excluded.live_sequence
      WHERE excluded.live_sequence > ai_conversation_order.live_sequence
    `);
    if (!before.length) return;
    for (const [from, to] of absorbed)
      tx.db.run(sql`
      UPDATE ai_order_clock SET front = ${to} WHERE id = 1 AND viewer = ${viewer} AND front = ${from}
    `);
    const old = JSON.stringify(
      before.map((row) => ({
        ...row,
        address: absorbed.get(row.address) ?? row.address,
      })),
    );
    tx.db.run(sql`
      INSERT INTO ai_conversation_order (viewer, address, live_message, live_sequence)
      SELECT ${viewer}, p.address, p.message_id, json_extract(b.value, '$.sequence')
      FROM json_each(${old}) b
      JOIN conversation_projected_members p ON p.viewer = ${viewer}
        AND p.message_id = json_extract(b.value, '$.message')
      JOIN source_messages s ON s.id = p.message_id AND s.deleted = 0
      WHERE true
      ON CONFLICT (viewer, address) DO UPDATE SET live_message = excluded.live_message,
        live_sequence = excluded.live_sequence
      WHERE excluded.live_sequence > ai_conversation_order.live_sequence
    `);
    tx.db.run(sql`
      WITH longest AS (
        SELECT json_extract(b.value, '$.address') AS address,
          json_extract(b.value, '$.cohort') AS cohort,
          max(json_extract(b.value, '$.frontMs')) AS elapsed
        FROM json_each(${old}) b GROUP BY 1
      )
      UPDATE ai_conversation_order AS r SET front_ms = longest.elapsed, cohort = longest.cohort
      FROM longest WHERE r.viewer = ${viewer} AND r.address = longest.address
        AND longest.elapsed >= r.front_ms
    `);
  };
}

export function updateLatest(
  tx: DatabaseTransaction,
  viewer: string,
  message: string,
) {
  tx.db.run(sql`
    INSERT INTO ai_conversation_order (viewer, address, latest_ms)
    SELECT ${viewer}, p.address, max(s.source_time_ms)
    FROM conversation_projected_members p
    JOIN conversation_projected_members m ON m.viewer = p.viewer AND m.address = p.address
    LEFT JOIN source_messages s ON s.id = m.message_id AND s.deleted = 0
    WHERE p.viewer = ${viewer} AND p.message_id = ${message}
    GROUP BY p.address
    ON CONFLICT (viewer, address) DO UPDATE SET latest_ms = excluded.latest_ms
  `);
}
