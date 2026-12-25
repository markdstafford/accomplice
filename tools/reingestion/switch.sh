#!/bin/bash
# Switches the running service between the old profile and a new, empty one.
#   tools/reingestion/switch.sh <command>      (see context-agent/wiki/clean-reingestion.md)
#
#   prepare     save the way back and choose the new profile's folder; changes nothing running
#   status      which profile is in use, and whether it is running
#   stop        stop the running service and wait until it is down
#   start       start the new profile
#   depth DAYS  set the new profile's import depth, before Slack is connected
#   report      count the new profile's messages
#   app         run the Mac app that matches the profile in use
#   start-over  choose another new folder, after a wrong choice; keeps the one before it
#   go-back     start the old profile again
#
# The owner runs this in Terminal. It writes a launch agent, which security software may flag
# when an agent session does it.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
LABEL=com.accomplice.service.dev
AGENT="gui/$(id -u)/$LABEL"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PROFILES="$HOME/Library/Application Support"
WAY="$HOME/accomplice-way-back"
ENTRY=/apps/service/dist/development.js

die() { trap - EXIT; echo "STOPPED: $*" >&2; exit 1; }
trap 'trap - EXIT; echo "Interrupted. Run the same command again, or see where things are with: $0 status" >&2; exit 130' INT
trap '[[ $? == 0 ]] || echo "STOPPED: a command failed; see above. It is safe to run this again." >&2' EXIT
setting() { /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null; }
data_of() { setting "$1" EnvironmentVariables:ACCOMPLICE_DATA_DIR; }
pid() { launchctl print "$AGENT" 2>/dev/null | awk '/^\tpid = / && !seen++ {print $3}'; }
port_user() { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1 || true; }
use_node() {
  cd "$1"
  local want; want="$(cat .node-version)"
  if command -v fnm >/dev/null; then
    eval "$(fnm env --shell bash)"
    fnm use --install-if-missing >/dev/null || die "Could not switch to Node $want."
  fi
  [[ "$(node --version)" == "v$want" ]] || die "This needs Node $want."
}
load() {
  [[ -f "$WAY/new-profile" && -f "$WAY/$LABEL.plist" ]] || die "Run '$0 prepare' first."
  NEW="$(cat "$WAY/new-profile")"
  OLD="$(data_of "$WAY/$LABEL.plist")"
  PORT="$(setting "$WAY/$LABEL.plist" EnvironmentVariables:ACCOMPLICE_PORT)"
  OLD_BUILD="$(setting "$WAY/$LABEL.plist" ProgramArguments:1)"
  OLD_BUILD="${OLD_BUILD%"$ENTRY"}"
  [[ -n "$NEW" && -n "$OLD" && -n "$PORT" && "$NEW" != "$OLD" ]] || die "$WAY is damaged. Don't go on."
}
in_use() { data_of "$PLIST" || true; }
need_new() { [[ "$(in_use)" == "$NEW" ]] || die "The new profile is not in use. Run '$0 start' first."; }
need_stopped() {
  [[ -z "$(pid)" ]] || die "The service is still running. Quit the app, then run '$0 stop'."
  [[ -z "$(port_user)" ]] || die "Port $PORT is used by process $(port_user), which is not the launch agent. Stop that first."
}
# The port answers before the database is open, so wait for the log line that
# this exact process writes once it is ready.
wait_ready() {
  local now
  for _ in $(seq 120); do
    now="$(pid)"
    if [[ -n "$now" ]] && grep -q "\"pid\":$now,.*\"service ready\"" "$1/service.log" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}
# The commit alone can be right while the built files are not.
fingerprint() {
  git -C "$1" rev-parse HEAD
  (cd "$1" && find apps/service packages -name node_modules -prune -o -path '*/dist/*' -name '*.js' -type f -print0 |
    sort -z | xargs -0 shasum | shasum | cut -d' ' -f1)
}
new_folder() {
  local folder
  folder="$PROFILES/Accomplice-clean-$(date +%Y%m%d-%H%M%S)"
  [[ ! -e "$folder" ]] || die "$folder already exists."
  printf '%s' "$folder" >"$1/new-profile"
  echo "New profile:  $folder"
}

prepare() {
  [[ ! -e "$WAY" ]] || die "The way back is already saved in $WAY. Nothing changed."
  [[ -f "$PLIST" ]] || die "There is no launch agent at $PLIST."
  local old entry free
  old="$(data_of "$PLIST")" && [[ -f "$old/accomplice.sqlite" ]] || die "The launch agent doesn't name a profile with a database."
  entry="$(setting "$PLIST" ProgramArguments:1)"
  [[ "$entry" == *"$ENTRY" && -f "$entry" ]] || die "The launch agent doesn't name a built checkout."
  [[ "$(cd "${entry%"$ENTRY"}" && pwd -P)" != "$REPO" ]] || die "This checkout runs the old profile. Use a separate one."
  [[ -f "$REPO$ENTRY" ]] || die "Build this checkout first."
  command -v cargo >/dev/null && command -v cargo-tauri >/dev/null || die "The Mac app needs Rust and the Tauri command (cargo and cargo-tauri)."
  free="$(df -g "$HOME" | awk 'NR==2 {print $4}')"
  (( free >= 20 )) || die "Only $free GB free. Have at least 20."
  local draft commit
  commit="$(fingerprint "${entry%"$ENTRY"}")"
  # Appears all at once, so an interruption leaves nothing half saved.
  draft="$(mktemp -d "$WAY.XXXXXX")"
  cp -p "$PLIST" "$draft/$LABEL.plist"
  echo "$commit" >"$draft/old-build"
  echo "Old profile:  $old"
  echo "Old build:    ${entry%"$ENTRY"} at ${commit:0:7}"
  new_folder "$draft"
  mv "$draft" "$WAY"
  echo "Way back:     $WAY"
  echo "Ready. Nothing has been stopped or changed."
}

