---
created: 2026-12-29
last_updated: 2026-12-29
status: approved
issue: 259
specced_by: autocatalyst
---
# Enhancement: Make installed Mac updates safe to interrupt and undo

**Size:** One enhancement run. **Main risk:** macOS can start the displaced service after replacement. Verify the running copy before it can write newer data or serve conversations.

| Part | Change | Size | Main risk |
| --- | --- | --- | --- |
| Build | Patch packaging to stamp one SemVer | Small | App and service report different versions. |
| Stop and backup | Patch existing maintenance, job drain and Browse backup | Medium | A writer or paid send outlives the stop. |
| Numbered replacement and recovery | Replace two app moves with one exchange; restore by exchanging the whole data folder | Medium | An interruption between restore exchanges leaves mismatched app and data paths. |
| Storage | Add a SQLite release floor | Small | A crash loses the floor before migration. |
| Connection | Patch health and the existing shell | Small | A displaced service is mistaken for readiness. |

The first update from today's `0.0.0` keeps the existing script path and its documented two-move gap. The new exchange protocol applies between numbered builds. Pause at `spec.human_review`; wait for #258 to merge, then recheck shutdown and migration sequencing against refreshed main.

## HARD LIMITS, FOR EVERY AGENT IN THIS RUN, IN EVERY STEP

Copy this section into the spec unchanged.

- NEVER touch the owner's installed app or anything it uses: `/Applications/Accomplice.app`, the `com.accomplice.service.installed` job, `~/Library/Application Support/Accomplice*`, `~/Library/Logs/Accomplice`, `~/accomplice-app`, `~/accomplice-installed`, port 43127, the real login Keychain, or login items. Not even to read them. The owner is using this app now.
- Never run `installed.sh`, `spare-account.sh`, `switch.sh`, the signing script, `smoke-keychain.mjs` or the host packaging probe on this Mac outside the fake-Mac tests that already exist.
- Do not create releases, tags, secrets, certificates, signing keys or GitHub environments. Those are the owner's steps. List each one in the spec, with what it's for and roughly how long it takes. Tests use throwaway keys they generate themselves.
- Tests use made-up data, a throwaway Keychain, a throwaway home folder and random ports. No model calls and no Slack calls.

## Parent feature

[Self-signed Mac install](feature-self-signed-mac-install.md) bundles a window and its launchd service. [Installed Mac startup, credentials, and repeat updates](enhancement-installed-mac-start-credentials-and-repeat-updates.md) adds credential continuity and data preparation between installs.

## What

A numbered update replaces the app and service together after checking a complete recovery copy. An interruption preserves a complete app and data it can read. If the new version cannot serve the live data, the owner can restore the previous app and data together or restore the saved data with a fixed newer build.

## Why

A stopped job is not proof that its writer finished cleanly. Two app moves leave a gap, and macOS can keep starting a moved copy. Closing those gaps protects daily updates and gives #72 a handoff to reuse.

## User stories

- The owner can update a numbered build and reopen with conversations and settings intact.
- The owner can interrupt an update and see which complete version is installed and which command to run next.
- The owner can put back the preceding app and data, or use a fixed newer build, without admitting an older writer to newer data.

## Design changes

```mermaid
flowchart LR
    A[Verify and stage while app works] --> B[Stop and save a copy]
    B --> C[Quit window and exchange bundle]
    C --> D[Reopen from Applications]
    D --> E{Verified health}
    E -- Ready --> F[Normal list]
    E -- Older copy proved --> G[Show in Applications]
    E -- Migration failed --> H[How to go back]
```

The owner has approved these screens. Use `CenterPane` and `StatePane` inside the normal window with its toolbar and views column. Keep Triage unchanged. Use shared tokens, keyboard focus and reduced-motion behavior. Replace content only when conversations cannot be shown. When the old app remains usable, keep its list and print the outcome in Terminal; #72 can read it for its toolbar panel.

| State | Approved content |
| --- | --- |
| Updating | Spinner and **Updating to Accomplice {version}**. One line: **Saving a copy of your data…**, then after reopen **Getting your data ready…**. No checklist or estimate. |
| Wrong copy proved | **An older copy of Accomplice opened**. **The update is installed and your data is safe. Quit Accomplice, restart your Mac, then open it from Applications.** Button: **Show in Applications**. Extra rebind steps belong in written instructions only. |
| Migration failed | **Accomplice couldn’t update your data**. **The copy saved before the update is safe. You can go back to the previous version and keep working.** Button: **How to go back**. Say the copy is safe only when verification succeeded. |

