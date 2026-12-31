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
#   restore-update ID IMAGE  use a fixed newer signed app with the numbered recovery copy
#   undo-update         put back the app and data from before the last update
#   prepare             get the data ready again, if 'check' says to
#   go-back             put back everything from before 'install'
#
# The owner runs this in Terminal, not an agent. Nothing is ever deleted: whatever is
# replaced goes to ~/accomplice-installed, or to a dated folder beside the data. Every
# command can be run again after a failure or an interruption.
set -euo pipefail
umask 077
unset NODE_OPTIONS NODE_PATH

ENTRY="${ACCOMPLICE_TERMINAL_ENTRY:-$0}"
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
MAINTENANCE="$PROFILES/Accomplice-maintenance"
IMAGE="$REPO/tools/mac/dist/package/Accomplice.dmg"
PORT=43127
MOUNT=
FOUND=

die() { trap - EXIT; unmount; echo "STOPPED: $*" >&2; in_app_failure; exit 1; }
unmount() {
  [[ -n "$MOUNT" ]] || return 0
  hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
  rmdir "$MOUNT" 2>/dev/null || true
  MOUNT=
}
trap 'unmount; trap - EXIT; echo "Interrupted. Run the same command again." >&2; exit 130' INT
trap '[[ $? == 0 ]] || { unmount; echo "STOPPED: a command failed; see above. It is safe to run this again." >&2; in_app_failure; }' EXIT

stamp() { date +%Y%m%d-%H%M%S; }
# These read to the end: stopping early can fail the command that is still writing.
pid() { launchctl print "$1" 2>/dev/null | awk '/^\tpid = / && !seen++ {print $3}'; }
loaded() { launchctl print "$1" >/dev/null 2>&1; }
setting() { /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null; }
code_hash() { codesign --display --verbose=4 "$1" 2>&1 | awk -F= '/^CDHash=/ && !seen++ {print $2}'; }
app_closed() { ! pgrep -x accomplice-mac >/dev/null || die "Accomplice is open. Quit it (Command-Q), then run this again."; }
# A numbered app may come straight from its disk image, without 'install'. During an
# exchange Applications can be empty, so an open journal counts too.
need_first() {
  [[ -f "$FIRST/done" ]] || journal_open || numbered "$APP" || die "Run '$ENTRY install' first."
}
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
  rm -rf "$2.partial" &&
    cp -Rpc "$1" "$2.partial" &&
    files sync-tree "$2.partial" &&
    mv "$2.partial" "$2" &&
    files sync "$(dirname "$2")"
}
service() { "$MAIN" background-service "$1"; }
files() { "$NODE" "$REPO/tools/reingestion/release-files.mjs" "$@"; }
record() {
  local tmp
  tmp="$(mktemp "$1.partial.XXXXXX")" &&
    printf '%s\n' "$2" >"$tmp" &&
    files sync "$tmp" &&
    mv -f "$tmp" "$1" &&
    files sync "$(dirname "$1")"
}
same_volume() {
  [[ "$(stat -f %d "$1")" == "$(stat -f %d "$2")" ]] ||
    die "The app and recovery paths are on different volumes. Nothing was moved."
}
bundle_version() {
  setting "$1/Contents/Info.plist" CFBundleShortVersionString
}
numbered() { [[ -d "$1" && "$(bundle_version "$1")" != 0.0.0 ]]; }
verify_bundle() {
  local actual
  codesign --verify --deep --strict "$1" &&
    actual="$(code_hash "$1")" && [[ -n "$actual" && "$actual" == "$2" ]]
}
no_numbered_transaction() {
  [[ ! -e "$MAINTENANCE/pending.json" && ! -L "$MAINTENANCE/pending.json" ]] ||
    die "A numbered operation is unfinished. Do not start a different operation."
}
prove_legacy_stop() {
  local printed
  files legacy-hold "$DATA/background-service.json" &&
    printed="$(launchctl print "$JOB" 2>/dev/null)" &&
    ! grep -q $'^\tpid = ' <<<"$printed" &&
    grep -Eq $'^\tstate = (not running|waiting)$' <<<"$printed" &&
    ! loaded "$DEV" &&
    files ownership-available "$DATA" ||
    die "The maintenance hold or a clean stop could not be confirmed. Nothing was replaced."
}
resume_legacy_without_update() {
  if service start-after-replacement && wait_ready && [[ "$(running_node)" == "$NODE" ]]; then
    die "Accomplice is available again. $1 Run '$ENTRY update' again."
  fi
  die "$1 The old app and data are unchanged, but the service did not resume. Restart the Mac, then run '$MAIN background-service start-after-replacement' and '$ENTRY check' before retrying."
}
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
  4. Run '$ENTRY $(next_step)'."
}
need_own_copy() {
  refuse_other_copy "$@"
  [[ "$FOUND" == "$NODE" ]] || die "Could not tell which copy of Accomplice is running. Run '$ENTRY $(next_step)' again."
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
  [[ -f "$image" ]] || die "There is no image at $image. Run '$ENTRY build' first."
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
  if numbered "$NEW"; then verify_release "$NEW"; fi
}

