# Sourced by installed.sh only; Terminal owns all mutation.
PENDING="$MAINTENANCE/pending.json"
TRANSACTIONS="$MAINTENANCE/transactions"
LATEST="$MAINTENANCE/latest-update"
FAILED_RECOVERY="$MAINTENANCE/failed-recovery"

nf() { "$NODE" "$REPO/tools/reingestion/numbered-files.mjs" "$@"; }
jread() { nf read "$PENDING" "$1"; }
journal_open() { [[ -e "$PENDING" || -L "$PENDING" ]]; }
offline() {
  "$NODE" --no-global-search-paths "$APP/Contents/Resources/service/app/dist/prepare-browse-routing.js" "$@"
}
command_for() {
  if [[ "$1" == restore-update ]]; then
    printf '%s restore-update %s <original-image-path>' "$ENTRY" "$2"
  else printf '%s %s' "$ENTRY" "$1"; fi
}
load_numbered() {
  [[ ! -L "$APP" ]] && codesign --verify --deep --strict "$APP" ||
    die "The canonical runtime is unavailable or unverified. Leave both pairs in place."
  N_ACTION="$(jread command)" && N_ID="$(jread id)" && N_PHASE="$(jread phase)" &&
    N_OLD="$(jread oldHash)" && N_TARGET="$(jread targetHash)" &&
    N_PIN="$(jread pinHash)" && N_VERSION="$(jread version)" &&
    N_SOURCE="$(jread source)" && N_LIVE="$(jread liveData)" && N_STAGED="$(jread stagedData)" &&
    N_RESTORE_IMAGE="$(jread restoreImage)" ||
    die "The pending transaction cannot be read. Leave the app and data in place."
  N_DIR="$TRANSACTIONS/$N_ID"
  N_STAGE="$APPS/.accomplice-$N_ID/bundle"
  N_DATA="$PROFILES/Accomplice-displaced-$N_ID"
  N_MAIN="$N_DIR/maintenance/Contents/MacOS/accomplice-mac"
  N_NEXT="$(command_for "$N_ACTION" "$N_SOURCE")"
}
pinned() {
  [[ ! -L "$N_DIR" && ! -L "$N_DIR/maintenance" && -f "$N_MAIN" && ! -L "$N_MAIN" ]] &&
    verify_bundle "$N_DIR/maintenance" "$N_PIN" ||
    die "The pinned maintenance bundle could not be verified. Leave the app and data in place."
}
journal_phase() {
  nf phase "$PENDING" "$@"
  N_PHASE="$1"
}
folder_identity() { "$N_MAIN" maintenance-data-identity "$1"; }
close_numbered() {
  mv "$PENDING" "$N_DIR/finished.json"
  files sync "$MAINTENANCE"
  files sync "$N_DIR"
}
verified_canonical() {
  [[ ! -L "$APP" ]] && verify_bundle "$APP" "$1" ||
    die "The canonical app does not match this transaction. Nothing was started."
}
in_app_matches() {
  [[ "$N_ACTION" == update && "$N_ID" == "$ACCOMPLICE_UPDATE_ATTEMPT" &&
     "$N_VERSION" == "$ACCOMPLICE_UPDATE_VERSION" && "$N_OLD" == "$ACCOMPLICE_UPDATE_OLD" &&
     "$N_TARGET" == "$ACCOMPLICE_UPDATE_TARGET" ]]
}
restart_instruction="Restart your Mac before running this recovery command."
recovery_commands() {
  local source="$1" allow_undo="$2"
  if [[ "$allow_undo" == yes ]] &&
     [[ "$(bundle_version "$APPS/.accomplice-$source/bundle")" != 1.0.0 ]]; then
    printf "'%s undo-update' or " "$ENTRY"
  fi
  printf "'%s restore-update %s /absolute/path/to/fixed.dmg'" "$ENTRY" "$source"
}
archived_numbered_failure() {
  local source finished target reason allowed=yes recovery boot
  source="$(cat "$LATEST")"
  nf valid-id "$source" || die "The last recovery ID could not be read."
  if [[ -f "$FAILED_RECOVERY" ]]; then
    finished="$(cat "$FAILED_RECOVERY")"
    nf valid-id "$finished" || die "The failed recovery ID could not be read."
    target="$(nf read "$TRANSACTIONS/$finished/finished.json" targetHash)"
    allowed=no
  else
    finished="$source"
    target="$(nf manifest "$TRANSACTIONS/$source/verified.json" targetHash)"
  fi
  if [[ "$(code_hash "$APP")" == "$target" && -f "$TRANSACTIONS/$finished/outcome" ]]; then
    reason="$(cat "$TRANSACTIONS/$finished/outcome")"
    case "$reason" in
      repair_failed | migration_failed | backup_failed | downgrade_blocked | storage_floor_invalid | startup_failed)
        verified_canonical "$target"
        verify_saved "$source"
        recovery="$(recovery_commands "$source" "$allowed")"
        if [[ "${1:-}" == restore-update && "${2:-}" != "$source" ]]; then
          die "That recovery ID does not match the failed start. Run $recovery."
        fi
        if [[ -f "$TRANSACTIONS/$finished/start-repair.json" ]]; then
          boot="$(service recovery-boot)" || die "The recovery boot cannot be verified. Nothing was exchanged."
          [[ "$boot" == clear ]] || die "$restart_instruction Run $recovery."
        fi
        if [[ "${1:-check}" == check ]]; then
          if [[ "$allowed" == no ]]; then
            die "Accomplice couldn’t start after restoring your data. Use a fixed newer build with your saved copy. Run $recovery."
          fi
          die "Startup reported $reason. Run $recovery."
        fi
        if [[ "$1" == update || ( "$1" == undo-update && "$allowed" == no ) ]]; then
          die "Startup reported $reason. Run $recovery."
        fi ;;
    esac
  fi
}
numbered_check() {
  load_numbered
  pinned
  if [[ "$N_PHASE" != start ]]; then
    die "The $N_ACTION handoff is unfinished. Run '$N_NEXT'. Check does not exchange files or start a job."
  fi
  verified_canonical "$N_TARGET"
  local outcome
  outcome="$(service probe-replacement)" || outcome=uncertain
  case "$outcome" in
    ready) echo "PASS: the installed service is running and ready." ;;
    approval_required) die "Allow Accomplice in Login Items to finish. Then run '$N_NEXT'." ;;
    starting | updating) die "Accomplice is still getting your data ready. Run '$N_NEXT' when it is ready." ;;
    stopped) die "The pending job is stopped. Run '$N_NEXT' to request one start." ;;
    wrong_copy) die "An older copy of Accomplice opened. Open it from Applications." ;;
    uncertain) die "Startup could not be confirmed. Run '$N_NEXT' to continue." ;;
    retiring)
      local source="$N_SOURCE" undo=no guidance boot
      if [[ "$N_ACTION" == update ]]; then source="$N_ID"; undo=yes; fi
      verify_saved "$source"
      guidance="$(recovery_commands "$source" "$undo")"
      boot="$(service recovery-boot)" || die "The recovery boot cannot be verified."
      [[ "$boot" == clear ]] || die "$restart_instruction Run $guidance."
      die "Startup retirement is unfinished. Run $guidance." ;;
    *) die "The background service has not finished starting ($outcome). Run '$N_NEXT'." ;;
  esac
}
replay_numbered() {
  local action="$1" original=yes
  load_numbered
  if [[ "$action" == restore-update && -n "${3:-}" && -n "$N_RESTORE_IMAGE" && "$(nf restore-image "$3")" != "$N_RESTORE_IMAGE" ]]; then
    original=no
  fi
  if [[ "$N_PHASE" == start && ( "$action" == undo-update || "$action" == restore-update ) ]]; then
    local eligible=no
    if [[ "$N_ACTION" == update &&
      ( "$action" == undo-update || "${2:-}" == "$N_ID" ) ]]; then
      eligible=yes
    elif [[ "$N_ACTION" != update && "$action" == restore-update && "${2:-}" == "$N_SOURCE" ]]; then
      eligible=yes
    fi
    if [[ "$eligible" == yes ]]; then
      pinned
      verify_started_pair
      local state
      state="$(service probe-replacement)" || state=uncertain
      case "$state" in
        retiring | repair_expired | migration_failed | backup_failed | downgrade_blocked | storage_floor_invalid | startup_failed)
          if [[ "$action" != "$N_ACTION" || "$original" == no || "$state" == retiring ]]; then
            retire_numbered
            archived_numbered_failure "$action" "${2:-}"
            if [[ "$action" == "$N_ACTION" && "$original" == yes ]]; then archived_numbered_failure; fi
            return
          fi ;;
      esac
    fi
  fi
  [[ "$action" == "$N_ACTION" && ( "$action" != restore-update ||
    ( "${2:-}" == "$N_SOURCE" && "$original" == yes ) ) ]] ||
    die "A numbered operation is unfinished. Run '$N_NEXT', not '$action'."
  pinned
  exec "$N_MAIN" maintenance-replay "$ENTRY" replay
}
verify_saved() {
  local id="$1" source
  nf valid-id "$id" || die "Use the numbered recovery ID printed by update."
  source="$TRANSACTIONS/$id"
  [[ ! -L "$source" ]] &&
    verify_bundle "$APPS/.accomplice-$id/bundle" "$(nf manifest "$source/verified.json" oldHash)" &&
    nf verify "$source/data" "$source/verified.json" ||
    die "The saved bundle or data for recovery $id could not be verified."
}
numbered_begin() {
  local action="$1" id=- old target pin input archive="" saved answer restore_image=
  shift
  old="$(code_hash "$APP")"
  verified_canonical "$old"
  verify_release "$APP"
  mkdir -p "$TRANSACTIONS"
  if [[ -f "$LATEST" ]]; then archived_numbered_failure "$action" "${2:-}"; fi
  if [[ "$action" == update ]]; then
    if [[ -f "$LATEST" ]]; then
      local previous="$TRANSACTIONS/$(cat "$LATEST")"
      if [[ -f "$previous/outcome" && "$old" == "$(nf manifest "$previous/verified.json" targetHash)" ]]; then
        case "$(cat "$previous/outcome")" in
          migration_failed | backup_failed | downgrade_blocked | storage_floor_invalid | startup_failed)
            die "The installed build recorded a startup failure. Run '$ENTRY undo-update' or restore that recovery ID with a fixed build." ;;
        esac
      fi
    fi
    unpack "${1:-}"
    input="$NEW"
    if in_app; then
      [[ "$(code_hash "$input")" == "$ACCOMPLICE_UPDATE_TARGET" &&
         "$(bundle_version "$input")" == "$ACCOMPLICE_UPDATE_VERSION" ]] ||
        die "The candidate app changed."
      /bin/rm -f "$1"
    fi
  else
    if [[ "$action" == undo-update ]]; then
      [[ -f "$LATEST" ]] || die "There is no eligible numbered update to undo."
      id="$(cat "$LATEST")"
    else id="${1:-}"; fi
    verify_saved "$id"
    archive="$TRANSACTIONS/$id"
    saved="$APPS/.accomplice-$id/bundle"
    if [[ "$old" != "$(nf manifest "$archive/verified.json" targetHash)" ]]; then
      local failed=
      [[ -f "$FAILED_RECOVERY" ]] && failed="$(cat "$FAILED_RECOVERY")"
      nf valid-id "$failed" &&
        [[ "$(nf read "$TRANSACTIONS/$failed/finished.json" source)" == "$id" &&
           "$(nf read "$TRANSACTIONS/$failed/finished.json" targetHash)" == "$old" ]] ||
        die "Recovery $id does not match the app in Applications."
    fi
    if [[ "$action" == restore-update ]]; then
      [[ "${2:-}" == /* ]] || die "Use the absolute path to the fixed disk image."
      restore_image="$(nf restore-image "$2")"
      unpack "$2"
      input="$NEW"
    else
      input="$saved"
      [[ "$(bundle_version "$saved")" != 1.0.0 ]] ||
        die "Undo to Accomplice 1.0.0 is not supported. Use '$ENTRY restore-update $id /absolute/path/to/fixed.dmg'."
    fi
  fi
  numbered "$input" || die "This operation needs a numbered build."
  target="$(code_hash "$input")"
  verify_bundle "$input" "$target" && cmp -s "$input/$HELPER" "$APP/$HELPER" ||
    die "The candidate must preserve the installed signed Keychain helper."
  if [[ "$action" == undo-update && "$old" == "$target" ]]; then
    die "This app already matches the saved bundle but failed to start. Use restore-update $id with a fixed newer build."
  fi
  if [[ "$action" != undo-update ]]; then
    nf greater "$(bundle_version "$input")" "$(bundle_version "$APP")" ||
      die "Use a build strictly newer than the installed release."
  fi
  local transaction stage kept pinned_source="$input"
  if in_app; then transaction="$ACCOMPLICE_UPDATE_ATTEMPT"; else transaction="$(nf id)"; fi
  stage="$APPS/.accomplice-$transaction"
  kept="$TRANSACTIONS/$transaction"
  if [[ "$action" == undo-update ]]; then pinned_source="$archive/maintenance"; fi
  pin="$(code_hash "$pinned_source")"
  if [[ "$action" != update ]]; then
    echo "Recovery ID: $id"
    echo "Saved app: $saved"
    echo "Saved data: $archive/data"
    echo "Displaced app: $stage/bundle"
    echo "Displaced data: $PROFILES/Accomplice-displaced-$transaction"
    read -rp "Put back the saved data with Accomplice $(bundle_version "$input")? [y/N] " answer
    [[ "$answer" == y || "$answer" == Y ]] || die "Recovery cancelled."
  fi
  local space_data="$DATA"
  [[ -z "$archive" ]] || space_data="$archive/data"
  local needed
  if ! needed="$(nf space "$APPS" "$MAINTENANCE" "$PROFILES" "$input" "$space_data" "$action" "$pinned_source")"; then
    if [[ "$needed" =~ ^[0-9]+$ ]]; then IN_APP_REASON=space; IN_APP_BYTES="$needed"; fi
    die "Not enough space. The installed pair is unchanged."
  fi
  mkdir -m 700 "$stage" "$kept"
  ditto "$input" "$stage/bundle"
  ditto "$pinned_source" "$kept/maintenance"
  verify_bundle "$stage/bundle" "$target" && verify_bundle "$kept/maintenance" "$pin" &&
    cmp -s "$stage/bundle/$HELPER" "$APP/$HELPER" ||
    die "Staged bundle verification failed. The installed pair is unchanged."
  files sync-tree "$stage"
  files sync "$APPS"
  files sync-tree "$kept"
  files sync "$TRANSACTIONS"
  files sync "$MAINTENANCE"
  files sync "$PROFILES"
  if in_app; then
    [[ "$old" == "$ACCOMPLICE_UPDATE_OLD" && "$target" == "$ACCOMPLICE_UPDATE_TARGET" ]] &&
      verify_bundle "$APP" "$ACCOMPLICE_UPDATE_OLD" &&
      verify_bundle "$stage/bundle" "$ACCOMPLICE_UPDATE_TARGET" ||
      die "The verified update identities changed before handoff."
  fi
  nf pending "$PENDING" "$action" "$transaction" drain "$old" "$target" "$pin" \
    "$(bundle_version "$input")" "$id" - - "$restore_image"
  load_numbered
  pinned
  exec "$N_MAIN" maintenance-replay "$ENTRY" fresh
}
abort_numbered() {
  IN_APP_ABORTING=yes
  verified_canonical "$N_OLD"
  journal_phase abort
  local observed requested=true
  observed="$(service probe-replacement)" || observed=uncertain
  if [[ "$observed" == stopped ]]; then
    service request-start-after-replacement || requested=false
  fi
  if in_app; then
    # Even if the request failed or proof times out, the open window can
    # show the authoritative journal state. This does not confirm readiness.
    open "$APP" || echo "Open Accomplice from Applications."
  fi
  if [[ "$observed" == stopped ]]; then
    "$requested" ||
      die "The unchanged pair has not resumed. Restart your Mac and run '$N_NEXT'."
  elif [[ "$observed" == migration_failed || "$observed" == backup_failed ||
          "$observed" == downgrade_blocked || "$observed" == storage_floor_invalid ||
          "$observed" == startup_failed ]]; then
    if ! in_app; then close_numbered; fi
    die "Nothing was exchanged. The old job reported $observed. Use the previously checked recovery copy."
  elif [[ "$observed" == ready ]] && ! files legacy-hold "$DATA/background-service.json"; then
    :
  elif [[ "$observed" == starting || "$observed" == updating ]] &&
       ! files legacy-hold "$DATA/background-service.json"; then
    in_app || die "The old service is getting ready. Run '$N_NEXT' once it is ready."
  else
    die "No pair was replaced. The old service may still be stopping or could not be confirmed. Run '$N_NEXT' after it stops; restart if needed."
  fi
  finish_numbered_start "$N_DIR" abort
  if in_app; then
    in_app_result "${IN_APP_REASON:-refused}" true "${IN_APP_BYTES:-}"
  fi
  die "The old app and data are unchanged and ready. Run '$ENTRY $N_ACTION' again to begin a new attempt."
}
numbered_stage() {
  verified_canonical "$N_OLD"
  if [[ "$N_ACTION" != update ]]; then
    "$N_MAIN" maintenance-quit || die "window_open: Quit Accomplice, then run '$N_NEXT'."
  fi
  if [[ ! -f "$N_DIR/stopped" ]]; then
    local stop=stop-for-replacement
    [[ "$N_ACTION" == update ]] || stop=stop-for-restore
    if ! service "$stop"; then
      echo "stop_timeout: a clean stop was not proved; no pair was replaced." >&2
      if in_app; then IN_APP_REASON=stop; exit 1; fi
      abort_numbered
    fi
    record "$N_DIR/stopped" proved
  fi
  prove_numbered_quiescence
  if [[ "$N_ACTION" == update ]]; then
    echo "Saving a copy of your data…"
    if in_app; then
      local needed
      if ! needed="$(nf space "$APPS" "$MAINTENANCE" "$PROFILES" - "$DATA" update)"; then
        if [[ "$needed" =~ ^[0-9]+$ ]]; then IN_APP_BYTES="$needed"; fi
        IN_APP_REASON=space
        die "Not enough space. The installed pair is unchanged."
      fi
    fi
    if ! { N_LIVE="$(folder_identity "$DATA")" &&
      { in_app || nf space "$APPS" "$MAINTENANCE" "$PROFILES" - "$DATA" update; } &&
      nf product-copy "$DATA" "$N_DIR/data" &&
      offline numbered-backup "$N_DIR/data/accomplice.sqlite" "$N_VERSION" &&
      nf seal "$N_DIR/data" "$N_DIR/verified.json" "$N_OLD" "$N_TARGET" "$N_LIVE"; }; then
      echo "backup_failed: the update copy could not be verified." >&2
      if in_app; then IN_APP_REASON=backup; exit 1; fi
      abort_numbered
    fi
    "$N_MAIN" maintenance-quit || {
      echo "window_open: Accomplice did not quit." >&2
      if in_app; then IN_APP_REASON=window; exit 1; fi
      abort_numbered
    }
    journal_phase exchange "$N_LIVE" -
  else
    verify_saved "$N_SOURCE"
    if [[ "$N_ACTION" == restore-update ]]; then
      offline numbered-floor "$N_VERSION" ||
        { echo "downgrade_blocked: The fixed build cannot meet the live floor." >&2; abort_numbered; }
    fi
    nf space "$APPS" "$MAINTENANCE" "$PROFILES" - "$TRANSACTIONS/$N_SOURCE/data" "$N_ACTION"
    # During drain a partial staging folder has never been exchanged.
    rm -rf "$N_DATA"
    copy_folder "$TRANSACTIONS/$N_SOURCE/data" "$N_DATA"
    nf verify "$N_DATA" "$TRANSACTIONS/$N_SOURCE/verified.json"
    offline numbered-ai-off "$N_DATA/accomplice.sqlite" "$N_VERSION"
    nf hold "$N_DATA"
    nf recovered "$N_DATA" "$N_SOURCE"
    files sync-tree "$N_DATA"
    files sync "$PROFILES"
    N_LIVE="$(folder_identity "$DATA")" && N_STAGED="$(folder_identity "$N_DATA")" ||
      die "Both data folder identities could not be verified. Run '$N_NEXT'."
    journal_phase exchange "$N_LIVE" "$N_STAGED"
  fi
}
prove_numbered_quiescence() {
  files legacy-hold "$DATA/background-service.json" &&
    [[ "$(service probe-replacement)" == stopped ]] &&
    offline verify-ownership ||
    die "The hold or quiescence could not be verified. Run '$N_NEXT'."
}
numbered_exchange() {
  local observed other
  observed="$(code_hash "$APP")"
  if [[ "$N_ACTION" == update && "$observed" == "$N_OLD" && "$1" != fresh ]]; then
    abort_numbered
  fi
  if [[ "$observed" == "$N_OLD" ]]; then other="$N_TARGET"
  elif [[ "$observed" == "$N_TARGET" ]]; then other="$N_OLD"
  else die "The app does not match either recorded bundle. No exchange was made."; fi
  verified_canonical "$observed"
  verify_bundle "$N_STAGE" "$other" || die "The staged bundle does not match the journal."
  prove_numbered_quiescence
  "$N_MAIN" maintenance-window-closed ||
    { if [[ "$N_ACTION" == update && "$observed" == "$N_OLD" ]]; then
        echo "window_open: Accomplice reopened before the exchange." >&2
        if in_app; then IN_APP_REASON=window; exit 1; fi
        abort_numbered
      fi
      die "window_open: Quit the window and run '$N_NEXT'."; }

  if [[ "$N_ACTION" == update ]]; then
    [[ "$(folder_identity "$DATA")" == "$N_LIVE" ]] ||
      die "The live data folder does not match the recorded recovery pair."
    nf verify "$N_DIR/data" "$N_DIR/verified.json" "$N_OLD" "$N_TARGET"
  else
    local live staged
    live="$(folder_identity "$DATA")"; staged="$(folder_identity "$N_DATA")"
    files legacy-hold "$N_DATA/background-service.json" ||
      die "The displaced or staged folder is missing its hold."
    if [[ "$live" == "$N_LIVE" && "$staged" == "$N_STAGED" && "$observed" == "$N_OLD" ]]; then
      "$N_MAIN" maintenance-exchange "$DATA" "$N_DATA" ||
        die "exchange_failed: Run '$N_NEXT'."
    elif [[ "$live" != "$N_STAGED" || "$staged" != "$N_LIVE" ]]; then
      die "The data folders do not match the journal. Nothing was started."
    fi
    [[ "$(folder_identity "$DATA")" == "$N_STAGED" && "$(folder_identity "$N_DATA")" == "$N_LIVE" ]] ||
      die "The exchanged data identities could not be confirmed."
    files sync "$PROFILES"
  fi
  if [[ "$observed" == "$N_OLD" ]]; then
    if ! "$N_MAIN" maintenance-window-closed; then
      IN_APP_REASON=window
      die "window_open: Quit the window and run '$N_NEXT'."
    fi
    if ! "$N_MAIN" maintenance-exchange "$APP" "$N_STAGE"; then
      IN_APP_REASON=exchange
      die "exchange_failed: Run '$N_NEXT'."
    fi
  fi
  verified_canonical "$N_TARGET"
  verify_bundle "$N_STAGE" "$N_OLD" || die "The displaced app identity could not be confirmed."
  files sync "$APPS"
  files sync "$(dirname "$N_STAGE")"
  if [[ "$N_ACTION" == update ]]; then
    record "$LATEST" "$N_ID"
    if [[ -f "$KEEP/last-update" ]]; then
      mv "$KEEP/last-update" "$N_DIR/legacy-archived"
      files sync "$KEEP"
      files sync "$N_DIR"
    fi
    echo "Recovery ID: $N_ID"
  elif [[ -f "$LATEST" ]]; then
    mv "$LATEST" "$N_DIR/previous-update"
    files sync "$MAINTENANCE"
    files sync "$N_DIR"
  fi
  if [[ -f "$FAILED_RECOVERY" ]]; then
    mv "$FAILED_RECOVERY" "$N_DIR/previous-failed-recovery"
    files sync "$N_DIR"
    files sync "$MAINTENANCE"
  fi
  journal_phase start
}
verify_started_pair() {
  verified_canonical "$N_TARGET"
  verify_bundle "$N_STAGE" "$N_OLD" || die "The displaced app does not match the journal."
  if [[ "$N_ACTION" == update ]]; then
    [[ "$(folder_identity "$DATA")" == "$N_LIVE" ]] ||
      die "The canonical data folder does not match the journal."
    verify_saved "$N_ID"
    [[ "$(nf manifest "$N_DIR/verified.json" targetHash)" == "$N_TARGET" &&
       "$(nf manifest "$N_DIR/verified.json" dataId)" == "$N_LIVE" ]] ||
      die "The recovery inventory belongs to another pair."
  else
    [[ "$(folder_identity "$DATA")" == "$N_STAGED" && "$(folder_identity "$N_DATA")" == "$N_LIVE" ]] ||
      die "The active and displaced folders do not match the journal."
    verify_saved "$N_SOURCE"
  fi
}

retire_numbered() {
  local reason
  verify_started_pair
  reason="$(service retire-replacement)" ||
    die "The stopped job, registration, or writer could not be verified. Run '$N_NEXT' to finish startup."
  case "$reason" in
    repair_failed | migration_failed | backup_failed | downgrade_blocked | storage_floor_invalid | startup_failed) ;;
    *) die "The retirement outcome could not be verified." ;;
  esac
  record "$N_DIR/outcome" "$reason"
  if [[ "$N_ACTION" == update ]]; then
    record "$LATEST" "$N_ID"
  else
    record "$LATEST" "$N_SOURCE"
    record "$FAILED_RECOVERY" "$N_ID"
  fi
  close_numbered
}

settle_numbered() {
  load_numbered
  pinned
  in_app_matches || die "The pending journal is not this update attempt."
  if [[ "$N_PHASE" == abort ]]; then
    verified_canonical "$N_OLD"
    finish_numbered_start "$N_DIR" abort-check
    in_app_result refused true
  elif [[ "$N_PHASE" == start ]]; then
    verify_started_pair
    [[ "$(service probe-replacement)" == ready ]] || die "Startup is not ready."
    finish_numbered_start "$N_DIR" settle "$N_ACTION"
  fi
}

numbered_continue() {
  if in_app; then IN_APP_CAN_ABORT=yes; fi
  load_numbered
  pinned
  case "$N_PHASE" in
    abort) abort_numbered ;;
    drain)
      if [[ "$1" != fresh && "$N_ACTION" == update ]]; then abort_numbered; fi
      numbered_stage ;;
  esac
  if [[ "$N_PHASE" == exchange ]]; then numbered_exchange "$1"; fi
  verify_started_pair
  local state start_command=request-start-after-replacement
  state="$(service probe-replacement)" || state=uncertain
  if [[ "$state" == retiring ]]; then
    retire_numbered
    archived_numbered_failure
  fi
  if [[ ! -f "$N_DIR/window-requested" ]]; then
    if open "$APP"; then record "$N_DIR/window-requested" yes
    else echo "Open Accomplice from Applications."; fi
  fi
  if [[ "$state" != ready && "$state" != wrong_copy && "$state" != incompatible ]]; then
    [[ "$1" != replay ]] || start_command=resume-start-after-replacement
    local started=
    while :; do
      state="$(service "$start_command")" ||
        die "The start request could not be confirmed. Run '$N_NEXT' to continue."
      [[ "$state" == observing ]] || break
      # The native journal owns the observation deadline. This outer bound
      # also stops polling if an unexpected child repeatedly says observing.
      [[ -n "$started" ]] || started=$SECONDS
      (( SECONDS - started < 30 )) || { state=repair_expired; break; }
      start_command=observe-start-after-replacement
      sleep 1
    done
  fi
  case "$state" in
    ready | approved | wrong_copy | incompatible)
      finish_numbered_start "$N_DIR" "$N_ACTION" "$N_ACTION" "$state" ;;
    migration_failed | backup_failed | downgrade_blocked | storage_floor_invalid | startup_failed)
      retire_numbered
      archived_numbered_failure ;;
    approval_required)
      die "Allow Accomplice in Login Items to finish. Then run '$N_NEXT'." ;;
    *)
      if in_app; then in_app_result repair_failed false; fi
      die "Startup could not be confirmed. The background service hasn’t finished starting. Run '$N_NEXT' to continue." ;;
  esac
}
