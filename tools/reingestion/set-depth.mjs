// Set the first Slack import depth before connecting.
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { connect, connectInstalled, installedProfile } from './service.mjs';

class DepthError extends Error {}

function checkFirstImport(profile) {
  try {
    const db = new DatabaseSync(join(profile, 'accomplice.sqlite'), {
      readOnly: true,
      timeout: 5000,
    });
    try {
      // A single statement gives both checks the same read snapshot.
      return db
        .prepare(
          `SELECT
        EXISTS(SELECT 1 FROM sources WHERE kind = 'slack' AND status = 'connected') AS connected,
        EXISTS(SELECT 1 FROM slack_history_run) AS started`,
        )
        .get();
    } finally {
      db.close();
    }
  } catch {
    throw new DepthError('Could not verify Slack connection and import state.');
  }
}

export async function setDepth(
  args,
  {
    installedTarget = () => ({
      profile: installedProfile(),
      connect: connectInstalled,
    }),
    connectProfile = connect,
  } = {},
) {
  const [target, input] = args;
  const days = Number(input);
  if (
    args.length !== 2 ||
    !target ||
    !/^\d+$/.test(input ?? '') ||
    !Number.isSafeInteger(days) ||
    days < 30
  )
    throw new DepthError(
      'Usage: node tools/reingestion/set-depth.mjs <profile folder | --installed> <days, at least 30>',
    );

  const { profile, connect: open } =
    target === '--installed'
      ? installedTarget()
      : { profile: target, connect: () => connectProfile(target) };
  const state = checkFirstImport(profile);
  if (state.started || state.connected)
    throw new DepthError(
      'Slack is connected or its first import has already started. The depth was not changed.',
    );

  let request;
  try {
    request = await open();
  } catch {
    throw new DepthError(
      'Could not authenticate to a ready local Accomplice service.',
    );
  }
  try {
    await request('/v1/config/slack/backfillDays', 'PUT', { value: days });
  } catch {
    throw new DepthError('Could not set the local Slack import depth.');
  }
  try {
    const namespace = await request('/v1/config/slack');
    const saved = namespace?.records?.filter(
      (record) => record.namespace === 'slack' && record.key === 'backfillDays',
    );
    if (
      namespace?.namespace === 'slack' &&
      saved?.length === 1 &&
      saved[0].value === days
    )
      return days;
  } catch {
    // Report only the typed readback failure, not a raw response or credential.
  }
  throw new DepthError('The saved import depth could not be verified.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const days = await setDepth(process.argv.slice(2));
    console.log(`Import depth set to ${days} days.`);
  } catch (error) {
    // Fetch/Keychain internals should never print a request or credentials.
    console.error(
      error instanceof DepthError
        ? error.message
        : 'Could not set the local Slack import depth.',
    );
    process.exitCode = 1;
  }
}