For an incompatible or unverified job, explain the connection problem without claiming an older copy opened. During an interrupted handoff, show the script action to take, not a control that releases the hold. After numbered recovery, the existing AI settings warn before enabling: **Some checks may run again, and you may be charged again. Your daily limit still applies.**

**Normal downtime:** Building, staging and verifying the candidate do not interrupt the app. Conversations are unavailable from the start of drain through checked backup, exchange, reopen, any migration and Browse preparation, and verified readiness. The window is absent only from normal quit through reopen. Each numbered update keeps the displaced signed bundle and one verified copy of SQLite, including committed WAL data, models, settings and other product data. Exclude Keychain bytes, live locks, sockets and live SQLite sidecars from the backup's startup payload.

## Technical changes

### Affected files

- `tools/reingestion/installed.sh`, `tools/mac/{package,bundle-service}.mjs` — dispatch and replay the two update paths, stamp SemVer and verify the candidate.
- `apps/mac/src-tauri/src/connection/{installed,intent,supervisor}.rs` and `apps/service/src/{boot,lock,background-intent,browse-preparation}.ts` — supervise stop/start, keep ownership through exchange and reuse Browse preparation.
- `apps/service/src/{app,database-client,database-worker}.ts`, post-#258 live drain, Slack and AI jobs, `packages/store/src/database.ts` and migrations — drain, snapshot, guard writes and report failures.
- `packages/contract/src/{service,routes}.ts`, OpenAPI, `packages/sdk/src/rest.ts`, native decoder, Mac shell/connection and AI settings — implement versioned health and the approved states.
- `tools/verify/reingestion-installed.test*.mjs`, existing CI fixtures and `context-agent/wiki/{installed-mac,installed-setup,service-storage,code-map}.md` — qualify and document update and recovery.

### Changes

#### Dispatch and recovery precedence

Use the verified canonical bundle identity and durable records, not timestamps or the mere existence of `last-update`.

| Situation | Script action |
| --- | --- |
| Unfinished numbered transaction | It owns dispatch. Rerun its recorded command; refuse a new update or different recovery while it is open. If a pre-exchange update is interrupted and the old bundle is still canonical, finish the abort before accepting a new command. |
| Unfinished first update or its undo | Use the existing `updating`/`last-update` and recovery directory evidence to finish that operation, even with the numbered target installed or Applications temporarily empty. Validate the saved `0.0.0` identity and first target identity recorded with the recovery copy. |
| No unfinished operation | A fresh update from verified `0.0.0` uses today's path. A fresh update from any numbered build uses the numbered path. Undo selects the latest eligible numbered pair, or the first update's legacy pair only if it is still the latest replacement and the canonical app matches its recorded target. |

A numbered attempt suspends legacy selection while open. An abort **before exchange** leaves the previous recovery selection unchanged. Once the verified exchange installs B, the numbered record supersedes the legacy pointer, even if B fails migration. If interrupted before recording that result, reconcile it from the actual canonical identity before routing another command. Archive the legacy pointer without deleting its files. Undo of B restores A and does not reactivate the archived pointer.

`go-back` refuses while an update or restore is unfinished. Otherwise use the existing pre-install path, leave the private maintenance directory and locks in place, and retire the old install's dispatch records. `prepare` cannot bypass an open numbered transaction.

#### One-time update from `0.0.0`

Keep today's `update` and `undo_update` moves, wrong-copy detection and recovery commands. Do not add a legacy transaction. Ask the owner to finish active checks, turn off AI, quit Accomplice and confirm in Terminal. After proving quiescence, read `ai_language_settings` without writing. If AI is on **or the read fails**, do not copy data, publish `updating` or replace the app. Use the unchanged canonical app's existing `start-after-replacement` to release the hold and resume non-forcibly; verify legacy readiness before reporting that the app is available. Tell the owner to turn AI off (or confirm the setting after a failed read) and rerun `update`. If resume fails, report that the old app and data are unchanged but the service has not resumed; give the existing restart and start-after-replacement steps. Do not leave the owner in a loop of repeating the AI check while held. Replay of an already checked copy does not ask again. The checked legacy copy restores AI off; warn about repeat charges before re-enabling.

