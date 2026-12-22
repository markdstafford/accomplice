// Chooses how many days of history the first Slack import reads.
//   node tools/reingestion/set-depth.mjs <profile folder> <days>
// Run it before connecting Slack. The import fixes its depth when it starts.
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect } from './service.mjs';

const [profile, days] = process.argv.slice(2);
if (!profile || !/^\d+$/.test(days ?? '') || Number(days) < 30) {
  console.error(
    'Usage: node tools/reingestion/set-depth.mjs <profile folder> <days, at least 30>',
  );
  process.exit(1);
}
const started = () => {
  const db = new DatabaseSync(join(profile, 'accomplice.sqlite'), {
    readOnly: true,
    timeout: 5000,
  });
  try {
    return db.prepare('SELECT depth FROM slack_history_run').get();
  } finally {
    db.close();
  }
};
const run = started();
if (run) {
  console.error(
    `Slack is already connected and the import is fixed at ${run.depth} days. Start again with a new profile folder to change it.`,
  );
  process.exit(1);
}
const request = await connect(profile);
await request('/v1/config/slack/backfillDays', 'PUT', { value: Number(days) });
const saved = await request('/v1/config/slack/backfillDays').catch(
  () => undefined,
);
console.log(`Import depth set to ${saved?.value ?? days} days.`);
