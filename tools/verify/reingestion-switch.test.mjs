import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Every system command is a stand-in on PATH, and HOME is a new folder, so this
// never reaches the account's launch agent, Keychain, port or profiles.
const label = 'com.accomplice.service.dev';
const source = fileURLToPath(
  new URL('../reingestion/switch.sh', import.meta.url),
);
const skip =
  process.platform !== 'darwin' && 'reads property lists with macOS tools';

const plist = (data, entry) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>ProgramArguments</key><array><string>node</string><string>${entry}</string></array>
<key>EnvironmentVariables</key><dict>
<key>ACCOMPLICE_DATA_DIR</key><string>${data}</string>
<key>ACCOMPLICE_PORT</key><string>43999</string></dict></dict></plist>`;

function setUp(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'switch-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text = '', mode = 0o600) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text, { mode });
    chmodSync(join(root, path), mode);
    return join(root, path);
  };
  const agent = join(root, 'home/Library/LaunchAgents', label + '.plist');
  const old = join(root, 'home/Library/Application Support/Accomplice-old one');
  put(
    'home/Library/Application Support/Accomplice-old one/accomplice.sqlite',
    'old data',
  );
  put(
    'home/Library/Application Support/Accomplice-old one/models/a.gguf',
    'model',
  );
  const entry = put('old-build/apps/service/dist/development.js');
  put(`home/Library/LaunchAgents/${label}.plist`, plist(old, entry));
  mkdirSync(join(root, 'old-build/packages'));
  put('new-build/apps/service/dist/development.js');
  put('new-build/.node-version', process.versions.node);
  put('old-build/.node-version', process.versions.node);
  mkdirSync(join(root, 'new-build/tools/reingestion'), { recursive: true });
  cpSync(source, join(root, 'new-build/tools/reingestion/switch.sh'));
  put('state/pid', '1');
  put('state/free', '100');
  put('state/commit', 'abc1234');
  put('state/n', '1');
  const stub = (name, body) =>
    put('bin/' + name, '#!/bin/bash\nS="' + root + '/state"\n' + body, 0o700);
  stub(
    'launchctl',
    `echo "$*" >>"$S/calls"
case "$1" in
  print) [[ -s "$S/pid" ]] && printf '\\tpid = %s\\n' "$(cat "$S/pid")" ;;
  kill | bootout) : >"$S/pid" ;;
  bootstrap) [[ ! -f "$S/refuse" ]] && "$S/../bin/serve" "${old}" ;;
esac`,
  );
  // A start gets a new process number, and says it is ready unless told not to.
  stub(
    'serve',
    `N=$(( $(cat "$S/n") + 1 )); echo $N >"$S/n"; echo $N >"$S/pid"
[[ -f "$S/silent" ]] || echo '{"level":30,"pid":'$N',"msg":"service ready"}' >>"$1/service.log"
for ((i = 0; i < 1500; i++)); do echo '{"level":20,"pid":'$N',"msg":"a busy start writes far more than a pipe can hold, all after the ready line"}'; done >>"$1/service.log"`,
  );
  stub('lsof', 'cat "$S/port" 2>/dev/null; true');
  stub('git', 'cat "$S/commit"');
  stub('cargo-tauri', 'true');
  stub('fnm', 'true');
  stub('cargo', 'true');
  stub('sleep', 'true');
  stub('df', 'echo header; echo "disk 1 1 $(cat "$S/free")"');
  stub(
    'node',
    `if [[ "$1" == --version ]]; then echo v${process.versions.node}; else echo "node $*" >>"$S/calls"; fi`,
  );
  stub(
    'pnpm',
    `echo "pnpm $* in $PWD port $ACCOMPLICE_PORT" >>"$S/calls"
if [[ "$*" == *install-agent ]]; then
  if [[ -s "$S/fail" ]]; then read -r F <"$S/fail"; ((F > 1)) && echo $((F - 1)) >"$S/fail" || : >"$S/fail"; exit 1; fi
  touch "$ACCOMPLICE_DATA_DIR/accomplice.sqlite"; "$S/../bin/serve" "$ACCOMPLICE_DATA_DIR"
  sed -e "s|<string>${old}</string>|<string>$ACCOMPLICE_DATA_DIR</string>|" -e "s|${root}/old-build|${root}/new-build|" "${agent}" >"$S/plist"
  cp "$S/plist" "${agent}"