`copy_folder` currently publishes with `mv` without flushing the copy, and `updating` is written separately. Sync the completed folder, then atomically publish and sync the existing marker before the first move. Require the v1 hold and verified quiescence before copying or moving data, including on undo replay. Refuse cross-volume app moves rather than copying a partial app into Applications. The folder copy remains the legacy undo source.

The script still calls `prepare-browse-routing` after installing the first numbered app. On the exact supported unenrolled schema, that command checks eligibility read-only and defers writing to startup. Canonical numbered start may proceed past a generic refusal only after proving eligibility. Startup takes ownership, checks or takes its SQLite backup, and enrolls as below. In the inspected tree (`da9148a5128e`), legacy `boot.ts` calls `installedBrowseAllowed` before writable startup, and `browse-preparation.ts` calls `assertCurrentSchema()`. The unchanged binary rejects the new exact migration hash. It can still latch `browse-preparation.json`; archive that generic marker under ownership only after the canonical numbered service independently proves schema and Browse certification. A genuine preparation failure stays blocked.

For the first numbered start, use canonical `start-after-replacement` in request-only mode; bypass its old ready wait and the shell's legacy `wait_ready`. Use the shared start, readiness and replay rules below. `check` marks the first update complete only on proven readiness. A verified migration failure points to legacy `undo-update`; a wait timeout alone does not. Legacy undo retains its existing start and readiness path.

**Written two-move recovery:** If Applications is empty after power loss, keep Accomplice closed. Read the recovery directory named in `~/accomplice-installed/updating` and verify its saved `old-app` and `data`. Copy `old-app` with `ditto` to a private temporary directory on the Applications volume, verify the signed copy, then rename it to `/Applications/Accomplice.app` only if that path is still absent. Leave the saved pair, live data and marker alone. **Do not open it yet.** Run `tools/reingestion/installed.sh undo-update` to restore matching data and resume. If the saved pair cannot be verified, stop without overwriting anything.

#### Numbered bundle exchange and replay owner

Stamp one SemVer in signed bundle metadata, native startup and the service manifest; include it in cache inputs. Development and unnumbered builds stay `0.0.0`; #72's first GitHub release is `1.0.0`. Require strictly greater SemVer precedence for numbered updates. Before hold, verify the complete signature, fixed identifiers, version agreement and exact signed Keychain helper bytes. Stage on the Applications volume. Sync intent with both bundle identities, perform same-volume `renameatx_np(RENAME_SWAP)` and sync both parents. Retain the displaced bundle without `.app`; no two-move fallback.

The incoming build's verified private `Contents/MacOS/accomplice-mac` in an intact signed maintenance bundle runs the numbered transaction and replay. Numbered undo uses that pinned command; fixed restore uses the fixed candidate's pinned command. Keep these copies outside both swaps and verify signature, identity and private path on use. Only the currently verified canonical app issues supervisor status and stop/start calls. Keep the job label, plist and approvals. Do not unregister to force a rebind.

**Terminal owns mutation and replay.** An exclusive account transaction lock, separate from the native stop/start and service ownership locks, serializes mutating commands and releases on process exit without clearing durable intent. Reopening before exchange shows the state in the old window; reopening after exchange shows it in the new window. Neither window launches a coordinator, starts a job, releases a hold or writes transaction state. An older window that cannot understand the record treats the fixed pending record or maintenance hold as a stop sign and directs the owner to `installed.sh check`. `check` probes and reports; it may record verified completion under the transaction lock but never exchanges files or starts a job. Login alone does not finish an interrupted handoff.

During enrolled update, leave an open window to show saving. After backup, request normal quit and allow **15 seconds** for that GUI instance to exit; for recovery, quit before stop. Recheck before swapping. If the window refuses or reappears, do not swap. Before publication, resume the unchanged pair after proved quiescence. After restore publication starts, keep the hold and tell the owner to rerun recovery. After verified exchange the coordinator reopens the canonical window, which waits for authorized startup.

#### Start and readiness on both update paths

