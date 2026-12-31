import console from 'node:console';
import process from 'node:process';
// Stand-ins for installed.sh, so a test or a rehearsal never reaches this account's
// Applications folder, launch jobs, Keychain, port or data.
//   node tools/verify/reingestion-installed.test-support.mjs <new empty folder>
// builds one to practice in, and prints how to use it. Nothing in it is real.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  constants,
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, URL } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const dev = 'com.accomplice.service.dev';
const jobPlist =
  'Contents/Library/LaunchAgents/com.accomplice.service.installed.plist';
const aiSettings =
  'CREATE TABLE IF NOT EXISTS ai_language_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL); INSERT OR IGNORE INTO ai_language_settings VALUES (1, 0)';

const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>${body}</dict></plist>`;

// CI gives its checks a made-up HOME, which homedir() would return.
export const realHome = userInfo().homedir;
// Everything the scripts may start besides the stand-ins. A command that isn't here
// fails, so a new one can't reach the real Mac because it has no stand-in yet.
// This list alone keeps launch jobs safe: the sandbox's other rules don't stop a
// program from talking to launchd. Never add one that can.
const programs = [
  ...['bash', 'sh', 'cat', 'chmod', 'cp', 'date', 'echo', 'ln', 'ls', 'mkdir'],
  ...['mv', 'ps', 'rm', 'rmdir', 'sleep'],
].map((name) => '/bin/' + name);
for (const name of [
  ...['awk', 'basename', 'bsdtar', 'cmp', 'cut', 'dirname', 'ditto', 'env'],
  ...[
    'find',
    'grep',
    'head',
    'id',
    'mktemp',
    'perl',
    'sed',
    'seq',
    'sort',
    'sqlite3',
  ],
  ...[
    'stat',
    'sw_vers',
    'tail',
    'tar',
    'tee',
    'touch',
    'tr',
    'true',
    'wc',
    'xargs',
  ],
])
  programs.push('/usr/bin/' + name);
programs.push('/usr/libexec/PlistBuddy');

/**
 * Runs a command that can only change files in this folder and start the programs
 * above. macOS refuses it the network, signals to other processes, system services such
 * as the Keychain's, and the contents of the real home and Applications folders.
 * CI runs these tests on the Mac that has the real app.
 */
export function confined(root, file, args) {
  const paths = (kind, names) =>
    names.map((name) => `(${kind} ${JSON.stringify(name)})`).join(' ');
  const inside = paths('subpath', [realpathSync(root)]);
  const profile = `(version 1)