verify_release() {
    local path="$1"
    local release plist="$path/Contents/Info.plist"
    release="$(bundle_version "$path")"
    [[ "$(setting "$plist" CFBundleIdentifier)" == com.accomplice.mac &&
       "$(setting "$plist" CFBundleExecutable)" == accomplice-mac &&
       "$(setting "$path/$JOB_PLIST" Label)" == com.accomplice.service.installed &&
       "$(setting "$path/$JOB_PLIST" BundleProgram)" == Contents/Resources/service/bin/node ]] &&
      [[ "$("$path/Contents/MacOS/accomplice-mac" --release-version)" == "$release" ]] &&
      "$path/Contents/Resources/service/bin/node" "$REPO/tools/reingestion/release-files.mjs" \
        check-release "$path/Contents/Resources/service/app/package.json" "$release" ||
      die "The signed app and service do not agree on the candidate's identity."
    local files="$path/Contents/Resources/service/maintenance/tools"
    [[ -f "$files/reingestion/installed.sh" && -f "$files/reingestion/numbered.sh" &&
       -f "$files/reingestion/numbered-files.mjs" && -f "$files/reingestion/release-files.mjs" &&
       -f "$files/mac/release-version.mjs" ]] ||
      die "The signed candidate is missing its private maintenance implementation."
}

install_app() {
  [[ ! -f "$FIRST/done" ]] || die "It is already installed. Use '$ENTRY update'."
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
  if journal_open; then numbered_check; return; fi
  if in_app; then return; fi
  if [[ ! -e "$APP" && -f "$KEEP/updating" ]]; then
    die "Applications is empty. Keep Accomplice closed. Verify the saved pair at $(cat "$KEEP/updating"), follow the written two-move recovery in installed-setup.md, then run '$ENTRY undo-update'."
  fi
  if numbered "$APP"; then
    local kept=
    if [[ -f "$KEEP/updating" ]]; then
      kept="$(cat "$KEEP/updating")"
      [[ ! -e "$kept/data-after-update" ]] || die "An undo is unfinished. Run '$ENTRY undo-update'."
      check_update_pair "$kept"
    elif [[ -f "$LATEST" ]]; then
      archived_numbered_failure
    fi
    finish_numbered_start "$kept" check
    return
  fi
  ! loaded "$DEV" || die "The development service is loaded. Only one can run. Unload it: launchctl bootout $DEV"
  loaded "$JOB" || die "macOS hasn't registered the installed service. Open Accomplice, approve it in Login Items if asked, then run this again."
  right_settings || { refuse_other_copy; die "macOS still has the old app's launch settings. Restart the Mac, then run this again."; }
  wait_ready || { refuse_other_copy; die "The installed service did not become ready. Look at the end of $LOG."; }
  need_own_copy
  [[ "$(next_step)" != undo-update ]] || die "The service is running, but the last undo didn't finish. Quit Accomplice and run '$ENTRY undo-update' again."
  # An update that needed a restart ends here.
  if [[ -f "$KEEP/updating" && -e "$(cat "$KEEP/updating")/old-app" ]]; then mv "$KEEP/updating" "$KEEP/last-update"; fi
  echo "PASS: the installed service is running and ready."
}

