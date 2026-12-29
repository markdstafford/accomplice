#!/bin/bash
# Puts the signed app in its permanent place, updates it, and goes back.
#   tools/reingestion/installed.sh <command>      (see context-agent/wiki/installed-setup.md)
#
#   build               build the signed app from this checkout; changes nothing installed
#   install [IMAGE]     move the old data and app aside, and put the new app in Applications
#   check               is the service from the app in Applications running, with its launch settings?
#   depth DAYS          set the import depth, before Slack is connected
#   report              count the messages
#   update [IMAGE]      copy all the data, then replace the app and start it
#   undo-update         put back the app and data from before the last update
#   prepare             get the data ready again, if 'check' says to
#   go-back             put back everything from before 'install'
#
# The owner runs this in Terminal, not an agent. Nothing is ever deleted: whatever is
# replaced goes to ~/accomplice-installed, or to a dated folder beside the data. Every
# command can be run again after a failure or an interruption.
set -euo pipefail
umask 077

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
APPS=/Applications
APP="$APPS/Accomplice.app"
MAIN="$APP/Contents/MacOS/accomplice-mac"
NODE="$APP/Contents/Resources/service/bin/node"
HELPER=Contents/Resources/service/bin/keychain-helper
JOB_PLIST=Contents/Library/LaunchAgents/com.accomplice.service.installed.plist
JOB="gui/$(id -u)/com.accomplice.service.installed"
DEV_LABEL=com.accomplice.service.dev
DEV="gui/$(id -u)/$DEV_LABEL"
DEV_PLIST="$HOME/Library/LaunchAgents/$DEV_LABEL.plist"
PROFILES="$HOME/Library/Application Support"
DATA="$PROFILES/Accomplice"
LOG="$HOME/Library/Logs/Accomplice/service.log"
# Saved apps in here have no .app ending, so macOS can't open or start one by mistake.
KEEP="$HOME/accomplice-installed"
FIRST="$KEEP/first"
NEW="$KEEP/new-app"
IMAGE="$REPO/tools/mac/dist/package/Accomplice.dmg"
PORT=43127
MOUNT=
FOUND=

die() { trap - EXIT; unmount; echo "STOPPED: $*" >&2; exit 1; }
unmount() {
  [[ -n "$MOUNT" ]] || return 0
  hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
  rmdir "$MOUNT" 2>/dev/null || true
  MOUNT=
}
trap 'unmount; trap - EXIT; echo "Interrupted. Run the same command again." >&2; exit 130' INT
trap '[[ $? == 0 ]] || { unmount; echo "STOPPED: a command failed; see above. It is safe to run this again." >&2; }' EXIT