Require the canonical executable and bundled service entry before numbered startup writes. Verify registered PID/start identity, executable path/file identity and socket owner across authenticated health. Version or launchctl output alone is not proof. Bind guarded health before backup, migration and Browse preparation. Allow **30 seconds** for verified health and **two minutes total** in the foreground for readiness. With verified `starting`/`updating`, say **Accomplice is still getting your data ready. Run `tools/reingestion/installed.sh check` to see when it’s ready.** If the first deadline expires without verified health, say startup could not be confirmed and give the same check instruction. Record `startup_attention`, not PASS or migration failure. Keep the pending record, do not stop the worker, and do not reset the foreground budget by reopening the window.

A recorded start intent is not evidence launchd received the request. For both the first numbered start and a numbered exchange, an explicit rerun of `update` reconciles the pending start before doing anything else:

| Observed state | Action on rerun |
| --- | --- |
| Verified job running, including verified `starting` or `updating` | Probe only. Do not stop it or request another start. Mark complete only on verified `ready`. |
| Job state uncertain, transitioning, or wrong copy still running | Do not request a start or release a hold. Report what cannot be verified or give the wrong-copy instructions. |
| Canonical target verified and registered job positively stopped, whether the prior request never reached launchd or the job exited cleanly | Under transaction and native control, verify the target pair and published backup, confirm the fixed job is enabled and stopped with no active instance or writer, and recheck immediately before starting. Release only this update's hold if it remains; if already released, leave it as is. Request **one** non-forcing start for this explicit rerun. Never use a forcing kickstart or create a second writer. |

No PID or health timeout alone qualifies as a proved stop. A retained migration, backup or floor failure still requires the documented recovery, not repeated starts to retry failed SQL. After a wrong-copy refusal, recheck canonical registration and quiescence before allowing the owner to retry. `check`, the window and login never retry a start. The same rule applies when rerunning an interrupted numbered restore after its matched pair has been published, using the recorded recovery command.

#### Clean shutdown and resuming work — recheck after #258

1. Reuse `stop-for-replacement`. Sync expected PID/start identity, release and stop nonce in the transaction before persisting the hold and requesting SIGTERM. Budget **30 seconds total**. Respect off/removal intent.
2. Stop admitting reads, saves, streams, source work and claims. Cancel ungranted turns using #258's path and settle granted transactions. Stop Slack paging and reconnects; commit the batch with its cursor or relinquish the lease without advancing it. Resume at the durable cursor after access recheck and gap recovery.
3. Close broker send admission, including preparation. Release proved-unsent work and settle finished calls. Before releasing uncertain work, save its input-level hold and spend in the existing ledger. Reconcile across providers before claims. An update is not a retry reason. Unknowns remain in existing Incomplete checks. Fail stop if the fence cannot be saved.
4. Close readers, require a successful non-busy `wal_checkpoint(TRUNCATE)`, close SQLite, sync the receipt and release ownership. Require matching receipt, job exit and the ownership lock before copying. A health-only job with no writable open may prove that fact instead. HTTP disconnect or missing PID is not proof.
5. On timeout or failed checkpoint, invalidate the nonce and leave app and data unchanged. Say if the old service is still stopping. Resume it non-forcibly only after proved quiescence; if necessary, restart normally and rerun the recorded command in Terminal. Do not force-kill or use a late receipt.

#### Rechecked after #258 merged (main `3e6949e`)

These points settle the "recheck after #258" conditions. Build on the merged main.

- **Migration:** the next free number is **0053**. Add **52** to `priorBrowseSchemas`.
- **Refused saves:** a save can now fail with `WriterGateContention` without stopping the service. During a stop, treat that as "not yet": retry inside the 30-second budget, and never count it as a clean checkpoint or a finished drain. `writer_gate_timeout` is still fatal, and must not leave a receipt.
- **Order of the drain:** `Jobs` now keeps retrying a deferred publication or bookkeeping write until its own drain deadline, and an AI reply keeps retrying its settlement while its call is live. Close readers, take the checkpoint and write the receipt only after both have finished or been durably fenced. Keep the job drain inside the 30-second budget.
- **Restored data:** the new Browse proof lives in memory and is rebuilt from the database at start, so exchanging the data folder needs nothing extra. Never exchange it while a service process is alive.
- **CI timing:** record times that depend on the runner, and don't assert them. Assert the app's own deadlines with controlled clocks.
- **Prerequisite:** the pause at `spec.human_review` is over. The owner has approved the design, and delegated this approval to the operator.