tool() { local name="$1"; shift; "$NODE" "$REPO/tools/reingestion/$name" "$@"; }

depth() {
  need_first
  [[ "${1:-}" =~ ^[0-9]+$ ]] && (( 10#$1 >= 30 )) || die "Give a number of days, at least 30: $ENTRY depth 60"
  tool set-depth.mjs --installed "$1"
}

report() {
  need_first
  [[ -f "$DATA/accomplice.sqlite" ]] || die "The installed service has not started yet."
  tool report.mjs "$DATA"
}

start_or_explain() {
  service start-after-replacement ||
    { refuse_other_copy stop; die "The service did not start. Restart the Mac and run '$ENTRY check'. If that doesn't pass, run '$ENTRY undo-update'."; }
  wait_ready || { refuse_other_copy stop; die "The service did not become ready. Run '$ENTRY check', or '$ENTRY undo-update'."; }
  need_own_copy stop
}

check_update_pair() {
  local kept="$1"
  [[ "$kept" == "$KEEP"/update-* && -d "$kept/data" ]] &&
    [[ "$(bundle_version "$kept/old-app")" == 0.0.0 ]] &&
    verify_bundle "$kept/old-app" "$(cat "$kept/old-hash")" &&
    verify_bundle "$APP" "$(cat "$kept/target-hash")" ||
    die "The saved update pair could not be verified. Nothing was changed."
}

finish_numbered_start() {
  local kept="$1" action="$2" transaction="${3:-}" outcome elapsed started=$SECONDS proved=false next recovery
  local aborting=false checking=false
  [[ "${4:-}" != approved ]] || proved=true
  case "$action" in
    abort) aborting=true ;;
    abort-check) aborting=true; checking=true ;;
    check | settle) checking=true ;;
  esac
  next="$ENTRY update"
  [[ -z "$transaction" ]] || next="$N_NEXT"
  ! "$aborting" || next="$N_NEXT"
  recovery="$ENTRY undo-update"
  if [[ "$transaction" == update ]]; then
    recovery="$recovery', or '$ENTRY restore-update $N_ID /absolute/path/to/fixed.dmg"
  elif [[ -n "$transaction" ]]; then recovery="$ENTRY restore-update $N_SOURCE /absolute/path/to/fixed.dmg"; fi
  outcome="$(service probe-replacement)" || outcome=uncertain
  if ! "$checking" && ! "$aborting" && [[ -z "$transaction" && "$outcome" == stopped && -n "$kept" ]]; then
    local retained=
    [[ ! -f "$kept/outcome" ]] || retained="$(cat "$kept/outcome")"
    case "$retained" in
      migration_failed | backup_failed | downgrade_blocked | storage_floor_invalid | startup_failed)
        die "Startup reported $retained. Run '$recovery' instead of starting it again." ;;
    esac
    if [[ -z "$transaction" && ! -f "$kept/start-requested" ]]; then
      app_closed
      prove_legacy_stop
      service prepare-browse-routing || die "The data is not eligible. Run '$ENTRY undo-update'."
      record "$kept/start-requested" "$(bundle_version "$APP")"
    fi
    service request-start-after-replacement ||
      die "The start request could not be confirmed. Run '$next' again; use '$ENTRY check' to probe without starting."
    outcome=uncertain
  fi
  while :; do
    case "$outcome" in
      ready)
        if [[ -n "$kept" ]]; then
          if "$aborting" && in_app && [[ "$N_LIVE" != - && "$(folder_identity "$DATA")" != "$N_LIVE" ]]; then
            die "The old service is ready, but the live data identity could not be confirmed. Run '$N_NEXT'."
          fi
          record "$kept/outcome" ready
          if "$aborting"; then close_numbered
          elif [[ -n "$transaction" ]]; then
            close_numbered
            if [[ "$transaction" == update ]]; then in_app_result ready false; fi
            if [[ "$transaction" == update ]]; then
              echo "PASS: updated. Recovery ID: $N_ID. Verified data: $kept/data"
            else echo "PASS: recovered. Displaced data: $N_DATA"; fi
          else
            mv -f "$KEEP/updating" "$KEEP/last-update"
            files sync "$KEEP"
            echo "PASS: updated. The data and app from before are in $kept"
          fi
        else echo "PASS: the installed service is running and ready."; fi
        return ;;
      starting | updating) proved=true ;;
      wrong_copy)
        [[ -z "$kept" ]] || record "$kept/outcome" wrong_copy
        die "An older copy of Accomplice opened. Quit Accomplice, restart your Mac, then open it from Applications. Run '$ENTRY check'." ;;
      migration_failed | backup_failed | downgrade_blocked | storage_floor_invalid | startup_failed)
        if [[ -n "$kept" ]]; then
          if [[ -n "$transaction" ]]; then
            retire_numbered
            archived_numbered_failure
          fi
          record "$kept/outcome" "$outcome"
          die "Startup reported $outcome. The checked pair is in $kept. Run '$recovery'."
        fi
        die "Startup reported $outcome. Review your recovery copy before repeating startup." ;;
      stopped)
        if [[ -n "$kept" && -f "$kept/outcome" ]]; then
          case "$(cat "$kept/outcome")" in
            migration_failed | backup_failed | downgrade_blocked | storage_floor_invalid | startup_failed)
              die "Startup failed. Run '$recovery'." ;;
          esac
        fi
        if "$checking"; then
          [[ -z "$kept" ]] || die "The pending job is stopped. Run '$next' to request one start."
          die "The installed job is stopped. Open Accomplice from Applications."
        fi ;;
      approval_required) die "Allow Accomplice in Login Items to finish. Then run '$next'." ;;
      incompatible) die "The background service did not return compatible health. Run '$ENTRY check'." ;;
    esac
    elapsed=$((SECONDS - started))
    if "$checking" || (( elapsed >= 120 )) || { ! "$proved" && (( elapsed >= 30 )); }; then
      [[ -z "$kept" ]] || record "$kept/outcome" startup_attention
      if "$proved"; then
        die "Accomplice is still getting your data ready. Run 'tools/reingestion/installed.sh check' to see when it’s ready."
      fi
      die "Startup could not be confirmed. Run 'tools/reingestion/installed.sh check' to see when it’s ready."
    fi
    sleep 1
    outcome="$(service probe-replacement)" || outcome=uncertain
  done
}