(allow default)
(deny network*)
(deny mach-lookup)
(deny mach-register)
(deny signal)
(allow signal (target same-sandbox))
(deny file-write*)
(allow file-write* ${inside} (literal "/dev/null") (subpath "/dev/fd"))
(deny file-read-data ${paths('subpath', [realpathSync(realHome), '/Applications'])})
(allow file-read-data ${inside})
(deny process-exec*)
(allow process-exec* ${inside} ${paths('literal', programs)})`;
  return ['/usr/bin/sandbox-exec', ['-p', profile, file, ...args]];
}

export function database(folder, note) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(folder, 'accomplice.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS made_up (note TEXT)');
  db.exec(aiSettings);
  db.prepare('INSERT INTO made_up VALUES (?)').run(note);
  db.close();
}

export function notes(folder) {
  const db = new DatabaseSync(join(folder, 'accomplice.sqlite'), {
    readOnly: true,
  });
  try {
    return db
      .prepare('SELECT note FROM made_up')
      .all()
      .map((row) => row.note);
  } finally {
    db.close();
  }
}

export function practice(folder) {
  const root = realpathSync(folder);
  const put = (path, text = '', mode = 0o600) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, text, { mode });
    chmodSync(file, mode);
    return file;
  };
  const home = join(root, 'home');
  const profiles = join(home, 'Library/Application Support');
  const data = join(profiles, 'Accomplice');
  const devData = join(profiles, 'Accomplice-dev one');
  const app = join(root, 'Applications/Accomplice.app');
  // Each script names a real folder once. Without that line the copy would use the real one.
  const copy = (name, folders) => {
    let text = readFileSync(join(repo, 'tools/reingestion', name), 'utf8');
    if (name === 'installed.sh') {
      text = text
        .replace(
          'PORT=43127',
          'PORT=43127\n' +
            'sleep() { if [[ -e "$HOME/../state/clock" ]]; then SECONDS=$((SECONDS + 5)); else command sleep "$@"; fi; }',
        )
        .replace(
          '\nrecord() {',
          '\nrecord() {\n' +
            '  persist_record "$@" || return $?\n' +
            '  if [[ -f "$HOME/../state/cut-retirement" && -f "$HOME/../state/retiring" && "$(basename "$1")" == "$(cat "$HOME/../state/cut-retirement")" ]]; then\n' +
            '    rm "$HOME/../state/cut-retirement"; echo "cut after retirement pointer"; exit 1\n' +
            '  fi\n' +
            '}\npersist_record() {',
        )
        .replace(
          '\nrecord() {',
          '\nmv() {\n' +
            '  command mv "$@" || return $?\n' +
            '  if [[ "${2:-}" == */finished.json && -f "$HOME/../state/retiring" && -f "$HOME/../state/cut-retirement" && "$(cat "$HOME/../state/cut-retirement")" == finished.json ]]; then\n' +
            '    rm "$HOME/../state/cut-retirement"; echo "cut after retirement archive"; exit 1\n' +
            '  fi\n' +
            '}\nrecord() {',
        );
    }
    for (const [variable, real] of folders) {
      const line = `\n${variable}=${real}\n`;
      if (!text.includes(line)) throw new Error(`${name} has no ${variable}`);
      text = text.replace(line, `\n${variable}='${root}${real}'\n`);
    }
    return put('checkout/tools/reingestion/' + name, text, 0o700);
  };
  const script = copy('installed.sh', [['APPS', '/Applications']]);
  for (const name of ['numbered.sh', 'numbered-files.mjs', 'release-files.mjs'])
    put(
      'checkout/tools/reingestion/' + name,
      readFileSync(join(repo, 'tools/reingestion', name)),
    );
  put(
    'checkout/tools/mac/release-version.mjs',
    readFileSync(join(repo, 'tools/mac/release-version.mjs')),
  );
  const spare = copy('spare-account.sh', [
    ['APPS', '/Applications'],
    ['SHARED', '/Users/Shared'],
  ]);
  mkdirSync(join(root, 'Users/Shared'), { recursive: true });
  put('checkout/.node-version', process.versions.node);
  database(data, 'original');
  put(
    'home/Library/Application Support/Accomplice/background-service.json',
    '{"version":1,"intent":"maintenance-hold"}',
  );
  put('home/Library/Application Support/Accomplice/models/a.gguf', 'model');
  database(devData, 'development');
  put(
    `home/Library/LaunchAgents/${dev}.plist`,
    plist(
      `<key>EnvironmentVariables</key><dict><key>ACCOMPLICE_DATA_DIR</key><string>${devData}</string></dict>`,
    ),
  );
  put('state/dev', '101');
  put('state/n', '200');
  put('state/free', '30');
  // Node resolves --require from the fixture cwd, not from state/device.cjs.
  // End its package-scope search here, inside the sandbox.
  put('package.json', '{}');
  put(
    'state/device.cjs',
    `const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const stat = fs.lstatSync;
const device = fs.readFileSync(${JSON.stringify(join(root, 'state/device'))}, 'utf8');
fs.lstatSync = (path, options) => {
  const result = stat(path, options);
  if (!result) return result;
  if (typeof path === 'string' && path.startsWith(${JSON.stringify(profiles + '/')}))
    result.dev = options?.bigint ? BigInt(device) : Number(device);
  return result;
};
syncBuiltinESMExports();`,
  );

  const bash = (body) => `#!/bin/bash
S='${root}/state'; H='${home}'; APP='${app}'
D="$H/Library/Application Support/Accomplice"; L="$H/Library/Logs/Accomplice"; M="$D-maintenance"
next() { N=$(( $(cat "$S/n") + 1 )); echo $N >"$S/n"; }
# Where an app is now, by its folder's inode, even if it was moved.
place() { local C; for C in "$APP" "$H"/accomplice-installed/*/* "$APP"/../.accomplice-*/bundle; do
  if [[ -d "$C" && "$(/usr/bin/stat -f %i "$C")" == "$1" ]]; then echo "$C"; return; fi; done; }
${body}`;
  const stub = (name, body) => put('bin/' + name, bash(body), 0o700);
  // Two jobs, each with a process number, and the settings macOS last loaded.
  stub(
    'launchctl',
    `case "$2" in *installed) F=job ;; *) F=dev ;; esac