#### SQLite backup and release floor

Under ownership, use the existing Browse SQLite backup API and integrity/restore checks. Verify schema, commit boundary, product inventory and displaced bundle; flush the copy and publish the recovery manifest last. Reuse it for migration only if it still matches the locked source. A failed backup leaves app, database and floor unchanged. A fresh empty store has nothing to snapshot.

Use `storage_release(id INTEGER PRIMARY KEY CHECK (id = 1), minimum_writer_version TEXT NOT NULL)`. No sidecar or store ID. Every numbered writer, including offline preparation, checks the row read-only under ownership before writing. Reject a lower version or missing or invalid floor on an enrolled schema. For an enrolled store, the first write is a separate monotonic floor transaction before any migration, worker or credential mutation. Use a narrow connection without other startup writes or journal-mode changes. Require `synchronous=FULL`, enable and verify macOS `fullfsync`, and require successful durable commit. A later migration failure does not lower the floor. Undo restores the matching floor with the SQLite snapshot.

For the exact supported unenrolled schema, use the next migration after #258 and add the preceding index to `priorBrowseSchemas`. Initial enrollment creates and sets the floor as its first writes and commits it **with** the new exact migration hash, including required predecessor migrations if needed. A separate floor commit on the old schema would let unchanged legacy code ignore it after a crash. Hold both legacy and numbered ownership locks for enrollment. Before commit, interruption leaves the legacy schema unchanged; afterward legacy rejects the schema and numbered builds enforce the row. No product work precedes commit. Report failed migration through guarded health only, with the backup intact.

#### Numbered restore: exchange the whole data folder

Keep the v1 `background-service.json` in `~/Library/Application Support/Accomplice` for compatibility. Sync **maintenance-hold in both folders** before exchange. Native `intent.rs` currently uses `background-service.lock` in the data folder, and service `lock.ts` uses `service.lock.sqlite` there. Moving either inode would split ownership. Put numbered control, ownership and transaction locks and the single journal in fixed private sibling `~/Library/Application Support/Accomplice-maintenance`; boot and maintenance share those paths. These locks never move with the data.

After explicit consent and proved stop, stage the complete verified restore folder beside the live one. Set AI off via a compatible offline path in staging and sync it; leave the immutable backup alone. Record both folder and bundle identities, exchange data folders on the same volume and exchange bundles if needed. Verify and sync both before canonical start or hold release. Replay completes the chosen pair from actual identities and does not exchange again after start authorization. The displaced folder preserves newer messages and choices, WAL/SHM and any refusal marker; none follows the older database. No merge or per-file restore journal. Slack catches up subject to access and source availability. Retain Keychain references needed by verified recovery copies under the existing collection gate; missing or revoked credentials require reconnect.

`restore-update` takes a verified numbered recovery ID and a same-helper fixed build strictly newer than the failed build and no lower than the live floor. For a pre-enrollment backup, use the existing first-update undo instead.

#### Interruption outcomes for numbered builds

| Stage | Durable state | Complete app and readable data after interruption |
| --- | --- | --- |
| Verify and stage | Old live pair and private candidate | Old opens unchanged; reverify or discard staging. |
| Journal, hold and drain | Old pair; possible receipt | Rerun `update` to reconcile and resume old on its own data after quiescence. Reopen alone does not resume it. |
| Backup, verification and quit | Old pair; partial or verified copy | Ignore partial copies. Rerun `update` to resume old with its data and keep the previous recovery selection. |
| Bundle exchange | Both complete bundles and checked old backup | Rerun `update`: if old is canonical, resume old; if new is canonical, supersede the legacy pointer and continue forward. The checked pair remains readable through explicit undo. |
| Start intent, hold release and launch | New complete app, pending start and previous pair | Rerun `update` to probe a running job or issue one non-forcing request to a proved stopped job. Proven new opens on eligible data. A wrong or uncertain job stays gated; undo still opens the previous pair. |
| Floor and migration | New complete app, checked backup, possibly raised floor | New continues from a verified boundary or stays health-only. Undo opens the previous app and snapshot; fixed restore opens the saved data with a newer app. |
| Readiness and completion | New app and compatible live data | Recheck and finish without repeating work. Wait expiry does not roll back or start another job. |
| Restore staging | Original live state and private target | Until exchange the original remains unchanged; if health-only, the verified source remains readable by completing the explicit restore. |
| Data or app exchanged during restore | Hold in both folders and recorded identities | Rerun the same recovery to complete the matched target. Only that complete app opens the restored data, with AI off. |