stamp() { date +%Y%m%d-%H%M%S; }
# These read to the end: stopping early can fail the command that is still writing.
pid() { launchctl print "$1" 2>/dev/null | awk '/^\tpid = / && !seen++ {print $3}'; }
loaded() { launchctl print "$1" >/dev/null 2>&1; }
setting() { /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null; }
code_hash() { codesign --display --verbose=4 "$1" 2>&1 | awk -F= '/^CDHash=/ && !seen++ {print $2}'; }
app_closed() { ! pgrep -x accomplice-mac >/dev/null || die "Accomplice is open. Quit it (Command-Q), then run this again."; }
need_first() { [[ -f "$FIRST/done" ]] || die "Run '$0 install' first."; }
space() {
  local free; free="$(df -g "$HOME" | awk 'NR==2 {print $4}')"
  (( free >= $1 )) || die "Only $free GB free. Have at least $1."
}
wait_stopped() {
  for _ in $(seq 120); do
    [[ -z "$(pid "$1")" ]] && return 0
    sleep 1
  done
  die "The service is still running. Run this again."
}
# Ask the service itself, with the password only its Keychain helper can read.
answers() {
  "$NODE" --input-type=module --eval 'await (await import(process.argv[1])).connectInstalled()' \
    "$REPO/tools/reingestion/service.mjs" >/dev/null 2>&1
}
wait_ready() {
  for _ in $(seq 60); do
    if [[ -n "$(pid "$JOB")" ]] && answers; then return 0; fi
    sleep 1
  done
  return 1
}
# The port answers before the database is open, so wait for the log line that this
# exact process writes once it is ready.
wait_dev_ready() {
  local now
  for _ in $(seq 120); do
    now="$(pid "$DEV")"
    if [[ -n "$now" ]] && grep -q "\"pid\":$now,.*\"service ready\"" "$1" 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
# Appears all at once, so an interruption never leaves half a copy under the final name.
# On an APFS disk the copy takes no extra room until one side changes.
copy_folder() {
  rm -rf "$2.partial"
  cp -Rpc "$1" "$2.partial"
  mv "$2.partial" "$2"
}
service() { "$MAIN" background-service "$1"; }
# macOS can keep the launch settings of the app that was there before.
right_settings() {
  local want now
  want="$(setting "$APP/$JOB_PLIST" ProgramArguments:3)" || return 1
  now="$(launchctl print "$JOB" 2>/dev/null)" || return 1
  [[ -n "$want" && "$now" == *"$want"* ]]
}

# The program that the service really runs. macOS follows an app that was moved, and
# so does this, so a service from a saved copy shows that copy's place.
running_node() {
  local now; now="$(pid "$JOB")"
  [[ -n "$now" ]] || return 0
  { lsof -a -p "$now" -d txt -Fn 2>/dev/null || true; } |
    awk '/^n\/.*\/Contents\/Resources\/service\/bin\/node$/ && !seen++ {print substr($0, 2)}'
}
# A service that keeps failing runs for only a moment each time, so look more than once.
find_running_node() {
  local found
  for _ in $(seq 60); do
    found="$(running_node)"
    if [[ -n "$found" ]]; then echo "$found"; return 0; fi
    sleep 0.2
  done
}
# A copy whose database version differs leaves this file and exits for good. It then
# stops every copy, until the data is prepared or replaced.
REFUSED="$DATA/browse-preparation.json"
# What finishes an update or undo that stopped. Each can be run again: 'update' prepares
# the data again, and 'undo-update' takes a fresh copy of the data it puts back.
next_step() {
  local from="$KEEP/updating"
  [[ -f "$from" ]] || from="$KEEP/last-update"
  if [[ -f "$from" && -e "$(cat "$from")/data-after-update" ]]; then echo undo-update
  elif [[ -f "$KEEP/updating" ]]; then echo update
  elif [[ -e "$REFUSED" ]]; then echo prepare
  else echo check; fi
}
# Stop here if macOS runs another copy. With 'stop' that copy is ended too, so it can't
# go on writing to this version's data.
refuse_other_copy() {
  local found why; found="$(find_running_node)"
  FOUND="$found"
  if [[ -n "$found" && "$found" != "$NODE" ]]; then
    why="macOS runs the copy of Accomplice in ${found%/Contents/*}, not the one in Applications."
    if [[ "${1:-}" == stop ]]; then launchctl kill SIGTERM "$JOB" 2>/dev/null || true; fi
  elif [[ -z "$found" && -e "$REFUSED" ]]; then
    why="The service would not open this data. macOS may be starting another copy of Accomplice, not the one in Applications."
  else return 0; fi
  die "$why
Do these in order:
  1. Open Accomplice from Applications and wait for its window. An error in it is fine.
  2. Quit it (Command-Q).
  3. Restart the Mac.
  4. Run '$0 $(next_step)'."
}
need_own_copy() {
  refuse_other_copy "$@"
  [[ "$FOUND" == "$NODE" ]] || die "Could not tell which copy of Accomplice is running. Run '$0 $(next_step)' again."
}

build() {
  cd "$REPO"
  local want lines count earlier=--no-earlier-install
  want="$(cat .node-version)"
  if command -v fnm >/dev/null; then
    eval "$(fnm env --shell bash)"
    fnm use --install-if-missing >/dev/null || die "Could not switch to Node $want."
  fi
  [[ "$(node --version)" == "v$want" ]] || die "This needs Node $want."
  [[ -z "$(git status --porcelain)" ]] || die "This checkout has changes. Build from a clean one."
  if [[ -z "${ACCOMPLICE_SIGN_IDENTITY:-}" ]]; then
    lines="$(security find-identity -p codesigning | sed '/Valid identities only/,$d' | grep -E '^ *[0-9]+\) [0-9A-F]{40} ' || true)"
    count="$(printf '%s' "$lines" | grep -c . || true)"
    [[ "$count" == 1 ]] || die "Found $count signing certificates, not one. Set ACCOMPLICE_SIGN_IDENTITY to the one to use; see installed-mac.md."
    ACCOMPLICE_SIGN_IDENTITY="$(printf '%s' "$lines" | awk '{print $2}')"
  fi
  export ACCOMPLICE_SIGN_IDENTITY
  # Apps from before #229 never saved anything under the names used now.
  [[ ! -e "$APP/$HELPER" ]] || earlier="--installed-app $APP"
  pnpm install --frozen-lockfile
  # In a terminal, Nx can ask a question and save the answer in nx.json. The next build
  # would then refuse this checkout.
  pnpm nx run mac:package --args="$earlier" </dev/null
  [[ -f "$IMAGE" ]] || die "The build finished without an image at $IMAGE."
  echo "Built $(git rev-parse --short HEAD): $IMAGE"
}

# Copy the app out of the image and check it before anything installed is touched.
unpack() {
  local image="${1:-$IMAGE}"
  [[ -f "$image" ]] || die "There is no image at $image. Run '$0 build' first."
  mkdir -p "$KEEP"
  rm -rf "$NEW"
  MOUNT="$(mktemp -d "${TMPDIR:-/tmp}/accomplice-mount.XXXXXX")"
  local said
  said="$(hdiutil attach "$image" -nobrowse -readonly -mountpoint "$MOUNT" 2>&1)" || die "Could not open $image: $said"
  [[ -d "$MOUNT/Accomplice.app" ]] || die "$image doesn't hold Accomplice.app."
  ditto "$MOUNT/Accomplice.app" "$NEW"
  unmount
  codesign --verify --deep --strict "$NEW" || die "The new app's signature is not valid."
  [[ -f "$NEW/$HELPER" ]] || die "The new app is too old for these steps."
}

install_app() {
  [[ ! -f "$FIRST/done" ]] || die "It is already installed. Use '$0 update'."
  app_closed
  space 10
  [[ -z "$(pid "$JOB")" ]] || die "The installed service is already running. These steps are for a first install."
  unpack "${1:-}"
  mkdir -p "$FIRST"
  [[ -f "$FIRST/original" ]] || printf '%s' "$PROFILES/Accomplice-original-$(stamp)" >"$FIRST/original"
  local original model; original="$(cat "$FIRST/original")"

  if [[ -f "$DEV_PLIST" ]]; then cp -p "$DEV_PLIST" "$FIRST/$DEV_LABEL.plist"; fi
  if loaded "$DEV"; then
    echo "Stopping the development service."
    launchctl kill SIGTERM "$DEV" 2>/dev/null || true
    wait_stopped "$DEV"
    launchctl bootout "$DEV" || true
    ! loaded "$DEV" || { sleep 3; ! loaded "$DEV" || die "macOS has not let go of the development service. Run this again."; }
  fi
  ! nc -z -w 1 127.0.0.1 "$PORT" 2>/dev/null || die "Something else is using port $PORT. Stop it, then run this again."
  # Otherwise it would come back at the next login and take the port.
  rm -f "$DEV_PLIST"

  if [[ ! -f "$FIRST/data-moved" ]]; then
    if [[ -e "$DATA" && ! -e "$original" ]]; then mv "$DATA" "$original"; fi
    touch "$FIRST/data-moved"
  fi
  mkdir -p "$DATA/models"
  for model in "$original"/models/*.gguf; do
    if [[ -f "$model" && ! -e "$DATA/models/${model##*/}" ]]; then
      echo "Copying the local search model."
      cp -c "$model" "$KEEP/copying-model"
      mv "$KEEP/copying-model" "$DATA/models/${model##*/}"
    fi
  done
  if [[ ! -f "$FIRST/app-moved" ]]; then
    if [[ -e "$APP" ]]; then mv "$APP" "$FIRST/old-app"; fi
    touch "$FIRST/app-moved"
  fi
  [[ -e "$APP" ]] || mv "$NEW" "$APP"
  touch "$FIRST/done"
  if [[ -e "$original" ]]; then echo "Old data:  $original"; fi
  echo "New data:  $DATA"
  echo "Installed. Now restart the Mac before opening Accomplice."
}