[[ "$1" != kill ]] || case "$3" in *installed) F=job ;; *) F=dev ;; esac
case "$1" in
  print) [[ -e "$S/$F" ]] || exit 113
    if [[ $F == dev ]]; then
      if [[ -s "$S/$F" ]]; then printf '\\tpid = %s\\n' "$(cat "$S/$F")"
      else printf '\\tstate = not running\\n'; fi
      exit 0
    fi
    printf '%s = {\\n\\tpath = (submitted by smd.92)\\n\\ttype = Submitted\\n\\tmanaged_by = com.apple.xpc.ServiceManagement\\n' "$2"
    printf '\\tprogram identifier = Contents/Resources/service/bin/node (mode: 2)\\n\\tparent bundle identifier = com.accomplice.mac\\n\\tBTM uuid = 8E8E0B45-2791-4F0E-A081-BF859FD0CA98\\n\\tasid = 100002\\n'
    if [[ -s "$S/job" ]]; then
      printf '\\tstate = running\\n\\tpid = %s\\n\\truns = 1\\n\\tlast exit code = (never exited)\\n\\tjob state = running\\n' "$(cat "$S/job")"
    else
      case "$(cat "$S/launch-refusal" 2>/dev/null)" in
        signing) printf '\\tstate = spawn scheduled\\n\\truns = 2\\n\\tlast exit reason = OS_REASON_CODESIGNING\\n\\tjob state = spawn failed\\n' ;;
        config) printf '\\tstate = spawn scheduled\\n\\truns = 3\\n\\tlast exit code = 78: EX_CONFIG\\n\\tjob state = spawn failed\\n' ;;
        crash) printf '\\tstate = spawn scheduled\\n\\truns = 3\\n\\tlast exit code = 1\\n\\tjob state = exited\\n' ;;
        *) printf '\\tstate = not running\\n\\truns = 1\\n\\tlast exit code = 0\\n\\tjob state = exited\\n' ;;
      esac
    fi
    printf '\\tproperties = partial import | runatload | resolve program | needs LWCR update | has LWCR\\n'
    if [[ -f "$S/settings" ]]; then printf '\\targuments = {\\n\\t\\t%s\\n\\t}\\n' "$(cat "$S/settings")"; fi
    printf '}\\n' ;;
  kill) if [[ "$2" == SIGKILL ]]; then "$S/serve"; else : >"$S/$F"; fi ;;
  bootout) rm -f "$S/$F" ;;
  bootstrap) next; echo $N >"$S/dev"; echo '{"pid":'$N',"msg":"service ready"}' >>"${devData}/service.log" ;;
esac`,
  );
  stub(
    'hdiutil',
    `for M; do :; done
case "$1" in
  attach) tar x -f "$2" -C "$M" ;;
  detach) rm -rf "$2/Accomplice.app" ;;
  create) tar c -f "$M" -C "$3" Accomplice.app ;;
esac`,
  );
  stub(
    'codesign',
    `for F; do :; done
if [[ "$1" == --verify ]]; then [[ ! -e "$F/broken" ]]
elif [[ "$1" == --force ]]; then echo changed >"$F/version"
elif [[ -d "$F" ]]; then
  echo "Authority=Made up" >&2
  if [[ -f "$S/hash-$(cat "$F/version")" ]]; then echo "CDHash=$(cat "$S/hash-$(cat "$F/version")")" >&2
  else echo "CDHash=$(cat "$F/version")" >&2; fi
else echo "CDHash=$(cat "$F")" >&2; fi`,
  );
  // Which copy the job's process came from, wherever that copy is now.
  stub(
    'lsof',
    `[[ -s "$S/job" && ! -e "$S/hidden" ]] || exit 1
printf 'p%s\\nftxt\\nn/usr/lib/dyld\\nftxt\\nn%s/Contents/Resources/service/bin/node\\n' "$3" "$(place "$(cat "$S/ran")")"`,
  );
  stub('pgrep', '[[ -e "$S/open" ]]');
  stub('nc', '[[ -e "$S/port" || -s "$S/dev" || -s "$S/job" ]]');
  // The app registers its job the first time, and starts it unless it's on hold.
  stub(
    'open',
    `echo "(The made-up Accomplice window opens.)"
