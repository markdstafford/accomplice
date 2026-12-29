#!/bin/bash
# Tries the real install, Keychain, login and update in a spare macOS account.
#   tools/reingestion/spare-account.sh <command>      (see context-agent/wiki/installed-setup.md)
#
# In your own account, from the checkout:
#   prepare       make two versions of the app and set the current one aside
#   finish        put the app that was in Applications back, and show the results
# In the spare account:
#   run           do the checks; run it again after logging out and in
#   stop-early    take the test app out again if you can't finish
#
# It uses no Slack and no AI, and never touches your own account's data or Keychain.
set -euo pipefail
umask 077

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
SHARED=/Users/Shared
APPS=/Applications
KIT="$SHARED/accomplice-rehearsal"
RESULTS="$SHARED/accomplice-rehearsal-results.txt"
APP="$APPS/Accomplice.app"
MINE="$HOME/accomplice-rehearsal"
DONE="$HOME/accomplice-rehearsal-progress"
JOB="gui/$(id -u)/com.accomplice.service.installed"
TOOL="$REPO/tools/reingestion/installed.sh"
PORT=43127
STEP=

die() { trap - EXIT; echo "STOPPED: $*" >&2; exit 1; }
pid() { launchctl print "$JOB" 2>/dev/null | awk '/^\tpid = / && !seen++ {print $3}'; }
quiet_port() { ! nc -z -w 1 127.0.0.1 "$PORT" 2>/dev/null; }

prepare() {
  [[ ! -e "$HOME/accomplice-installed/first/done" ]] || die "Accomplice is already installed here. This rehearsal comes before the install."
  [[ ! -e "$KIT" ]] || die "There is already a rehearsal in $KIT. Run '$0 finish' first."
  ! pgrep -x accomplice-mac >/dev/null || die "Accomplice is open. Quit it (Command-Q), then run this again."
  quiet_port || die "An Accomplice service is running. Stop it, then run this again."
  local image="$REPO/tools/mac/dist/package/Accomplice.dmg" work name
  [[ -f "$image" ]] || die "Run 'tools/reingestion/installed.sh build' first."
  work="$(mktemp -d "$SHARED/accomplice-making.XXXXXX")"
  mkdir "$work/mount" "$work/second"
  cp "$image" "$work/first.dmg"
  echo "Making a second version to update to."
  hdiutil attach "$image" -nobrowse -readonly -mountpoint "$work/mount" >/dev/null 2>&1 || die "Could not open $image."
  ditto "$work/mount/Accomplice.app" "$work/second/Accomplice.app"
  hdiutil detach "$work/mount" >/dev/null 2>&1 || die "Could not close the image. Eject it in Finder, then run this again."
  rmdir "$work/mount"
  # Only the outside changes, as in an ordinary update. The password program doesn't.
  name="$(codesign --display --verbose=2 "$work/second/Accomplice.app" 2>&1 | awk -F= '/^Authority=/ && !seen++ {print $2}')"
  [[ -n "$name" ]] || die "The app isn't signed with your certificate. Build it with 'installed.sh build'."
  /usr/libexec/PlistBuddy -c 'Set :CFBundleVersion 0.0.0.1' "$work/second/Accomplice.app/Contents/Info.plist"
  codesign --force --timestamp=none --preserve-metadata=identifier,entitlements,flags --sign "$name" "$work/second/Accomplice.app"
  codesign --verify --deep --strict "$work/second/Accomplice.app"
  hdiutil create -srcfolder "$work/second" -volname Accomplice -format UDZO "$work/second.dmg" >/dev/null 2>&1 || die "Could not make the second image."
  rm -rf "$work/second"
  mkdir "$work/checkout"
  git -C "$REPO" archive HEAD tools packages/store/src | tar x -C "$work/checkout"
  chmod -R a+rX "$work"
  mkdir -p "$MINE"
  if [[ -e "$APP" && ! -e "$MINE/app" ]]; then mv "$APP" "$MINE/app"; fi
  [[ ! -e "$APP" ]] || die "There is an app both in Applications and in $MINE/app. Move one away."
  mv "$work" "$KIT"
  echo "Ready. In the spare account, run:"
  echo "  $KIT/checkout/tools/reingestion/spare-account.sh run"
}

finish() {
  [[ ! -e "$APP" ]] || [[ ! -e "$MINE/app" ]] || die "The test app is still in Applications. In the spare account, run '$KIT/checkout/tools/reingestion/spare-account.sh stop-early'."
  if [[ -e "$MINE/app" ]]; then mv "$MINE/app" "$APP"; fi
  if [[ -e "$KIT" ]]; then mv "$KIT" "$MINE/kit-$(date +%Y%m%d-%H%M%S)"; fi
  echo "Applications is as it was."
  if [[ -f "$RESULTS" ]]; then echo; cat "$RESULTS"; else echo "There are no results yet."; fi
}