One user and one Mac. No automatic restore, releases or in-app updates (#72), signing changes (#73), backup list/delete commands, or AI review screens. Missing verified material or disk damage stays held.

#### Owner commands, health, and verification

```sh
tools/reingestion/installed.sh update /absolute/path/to/Accomplice.dmg
tools/reingestion/installed.sh check
tools/reingestion/installed.sh undo-update
tools/reingestion/installed.sh restore-update RECOVERY_ID /absolute/path/to/Fixed-Accomplice.dmg
```

`check` gives the exact next action. Both restores print saved and displaced locations before consent. Preflight bytes per volume and recheck while held: budget a staged bundle and any pinned maintenance copy, a full recovery data copy for update or a full staged folder for restore, and SQLite verification and migration workspace including WAL and the existing 64 MiB reserve. Preserve the displaced folder by exchange, without a second data copy. Sum concurrent needs, including extra app space if archival crosses volumes; do not count clone savings. On shortfall print required and available bytes and leave the pair unchanged.

`GET /health` keeps loopback, accepted Host, Origin rejection, bearer, `Cache-Control: no-store`, `401` and `403`. Return strict `version`, `contractVersion: 1`, `status` and `database`: `200` only for `ready`/`ok`; `503` for `starting`, `updating` or `error` with `unavailable`. Error reasons include `backup_failed`, `migration_failed`, `downgrade_blocked`, `storage_floor_invalid` and `startup_failed`. Keep ordinary routes and streams closed until ready. Update catalog, serialization, OpenAPI, SDK and native decoder together. Development uses `0.0.0` without the installed floor. The numbered window never falls back to legacy health. Record a typed outcome, target version and recovery ID where applicable, with fixed reasons including `insufficient_space` plus bytes, `window_open`, `stop_timeout`, `exchange_failed` and `wrong_copy`. Print the same meaning in Terminal. Log fixed reasons and timings, not secrets or user content.

**Proposed ADR changes for review; no ADR edits in this draft.** ADR-003: During an update, only the explicit Terminal operation may ask the verified canonical native app to request a non-forcing launchd start; replay may do so only after proving the job stopped, and the window and `check` cannot start it. ADR-004: After a checked SQLite snapshot, a numbered writer must meet the floor stored in the database and durably authorize its release before other startup writes; restore can lower that floor only by restoring the matching verified database generation.

| Acceptance | Test and where it runs |
| --- | --- |
| Version, staging and running copy | Static and Mac packaging check shared SemVer, exact helper and pre-hold validation. Native/fake fixtures reject same-version wrong path and reused PID. |
| Stop, backup and resumed work | CI service checks busy checkpoint, deadline, nonce, committed WAL and failed backup; assert no force-kill, old resume, Slack cursor recovery and no repeat paid send. |
| First update, dispatch and undo | Keep Mac script failed-step replay, wrong-copy and legacy undo. Prove `0.0.0 → A → B → undo` returns A and that a pre-exchange abort preserves first undo eligibility. For both AI-on and unreadable-setting refusals, assert no copy, marker or move, hold cleared and old job ready. Turn AI off in the fixture and verify retry succeeds. Check `go-back` refuses an open transaction. |
| Slow startup and interrupted start | Mac script/native tests for **both** update paths interrupt after start intent but before hold release, between release and launch request, and after clean exit. Explicit replay issues exactly one non-forcing request only for a proved stopped job; `check`, GUI reopen, and running/uncertain cases issue none. Use a controlled clock past the first startup's former waits: preparation stays running, `check` completes only on verified ready, and a typed migration error points to recovery. |
| Numbered interruption and reopen | Mac script/native fixtures fault each stage, reopen before and after exchange with coordinator live and after it exits, and test an unreadable record in the old window. Assert no GUI mutation or hold release. |
| Floor, stale refusal and both numbered recoveries | CI service verifies unchanged legacy schema rejection, handles the stale marker without hiding a real failure, and faults enrollment, floor commit and migration. Mac fixtures interrupt between app/data exchanges; assert matching floor, AI off, no inherited sidecars or refusal, and intact displaced folder. Exercise fixed newer restore from a numbered copy. |
| Health, screens and docs | Contract/native/browser CI checks guards, incompatibility and typed errors, approved copy, list retention, keyboard behavior and AI warning. Script fixtures check commands, outcomes and space; update installed setup and code map. |

Integration runs only in CI. Reuse the existing Mac job and disposable fixtures; budget under **90 seconds added to a selected PR**, with no new job or packaging selection on unrelated PRs. Use controlled faults and clocks and measure in CI. No builds or tests ran during authoring; report safe `pnpm verify` groups and CI results during implementation.

After both #259 and #72 merge, the owner runs one update in the normal account to confirm real launchd rebinding across login/restart, retained Login Items and Gatekeeper approvals, Keychain continuity and reopening data from Applications. Allow **about 15–20 minutes of owner time** for running the command, checking approvals and restarting/reopening if needed, plus variable build, copy and migration time. This is for scheduling, not an in-app estimate. No separate real-Mac trial or deliberate failure.

## Task list

Planning only; this list does not authorize implementation.

- [ ] **Story: Qualify the build and first update**
  - [ ] **Task: Stamp the build and dispatch recovery records**
    - **Description**: Verify SemVer and helper continuity; preserve legacy moves while giving numbered exchanges explicit precedence.
    - **Acceptance criteria**:
      - [ ] The script proves A → B → undo returns A, a pre-exchange abort preserves legacy undo eligibility, and `go-back` cannot bypass an open transaction.
    - **Dependencies**: None
  - [ ] **Task: Make first-update refusal recoverable**
    - **Description**: Sync the legacy backup and marker, verify AI-off and resume the unchanged app on AI-on or unreadable settings.
    - **Acceptance criteria**:
      - [ ] The refusal publishes no update copy or marker, verifies the old job is ready again, and permits a successful retry after AI is off.
    - **Dependencies**: Task: Stamp the build and dispatch recovery records
- [ ] **Story: Hand off numbered storage safely**
  - [ ] **Task: Prove stop and publish the checked backup**
    - **Description**: Recheck #258 and extend shutdown, Slack/AI resume and Browse verification.
    - **Acceptance criteria**:
      - [ ] CI proves WAL recovery, no repeat send, Slack resume and safe abort on failed stop or backup.
    - **Dependencies**: None
  - [ ] **Task: Enforce the SQLite release floor**
    - **Description**: Add atomic enrollment and the separate durable floor commit for subsequent releases.
    - **Acceptance criteria**:
      - [ ] Fault tests prove the legacy schema fence, higher floor after failed numbered migration and safe handling of the stale refusal.
    - **Dependencies**: Task: Prove stop and publish the checked backup
- [ ] **Story: Replace and recover complete versions**
  - [ ] **Task: Exchange bundles and recovery folders**
    - **Description**: Pin the coordinator, serialize Terminal replay and swap complete app and data folders under the hold.
    - **Acceptance criteria**:
      - [ ] Reopening either version cannot take over replay; interruptions preserve the displaced folder and restore a matched pair with AI off.
    - **Dependencies**: Task: Stamp the build and dispatch recovery records; Task: Enforce the SQLite release floor
  - [ ] **Task: Reconcile start requests and gate readiness**
    - **Description**: Bind versioned health to the canonical job, distinguish slow preparation from failure, and allow explicit retry only after a proved stop.
    - **Acceptance criteria**:
      - [ ] Both update paths recover before hold release, between release and launch, and after clean exit; preparing or uncertain jobs are not restarted.
      - [ ] A wrong copy cannot enable reads, migration failure stays health-only, and usable old versions keep the list.
    - **Dependencies**: Task: Exchange bundles and recovery folders
  - [ ] **Task: Qualify commands and document the handoff**
    - **Description**: Run the replay and recovery matrix in existing CI and update setup, storage notes and the code map.
    - **Acceptance criteria**:
      - [ ] Each stage has a replay check, both recovery commands are tested, and CI timing is distinguished from owner-only observations.
    - **Dependencies**: Task: Make first-update refusal recoverable; Task: Reconcile start requests and gate readiness
