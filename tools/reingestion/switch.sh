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

die() { echo "STOPPED: $*" >&2; exit 1; }
setting() { /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null; }
data_of() { setting "$1" EnvironmentVariables:ACCOMPLICE_DATA_DIR; }
pid() { launchctl print "$AGENT" 2>/dev/null | awk '/^\tpid = /{print $3; exit}'; }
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
  [[ -n "$NEW" && -n "$OLD" && -n "$PORT" && "$NEW" != "$OLD" ]] || die "$WAY is damaged. Don't go on."
}
in_use() { data_of "$PLIST" || true; }
need_new() { [[ "$(in_use)" == "$NEW" ]] || die "The new profile is not in use. Run '$0 start' first."; }
need_stopped() {
  [[ -z "$(pid)" ]] || die "The service is still running. Quit the app, then run '$0 stop'."
  [[ -z "$(port_user)" ]] || die "Port $PORT is used by process $(port_user), which is not the launch agent. Stop that first."
}
# An unsigned request answers 401 as soon as the service is up.
wait_ready() {
  for _ in $(seq 120); do
    if [[ -n "$(pid)" && "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/health" || true)" == 401 ]]; then
      return 0
    fi
    sleep 1
  done
  return 1
}
new_folder() {
  local folder
  folder="$PROFILES/Accomplice-clean-$(date +%Y%m%d-%H%M%S)"
  [[ ! -e "$folder" ]] || die "$folder already exists."
  printf '%s' "$folder" >"$WAY/new-profile"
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
  command -v cargo >/dev/null || die "The Mac app needs Rust (cargo), which is not installed."
  free="$(df -g "$HOME" | awk 'NR==2 {print $4}')"
  (( free >= 20 )) || die "Only $free GB free. Have at least 20."
  mkdir -m 700 "$WAY"
  cp -p "$PLIST" "$WAY/$LABEL.plist"
  echo "Old profile:  $old"
  echo "Old build:    ${entry%"$ENTRY"}"
  new_folder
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
  local active model
  active="$(in_use)"
  [[ "$active" == "$OLD" || "$active" == "$NEW" ]] || [[ "$active" == "$PROFILES"/Accomplice-clean-* ]] || die "The launch agent names another profile: $active"
  if [[ ! -e "$NEW" ]]; then
    mkdir -m 700 "$NEW" "$NEW/models"
    for model in "$OLD"/models/*.gguf; do
      if [[ -f "$model" ]]; then
        echo "Copying the local search model."
        cp "$model" "$NEW/models/"
      fi
    done
  fi
  use_node "$REPO"
  ACCOMPLICE_DATA_DIR="$NEW" ACCOMPLICE_PORT="$PORT" pnpm nx run service:install-agent
  wait_ready || die "The new profile did not start. Look in $NEW/service.log, or go back: '$0 stop', then '$0 go-back'."
  echo "The new profile is running."
  report
}

depth() {
  load
  need_new
  use_node "$REPO"
  ACCOMPLICE_PORT="$PORT" node tools/reingestion/set-depth.mjs "$NEW" "${1:-}"
}

report() {
  load
  [[ -f "$NEW/accomplice.sqlite" ]] || die "The new profile has not been started yet."
  use_node "$REPO"
  node tools/reingestion/report.mjs "$NEW"
}

app() {
  load
  [[ -n "$(pid)" ]] || die "The service is not running."
  local entry
  entry="$(setting "$PLIST" ProgramArguments:1)"
  use_node "${entry%"$ENTRY"}"
  exec pnpm nx run mac:dev
}

start_over() {
  load
  need_stopped
  [[ -e "$NEW" ]] || die "The new profile has not been started yet, so there is nothing to start over."
  echo "Kept:         $NEW"
  new_folder
  echo "Now run '$0 start'."
}

go_back() {
  load
  need_stopped
  local tries=0
  launchctl bootout "$AGENT" 2>/dev/null || true
  cp -p "$WAY/$LABEL.plist" "$PLIST"
  # The old job can take a moment to go away.
  until launchctl bootstrap "gui/$(id -u)" "$PLIST"; do
    tries=$((tries + 1))
    (( tries < 10 )) || die "macOS would not load the old launch agent. It is back in place; restart the Mac to load it."
    sleep 2
  done
  wait_ready || die "The old profile did not start. Look in $OLD/service.log."
  echo "The old profile is running."
}

case "${1:-}" in
  prepare | status | stop | start | report | app) "$1" ;;
  depth) depth "${2:-}" ;;
  start-over) start_over ;;
  go-back) go_back ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