[[ -d "$APP" ]] || exit 0
rm -f "$S/follows"
if [[ ! -e "$S/job" ]]; then restart-mac >/dev/null
elif [[ ! -s "$S/job" && ! -e "$M/pending.json" && ! -e "$H/accomplice-installed/updating" ]] && ! grep -q hold "$D/background-service.json" 2>/dev/null; then "$S/serve"; fi`,
  );
  stub('df', 'echo header; echo "disk 1 1 $(cat "$S/free")"');
  stub('sleep', 'true');
  stub(
    'git',
    `case "$*" in rev-parse*) echo abc1234 ;; *archive*) tar c -C '${root}/checkout' tools ;; esac`,
  );
  stub('fnm', 'true');
  stub('node', `echo v${process.versions.node}`);
  stub(
    'security',
    `echo '  1) ${'A'.repeat(40)} "Made up"'; echo; echo '  Valid identities only'`,
  );
  stub(
    'pnpm',
    `echo "pnpm $* as $ACCOMPLICE_SIGN_IDENTITY stdin $([[ /dev/stdin -ef /dev/null ]] && echo /dev/null)" >>"$S/calls"
[[ "$1" != nx ]] || cp "$S/next.dmg" '${root}/checkout/tools/mac/dist/package/Accomplice.dmg'`,
  );
  mkdirSync(join(root, 'checkout/tools/mac/dist/package'), { recursive: true });
  // What a Mac restart does: loads every job again, with the settings now in the app.
  stub(
    'restart-mac',
    `rm -f "$S/job" "$S/dev"
[[ ! -f "$H/Library/LaunchAgents/${dev}.plist" ]] || launchctl bootstrap
[[ -d "$APP" ]] || exit 0
/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:3' "$APP/${jobPlist}" >"$S/settings"
: >"$S/job"
grep -q hold "$D/background-service.json" 2>/dev/null || "$S/serve"
echo "The made-up Mac restarted."`,
  );
  put(
    'state/serve',
    // A test puts a folder's inode in 'follows' to make macOS stay with that copy.
    bash(`next; mkdir -p "$D" "$L"; rm -f "$S/launch-refusal"; echo $N >"$S/job"
C="$APP"; [[ ! -e "$S/follows" ]] || C="$(place "$(cat "$S/follows")")"
# Like the real one, it opens only a database of its own version.
[[ -e "$D/schema" ]] || cp "$C/schema" "$D/schema"
if [[ -e "$D/browse-preparation.json" ]] || ! cmp -s "$C/schema" "$D/schema"; then
  echo '{}' >"$D/browse-preparation.json"; : >"$S/job"; exit 0; fi
/usr/bin/stat -f %i "$C" >"$S/ran"
[[ "$C" == "$APP" || ! -s "$D/accomplice.sqlite" ]] || /usr/bin/sqlite3 "$D/accomplice.sqlite" "INSERT INTO made_up VALUES ('from another copy')" 2>/dev/null || true
echo '{"pid":'$N',"msg":"service ready"}' >>"$L/service.log"
cp "$C/version" "$D/ran-version"
[[ -e "$D/accomplice.sqlite" ]] || /usr/bin/sqlite3 "$D/accomplice.sqlite" '${aiSettings}'`),
    0o700,
  );

  function makeApp(folder, version, helper, schema = 'one', release = '0.0.0') {
    const inside = (path, text, mode) => {
      const file = join(folder, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text, { mode });
    };
    inside('version', version);
    inside('schema', schema);
    inside(
      'Contents/Info.plist',
      plist(
        '<key>CFBundleVersion</key><string>0</string>' +
          '<key>CFBundleIdentifier</key><string>com.accomplice.mac</string>' +
          '<key>CFBundleExecutable</key><string>accomplice-mac</string>' +
          '<key>CFBundleShortVersionString</key><string>' +
          release +
          '</string>',
      ),
    );
    inside(
      jobPlist,
      plist(
        '<key>Label</key><string>com.accomplice.service.installed</string>' +
          '<key>BundleProgram</key><string>Contents/Resources/service/bin/node</string>' +
          '<key>ProgramArguments</key><array><string>node</string><string>a</string><string>b</string>' +
          `<string>${helper ? 'new' : 'old'} settings</string></array>`,
      ),
    );
    if (release !== '0.0.0') {
      for (const name of [
        'reingestion/installed.sh',
        'reingestion/numbered.sh',
        'reingestion/numbered-files.mjs',
        'reingestion/release-files.mjs',
        'mac/release-version.mjs',
      ]) {
        inside(
          'Contents/Resources/service/maintenance/tools/' + name,
          readFileSync(join(root, 'checkout/tools', name)),
          0o600,
        );
      }
    }
    inside(
      'Contents/Resources/service/app/package.json',
      JSON.stringify({ version: release }),
    );
    if (helper)
      inside('Contents/Resources/service/bin/keychain-helper', helper);
    inside(
      'Contents/Resources/service/bin/node',
      bash(`echo "$*" >>"$S/calls"