fi`,
  );
  const run = (...args) => {
    const { status, stdout, stderr } = spawnSync(
      '/bin/bash',
      [join(root, 'new-build/tools/reingestion/switch.sh'), ...args],
      {
        encoding: 'utf8',
        env: {
          HOME: join(root, 'home'),
          PATH: join(root, 'bin') + ':/usr/bin:/bin',
        },
      },
    );
    return { ok: status === 0, text: stdout + stderr };
  };
  const pass = (...args) => {
    const result = run(...args);
    assert.ok(result.ok, args.join(' ') + ': ' + result.text);
    return result.text;
  };
  const refuse = (pattern, ...args) => {
    const result = run(...args);
    assert.ok(!result.ok, args.join(' ') + ' should refuse');
    assert.match(result.text, pattern);
  };
  const read = (path) => readFileSync(join(root, path), 'utf8');
  return { root, agent, old, put, pass, refuse, read };
}

test(
  'switches to a new profile and back without losing the way back',
  { skip },
  (t) => {
    const { agent, old, pass, refuse, read, put } = setUp(t);
    const before = readFileSync(agent, 'utf8');
    refuse(/prepare/, 'start');
    assert.match(pass('prepare'), /Nothing has been stopped/);
    assert.equal(readFileSync(agent, 'utf8'), before);
    const chosen = read('home/accomplice-way-back/new-profile');
    assert.ok(!existsSync(chosen));
    refuse(/still running/, 'start');
    refuse(/not in use/, 'depth', '90');
    assert.match(pass('status'), /OLD profile[^]*running/);
    pass('stop');
    assert.match(pass('start'), /new profile is running/);
    assert.deepEqual(readdirSync(join(chosen, 'models')), ['a.gguf']);
    assert.match(pass('status'), /NEW profile/);
    // A second try, even days later, keeps both the saved agent and the folder.
    refuse(/already saved/, 'prepare');
    assert.equal(read(`home/accomplice-way-back/${label}.plist`), before);
    assert.equal(read('home/accomplice-way-back/new-profile'), chosen);
    refuse(/at least 30/, 'depth', '7');
    pass('depth', '90');
    assert.match(
      read('state/calls'),
      /set-depth\.mjs .*Accomplice-clean-\d+-\d+ 90/,
    );
    pass('app');
    assert.match(read('state/calls'), /mac:dev in .*new-build/);
    refuse(/still running/, 'go-back');
    pass('stop');
    assert.match(pass('go-back'), /old profile is running/);
    assert.equal(readFileSync(agent, 'utf8'), before);
    pass('app');
    assert.match(read('state/calls'), /mac:dev in .*old-build/);
    assert.equal(
      readFileSync(join(old, 'accomplice.sqlite'), 'utf8'),
      'old data',
    );
    // And forward again, into the same new folder.
    pass('stop');
    pass('start');
    assert.equal(readFileSync(agent, 'utf8').includes(chosen), true);
    // Another process on the port is never fought over.
    pass('stop');
    put('state/port', '77');
    refuse(/process 77/, 'start');
    refuse(/process 77/, 'go-back');
  },
);

test(
  'starting over keeps the earlier folder and the way back',
  { skip },
  (t) => {
    const { pass, refuse, read } = setUp(t);
    pass('prepare');
    const first = read('home/accomplice-way-back/new-profile');
    pass('stop');
    assert.match(pass('start-over'), /already chosen/);
    assert.equal(read('home/accomplice-way-back/new-profile'), first);
    pass('start');
    pass('stop');
    // Folder names are to the second.
    spawnSync('/bin/sleep', ['1.1']);
    pass('start-over');
    const second = read('home/accomplice-way-back/new-profile');
    assert.notEqual(second, first);
    assert.ok(existsSync(first));
    assert.ok(!existsSync(second));
    assert.match(pass('start'), /new profile is running/);
    assert.ok(existsSync(second));
  },
);

test(
  'refuses before changing anything when something is missing',
  { skip },
  (t) => {
    const { pass, put, refuse, root, agent, old } = setUp(t);
    put('state/free', '3');
    refuse(/Only 3 GB free/, 'prepare');
    put('state/free', '100');
    put(
      `home/Library/LaunchAgents/${label}.plist`,
      plist(old, join(root, 'new-build/apps/service/dist/development.js')),
    );
    refuse(/separate one/, 'prepare');
    assert.ok(!existsSync(join(root, 'home/accomplice-way-back')));
    put(
      `home/Library/LaunchAgents/${label}.plist`,
      plist(old, join(root, 'old-build/apps/service/dist/development.js')),
    );
    pass('prepare');
    pass('stop');
    put('state/refuse');
    refuse(/restart the Mac/, 'go-back');
    assert.match(readFileSync(agent, 'utf8'), /Accomplice-old one/);
  },
);

test('says so when a profile does not become ready', { skip }, (t) => {
  const { pass, put, refuse, old } = setUp(t);
  pass('prepare');
  pass('stop');
  // An earlier process was ready; this one is not.
  put(
    'home/Library/Application Support/Accomplice-old one/service.log',
    '{"pid":1,"msg":"service ready"}\n',
  );
  put('state/silent');
  refuse(/did not become ready/, 'start');
  pass('stop');
  refuse(/old profile did not become ready/, 'go-back');
  assert.ok(existsSync(join(old, 'accomplice.sqlite')));
});

test('retries the launch agent, then gives up safely', { skip }, (t) => {
  const { pass, put, refuse } = setUp(t);
  pass('prepare');
  pass('stop');
  put('state/fail', '3\n');
  refuse(/could not be installed/, 'start');
  put('state/fail', '2\n');
  assert.match(pass('start'), /new profile is running/);
});

test('never opens the old profile with a changed build', { skip }, (t) => {
  const { agent, pass, put, refuse } = setUp(t);
  pass('prepare');
  pass('stop');
  pass('start');
  pass('stop');
  const before = readFileSync(agent, 'utf8');
  put('state/commit', 'fff9999');
  refuse(/changed\. Put it back to commit abc1234/, 'go-back');
  assert.equal(readFileSync(agent, 'utf8'), before);
  put('state/commit', 'abc1234');
  // The right commit with other built files is refused too.
  put('old-build/apps/service/dist/development.js', 'newer');
  refuse(/changed\. Put it back/, 'go-back');
  put('old-build/apps/service/dist/development.js');
  pass('go-back');
});