check() {
  need_first
  ! loaded "$DEV" || die "The development service is loaded. Only one can run. Unload it: launchctl bootout $DEV"
  loaded "$JOB" || die "macOS hasn't registered the installed service. Open Accomplice, approve it in Login Items if asked, then run this again."
  right_settings || { refuse_other_copy; die "macOS still has the old app's launch settings. Restart the Mac, then run this again."; }
  wait_ready || { refuse_other_copy; die "The installed service did not become ready. Look at the end of $LOG."; }
  need_own_copy
  [[ "$(next_step)" != undo-update ]] || die "The service is running, but the last undo didn't finish. Quit Accomplice and run '$0 undo-update' again."
  # An update that needed a restart ends here.
  if [[ -f "$KEEP/updating" && -e "$(cat "$KEEP/updating")/old-app" ]]; then mv "$KEEP/updating" "$KEEP/last-update"; fi
  echo "PASS: the installed service is running and ready."
}

tool() { local name="$1"; shift; "$NODE" "$REPO/tools/reingestion/$name" "$@"; }

depth() {
  need_first
  [[ "${1:-}" =~ ^[0-9]+$ ]] && (( 10#$1 >= 30 )) || die "Give a number of days, at least 30: $0 depth 60"
  tool set-depth.mjs --installed "$1"
}

report() {
  need_first
  [[ -f "$DATA/accomplice.sqlite" ]] || die "The installed service has not started yet."
  tool report.mjs "$DATA"
}

start_or_explain() {
  service start-after-replacement ||
    { refuse_other_copy stop; die "The service did not start. Restart the Mac and run '$0 check'. If that doesn't pass, run '$0 undo-update'."; }
  wait_ready || { refuse_other_copy stop; die "The service did not become ready. Run '$0 check', or '$0 undo-update'."; }
  need_own_copy stop
}

update() {
  need_first
  local kept
  app_closed
  if [[ -f "$KEEP/updating" ]]; then
    kept="$(cat "$KEEP/updating")"
    echo "Carrying on with the update that was interrupted."
    service stop-for-replacement || true
    wait_stopped "$JOB"
  else
    space 10
    [[ -z "$(pid "$JOB")" ]] || need_own_copy
    unpack "${1:-}"
    [[ "$(code_hash "$NEW/$HELPER")" == "$(code_hash "$APP/$HELPER")" ]] ||
      die "The new app can't read the passwords the installed one saved. Build it with '$0 build' while the installed app is in place."
    [[ "$(code_hash "$NEW")" != "$(code_hash "$APP")" ]] || die "That version is already installed. Build a newer one first: $0 build"
    service stop-for-replacement || die "The service could not be stopped. Nothing was replaced. Run this again."
    wait_stopped "$JOB"
    # A name of its own, so no update can ever reuse an earlier one's copy.
    kept="$(mktemp -d "$KEEP/update-$(stamp)-XXXX")"
    echo "Copying all the data."
    copy_folder "$DATA" "$kept/data"
    printf '%s' "$kept" >"$KEEP/updating"
  fi
  if [[ ! -e "$kept/old-app" ]]; then mv "$APP" "$kept/old-app"; fi
  [[ -e "$APP" ]] || mv "$NEW" "$APP"
  service prepare-browse-routing || die "The database could not be prepared. Run '$0 undo-update'."
  start_or_explain
  right_settings || echo "Restart the Mac when convenient: this version changed its launch settings."
  mv "$KEEP/updating" "$KEEP/last-update"
  echo "PASS: updated. The data and app from before are in $kept"
}

prepare() {
  need_first
  app_closed
  [[ "$(next_step)" != u* ]] || die "Run '$0 $(next_step)' instead. It hasn't finished."
  service stop-for-replacement || true
  wait_stopped "$JOB"
  service prepare-browse-routing || die "The data could not be prepared. Nothing was deleted. After a first install, '$0 go-back' puts everything back."
  start_or_explain
  echo "PASS: the installed service is running and ready."
}

undo_update() {
  need_first
  local from="$KEEP/updating" kept earlier
  [[ -f "$from" ]] || from="$KEEP/last-update"
  [[ -f "$from" ]] || die "There is no update to undo."
  kept="$(cat "$from")"
  [[ -d "$kept/data" ]] || die "The copy in $kept is missing. Nothing was changed."
  app_closed
  if [[ -e "$APP" ]]; then service stop-for-replacement || true; fi
  wait_stopped "$JOB"
  if [[ -e "$DATA" && ! -e "$kept/data-after-update" ]]; then mv "$DATA" "$kept/data-after-update"; fi
  # Data from an earlier try may have been opened by the newer app since.
  if [[ -e "$DATA" ]]; then
    earlier="$(mktemp -d "$kept/data-from-earlier-try-XXXX")/data"
    mv "$DATA" "$earlier"
    echo "An earlier undo didn't finish. Anything done in Accomplice since then is kept in $earlier"
  fi
  copy_folder "$kept/data" "$DATA"
  # Without a saved app, the update stopped before it replaced anything.
  if [[ -e "$kept/old-app" && ! -e "$kept/newer-app" && -e "$APP" ]]; then mv "$APP" "$kept/newer-app"; fi
  if [[ ! -e "$APP" ]]; then
    rm -rf "$KEEP/copying-app"
    ditto "$kept/old-app" "$KEEP/copying-app"
    mv "$KEEP/copying-app" "$APP"
  fi
  service start-after-replacement ||
    { refuse_other_copy stop; die "The old version is back but did not start. Restart the Mac, then run '$0 undo-update' again."; }
  wait_ready || { refuse_other_copy stop; die "The old version did not become ready. Restart the Mac, then run '$0 undo-update' again."; }
  need_own_copy stop
  mv "$from" "$kept/undone"
  echo "PASS: back to the version and data from before the update. The newer data is in $kept/data-after-update"
}

go_back() {
  [[ -d "$FIRST" ]] || die "There is no install to go back from."
  app_closed
  local original aside tries=0 old
  original="$(cat "$FIRST/original")"
  # Even if it isn't running this second: a service that keeps failing starts again.
  if loaded "$JOB" && [[ -e "$MAIN" ]]; then service stop-for-replacement || true; fi
  wait_stopped "$JOB"
  if [[ -f "$FIRST/data-moved" || -e "$original" ]]; then
    [[ -f "$FIRST/aside" ]] || printf '%s' "$PROFILES/Accomplice-installed-$(stamp)" >"$FIRST/aside"
    aside="$(cat "$FIRST/aside")"
    if [[ -e "$DATA" && ! -e "$aside" ]]; then mv "$DATA" "$aside"; fi
    if [[ -e "$original" ]]; then mv "$original" "$DATA"; fi
    rm -f "$FIRST/data-moved"
    if [[ -e "$aside" ]]; then echo "Installed data kept in $aside"; fi
  fi
  if [[ -f "$FIRST/app-moved" || -e "$FIRST/old-app" ]]; then
    if [[ -e "$APP" && ! -e "$FIRST/newer-app" ]]; then mv "$APP" "$FIRST/newer-app"; fi
    if [[ -e "$FIRST/old-app" ]]; then mv "$FIRST/old-app" "$APP"; fi
    rm -f "$FIRST/app-moved"
  fi
  if [[ -f "$FIRST/$DEV_LABEL.plist" ]]; then
    cp -p "$FIRST/$DEV_LABEL.plist" "$DEV_PLIST"
    if ! loaded "$DEV"; then
      until launchctl bootstrap "gui/$(id -u)" "$DEV_PLIST"; do
        tries=$((tries + 1))
        (( tries < 10 )) || die "macOS would not load the development service. It is back in place; restart the Mac to load it."
        sleep 2
      done
    fi
    old="$(setting "$DEV_PLIST" EnvironmentVariables:ACCOMPLICE_DATA_DIR)"
    wait_dev_ready "$old/service.log" || die "The development service did not become ready. Look in $old/service.log."
    echo "The development service is running again."
  fi
  mv "$FIRST" "$KEEP/went-back-$(stamp)"
  echo "PASS: everything is as it was before the install."
}

case "${1:-}" in
  build | check | prepare | report | update) command="$1"; shift; "$command" "$@" ;;
  install) install_app "${2:-}" ;;
  depth) depth "${2:-}" ;;
  undo-update) undo_update ;;
  go-back) go_back ;;
  *) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