case "$*" in
  *"numbered-files.mjs "*)
    if [[ "$2" == verify && -e "$S/fail-saved-copy-after-quit" && ! -e "$S/open" ]]; then
      echo "The fixture saved copy no longer verifies." >&2
      exit 1
    fi
    if [[ -f "$S/device" ]]; then exec '${root}/fixture-node' --require "$S/device.cjs" "$@"; fi
    exec '${root}/fixture-node' "$@" ;;
  *"release-files.mjs check-release"*) exec '${root}/fixture-node' "$@" ;;
  *"prepare-browse-routing.js verify-ownership"*)
    [[ ! -s "$S/job" && ! -e "$S/writer-lock-busy" && ! -e "$S/fail-quiescence" ]] ;;
  *"prepare-browse-routing.js numbered-backup"*)
    [[ ! -e "$S/fail-backup" ]] || exit 1
    /usr/bin/sqlite3 "$D/accomplice.sqlite" ".backup '$4'" ;;
  *"prepare-browse-routing.js numbered-ai-off"*)
    /usr/bin/sqlite3 "$4" "UPDATE ai_language_settings SET enabled=0 WHERE id=1" ;;
  *"prepare-browse-routing.js numbered-floor"*) [[ ! -e "$S/fail-floor" ]] ;;
  *"release-files.mjs ai-off"*) [[ "$(/usr/bin/sqlite3 -readonly "$3" 'SELECT enabled FROM ai_language_settings WHERE id = 1')" == 0 ]] ;;
  *"release-files.mjs legacy-hold"*) grep -q '"version":1,"intent":"maintenance-hold"' "$3" ;;
  *"release-files.mjs ownership-available"*) [[ ! -e "$S/writer-lock-busy" ]] ;;
  *"release-files.mjs sync-tree"*)
    if [[ "$3" == "$H"/accomplice-installed/update-*/data.partial && -e "$S/fail-legacy-copy-sync" ]]; then exit 1; fi
    if [[ -x '${root}/fixture-node' ]]; then exec '${root}/fixture-node' "$@"; fi
    [[ -e "$3" ]] ;;
  *"release-files.mjs sync"*) [[ -e "$3" ]] ;;
  *input-type*) [[ -s "$S/job" ]] ;;
  *" 29") exit 1 ;;
  *) echo "Ran: \${*##*/}" ;;
esac`),
      0o700,
    );
    inside(
      'Contents/MacOS/accomplice-mac',
      bash(`I="$D/background-service.json"
pending_id() {
  "$HOME/../fixture-node" "$HOME/../checkout/tools/reingestion/numbered-files.mjs" read "$M/pending.json" id
}
refused_job() {
  local printed
  printed="$(launchctl print "gui/$(id -u)/com.accomplice.service.installed")" &&
    ! grep -q $'^\\tpid = ' <<<"$printed" &&
    grep -qx $'\\tstate = spawn scheduled' <<<"$printed" &&
    grep -qx $'\\tjob state = spawn failed' <<<"$printed"
}
if [[ "$1" == --release-version ]]; then echo '${release}'; exit; fi
case "$1" in
  maintenance-replay)
    [[ ! -e "$S/fail-replay-before-drain" ]] || { echo cut-before-drain; exit 1; }
    export ACCOMPLICE_TERMINAL_ENTRY="$2"
    exec /bin/bash "$(dirname "$0")/../Resources/service/maintenance/tools/reingestion/installed.sh" __numbered "$3" ;;
  maintenance-quit) [[ ! -e "$S/window-refuses" ]] || exit 1; rm -f "$S/open"; exit ;;
  maintenance-window-closed) [[ ! -e "$S/open" ]]; exit ;;
  maintenance-data-identity)
    # The fake volume UUID and inode persist even when the mount's dev changes.
    [[ -d "$2" && ! -L "$2" ]] || exit 1
    echo "abcdef0123456789abcdef0123456789:$(/usr/bin/stat -f %i "$2")"; exit ;;
  maintenance-exchange)
    # No fault is injected between these fixture moves. Native uses RENAME_SWAP.
    K=app; [[ "$2" != "$D" ]] || K=data
    [[ ! -e "$S/fail-exchange-$K" ]] || exit 1
    mv "$2" "$2.fake-swap"; mv "$3" "$2"; mv "$2.fake-swap" "$3"
    [[ ! -e "$S/interrupt-exchange-$K" ]] || exit 1
    exit ;;
