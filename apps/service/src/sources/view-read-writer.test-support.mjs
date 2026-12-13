import { parentPort, workerData } from 'node:worker_threads';
import { sql } from 'drizzle-orm';
import {
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import { blocked, Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { CommonRecords } from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
} from '@accomplice/store';
import { writerPermit } from '../../dist/live/permit.js';
import { attachConversationViews } from '../../dist/view-writer.js';

// The same refresh job and writer permit as the service. The fixture introduces
// permission-identical history facts to force real prefix replay without
// withdrawing any serving input.
let maxHoldMs = 0;
let maxWaitMs = 0;
let targetPosition;
let terminalHoldMs;
const guard = writerPermit(
  workerData.gate,
  (waitMs) => {
    maxWaitMs = Math.max(maxWaitMs, waitMs);
  },
  () => {},
);
const position = (db) =>
  db.get(
    sql`SELECT position FROM conversation_projection_generation WHERE viewer = 'UFIXTURE'`,
  ).position;
const db = new ApplicationDatabase(workerData.filename, Date.now, {
  beforeWrite() {
    const release = guard();
    const start = process.threadCpuUsage();
    return () => {
      const cpu = process.threadCpuUsage(start);
      const holdMs = (cpu.user + cpu.system) / 1000;
      maxHoldMs = Math.max(maxHoldMs, holdMs);
      release();
      // The scope and permit have closed. No other writer can change the
      // position between this release and the fixture's next transaction.
      if (
        targetPosition !== undefined &&
        terminalHoldMs === undefined &&
        db.read(position) === targetPosition
      )
        terminalHoldMs = holdMs;
    };
  },
});
const jobs = new Jobs(db);
const properties = new Properties(db, jobs);
properties.registerItemKind(
  'participant',
  ({ itemId }) => 'source-account:' + itemId,
);
const records = new CommonRecords(db, properties, jobs);
const registry = new NamespaceRegistry();
registerConversationTuning(registry);
const formation = new Conversations(
  db,
  jobs,
  records,
  properties,
  new ConfigurationStore(db, registry),
  () => undefined,
  Date.now,
  undefined,
  {
    priority: () => 0,
    modelConfigured: () => false,
    async generate() {
      return blocked('synthetic');
    },
  },
);
attachConversationViews(db, jobs, formation, records);
properties.seal();

db.transaction(({ db }) => {
  const revision = workerData.baseline
    ? sql`'unavailable'`
    : sql`(SELECT CAST(revision AS TEXT) FROM view_read_fence WHERE id = 1)`;
  db.run(
    sql`CREATE TABLE fixture_rebuild_turn (position INTEGER, matched INTEGER, revision_before TEXT, revision_after TEXT, head_before INTEGER, head_after INTEGER)`,
  );
  const stepped = db
    .all(sql`PRAGMA table_info(conversation_replay)`)
    .some(({ name }) => name === 'work_progress');
  // The original replay advanced the projection between facts. The stepped
  // replay commits private progress while the serving position stays fixed.
  const event = stepped
    ? sql`AFTER UPDATE OF work_progress ON conversation_replay
      WHEN NEW.work_progress IS NOT NULL AND NEW.work_progress IS NOT OLD.work_progress`
    : sql`AFTER UPDATE ON conversation_projection_generation
      WHEN NEW.position > OLD.position`;
  db.run(sql`
    CREATE TRIGGER fixture_identical_during_rebuild
    ${event} AND NEW.position < (SELECT MAX(sequence) FROM conversation_history)
    BEGIN
      INSERT INTO fixture_rebuild_turn SELECT NEW.position, 0, ${revision}, '', change_log_head, 0
        FROM meta WHERE id = 1;
      UPDATE conversation_projected_rows SET born = born, explanations = explanations
        WHERE viewer = NEW.viewer AND address = (SELECT address FROM conversation_projected_rows WHERE viewer = NEW.viewer ORDER BY address LIMIT 1);
      UPDATE fixture_rebuild_turn SET matched = changes(), revision_after = ${revision},
        head_after = (SELECT change_log_head FROM meta) WHERE rowid = last_insert_rowid();
    END
  `);
});
jobs.start();

// The no-op ledger events deliberately leave the public log head unchanged.
// Route them in their transaction so the fixture still proves coverage at P.
const route = workerData.baseline
  ? undefined
  : (
      await import('../../../../packages/conversations/dist/identity/routing.js')
    ).routeOperation;
const access = JSON.stringify({
  access: [
    {
      viewer: 'UFIXTURE',
      key: JSON.stringify(['synthetic-rebuild', 'C000']),
      visible: true,
    },
  ],
});
let serial = 0;
function trigger() {
  maxHoldMs = 0;
  maxWaitMs = 0;
  terminalHoldMs = undefined;
  targetPosition = undefined;
  targetPosition = db.transaction((tx) => {
    tx.db.run(sql`DELETE FROM fixture_rebuild_turn`);
    // Multiple facts let the original implementation publish a nonterminal
    // prefix and give the stepped implementation real rebuild work.
    for (let i = 0; i < 3; i++) {
      const n = ++serial;
      const operation = tx.db.get(sql`
        INSERT INTO conversation_history (id, time, log_position, kind, reason, affected, support, delta)
        VALUES (${'fixture-noop-' + n}, ${Date.now()}, ${-n}, 'visibility', 'fixture no-op access', '[]', '[]', ${access})
        RETURNING sequence, id, kind
      `);
      route?.(tx, { ...operation, delta: JSON.parse(access) });
    }
    jobs.enqueue(tx, {
      type: 'conversations.refresh',
      key: 'conversations.refresh:installation',
      payload: {},
    });
    return tx.db.get(
      sql`SELECT MAX(sequence) AS head FROM conversation_history`,
    ).head;
  });
  return targetPosition;
}
function progress() {
  return db.read((db) => ({
    position: position(db),
    turns: db.all(sql`SELECT * FROM fixture_rebuild_turn ORDER BY rowid`),
    maxHoldMs,
    maxWaitMs,
    terminalHoldMs,
  }));
}
parentPort.on('message', async ({ id, op }) => {
  try {
    let result;
    if (op === 'trigger') result = trigger();
    else if (op === 'progress') result = progress();
    else if (op === 'stop') {
      await jobs.stop();
      db.close();
    } else throw new Error('Unknown fixture command');
    parentPort.postMessage({ id, result });
    if (op === 'stop') parentPort.close();
  } catch (error) {
    parentPort.postMessage({ id, error: String(error) });
  }
});
parentPort.postMessage({ ready: true });
