// Prints counts about one profile. Read-only, and safe while the service runs.
//   node tools/reingestion/report.mjs <profile folder>
// It never prints message text, names or identifiers.
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [folder, phase] = process.argv.slice(2);
const file = folder && join(folder, 'accomplice.sqlite');
if (!file || !existsSync(file)) {
  console.error(
    'Usage: node tools/reingestion/report.mjs <profile folder>\nThere is no accomplice.sqlite in that folder.',
  );
  process.exit(1);
}
const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
const has = (table) =>
  !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
    .get(table);
const one = (sql) => Object.values(db.prepare(sql).get() ?? { none: null })[0];
const line = (label, value) => console.log(label.padEnd(46) + value);
const size = (path) => (existsSync(path) ? statSync(path).size : 0);
const mb = (bytes) => (bytes / 1e6).toFixed(1) + ' MB';

if (!has('source_message_bodies')) {
  console.log(
    'This profile was saved before clean versions existed. Every message in it needs a new import.',
  );
  line(
    'Import depth setting (days)',
    one(
      "SELECT value_json FROM config_records WHERE namespace='slack' AND key='backfillDays'",
    ) ?? '30 (default)',
  );
  process.exit(0);
}
db.exec('BEGIN');
const run =
  has('slack_history_run') &&
  db.prepare('SELECT id, phase, depth FROM slack_history_run').get();
const pending = one(
  "SELECT count(*) FROM slack_history_page WHERE state='pending'",
);
const limits = one('SELECT count(*) FROM slack_history_limit');
const kept =
  'FROM source_messages m LEFT JOIN source_message_bodies b ON b.message_id=m.id WHERE NOT m.deleted AND NOT m.original_missing';
const total = one('SELECT count(*) ' + kept);
const missing = one(`SELECT count(*) ${kept} AND b.message_id IS NULL`);
const blank = one(`SELECT count(*) ${kept} AND trim(b.markdown)=''`);
const paid = one(
  "SELECT count(*) FROM ai_usage WHERE task!='embedding' OR endpoint_id IS NOT NULL",
);
const calls = one('SELECT count(*) FROM ai_subscription_calls');
const keys = one('SELECT count(*) FROM ai_credentials');
const signIns = one(
  "SELECT count(*) FROM ai_connections WHERE endpoint_id IS NULL AND state!='disconnected'",
);
const generated = one('SELECT count(*) FROM attention_asks');
const written = one(
  "SELECT count(*) FROM property_provenance WHERE origin='model'",
);

console.log('IMPORT');
line(
  'Status',
  !run
    ? 'not started (Slack is not connected)'
    : run.phase === 'done'
      ? 'finished'
      : 'still running: ' + run.phase,
);
line('Depth (days)', run ? run.depth : 'not fixed until Slack connects');
line('Slack reads still waiting', pending);
line('Gaps Slack would not fill', limits);
console.log('\nMESSAGES');
line('Messages kept', total);
line('With a clean version', total - missing);
line('WITHOUT a clean version (want 0)', missing);
line('Clean but blank (no text)', blank);
line(
  'Deleted in Slack',
  one('SELECT count(*) FROM source_messages WHERE deleted'),
);
line(
  'Known only from a reply (no original)',
  one(
    'SELECT count(*) FROM source_messages WHERE original_missing AND NOT deleted',
  ),
);
line(
  'Oldest message',
  (() => {
    const at = one(
      'SELECT min(source_time_ms) FROM source_messages WHERE NOT deleted',
    );
    return at ? new Date(at).toISOString().slice(0, 10) : 'none';
  })(),
);
console.log('\nAI (want 0 on every line)');
line('AI keys saved', keys);
line('Claude Team sign-ins', signIns);
line('Claude Team calls', calls);
line('Paid model calls', paid);
line('Asks written by a model', generated);
line('Titles, summaries and other model values', written);
if (phase) {
  if (!['startup', 'rebuild', 'promotion', 'downstream'].includes(phase))
    throw new Error('Expected startup, rebuild, promotion, or downstream');
  const counts = (query) => db.prepare(query).all();
  console.log('\nRECIPE SNAPSHOT ' + phase);
  console.log(
    JSON.stringify({
      vectors: counts(`SELECT s.status, e.input_kind,
      CASE e.input_kind WHEN 'unit' THEN r.settings ->> '$.unitRecipeId' ELSE r.settings ->> '$.topicRecipeId' END AS recipe,
      count(*) AS covered, sum(e.has_vector) AS vectors
      FROM embedding_entries e JOIN ai_profile_revisions r ON r.id = e.profile_revision_id
      JOIN embedding_spaces s ON s.id = e.space_id GROUP BY s.status, e.input_kind, recipe`),
      grouping: counts(
        `SELECT prompt_version AS recipe, count(*) AS judgments FROM conversation_grouping_judgments GROUP BY prompt_version`,
      ),
      topic:
        counts(`SELECT coalesce(basis ->> '$.provenance.recipe', 'historical') AS recipe, count(*) AS bases
      FROM personal_topic_bases WHERE origin_key = 'model' GROUP BY recipe`),
      properties:
        counts(`SELECT details ->> '$.task' AS task, details ->> '$.promptVersion' AS recipe,
      count(*) AS values_written FROM property_provenance WHERE origin = 'model' GROUP BY task, recipe`),
      paid: counts(
        `SELECT task, count(*) AS calls FROM ai_usage WHERE task != 'embedding' OR endpoint_id IS NOT NULL GROUP BY task`,
      ),
      subscriptionCalls: calls,
    }),
  );
}
console.log('\nSIZE');
line('Database', mb(size(file)));
line('Waiting to be folded in (-wal)', mb(size(file + '-wal')));
db.exec('COMMIT');
db.close();
const ok =
  run?.phase === 'done' &&
  !pending &&
  !missing &&
  total > 0 &&
  !(keys + signIns + calls + paid + generated + written);
console.log(
  '\n' +
    (ok
      ? 'PASS: the import finished, every message has a clean version, and AI stayed off.'
      : 'NOT YET: see the lines above.'),
);