# These variables are incidental for Terminal. Native holds a private inherited
# lease across the pinned exec and sets all binding values together.
in_app() { [[ -n "${ACCOMPLICE_UPDATE_ATTEMPT:-}" ]]; }
in_app_init() {
  in_app || return 0
  [[ "$1" == update || "$1" == __numbered || "$1" == check ||
     "$1" == __resume-update || "$1" == __settle-update ]] &&
    [[ "${ACCOMPLICE_UPDATE_ATTEMPT}" =~ ^[a-f0-9-]{36}$ &&
       "${ACCOMPLICE_UPDATE_OLD:-}" =~ ^[a-f0-9]{40}$ &&
       "${ACCOMPLICE_UPDATE_TARGET:-}" =~ ^[a-f0-9]{40}$ &&
       "${ACCOMPLICE_UPDATE_VERSION:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] &&
    /usr/bin/perl -e '
      open(my $fd, "<&=8") or exit 1;
      my @file = lstat($ARGV[0]); my @fd = stat($fd);
      exit(!(@file && @fd && $file[0] == $fd[0] && $file[1] == $fd[1]));
    ' "$MAINTENANCE/in-app-update/lease" || exit 1
}
in_app_result() {
  in_app || return 0
  nf in-app-result "$MAINTENANCE/in-app-update/result.json" "$ACCOMPLICE_UPDATE_ATTEMPT" \
    "$ACCOMPLICE_UPDATE_VERSION" "$1" "$2" "${3:-}" || return 1
  if [[ -f "$MAINTENANCE/in-app-update/coordinator.log" ]]; then
    printf 'version=%s phase=result code=%s\n' "$ACCOMPLICE_UPDATE_VERSION" "$1" \
      >>"$MAINTENANCE/in-app-update/coordinator.log" || true
  fi
}
in_app_failure() {
  in_app && [[ "${IN_APP_ABORTING:-}" != yes ]] || return 0
  if journal_open; then
    # Only the leased, locked update/replay can abort. Use the phase on disk,
    # including failures that exited through errexit after publishing it.
    [[ "${IN_APP_CAN_ABORT:-}" == yes ]] || return 0
    case "$(jread phase)" in
      drain | exchange)
        IN_APP_ABORTING=yes
        load_numbered
        if in_app_matches; then abort_numbered; fi ;;
    esac
  elif [[ "${IN_APP_BOUND:-}" == yes ]] &&
    [[ "$(code_hash "$APP")" == "$ACCOMPLICE_UPDATE_OLD" ]] &&
    [[ "$(service probe-replacement)" == ready ]]; then
    in_app_result "${IN_APP_REASON:-refused}" true "${IN_APP_BYTES:-}" || true
  fi
}

update() {
  if in_app; then
    [[ "$#" == 1 && "$1" == "$MAINTENANCE/in-app-update/Accomplice.dmg" ]] ||
      die "Invalid update image."
    ! journal_open && [[ ! -e "$KEEP/updating" ]] && numbered "$APP" ||
      die "An earlier update or recovery is unresolved."
    [[ "$(code_hash "$APP")" == "$ACCOMPLICE_UPDATE_OLD" ]] ||
      die "The installed app changed."
    verify_bundle "$APP" "$ACCOMPLICE_UPDATE_OLD" || die "The installed signature changed."
    IN_APP_BOUND=yes
    IN_APP_CAN_ABORT=yes
  fi
  need_first
  if journal_open; then replay_numbered update; fi
  local kept old_hash target_hash answer
  if [[ -f "$KEEP/updating" ]]; then
    files sync "$KEEP"
    kept="$(cat "$KEEP/updating")"
    [[ ! -e "$kept/data-after-update" ]] || die "An undo is unfinished. Run '$ENTRY undo-update'."
    if numbered "$APP" && [[ "$(code_hash "$APP")" == "$(cat "$kept/target-hash")" ]]; then
      check_update_pair "$kept"
      finish_numbered_start "$kept" update
      return
    fi
    app_closed
    echo "Carrying on with the update that was interrupted."
    [[ -d "$APP" ]] || die "Applications is empty. Verify the saved pair at $kept, restore the signed old app to Applications without opening it, then run '$ENTRY undo-update'."
    service stop-for-replacement || die "The service could not be stopped. Nothing was replaced."
    prove_legacy_stop
  else
    if numbered "$APP"; then numbered_begin update "${1:-}"; return; fi
    app_closed
    space 10
    [[ -z "$(pid "$JOB")" ]] || need_own_copy
    unpack "${1:-}"
    old_hash="$(code_hash "$APP")"
    target_hash="$(code_hash "$NEW")"
    verify_bundle "$APP" "$old_hash" || die "The canonical app signature could not be verified."
    [[ -n "$old_hash" && -n "$target_hash" ]] || die "A bundle identity could not be read."
    cmp -s "$NEW/$HELPER" "$APP/$HELPER" ||
      die "The new app can't read the passwords the installed one saved. Build it with '$ENTRY build' while the installed app is in place."
    [[ "$target_hash" != "$old_hash" ]] || die "That version is already installed. Build a newer one first: $ENTRY build"
    same_volume "$APPS" "$KEEP"
    if [[ -t 0 ]]; then
      echo "Finish any active checks, turn AI off and quit Accomplice before continuing."
      read -rp "Continue with the update? [y/N] " answer
      [[ "$answer" == y || "$answer" == Y ]] || die "Update cancelled."
    fi
    app_closed
    service stop-for-replacement || die "The service could not be stopped. Nothing was replaced. Run this again."
    prove_legacy_stop
    files ai-off "$DATA/accomplice.sqlite" ||
      resume_legacy_without_update "Turn AI off (or confirm the setting after the failed read)."
    # A name of its own, so no update can ever reuse an earlier one's copy.
    echo "Copying all the data."
    if ! { kept="$(mktemp -d "$KEEP/update-$(stamp)-XXXX")" &&
      copy_folder "$DATA" "$kept/data" &&
      record "$kept/old-hash" "$old_hash" &&
      record "$kept/target-hash" "$target_hash" &&
      record "$KEEP/updating" "$kept"; }; then
      if [[ -e "$KEEP/updating" ]]; then
        die "The update pointer could not be synced. Nothing was moved. Run '$ENTRY update' to verify the saved pair and continue."
      fi
      resume_legacy_without_update "The copy could not be saved. The old app and data are unchanged."
    fi
  fi
  same_volume "$APPS" "$kept"
  if [[ ! -e "$kept/old-app" ]]; then
    verify_bundle "$APP" "$(cat "$kept/old-hash")" &&
      verify_bundle "$NEW" "$(cat "$kept/target-hash")" ||
      die "The update bundle identities changed. Nothing was moved."
  fi
  if [[ ! -e "$kept/old-app" ]]; then mv "$APP" "$kept/old-app"; fi
  [[ -e "$APP" ]] || mv "$NEW" "$APP"
  files sync "$APPS"
  files sync "$kept"
  if numbered "$APP"; then
    check_update_pair "$kept"
    finish_numbered_start "$kept" update
    return
  fi
  service prepare-browse-routing || die "The database could not be prepared. Run '$ENTRY undo-update'."
  start_or_explain
  right_settings || echo "Restart the Mac when convenient: this version changed its launch settings."
  mv "$KEEP/updating" "$KEEP/last-update"
  echo "PASS: updated. The data and app from before are in $kept"
}

prepare() {
  need_first
  no_numbered_transaction
  ! numbered "$APP" || die "For a numbered build, run '$ENTRY check' and follow its recovery instructions."
  app_closed
  [[ "$(next_step)" != u* ]] || die "Run '$ENTRY $(next_step)' instead. It hasn't finished."
  service stop-for-replacement || true
  wait_stopped "$JOB"
  service prepare-browse-routing || die "The data could not be prepared. Nothing was deleted. After a first install, '$ENTRY go-back' puts everything back."
  start_or_explain
  echo "PASS: the installed service is running and ready."
}

undo_update() {
  need_first
  if journal_open; then replay_numbered undo-update; fi
  if [[ ! -f "$KEEP/updating" && -f "$LATEST" ]]; then numbered_begin undo-update; return; fi
  local from="$KEEP/updating" kept earlier answer
  [[ -f "$from" ]] || from="$KEEP/last-update"
  [[ -f "$from" ]] || die "There is no update to undo."
  kept="$(cat "$from")"
  [[ -d "$kept/data" ]] || die "The copy in $kept is missing. Nothing was changed."
  if [[ "$from" == "$KEEP/last-update" && ! -e "$kept/data-after-update" ]]; then
    [[ "$(code_hash "$APP")" == "$(cat "$kept/target-hash")" ]] ||
      die "The last update does not match the app in Applications."
  fi
  app_closed
  [[ -e "$APP" ]] || die "Verify the saved pair at $kept. Restore the checked old app to Applications without opening it, then run '$ENTRY undo-update'."
  if [[ -e "$kept/old-app" ]]; then
    verify_bundle "$kept/old-app" "$(cat "$kept/old-hash")" ||
      die "The old bundle signature or identity could not be verified."
  fi
  verify_bundle "$APP" "$(cat "$kept/target-hash")" ||
    verify_bundle "$APP" "$(cat "$kept/old-hash")" ||
    die "The canonical bundle does not belong to this recovery copy."
  same_volume "$APPS" "$kept"
  echo "Saved data: $kept/data"
  echo "Displaced data: $kept/data-after-update"
  if [[ -t 0 ]]; then
    read -rp "Put back the saved copy? [y/N] " answer
    [[ "$answer" == y || "$answer" == Y ]] || die "Recovery cancelled."
  fi
  local stop=stop-for-replacement
  if numbered "$APP"; then stop=stop-for-restore; fi
  service "$stop" || die "The service could not be stopped. Nothing was restored."
  prove_legacy_stop
  if [[ -e "$DATA" && ! -e "$kept/data-after-update" ]]; then mv "$DATA" "$kept/data-after-update"; fi
  # Data from an earlier try may have been opened by the newer app since.
  if [[ -e "$DATA" ]]; then
    earlier="$(mktemp -d "$kept/data-from-earlier-try-XXXX")/data"
    mv "$DATA" "$earlier"
    echo "An earlier undo didn't finish. Anything done in Accomplice since then is kept in $earlier"
  fi
  copy_folder "$kept/data" "$DATA"
  # Without a saved app, the update stopped before it replaced anything.
  if [[ -e "$kept/old-app" && ! -e "$kept/newer-app" &&
    "$(code_hash "$APP")" == "$(cat "$kept/target-hash")" ]]; then
    mv "$APP" "$kept/newer-app"
  fi
  if [[ ! -e "$APP" ]]; then
    rm -rf "$KEEP/copying-app"
    ditto "$kept/old-app" "$KEEP/copying-app"
    mv "$KEEP/copying-app" "$APP"
  fi
  service start-after-replacement ||
    { refuse_other_copy stop; die "The old version is back but did not start. Restart the Mac, then run '$ENTRY undo-update' again."; }
  wait_ready || { refuse_other_copy stop; die "The old version did not become ready. Restart the Mac, then run '$ENTRY undo-update' again."; }
  need_own_copy stop
  mv "$from" "$kept/undone"
  echo "PASS: back to the version and data from before the update. The newer data is in $kept/data-after-update"
  echo "Before enabling AI: Some checks may run again, and you may be charged again. Your daily limit still applies."
}

go_back() {
  no_numbered_transaction
  if [[ -f "$KEEP/updating" ]] || [[ "$(next_step)" == undo-update ]]; then
    die "An update or restore is unfinished. Run '$ENTRY $(next_step)' first."
  fi
  [[ -d "$FIRST" ]] || die "There is no install to go back from."
  app_closed
  local original aside tries=0 old retired
  original="$(cat "$FIRST/original")"
  # Even if it isn't running this second: a service that keeps failing starts again.
  if numbered "$APP"; then
    service stop-for-restore && prove_legacy_stop ||
      die "The numbered job did not stop safely. Nothing was moved."
  elif loaded "$JOB" && [[ -e "$MAIN" ]]; then
    service stop-for-replacement || true
  fi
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
  retired="$KEEP/went-back-$(stamp)"
  mv "$FIRST" "$retired"
  [[ ! -e "$KEEP/last-update" ]] || mv "$KEEP/last-update" "$retired/last-update"
  [[ ! -e "$LATEST" ]] || mv "$LATEST" "$retired/numbered-last-update"
  [[ ! -e "$FAILED_RECOVERY" ]] || mv "$FAILED_RECOVERY" "$retired/failed-recovery"
  echo "PASS: everything is as it was before the install."
}

# flock lives on a fixed inode. The inherited descriptor keeps the lock through
# the pinned native exec and any in-flight child if Terminal is interrupted.
terminal_lock() {
  if [[ "${ACCOMPLICE_TERMINAL_LOCK:-}" == held ]] &&
    /usr/bin/perl -e '
      open(my $fd, "<&=9") or exit 1;
      my @file = lstat($ARGV[0]); my @fd = stat($fd);
      exit(!(@file && @fd && $file[0] == $fd[0] && $file[1] == $fd[1]));
    ' "$MAINTENANCE/terminal.lock"; then return; fi
  mkdir -p "$MAINTENANCE"
  [[ ! -L "$MAINTENANCE" && -O "$MAINTENANCE" && "$(stat -f %Lp "$MAINTENANCE")" == 700 ]] ||
    die "The maintenance directory must be private."
  exec /usr/bin/perl -MFcntl=:flock,:DEFAULT -MPOSIX -e '
    my ($path, $script, @args) = @ARGV;
    sysopen(my $lock, $path, O_RDWR|O_CREAT|O_NOFOLLOW|O_NONBLOCK, 0600) or die "Cannot open maintenance lock\n";
    die "Untrusted maintenance lock\n" unless -f $lock && -O $lock && ((stat($lock))[2] & 077) == 0;
    flock($lock, LOCK_EX|LOCK_NB) or die "Another Terminal operation is active; wait for it to finish.\n";
    POSIX::dup2(fileno($lock), 9) == 9 or die "Cannot inherit maintenance lock\n";
    $ENV{ACCOMPLICE_TERMINAL_LOCK} = "held";
    exec "/bin/bash", $script, @args or die "Cannot start maintenance\n";
  ' "$MAINTENANCE/terminal.lock" "$REPO/tools/reingestion/installed.sh" "$@"
}

source "$REPO/tools/reingestion/numbered.sh"
in_app_init "${1:-}"

case "${1:-}" in
  check)
    # Public numbered check observes the journal, including during retirement.
    # Keep the existing locked behavior for the first/legacy update.
    if ! journal_open && { [[ -f "$KEEP/updating" ]] || ! numbered "$APP"; }; then terminal_lock "$@"; fi ;;
  install | prepare | depth | update | undo-update | restore-update | go-back | __numbered | __resume-update | __settle-update)
    terminal_lock "$@" ;;
esac

case "${1:-}" in
  build | check | prepare | report | update) command="$1"; shift; "$command" "$@" ;;
  install) install_app "${2:-}" ;;
  depth) depth "${2:-}" ;;
  undo-update) undo_update ;;
  restore-update)
    need_first
    if journal_open; then replay_numbered restore-update "${2:-}" "${3:-}"; fi
    [[ ! -f "$KEEP/updating" && "$(next_step)" != undo-update ]] ||
      die "Finish the first update or its undo before starting a numbered recovery."
    numbered "$APP" || die "Use undo-update to restore a pre-enrollment copy."
    numbered_begin restore-update "${2:-}" "${3:-}" ;;
  __resume-update)
    in_app && [[ "$#" == 1 ]] || die "Invalid update resume."
    load_numbered
    in_app_matches && [[ "$N_PHASE" == start ]] || die "This update is not ready to resume."
    replay_numbered update ;;
  __settle-update)
    in_app && [[ "$#" == 1 ]] || die "Invalid update settlement."
    settle_numbered ;;
  __numbered)
    [[ "$#" == 2 && ( "$2" == fresh || "$2" == replay ) ]] || die "Invalid Terminal continuation."
    numbered_continue "$2" ;;
  go-back) go_back ;;
  *) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