# The results have to be readable from the other account.
note() { echo "$1" | tee -a "$RESULTS"; chmod a+r "$RESULTS"; }
finished() { grep -qxF "$1" "$DONE" 2>/dev/null; }
begin() { STEP="$1"; echo; echo "== $1"; }
passed() { echo "$STEP" >>"$DONE"; note "PASS  $STEP"; STEP=; }
wait_for_return() { local _; read -r -p "$1 Then press Return. " _; }
yes_no() {
  local answer
  while true; do
    read -r -p "$1 (y/n) " answer
    case "$answer" in y | Y | yes) return 0 ;; n | N | no) return 1 ;; esac
  done
}
failed() { trap - EXIT; note "FAIL  $STEP${1:+: $1}"; echo "Run this again to retry, or '$0 stop-early' to take the test app out."; exit 1; }
no_prompts() { ! yes_no "Did macOS ask for a password, or about the Keychain, just now?" || failed "macOS asked for a password or Keychain access"; }
window_works() {
  yes_no "Does the Accomplice window show its first setup screen, with no error?" || failed "the window did not connect"
  no_prompts
}

run() {
  local before now _
  [[ -e "$KIT/first.dmg" ]] || die "Run 'prepare' in your own account first."
  trap '[[ $? == 0 || -z "$STEP" ]] || { note "FAIL  $STEP"; echo "Fix what it says above, then run this again. If it says to restart the Mac, log out of this account and in again instead. To take the test app out: $0 stop-early"; }' EXIT
  trap 'STEP=; echo; echo "Interrupted. Run the same command again."; exit 130' INT
  if [[ ! -f "$DONE" ]]; then
    [[ ! -e "$HOME/Library/Application Support/Accomplice" ]] || die "This account has used Accomplice before. Use a new one."
    quiet_port || die "Accomplice is still running in your own account. Stop it there, then run this again."
    : >"$DONE"
    note "Spare-account check, macOS $(sw_vers -productVersion)"
  fi

  if ! finished "First install"; then
    begin "First install"
    [[ -f "$HOME/accomplice-installed/first/done" ]] || "$TOOL" install "$KIT/first.dmg" >/dev/null
    open "$APP" || true
    echo "- If macOS blocks Accomplice: System Settings, Privacy & Security, Open Anyway."
    echo "- If Accomplice asks: Open Login Items, and turn Accomplice on."
    wait_for_return "Wait until the Accomplice window has settled."
    window_works
    "$TOOL" check >/dev/null
    passed
  fi
  if ! finished "Import length"; then
    begin "Import length"
    ! "$TOOL" depth 29 >/dev/null 2>&1 || failed "29 days was accepted"
    "$TOOL" depth 60
    passed
  fi
  if ! finished "Starts again after a crash"; then
    begin "Starts again after a crash"
    before="$(pid)"
    [[ -n "$before" ]] || failed "the service was not running"
    launchctl kill SIGKILL "$JOB"
    for _ in $(seq 60); do now="$(pid)"; [[ -z "$now" || "$now" == "$before" ]] || break; sleep 1; done
    [[ -n "$now" && "$now" != "$before" ]] || failed "macOS did not start it again"
    "$TOOL" check >/dev/null
    passed
    pid >"$DONE-pid"
    echo
    echo "Now quit Accomplice, log out of this account and log in again. Don't open Accomplice."
    echo "Then run this same command again."
    return
  fi
  if ! finished "Starts at login, with the window closed"; then
    begin "Starts at login, with the window closed"
    ! pgrep -u "$(id -u)" -x accomplice-mac >/dev/null || failed "the window was open"
    "$TOOL" check >/dev/null
    [[ "$(pid)" != "$(cat "$DONE-pid")" ]] || die "This is the same service as before. Log out and in, then run this again."
    passed
  fi
  if ! finished "Update keeps the password"; then
    begin "Update keeps the password"
    if [[ ! -f "$HOME/accomplice-installed/last-update" ]]; then "$TOOL" update "$KIT/second.dmg" >/dev/null; fi
    open "$APP" || true
    wait_for_return "Wait until the Accomplice window has settled."
    window_works
    # Opening the app can change which copy macOS runs.
    "$TOOL" check >/dev/null
    passed
  fi
  if ! finished "Undo the update"; then
    begin "Undo the update"
    wait_for_return "Quit Accomplice (Command-Q)."
    # A failed check below must not ask for a second undo.
    if [[ -f "$HOME/accomplice-installed/updating" || -f "$HOME/accomplice-installed/last-update" ]]; then "$TOOL" undo-update >/dev/null; fi
    "$TOOL" check >/dev/null
    passed
  fi
  if ! finished "Take it all out again"; then
    begin "Take it all out again"
    "$TOOL" go-back >/dev/null
    [[ ! -e "$APP" ]] || failed "the test app is still in Applications"
    passed
  fi
  echo
  echo "All done. Log out, go back to your own account and run 'spare-account.sh finish'."
}

stop_early() {
  if [[ -d "$HOME/accomplice-installed/first" ]]; then "$TOOL" go-back; fi
  # So that 'run' starts from the beginning next time.
  if [[ -f "$DONE" ]]; then mv "$DONE" "$DONE-$(date +%Y%m%d-%H%M%S)"; fi
  [[ ! -e "$APP" ]] || die "There is still an app in Applications that this account didn't put there."
  echo "The test app is out. Go back to your own account and run 'spare-account.sh finish'."
}

case "${1:-}" in
  prepare | finish | run) "$1" ;;
  stop-early) stop_early ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
