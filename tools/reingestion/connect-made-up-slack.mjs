// Rehearsal only: connects the made-up Slack workspace.
//   node tools/reingestion/connect-made-up-slack.mjs <rehearsal profile folder>
import { madeUpTokens } from './made-up-slack.mjs';
import { connect, rehearsalOf } from './service.mjs';

const [profile] = process.argv.slice(2);
if (!profile || !rehearsalOf(profile)) {
  console.error(
    'This is not a rehearsal profile. Connect real Slack in the app instead.',
  );
  process.exit(1);
}
const request = await connect(profile);
const result = await request('/v1/sources/slack/tokens', 'POST', madeUpTokens);
if (result.outcome !== 'connected') {
  console.error('Not connected: ' + result.outcome);
  process.exit(1);
}
console.log('Connected to the made-up workspace. The import has started.');