status() {
  load
  case "$(in_use)" in
    "$OLD") echo "In use:   the OLD profile, $OLD" ;;
    "$NEW") echo "In use:   the NEW profile, $NEW" ;;
    *) echo "In use:   neither profile: $(in_use)" ;;
  esac
  if [[ -n "$(pid)" ]]; then echo "Service:  running"; else echo "Service:  stopped"; fi
}

stop() {
  load
  if [[ -n "$(pid)" ]]; then
    launchctl kill SIGTERM "$AGENT"
    for _ in $(seq 120); do
      [[ -z "$(pid)" && -z "$(port_user)" ]] && break
      sleep 1
    done
  fi
  need_stopped
  echo "The service is stopped."
}

start() {
  load
  need_stopped
  local active model tries=0
  active="$(in_use)"
  [[ "$active" == "$OLD" || "$active" == "$NEW" ]] || [[ "$active" == "$PROFILES"/Accomplice-clean-* ]] || die "The launch agent names another profile: $active"
  mkdir -p -m 700 "$NEW" "$NEW/models"
  for model in "$OLD"/models/*.gguf; do
    if [[ -f "$model" && ! -e "$NEW/models/${model##*/}" ]]; then
      echo "Copying the local search model."
      cp "$model" "$NEW/copying-model"
      mv "$NEW/copying-model" "$NEW/models/${model##*/}"
    fi
  done
  use_node "$REPO"
  unset "${!ACCOMPLICE_@}"
  # The old job can take a moment to go away.
  until ACCOMPLICE_DATA_DIR="$NEW" ACCOMPLICE_PORT="$PORT" ACCOMPLICE_LOG_LEVEL=info \
    ACCOMPLICE_SECRET_STORE=keychain ACCOMPLICE_DEV_FIXTURES=0 pnpm nx run service:install-agent; do
    tries=$((tries + 1))
    (( tries < 3 )) || die "The launch agent could not be installed. Run '$0 start' again, or '$0 go-back'."
    sleep 3
  done
  wait_ready "$NEW" || die "The new profile did not become ready. Look in $NEW/service.log, or go back: '$0 stop', then '$0 go-back'."
  echo "The new profile is running."
  report
}

depth() {
  load
  need_new
  [[ "${1:-}" =~ ^[0-9]+$ ]] && (( 10#$1 >= 30 )) || die "Give a number of days, at least 30: $0 depth 60"
  [[ -n "$(pid)" ]] || die "The service is not running. Run '$0 start' first."
  use_node "$REPO"
  ACCOMPLICE_PORT="$PORT" node tools/reingestion/set-depth.mjs "$NEW" "${1:-}"
}

report() {
  load
  [[ -f "$NEW/accomplice.sqlite" ]] || die "The new profile has not been started yet."
  use_node "$REPO"
  echo "New profile:  $NEW"
  node tools/reingestion/report.mjs "$NEW"
}

app() {
  load
  [[ -n "$(pid)" ]] || die "The service is not running. Run '$0 start' for the new profile, or '$0 go-back' for the old one."
  local entry
  entry="$(setting "$PLIST" ProgramArguments:1)"
  use_node "${entry%"$ENTRY"}"
  exec pnpm nx run mac:dev
}

start_over() {
  load
  need_stopped
  if [[ ! -e "$NEW" ]]; then
    echo "A new folder is already chosen: $NEW"
    return
  fi
  echo "Kept:         $NEW"
  new_folder "$WAY"
  echo "Now run '$0 start'."
}

go_back() {
  load
  need_stopped
  local tries=0 commit
  commit="$(cat "$WAY/old-build")"
  # A newer build would upgrade the old database for good.
  [[ -f "$OLD_BUILD$ENTRY" && "$(fingerprint "$OLD_BUILD")" == "$commit" ]] ||
    die "The old build at $OLD_BUILD has changed. Put it back to commit ${commit%%$'\n'*} and build it, then run this again. Nothing was changed."
  launchctl bootout "$AGENT" 2>/dev/null || true
  cp -p "$WAY/$LABEL.plist" "$PLIST"
  # The old job can take a moment to go away.
  until launchctl bootstrap "gui/$(id -u)" "$PLIST"; do
    tries=$((tries + 1))
    (( tries < 10 )) || die "macOS would not load the old launch agent. It is back in place; restart the Mac to load it."
    sleep 2
  done
  wait_ready "$OLD" || die "The old profile did not become ready. Look in $OLD/service.log."
  echo "The old profile is running."
}

case "${1:-}" in
  prepare | status | stop | start | report | app) "$1" ;;
  depth) depth "${2:-}" ;;
  start-over) start_over ;;
  go-back) go_back ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