esac
echo "$2" >>"$S/calls"
[[ ! -e "$S/fail-$2" ]] || { echo "$2 did not complete" >&2; exit 1; }
case "$2" in
  stop-for-replacement|stop-for-restore)
    [[ ! -e "$S/stop-no-receipt" ]] || exit 1
    if [[ "$2" == stop-for-restore && ! -s "$S/job" && -e "$S/launch-refusal" ]]; then refused_job || exit 1; fi
    echo '{"version":1,"intent":"maintenance-hold"}' >"$I"; : >"$S/job" ;;
  prepare-browse-routing) grep -q hold "$I" || exit 1
    cp "$APP/schema" "$D/schema"; rm -f "$D/browse-preparation.json" ;;
  probe-replacement)
    # A later restore still has the failed version installed while it drains.
    # Only the matching pending start owns the retirement state.
    if [[ -f "$S/retiring" ]] && grep -q '"phase":"start"' "$M/pending.json" 2>/dev/null &&
       [[ "$(cat "$S/retiring")" == "$(pending_id)" ]]; then echo retiring
    elif [[ -e "$S/approval-required" ]] && grep -q '"phase":"start"' "$M/pending.json" 2>/dev/null; then echo approval_required
    elif [[ -e "$S/repair-expired" ]] && grep -q '"phase":"start"' "$M/pending.json" 2>/dev/null; then echo repair_expired
    elif [[ ! -s "$S/job" ]]; then
      if [[ ! -e "$S/launch-refusal" ]] || refused_job; then echo stopped; else echo transitioning; fi
    elif [[ -e "$S/health" ]]; then cat "$S/health"
    elif [[ "$(place "$(cat "$S/ran")")" != "$APP" ]]; then echo wrong_copy
    else echo ready; fi ;;
  request-start-after-replacement|resume-start-after-replacement|observe-start-after-replacement)
    if grep -q '"phase":"start"' "$M/pending.json" 2>/dev/null; then
      if [[ -e "$S/approval-required" ]]; then echo approval_required; exit; fi
      if [[ -e "$S/repair-expired" ]]; then echo repair_expired; exit; fi
    fi
    if [[ ! -s "$S/job" ]]; then
      echo '{"version":1,"intent":"enabled"}' >"$I"
      [[ ! -e "$S/fail-after-release" ]] || exit 1
      echo dispatched >>"$S/calls"
      if [[ -e "$S/exit-after-request" ]]; then : >"$S/job"; else "$S/serve"; fi
    fi
    case "$(cat "$S/health" 2>/dev/null)" in
      migration_failed|backup_failed|startup_failed) cat "$S/health" ;;
      uncertain) echo repair_expired ;;
      *) if [[ -s "$S/job" ]]; then echo approved; else echo repair_expired; fi ;;
    esac ;;
  retire-replacement)
    [[ ! -e "$S/approval-required" && ! -e "$S/writer-lock-busy" ]] || exit 1
    if [[ -e "$S/launch-refusal" ]]; then refused_job || exit 1; fi
    T="$(pending_id)" || exit 1
    echo '{"version":1,"intent":"maintenance-hold"}' >"$I"
    : >"$S/job"; echo "$T" >"$S/retiring"
    echo '{}' >"$M/transactions/$T/start-repair.json"
    if [[ -f "$S/health" ]]; then cat "$S/health"; else echo repair_failed; fi ;;
  recovery-boot)
    if [[ -e "$S/restart-before-recover" ]]; then echo restart; else echo clear; fi ;;
  start-after-replacement) grep -q hold "$I" || exit 1
    [[ ! -e "$D/browse-preparation.json" ]] || exit 1
    echo '{"intent":"enabled"}' >"$I"; "$S/serve"
    [[ -s "$S/job" && ! -e "$S/fail-after-start" ]] || exit 1 ;;
