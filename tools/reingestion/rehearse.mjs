// Runs the real, built service on a made-up Slack workspace in a folder of its own.
//   node tools/reingestion/rehearse.mjs <folder> [--messages N] [--places N]
// See context-agent/wiki/clean-reingestion.md. It never uses the account's
// Accomplice folder, lock, launch agent, Keychain, port or network.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { madeUpSlack, madeUpWorkspace } from './made-up-slack.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    messages: { type: 'string' },
    places: { type: 'string' },
    'one-conversation': { type: 'boolean' },
    stop: { type: 'boolean' },
    'emoji-pictures': { type: 'boolean' },
  },
});
const stop = (message) => {
  console.error(message);
  process.exit(1);
};
if (positionals.length !== 1)
  stop(
    'Usage: node tools/reingestion/rehearse.mjs <folder> [--messages N] [--places N] [--one-conversation] [--emoji-pictures]\n       node tools/reingestion/rehearse.mjs <folder> --stop',
  );
const root = resolve(positionals[0]);
const marker = join(root, 'rehearsal.json');
const running = (pid) =>
  spawnSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], {
    encoding: 'utf8',
  }).stdout.includes('rehearse.mjs');
if (values.stop) {
  if (!existsSync(marker)) stop('That folder is not a rehearsal.');
  const { pid } = JSON.parse(readFileSync(marker, 'utf8'));
  if (!running(pid)) stop('That rehearsal is not running.');
  process.kill(pid, 'SIGINT');
  for (let n = 0; n < 300 && running(pid); n++)
    await new Promise((done) => setTimeout(done, 100));
  if (running(pid)) stop('It is still stopping. Wait and check again.');
  console.log('Stopped.');
  process.exit(0);
}
mkdirSync(root, { recursive: true, mode: 0o700 });
if ((realpathSync(root) + sep).startsWith(join(homedir(), 'Library') + sep))
  stop('Choose a folder outside ~/Library. Real profiles live there.');
const again = existsSync(marker);
if (!again && readdirSync(root).length)
  stop('That folder is not empty and is not a rehearsal. Choose a new folder.');
if (again && running(JSON.parse(readFileSync(marker, 'utf8')).pid))
  stop('That rehearsal is already running.');
const port = await new Promise((done, fail) => {
  const probe = createServer()
    .once('error', fail)
    .listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
});
const saved = again
  ? JSON.parse(readFileSync(marker, 'utf8'))
  : {
      now: Date.now(),
      messages: Number(values.messages ?? 400),
      places: Number(values.places ?? 4),
      oneConversation: values['one-conversation'] ?? false,
      bearer: randomBytes(32).toString('base64url'),
    };
if (again && Object.keys(values).length)
  stop('This rehearsal exists. Its size cannot change; choose a new folder.');
if (!Number.isInteger(saved.messages) || !Number.isInteger(saved.places))
  stop('--messages and --places must be whole numbers.');
Object.assign(saved, { port, pid: process.pid });
writeFileSync(marker, JSON.stringify(saved, null, 2), { mode: 0o600 });
chmodSync(marker, 0o600);

// Values here are made up. Files keep them across a restart, as the Keychain would.
class FileSecrets {
  constructor(name) {
    this.root = join(root, name);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }
  async get(key) {
    const path = join(this.root, encodeURIComponent(key));
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  }
  async has(key) {
    return (await this.get(key)) !== undefined;
  }
  async set(key, value) {
    writeFileSync(join(this.root, encodeURIComponent(key)), value, {
      mode: 0o600,
    });
  }
  async delete(key) {
    rmSync(join(this.root, encodeURIComponent(key)), { force: true });
  }
}

for (const key of Object.keys(process.env))
  if (key.startsWith('ACCOMPLICE_')) delete process.env[key];
Object.assign(process.env, {
  ACCOMPLICE_DATA_DIR: join(root, 'profile'),
  ACCOMPLICE_PORT: String(port),
});
let refused = 0;
globalThis.fetch = async () => {
  refused++;
  throw new Error('A rehearsal has no network');
};

const load = (path) =>
  import(new URL('../../' + path, import.meta.url).href).catch(() =>
    stop('Build the service first: pnpm nx run @accomplice/service:build'),
  );
const { boot } = await load('apps/service/dist/boot.js');
const { createLiveSocket, createSlackValidator } = await load(
  'packages/source-slack/dist/index.js',
);
const { requiredUserScopes } = await load(
  'packages/source-slack/dist/manifest.js',
);
const { LOCAL_ACCESS_ITEM } = await load('packages/store/dist/index.js');
const slack = madeUpSlack(madeUpWorkspace(saved), {
  scopes: values['emoji-pictures']
    ? [...requiredUserScopes, 'emoji:read']
    : requiredUserScopes,
});
const secrets = new FileSecrets('secrets');
await secrets.set(LOCAL_ACCESS_ITEM, saved.bearer);

console.log(
  `Rehearsal service on http://127.0.0.1:${port}\nProfile: ${join(root, 'profile')}\nPress Control-C to stop it.`,
);
process.exitCode = await boot('development', {
  accountHome: join(root, 'account'),
  secrets,
  secretSlots: new FileSecrets('slots'),
  slackFetch: slack.fetch,
  slackPictureFixture: slack.picture,
  slackSocket: createLiveSocket(slack.fetch, slack.wire),
  slackValidator: createSlackValidator({
    fetch: slack.fetch,
    probe: slack.probe,
  }),
  aiFetch: globalThis.fetch,
  claudeRuntime: {
    inspect: async () => null,
    prepare: async () => {
      refused++;
      return null;
    },
  },
});
const { user, system } = process.cpuUsage();
console.log(
  JSON.stringify({
    slackCalls: slack.calls,
    refusedNetworkOrModelCalls: refused,
    cpuSeconds: (user + system) / 1e6,
  }),
);