esac`),
      0o700,
    );
  }
  makeApp(app, 'december', '');
  put('state/job', '');
  put('state/settings', 'old settings\n');

  // An image is an archive, which the made-up hdiutil unpacks.
  function image(version, helper = 'helper one', schema, release = '0.0.0') {
    if (release !== '0.0.0') {
      try {
        cpSync(process.execPath, join(root, 'fixture-node'), {
          force: false,
          errorOnExist: true,
          mode: constants.COPYFILE_FICLONE,
        });
      } catch (error) {
        if (error.code !== 'ERR_FS_CP_EEXIST') throw error;
      }
    }
    const contents = join(root, 'images', version);
    makeApp(join(contents, 'Accomplice.app'), version, helper, schema, release);
    const file = join(root, version + '.dmg');
    execFileSync('/usr/bin/tar', ['c', '-f', file, '-C', contents, '.']);
    return file;
  }
  cpSync(image('first'), join(root, 'state/next.dmg'));
  mkdirSync(join(root, 'tmp'));
  const env = {
    HOME: home,
    PATH: join(root, 'bin') + ':/usr/bin:/bin',
    TMPDIR: join(root, 'tmp'),
  };
  // The spare account starts with nothing, and can't see this one's jobs.
  function spareAccount() {
    renameSync(home, join(root, 'home-of-owner'));
    mkdirSync(profiles, { recursive: true, mode: 0o700 });
    rmSync(join(root, 'state/dev'), { force: true });
    rmSync(join(root, 'state/job'), { force: true });
  }
  return {
    root,
    home,
    profiles,
    data,
    devData,
    app,
    script,
    spare,
    spareAccount,
    image,
    put,
    env,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder) throw new Error('Name a new, empty folder.');
  mkdirSync(folder, { recursive: false, mode: 0o700 });
  const made = practice(folder);
  const { root, home, image, put } = made;
  cpSync(image('second'), join(root, 'state/next.dmg'));
  cpSync(image('first'), join(root, 'state/first.dmg'));
  symlinkSync(join(root, 'checkout'), join(home, 'accomplice-app'));
  const command = (name, body) =>
    put('bin/' + name, `#!/bin/bash\nS='${root}/state'\n${body}\n`, 0o700);
  for (const name of ['gh', 'git', 'caffeinate'])
    command(
      name,
      `case "$*" in
  "run list"*) echo '[{"conclusion":"success","headSha":"abc1234","status":"completed"}]' ;;
  *log*) echo abc1234 ;;
  rev-parse*) echo abc1234 ;;
  *archive*) tar c -C '${root}/checkout' tools ;;
  *"origin/main") echo newer >"$S/newer" ;;
esac`,
    );
  command(
    'pnpm',
    `[[ "$1" != nx ]] || cp "$S/$([[ -e "$S/newer" ]] && echo next || echo first).dmg" '${root}/checkout/tools/mac/dist/package/Accomplice.dmg'`,
  );
  command(
    'switch-user',
    `cd '${root}'
if [[ -e home-of-owner ]]; then mv home "home-of-spare"; mv home-of-owner home; : >"$S/job"; echo "Now in the owner's account."
else mv home home-of-owner; if [[ -e home-of-spare ]]; then mv home-of-spare home; else mkdir -p -m 700 "home/Library/Application Support"; fi
  rm -f "$S/job" "$S/dev"; echo "Now in the spare account."; fi`,
  );
  command('log-out-and-in', 'restart-mac >/dev/null; echo "Logged in again."');
  put(
    'home/accomplice-clean/tools/reingestion/switch.sh',
    `#!/bin/bash
S='${root}/state'
case "$1" in
  stop) : >"$S/dev"; echo "The service is stopped." ;;
  start) launchctl bootstrap; echo "The new profile is running." ;;
  app) echo "(The development app opens.)" ;;
esac
`,
    0o700,
  );
  // Nothing run through this can write outside the folder or reach a service.
  const enter = put(
    'practice',
    `#!/bin/bash
export HOME='${home}' PATH='${root}/bin:/usr/bin:/bin' TMPDIR='${root}/state'
cd '${root}'
exec sandbox-exec -p '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "${root}") (subpath "/dev"))' '${process.env.SHELL ?? '/bin/zsh'}' -c "$1"
`,
    0o700,
  );
  console.log(`The practice Mac is in ${root}
Run every command through it:  ${enter} '<command>'
Its Applications and Users/Shared are in that folder, not at the top of the disk.
Clicks have commands: open, restart-mac, log-out-and-in, switch-user.
To quit Accomplice, do nothing; it is never really open.`);
}
