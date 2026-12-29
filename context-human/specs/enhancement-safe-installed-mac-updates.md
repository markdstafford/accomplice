---
created: 2026-12-29
last_updated: 2026-12-29
status: draft
issue: 259
specced_by: autocatalyst
---
# Enhancement: Make installed Mac updates safe to interrupt and undo

**Size:** One large enhancement run. **Main risk:** macOS can start the displaced service after a bundle swap. The first update is the hardest case: the installed app knows neither the new transaction commands nor the storage release floor. Prove both update and recovery with that unchanged app.

| Part | Change | Size | Main risk |
| --- | --- | --- | --- |
| Build version | Patch signed packaging and the service manifest | Small | App and service disagree, or a cache reuses the wrong version. |
| Clean stop | Patch the maintenance commands, service drain and job recovery | Medium | A writer or paid send outlives an apparently successful stop. |
| Update and recovery | Replace the script's two-move update and undo; keep the script and native maintenance executable | Medium | Replay loses its executable, or restore leaves a newer file beside older data. |
| Backup and release floor | Extend Browse backup and boot checks; add one enrollment migration | Medium | An older writer gets in at first enrollment, or its refusal blocks the right app. |
| Health and screens | Patch the health contract, native connection gate and shell states | Small to medium | A reply from the wrong job enables ordinary reads. |

Use one transaction record, the existing supervisor and locks, and the existing signed executable in maintenance mode. Do not add an updater app, backup browser or startup progress counter. This draft pauses at `spec.human_review` until #258 merges. Then recheck the shutdown section, affected paths and migration number against refreshed main. The owner must approve the updating and failure screens before they are built.

## HARD LIMITS, FOR EVERY AGENT IN THIS RUN, IN EVERY STEP

Copy this section into the spec unchanged.

- NEVER touch the owner's installed app or anything it uses: `/Applications/Accomplice.app`, the `com.accomplice.service.installed` job, `~/Library/Application Support/Accomplice*`, `~/Library/Logs/Accomplice`, `~/accomplice-app`, `~/accomplice-installed`, port 43127, the real login Keychain, or login items. Not even to read them. The owner is using this app now.
- Never run `installed.sh`, `spare-account.sh`, `switch.sh`, the signing script, `smoke-keychain.mjs` or the host packaging probe on this Mac outside the fake-Mac tests that already exist.
- Do not create releases, tags, secrets, certificates, signing keys or GitHub environments. Those are the owner's steps. List each one in the spec, with what it's for and roughly how long it takes. Tests use throwaway keys they generate themselves.
- Tests use made-up data, a throwaway Keychain, a throwaway home folder and random ports. No model calls and no Slack calls.

## Parent feature

[Self-signed Mac install](feature-self-signed-mac-install.md) bundles the Mac window and its supervised service and provides a maintenance hold for replacement. [Installed Mac startup, credentials, and repeat updates](enhancement-installed-mac-start-credentials-and-repeat-updates.md) adds credential continuity and repeatable data preparation. This enhancement changes replacement and recovery, not the install model.

## What

An interrupted update leaves a complete Accomplice version and preserves accepted data. The app and service change together. If the new app cannot open the live data, the owner can see why and either put back the previous app with its saved data or restore that data with a fixed newer build. An older service never writes data already authorized for a newer one.

## Why

The script saves data and checks which service macOS started, but a reported stop does not prove the writer finished cleanly. An interruption between two moves can leave no app in Applications. A displaced service can leave a refusal that blocks the correct one. Closing these gaps protects daily updates and gives #72 the same handoff later.

## User stories

- The owner can update to a numbered build and reopen Accomplice with conversations and settings intact.
- The owner can interrupt an update and reopen a complete version, or see what is keeping it from opening and which command to run.
- The owner can go back to the previous app and data together, with AI off until they choose to turn it on.
- The owner can restore saved data with a fixed newer app without opening newer data with older code.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
    A[Owner runs update] --> B{Can the handoff proceed?}
    B -- No and old app still works --> C[Keep list and report outcome]
    B -- Yes --> D[Show saving step in window or Terminal]
    D --> E[Quit normally; exchange; reopen from Applications]
    E --> F[Show getting data ready]
    F --> G{Verified service result}
    G -- Ready --> H[Open normal list]
    G -- Wrong copy proved --> I[Show in Applications]
    G -- Data update failed --> J[How to go back]
    G -- Still starting --> K[Explain the wait and keep checking]
    J --> L[Owner chooses an explicit recovery command]
```

Use `CenterPane` and `StatePane` in the normal window with its toolbar and views column. Hide the list, preview and stale counts when current access cannot be checked. Keep Triage unchanged. Use shared tokens, keyboard focus and reduced-motion handling; no one-off styles.

| When | Centered state and action |
| --- | --- |
| Saving the copy | Spinner, **Updating to Accomplice {version}**, and **Saving a copy of your data…**. One line; no checklist or time estimate. The enrolled window may stay open for this step. For an unchanged legacy build or no open window, show the step in Terminal. |
| Reopened and not ready | Same spinner and title, with **Getting your data ready…**. Return to the normal list only after the connection gate passes. |
| A displaced older service is proved | **An older copy of Accomplice opened**. **The update is installed and your data is safe. Quit Accomplice, restart your Mac, then open it from Applications.** **Show in Applications** reveals the canonical app in Finder. Use this wording only after verifying the installed bundle and recovery copy. The canonical window must be opened before quitting and restarting; a restart alone previously did not rebind the service. |
| Data update failed and the backup was verified | **Accomplice couldn’t update your data**. **The copy saved before the update is safe. You can go back to the previous version and keep working.** **How to go back** opens bundled offline instructions. If the copy cannot be verified, say so and tell the owner to keep both versions and their files; do not promise safety. |
| Incompatible service, stop deadline or slow startup | Explain the incompatible service, that the old service is still stopping, or that the verified new service is taking longer. Give the applicable reopen or recovery steps. A legacy refusal alone is not proof that the wrong copy opened. A timeout is not a migration failure. |

When nothing changed and the old app can serve conversations, keep the list and print the result. Persist a typed outcome for #72's toolbar panel; do not build the panel here. The unchanged legacy window cannot read it, so Terminal reports it. After recovery, warn before re-enabling AI in the existing settings: **Some checks may run again, and you may be charged again. Your daily limit still applies.** For legacy undo, print the same warning in the explicit confirmation and again with the instructions for turning AI back on. Do not modify or re-sign the old app to add a screen.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `tools/reingestion/installed.sh` — keep the owner entry point; locate the verified maintenance executable, route update, check and recovery through it, and fence `prepare` and `go-back` against bypassing the pending transaction or floor.
- `tools/mac/{package,bundle-service}.mjs` and installed Tauri configuration — stamp the version and verify signing and exact helper continuity.
- `apps/mac/src-tauri/src/connection/{installed,intent,supervisor}.rs` — add transaction maintenance mode, canonical supervisor commands and process/health checks; retain v1 intent and job identity.
- `apps/service/src/{boot,app,database-client,database-worker,browse-preparation,lock}.ts`, the post-#258 live drain, Slack coordinators and AI broker, send ledger and retry code — prove stop, resume work, guard writes and surface health-only failure.
- `packages/store/src/database.ts` and `packages/store/migrations/` — reuse backup and transactional migrations; enroll installed storage.
- `packages/contract/src/{service,routes}.ts`, OpenAPI artifacts, `packages/sdk/src/rest.ts`, native decoder, `apps/mac/src/connection/controller.ts`, `apps/mac/src/shell/content-state.tsx` and AI settings — carry and gate on the new states.
- `tools/verify/reingestion-installed.test*.mjs` and existing native, service, store, contract and UI fixtures — qualify update and recovery without owner resources.
- `context-agent/wiki/{installed-mac,installed-setup,service-storage,code-map}.md` and applicable agent decisions — record health, handoff, floor and both recovery commands. Propose human ADR changes; do not edit them here.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and baseline

One user, one Apple silicon Mac on the existing OS baseline, one canonical app at `/Applications/Accomplice.app`, one GUI launchd job. Follow ADR-003 (supervision), ADR-004 (storage), ADR-005 (REST), ADR-009 (jobs) and ADR-011 (credentials). Build on #24, #228, #255 and #257. A **hold** is the durable v1 maintenance intent. A **recovery pair** is a verified bundle and the data generation it can read.

At `ae8f95a`, `installed.sh` stages a checked candidate, compares helper code hashes, stops the job, copies the data folder and moves two bundles separately. Legacy native maintenance exposes only stop/start for replacement and the two Browse preparation commands. Its stop waits for the job to exit, not a checkpoint receipt. Its health wait recognizes `ready`/`ok` without a contract version. Browse uses SQLite backup and a restore check. Legacy startup can write `browse-preparation.json`; a valid marker blocks legacy `start-after-replacement`, and the legacy boot guard rejects on marker existence before checking schema or certification. The inspected migrations end at 0051.

Exclude releases, discovery, in-app installation, feeds, hosted manifests, trial channels, updater keys, signing changes for #73, automatic rollback or restore, AI check review tooling, backup list/delete commands, shared installs and reconciliation of app moves made by hand. No separate real-Mac trial for #259 and no intentional failure on owner data.

#### Build, transaction executable, and supervisor calls

Feed one canonical SemVer into packaging, for example `ACCOMPLICE_VERSION` on `installed.sh build`. Stamp it in signed bundle metadata, native startup and the service manifest. Show it in the app, guarded health and script output. Include it in any cache key for an artifact that embeds it. Development and unnumbered builds stay `0.0.0`; reject an unnumbered update candidate and require strictly greater SemVer precedence, not just changed build metadata. The first GitHub release is `1.0.0` under #72.

Before any stop, verify the complete candidate and nested code, trusted signing identity, fixed identifiers, app/service version agreement, path containment and exact signed Keychain helper bytes. Stage privately on the Applications volume with no launchable `.app` suffix. Reject insufficient space, missing permissions or unsupported same-volume exchange. Never fall back to two moves.

**Run transaction code from a stable private copy.** Copy the verified signed candidate bundle unchanged to `~/accomplice-installed/update-<id>/maintenance-bundle`. This copy is not the exchange operand and is never opened or registered as an app. Invoke its `Contents/MacOS/accomplice-mac` in a fixed transaction-only CLI mode before GUI or supervisor initialization. Keeping the bundle whole preserves the signature and bundled SQLite maintenance entry and runtime. Verify against the trusted signing requirement of the verified canonical app and the expected candidate identity. Flush the copy and parent before publishing a transaction that depends on it. Reverify signature, identity, ownership and containment at each invocation; a path or hash in the journal alone is not trust. Keep the copy with the recovery pair and pin it in each dependent restore record before exchange. If missing or invalid, do not run an arbitrary copy: retain any existing hold, report the recovery ID and required identity, and require restaging the exact verified artifact.

| Operation | Executable that drives the transaction |
| --- | --- |
| First update from legacy, including replay before or after exchange | The numbered candidate's verified private `maintenance-bundle/Contents/MacOS/accomplice-mac`. Replay uses the same pinned copy; it does not require the image to remain mounted. |
| Later numbered update, including replay | The incoming numbered candidate's verified private executable pinned to that update, regardless of which numbered bundle is in Applications. |
| First-update `undo-update`, including replay with legacy back in Applications | The numbered executable pinned to the update being undone. The unchanged old bundle receives only its existing commands. |
| Undo of a later numbered update, including replay | The same incoming executable pinned to the numbered update being undone, even after the preceding numbered bundle is back in Applications. |
| `restore-update` with a fixed newer build, including replay | The fixed candidate's independently verified private executable, pinned before stop. |

The private executable coordinates disk work, journal, process observations and health verification. It never calls `SMAppService` registration, status or unregister, or any bundle-dependent start. Invoke stop and start through the **currently verified canonical app**: legacy `stop-for-replacement` before the first exchange, enrolled stop thereafter, canonical enrolled `start-after-replacement` after an enrolled exchange, and unchanged canonical legacy `start-after-replacement` only after a verified legacy undo or abort. Keep the label, plist and approvals. If canonical registration cannot be confirmed, keep the appropriate hold and report the rebind steps. Only launchd starts the service. A canonical enrolled window may invoke the pinned coordinator to reconcile on open; a legacy owner uses Terminal. Reconciliation never selects a restore without explicit owner consent.

```mermaid
sequenceDiagram
    participant T as Script and pinned native maintenance
    participant C as Canonical app command
    participant L as launchd
    participant S as Bundled service
    participant D as SQLite and recovery pair
    T->>T: Verify and stage; pin command; record intent
    T->>C: Stop for replacement
    C->>L: Hold and request SIGTERM
    L->>S: Drain and exit
    T->>D: Prove exit and ownership; verify backup
    T->>T: Confirm GUI quit; exchange bundles
    T->>C: Reopen and request canonical start
    C->>L: Request non-forcing start
    L->>S: Run registered service
    S->>D: Check backup; flush floor; migrate and certify
    T->>S: Confirm guarded health and running copy
```

#### Window handoff, exchange, and running-copy proof

| Operation | Window policy and close deadline |
| --- | --- |
| Enrolled update | Replace the blanket `app_closed` check here. If the verified enrolled GUI is open, let it display the saving state. After backup verification, request normal quit of that exact GUI through the macOS application API. Wait up to **15 seconds** for its PID/start identity to exit. Skip the quit request and wait if already closed. |
| First update from legacy | Keep the closed-window precondition. If open, tell the owner to quit with Command-Q and rerun before any hold or stop. If closed, show saving in Terminal. If the legacy window reappears before exchange, give the owner up to 15 seconds to quit it, then abort. |
| Either recovery command | After consent, require GUI exit before stopping the service or publishing restore intent. Request normal quit of an enrolled window and wait up to 15 seconds; ask the owner to quit and rerun if a legacy window is open, including on replay. An already closed window needs no action. |

Headless maintenance commands are not GUI processes. Recheck immediately before exchange and restore publication. The enrolled GUI suppresses automatic starts during the hold; tell legacy owners not to reopen during replacement. Never force-quit or exchange under a running GUI. If the window refuses to close or reappears, report `window_open`. For an enrolled update that already backed up, retain the copy and resume the unchanged pair after verified quiescence. If a recovery already has durable restore intent, leave it held and tell the owner to quit and rerun that recovery; never start a partially restored pair. After verified exchange or restore publication, the coordinator reopens the canonical app. If this fails or macOS rebinds to the wrong copy, print the manual reopen steps.

Under the native control lock, sync exchange intent with both identities, then use same-volume `renameatx_np` with `RENAME_SWAP`. Sync both parents. Reconcile by actual verified identity in Applications, not phase alone. Retain the displaced bundle without `.app`; its location must remain known through interrupted archival. The pinned maintenance copy never moves.

Before enrolled boot touches storage, check that its actual executable and signed service entry are canonical and match any pending transaction. Native checks registered PID/start identity, executable path/file identity and service entry. Bind the authenticated reply to that job with socket ownership and recheck process identity across the probe. Neither matching SemVer nor `launchctl print` is proof. Hold a proven wrong copy without force; do not clear a hold just to see what launches.

Request one non-forcing start for the verified phase. Allow **30 seconds** for provenance-checked health and **two minutes total** in the startup spinner. If either deadline expires without its required result, record `startup_attention` and use bounded read-only checks while the window is open and on focus. Reopen does not reset the deadlines. Timeout never launches a second job, retries SQL, releases the hold or restores data.

#### Clean shutdown and resuming work — recheck this section after #258

Extend `background-service stop-for-replacement` and `start-after-replacement`. Journal expected release, job PID/start identity and one-use stop nonce, then persist the v1 hold before SIGTERM. The enrolled budget is **30 seconds total**, including exit and ownership proof. Drain on ordinary termination too, but record a receipt only for a matching replacement. Respect explicit off, removal and pending setup intent; decline replacement when the service cannot participate safely.

1. Set `updating`. Stop admitting mutations, new reads and streams, source work, claims and model sends. Use #258 cancellation for queued reads and ungranted saves. A granted writer commits or rolls back. Drain admitted credential operations without removing slots still in use. Close readers before the final checkpoint.
2. Stop Slack paging and reconnects. Commit an admitted batch with its cursor or relinquish the lease without moving the cursor. Resume at the durable cursor after access recheck and gap recovery. Report coverage only for committed work.
3. Close broker send admission, including adapters still preparing. Release proved-unsent permits and settle finished sends. Before giving up an uncertain send's lease, persist its input-level hold and spend reservation in the existing ledger and retry carrier. Reconcile across providers before new claims. An update or restart is not a retry reason. Unknowns stay visible in existing Incomplete checks. If the fence cannot be saved, fail the update.
4. Require a successful non-busy `wal_checkpoint(TRUNCATE)` on the owning writer, close SQLite, then sync the receipt under ownership with nonce, release, PID/start identity and checkpoint success. Release ownership and exit without further product writes. Require matching receipt, verified exit and acquisition of the same ownership lock. For health-only stop without a writable open, require instance-bound no-writer evidence, exit and the same lock. A dropped HTTP connection, missing PID or exit code alone proves nothing.
5. On timeout, checkpoint failure or unproved exit, invalidate the nonce and keep the old app and data. Let the job finish and resume the unchanged version non-forcibly only after verified quiescence. If still draining, say so. If exit cannot be proved, keep the hold and tell the owner to restart normally, then open the canonical enrolled app or rerun the original script command. **Login alone never clears a hold.** Before retrying an unproved enrolled stop, establish a clean stop from the unchanged version. Never use a late receipt, force-kill or permit a second writer.

#### Backup, storage floor, and enrollment

Under the hold and ownership lock, use SQLite's backup API, including committed WAL content. Reuse Browse backup and restore verification. Inventory the database, models, settings and other product files, floor and preparation evidence. Exclude live locks, sockets, WAL/SHM files, logs, transaction controls and Keychain bytes from the startup payload. Verify integrity, schema, committed boundary, file sizes and digests, old bundle identity and credential references. Flush files and directories and publish the local recovery manifest last. A partial or failed backup does not authorize exchange, migration or a floor change. Reuse the checked backup for migration only if it matches the locked source boundary; otherwise verify a new SQLite backup before mutation. An empty store has no previous data to snapshot.

Store owner-only `storage-release.json` next to `accomplice.sqlite`: `{format: 1, storeId, minimumWriterVersion}`. Add singleton `storage_enrollment` (`id INTEGER PRIMARY KEY CHECK (id = 1)`, `store_id TEXT NOT NULL`, a UUID). Take the next free migration after #258's 0052 and include the preceding migration journal index in `priorBrowseSchemas`. Every installed writer, including maintenance, validates the sidecar and SQLite schema/ID read-only under ownership before opening writable storage, mutating credentials or sources, preparing Browse or claiming jobs. Reject missing or invalid enrollment, an ID mismatch or lower release. A floor without a row is valid only at an exact journaled first-enrollment boundary, a journaled fixed-newer restore of legacy data, or journaled empty-store creation. A missing file alone never identifies a legacy store.

Flush a monotonic floor before the first mutating startup operation, even when the release has no SQL migration: write a private temporary file, flush it durably, atomically rename it and successfully sync the parent directory. Write the floor with the authorized ID before enrollment and commit the same ID with the migration. Failed sync is not permission to write. A crash leaves the raised floor; SQL is transactional and Browse resumes only at verified checkpoints. A reported migration failure is guarded health-only, with no ordinary routes or workers. Restore an older floor only with the matching older data, never on the live newer store.

**First update from legacy.** Identify the supported signed app and exact schema read-only. Use its native hold and SIGTERM, verify exit and ownership, and take a real SQLite backup; legacy cannot produce the new receipt. Inspect durable send/lease evidence under ownership; if an uncertain paid send cannot be fenced before bootstrap claims, decline exchange and tell the owner to let checks settle and retry. Keep the same v1 hold across exchange. Journal an enrollment grant binding canonical candidate identity, verified source boundary and one generated store ID. The canonical bootstrap asks launchd to start under that grant. Only the positively identified canonical service may prepare under the hold; legacy still exits on seeing the hold. Use the existing bearer without credential mutation during authorization. Flush the floor, commit the enrollment ID and exact migration hash, and certify Browse before the canonical path releases the hold and admits ordinary work. Replay uses the same ID and cannot enable legacy on the live store. On failure, keep the hold and expose health if the verified job can run.

**Fixed newer restore from a pre-enrollment backup.** Verify the exact legacy backup boundary and candidate support. Preserve the failed generation and its floor separately. Do not put the failed sidecar or its ID beside the restored legacy database. Generate one fresh ID and pin it to this restore's fixed build and verified legacy boundary before held enrollment. Publish the legacy payload under the v1 hold. Only the proven canonical fixed build may start through launchd under the grant. It flushes its floor with that ID, then commits the same ID in SQLite. An interruption between sidecar flush and SQL commit reuses the grant and ID; if SQL already committed, verify the ID and schema instead of enrolling again. Release only when enrollment, Browse certification and AI-off are durable and the canonical startup is verified. Failure remains held and health-only when possible, with the unchanged backup still available for explicit undo or another fixed restore. Enrolled-to-enrolled restore instead validates the saved matching ID and flushes the fixed build's authorization before mutation.

**Stale Browse refusal.** After enrollment, unchanged legacy boot rejects the new migration hash before product writes but can still leave a generic `browse-preparation.json` after the hold clears. The canonical enrolled service or maintenance independently checks floor, schema and Browse certification under ownership. Archive the known v1 refusal and sync once those checks prove readability; recurrence of that marker cannot invalidate positive proof. Keep genuine blockers and fail closed on unsafe or unrecognized records. For legacy undo, independent proof is not enough: the coordinator must remove the live marker as described below. Use the older-copy screen only on positive provenance evidence.

**Credentials.** Keep exact helper bytes and the existing collection gate. Check verified retained recovery manifests, including preserved newer data, before collecting retired slots or superseded legacy references. Defer collection if those references cannot be read. No new credential registry, Keychain bytes in backups, changed ACLs or fallback from tombstones. Legacy collection does not honor these pins; revocation is not reversible. Use normal reconnect for missing or revoked credentials.

#### Restore publication: replace the set, not just the listed files

After confirmed stop, take ownership under the v1 hold. Verify the immutable restore source and preserve the displaced bundle and live data as a separate recovery generation. The SQLite backup of displaced live data must include its committed WAL contents before any legacy database or floor replaces them. Stage a self-contained restore payload. Close the backup, verification and maintenance SQLite handles before moving the live SQLite files. The canonical app may not start while publication is incomplete.

In the existing transaction record, journal replacements **and removals** using the verified target inventory and the recognized live product files. Any recognized product file or subtree absent from the target must be archived outside the live payload, not left in place. Keep stable lock and control paths and leave unrelated account files alone. If an unexpected path cannot safely be classified as product data or control, stop held and report it; do not sweep unknown files. Move leftover `accomplice.sqlite-wal` and `accomplice.sqlite-shm` from the displaced store out of the live directory **before** publishing the restored SQLite database. Keep any such artifacts with the displaced generation as evidence, not as files to replay into either startup payload. Verify the restored database without attaching old sidecars. For pre-enrollment restore, archive any live `storage-release.json`; for enrolled undo, install the verified older sidecar with the corresponding database.

**Legacy undo must durably remove `browse-preparation.json` before legacy start.** Keep the live refusal in place through verification of the restored data, without publishing a refusal from the saved evidence. Under the hold and ownership, check the restored legacy app's exact schema and Browse certification without relying on the marker. Only if both pass, archive the live known v1 marker with the displaced evidence by renaming it out of the live payload, then sync both parent directories and verify the live path is absent. Preserve the evidence; do not merely ignore it in the new coordinator. Invalid or unsafe marker, failed certification, failed sync, or an unresolved path prevents legacy start. Immediately before invoking the unchanged canonical `start-after-replacement`, verify the committed publication state: matching legacy bundle and payload, AI off, no release sidecar, no inherited WAL/SHM, and **no live refusal marker**. The unchanged start and boot guards then see the same clean state.

For each move, sync intent containing the expected source, destination and file identity before moving it; sync the affected parents and verify the result before recording completion. Use a private same-volume archive location for these moves so absence is atomic; retain it until any later cross-volume archival is verified. On replay, compare actual live and archive identities. If the expected file is still live, complete the move; if it is already at the verified archive path and absent live, resync the parents and complete the recorded step. Absence alone is not evidence of archival. If neither side proves the expected result, keep the hold and diagnose it. Apply the same identity checks to replacements. Record publication complete durably before authorizing a canonical start. After startup is authorized, replay checks hold and job state and finishes readiness; it does not rerun file removals against the restored service's own WAL/SHM or repeat a completed restore.

For undo, set AI off in the isolated staged copy using the matching schema and verify that permitted change before publication. For fixed restore, keep work gated through floor authorization and any migration, then commit AI off before admitting workers. Never edit the immutable backup or switch AI back on during replay. Newer local choices, including Done and settings, stay in the preserved generation and are not merged. Slack can catch up from the restored cursor after an access check, subject to what the source still supplies. The daily limit still applies when AI is turned on.

#### Durable records and interruption outcomes

Reuse the control lock and stable v1 intent and ownership lock inode. Replace `updating` and `last-update` bookkeeping with one atomically replaced owner-only transaction record at a fixed account path. Record phase, old/new bundle and pinned command identities, recovery ID, prior intent, stop evidence, storage boundary, enrollment grant if any, pending publication operations and typed outcome. The record distinguishes a completed move from an unattempted one after a crash. Serialize updates without holding a lock the exiting service needs to publish its receipt. The manifest prevents use of a partial or mismatched backup. The pinned command prevents a swap or legacy app from stranding replay. The sidecar and matching SQLite ID stop downgrades and mismatched floors. No separate progress or restore journal.

For a pre-exchange hold, reopen the canonical enrolled app or rerun `installed.sh update`; if legacy is still in Applications, use Terminal. After verifying quiescence, report the aborted attempt and resume the unchanged version. Do not silently begin another update. A restart may be necessary for an unproved exit but login alone does not resume it.

| Stage | Durable state | Failure, crash or power loss: next complete version and data |
| --- | --- | --- |
| Verify, stage, pin command | Old live pair; private candidate and perhaps incomplete command copy | Old runs unchanged. Reverify or restage; no hold was placed. |
| Journal, hold, drain | Old live pair and hold; possibly a receipt | Ignore stale receipts. Open canonical enrolled app or rerun `update`; with legacy rerun in Terminal. After quiescence, old opens the unchanged logical data including admitted commits. |
| Copy, verify, quit window | Old live pair, partial or verified recovery copy | Ignore partial copies and retain verified copies. Copy or quit failure leaves old intact. Resume through enrolled open or explicit Terminal replay, not login alone. |
| Record exchange and swap | Both bundles, verified old data and hold | If Applications has old, reconcile as above to resume it. If Applications has verified new, recover forward with pre-update live data and the old pair retained. |
| Reopen and bind job | Complete new app, old pair kept, live store not authorized | Only the expected job can proceed. If another copy starts, keep writes fenced and rebind; the new app can then open, or the owner can restore the readable old pair. |
| Validate backup and flush floor | Complete new app; old pair; floor old or raised | Verified new resumes from the recorded boundary. Missing evidence keeps it health-only; explicit undo opens the verified old pair. |
| Migrate and certify | Complete new app, raised floor, old backup, possibly committed new work | New resumes from a verified checkpoint or stays health-only on error. Undo can open old with saved data; fixed restore can open the saved data with a newer build. |
| Verify ready and finish | Complete new app and compatible live data | Reconfirm health and finish idempotently. Timeout keeps startup gated; it does not roll back. |
| Recovery preflight, consent, quit | Complete current app, current data or health-only state, verified restore source | Until restore intent is durable, keep the current state. GUI quit failure does not publish files. |
| Preserve and publish restoration | Hold, verified target and displaced copy, recorded replacements and removals | Replay the same restore using actual file identities. Resume archive moves, including inherited SQLite sidecars and, after legacy verification, the live refusal. Do not start or clear the hold before the complete selected pair verifies. Legacy undo opens old on legacy data with AI off and no live refusal or inherited sidecars. |
| Enroll legacy backup with fixed newer app | Complete fixed app, restored legacy data and held enrollment grant; floor and row may not both exist | The pinned fixed command reuses the recorded ID. The fixed app opens restored data after confirmed enrollment, certification and AI-off. On error it remains health-only when possible, with the legacy pair available for explicit undo. |

Health-only does not mean data is served. Each recovery row names the complete app and readable data after the stated owner action. No automatic restore or recovery promise after loss of all verified copies or media damage.

#### Owner commands and disk space

From the checkout containing this implementation, the owner uses:

```sh
tools/reingestion/installed.sh update /absolute/path/to/Accomplice.dmg
tools/reingestion/installed.sh check
tools/reingestion/installed.sh undo-update
tools/reingestion/installed.sh restore-update RECOVERY_ID /absolute/path/to/Fixed-Accomplice.dmg
```

`check` reports the exact next step. After restart, open the enrolled canonical app or rerun the interrupted command; if legacy is still in Applications, use Terminal. A verified pinned command and staged candidate do not require remounting the original image. Rerun interrupted recovery with the same command, not a different target. `undo-update` selects the unresolved exchanged update or the latest successful one by verified records, never by timestamp. `restore-update` uses the printed recovery ID, not an arbitrary data path, and a same-helper build strictly newer than the displaced build and at or above its live floor. Both require explicit consent and explain what will be restored and preserved. Print recovery IDs, locations for both sets, and reconnect instructions when needed.

Measure per-volume bytes before stopping and recheck under the hold. Budget a staged bundle on the Applications volume and a full private maintenance bundle unless reusing the verified one. For update add a full recovery data copy; for restore add a full staged target data copy and a full preserved snapshot of displaced live data. Budget same-volume archive space for retained original files/sidecars and extra bundle space if archival crosses volumes. Allow a database-sized verification scratch copy and reserve two database sizes for WAL and migration scratch plus the existing 64 MiB reserve, or a higher known requirement. Use the larger of allocated and logical size, include committed WAL and sum concurrent needs on a shared volume. Do not count clone savings or future cleanup. Report required and available bytes. If unexpected allocation or sync fails before exchange, leave the old pair intact; after authorization retain the raised floor and verified backup and report the held error. Never discard a recovery pair to make room.

#### Health, privacy, and observability

`GET /health` keeps loopback binding, accepted Host checks, Origin denial, one bearer, `Cache-Control: no-store`, `401` and `403`. No request body. The enrolled and development response is strict:

| HTTP | `status` | `database` | Other fields |
| --- | --- | --- | --- |
| 200 | `ready` | `ok` | Canonical `version`, `contractVersion: 1` |
| 503 | `starting` or `updating` | `unavailable` | Same version fields |
| 503 | `error` | `unavailable` | Same fields plus `reason`: `backup_failed`, `migration_failed`, `downgrade_blocked`, `storage_floor_invalid`, or `startup_failed` |

Keep ordinary routes and streams closed until ready. Bind guarded health before supported migration without a writable database handle for health; use the existing bearer for health-only errors, not anonymous fallback. Update catalog, serialization, SDK, native decoder and OpenAPI together. Review the legacy-to-versioned health compatibility change and selectively update the released health baseline and independent tests. Development stays `0.0.0` without installed path/floor checks. The enrolled window requires version, contract and canonical provenance before enabling SDK access; while stopped it uses the validated local journal.

**Legacy readiness is transaction-only.** After legacy undo or pre-exchange abort, allow the legacy probe only if the verified record names the supported unchanged legacy build and the canonical bundle matches it. Undo requires verified publication of the whole legacy pair and the absence checks above before start. Use the same bearer, executable, service entry, PID/start identity, socket ownership and canonical path checks. Accept only the known legacy `HTTP 200` with `status: ready`, `database: ok`, the expected service manifest version and no `contractVersion`. Legacy `200` while `starting` is not ready. Do not fall back to this probe after enrolled decode failure. After verified legacy undo record `restored` and print **PASS: restored Accomplice {version} and its saved data. AI is off.**, followed by locations and the warning. A wrong copy, timeout or incomplete publication never prints PASS.

Expose a typed local outcome `{targetVersion, status, reason?, recoveryId?, requiredBytes?, availableBytes?}`. Statuses: `updating`, `ready`, `unchanged`, `needs_attention`, `restored`. Fixed reasons include `invalid_candidate`, `helper_changed`, `insufficient_space`, `window_open`, `stop_timeout`, `checkpoint_failed`, `backup_failed`, `exchange_failed`, `wrong_copy`, `incompatible_version`, `migration_failed`, `startup_attention` and `recovery_required`. Print the same meaning in plain words. Use fixed effective-account paths, containment checks, private file modes and no production job/domain/port overrides. Log stage, version, timing and fixed reasons locally; no real paths, credentials, prompts or conversation data. Print recovery paths only in owner-facing Terminal. No new telemetry.

Propose ADR-003 wording for canonical supervisor calls, stop proof and held startup; ADR-004 wording for checked backup, complete-set restore and pre-write floor; ADR-005 wording for versioned health; and ADR-011 wording for recovery-aware retention without credential restoration guarantees. Do not edit ADRs without approval.

#### Verification, CI cost, and owner steps

| Acceptance area | Test and where it runs |
| --- | --- |
| Shared version and candidate validation | Static/unit checks SemVer and visibility; existing Mac packaging smoke verifies signed app/native/service agreement, helper continuity and containment. |
| Clean stop and resumed work | CI service integration exercises a granted save, queued save, reader, committed WAL, fake Slack page and synthetic broker sends. Assert nonce/instance receipt, busy checkpoint, timeout, stale receipt and unchanged-old resume; assert cursor recovery and no update-induced resend across providers. Mac fake checks off intent and no force-kill or second start. |
| Pinned command, first and repeat updates | Mac fake script tests cover first update, replay before/after exchange, initial legacy undo and replay after legacy returns. Use the unchanged legacy command surface. Cover numbered A to B, interrupted replay and undo/replay with A back in Applications; B's pinned executable drives all. Reject an altered or missing pinned copy and assert supervisor calls only come from the canonical app. |
| Open, closed and refusing windows | Mac fake checks enrolled update, legacy update and both recovery commands with open/closed windows, quit timeout and reappearance. Prove no exchange under a running window, proper `window_open` result and unchanged-pair resume or retained restore hold. CI UI tests cover saving and reopening. |
| Atomic swap and held replay | Mac fake and scratch native tests fault each stage, including failed exchange. After pre-exchange interruption simulate login alone and assert no resume, then test enrolled-open and legacy Terminal replay. Native provenance tests reject same-version wrong path, stale PID and PID reuse. |
| Snapshot, floor, migration failure and stale refusal | CI service/store tests include actual WAL backup, copy and flush failure, and interruption around floor and SQL commit, including no-schema-change upgrade. Assert verified copy survives, raised floor rejects older writes and migration failure is health-only. Run unchanged legacy startup against enrolled data to produce the marker; prove certified new startup can clear it without bypassing genuine preparation errors. |
| Legacy undo with refusal and displaced files | Fail the first update with `browse-preparation.json` present. Seed newer-only product data and leftover WAL/SHM; prove committed newer data is preserved and those files do not follow the restored database. Interrupt immediately before marker rename, after rename before parent sync, and after parent sync before recording completion. Assert hold remains and no legacy start is attempted until live absence is verified. Use the unchanged legacy start and boot guards in the Mac fake/service fixture, reject legacy `starting` or wrong provenance, and assert final `restored` and PASS using the legacy ready reply. Interrupt after start authorization too; prove replay does not remove the restored service's own sidecars. |
| Both restore paths and AI | Mac fake covers enrolled and legacy undo, fixed restore, per-file replay, low disk and printed locations. CI store/service fails first enrollment and restores the floorless backup under a fixed build; interrupt after its floor flush and before SQL commit. Verify hold, same ID on replay, no legacy writer, and eventual readiness with AI off. Verify floor/data pairing, preserved newer state, warning, daily limit and reconnect behavior. |
| Health, design and docs | Catalog, SDK and native tests prove status pairs, guards and rejection of legacy or mismatched health in enrolled windows. Browser/component CI tests approved copy, keyboard and reduced motion, offline instructions, retained list on unchanged outcomes and no Triage changes. Record owner design approval before building. Test the exact documented commands and review the setup, storage, health and code-map notes. |

Integration runs only in CI. Reuse the `native-mac` installed-script group, service integration and existing packaging smoke. Use fault injection and virtual clocks; kill only fixture-owned children. Exercise real scratch filesystem exchange and replay around sync boundaries, without claiming a physical power-cut trial. Use the existing disposable signing lane, not a second full image build for the fault matrix. Budget **under 90 seconds added to a selected PR**: up to 30 seconds each for Mac script/native, service integration and contract/browser additions. No new job or packaging selection for unrelated PRs. Measure in CI; if over budget, reduce duplicate setup, not safety assertions. No builds or tests ran during authoring. At implementation, report safe `pnpm verify` groups and CI results separately; do not run a protected-host group locally.

Only the owner's normal account can confirm launchd rebinding after GUI login/restart, retained Login Items and Gatekeeper approvals, actual Keychain continuity, and the real app reopening from Applications with conversations and choices intact. After **both** #259 and #72 merge, the owner performs one final script update (about 15 minutes active, plus build and startup). If approvals or provenance fail, stop rollout. No deliberate migration failure or separate real-Mac trial.

| Owner-only item | Purpose and rough time |
| --- | --- |
| Release | Publish `1.0.0` under #72; about 10 minutes active, excluding builds. None for #259. |
| Tag | Mark the approved release commit under #72; about 2 minutes. No local-build tag. |
| Secrets | Configure approved release-only credentials if #72 or #73 requires them; about 5–10 minutes excluding issuance. None here. |
| Certificates | Reuse the existing certificate. Creating or renewing one if needed is owner-only, about 10 minutes locally; Developer ID is separate. |
| Signing keys | Keep and back up the matching existing key; about 5–10 minutes if setup is needed. No updater key here. |
| GitHub environments | Configure later release approvals and secret scope if needed; about 10 minutes. None here. |

#### Alternatives and risks

Two shell moves can leave no canonical app. Running transaction commands only from Applications strands replay when legacy is installed. Using the pinned copy for bundle-dependent supervisor calls could bind the wrong job. Copying back only saved files leaves newer-only files and SQLite sidecars in the live set; journaled archival avoids that without moving the stable lock and controls. A timeout is not proof that migration stopped. Stop qualification rather than weakening legacy, floor or canonical-process checks.

## Task list

*(Added by task decomposition stage)*

Planning only. Tasks wait for the host's review gate and #258 recheck; shell states also wait for the owner's design approval.

- [ ] **Story: Prove the build and stop boundary**
  - [ ] **Task: Stamp and verify installed SemVer**
    - **Description**: Carry one version through package, native and service; verify signed artifacts before any hold.
    - **Acceptance criteria**:
      - [ ] Static and Mac fixtures prove visible shared version, ordering, cache inputs and exact helper continuity.
    - **Dependencies**: None
  - [ ] **Task: Drain replaceable work**
    - **Description**: Apply post-#258 cancellation and preserve cursor, lease and send evidence.
    - **Acceptance criteria**:
      - [ ] CI proves accepted writes settle, Slack resumes at the durable cursor and uncertain sends do not repeat because of update.
    - **Dependencies**: None
  - [ ] **Task: Prove a clean replacement stop**
    - **Description**: Require checkpoint receipt or proven no-writer evidence, job exit and ownership within budget.
    - **Acceptance criteria**:
      - [ ] Busy checkpoint, deadline and stale receipt cannot swap or force-kill; old resumes only after proof.
    - **Dependencies**: Task: Drain replaceable work
- [ ] **Story: Bind the transaction to verified artifacts**
  - [ ] **Task: Pin the signed transaction executable**
    - **Description**: Keep a private verified copy independent of any swap and use canonical supervisor calls only.
    - **Acceptance criteria**:
      - [ ] First and later update, undo and replay use the same pinned incoming command, including after the previous app returns to Applications.
    - **Dependencies**: Task: Stamp and verify installed SemVer
  - [ ] **Task: Publish a checked recovery pair**
    - **Description**: Reuse Browse backup and verification for all product data, old identity and volume budgets.
    - **Acceptance criteria**:
      - [ ] Committed WAL survives restore; copy, sync and space failures do not authorize exchange or mutation.
    - **Dependencies**: Task: Prove a clean replacement stop
  - [ ] **Task: Quit safely and exchange whole bundles**
    - **Description**: Apply the window rules and atomic swap; reconcile by actual verified identities.
    - **Acceptance criteria**:
      - [ ] Open, closed and refusing windows have the stated results, and login alone never releases a hold.
    - **Dependencies**: Task: Pin the signed transaction executable; Task: Publish a checked recovery pair
- [ ] **Story: Restore and serve only compatible data**
  - [ ] **Task: Enroll and enforce the storage floor**
    - **Description**: Add the next migration, bind the floor to the store and guard writers; fix stale legacy refusal for enrolled startup.
    - **Acceptance criteria**:
      - [ ] Floor persists before writes and across crashes, and the unchanged legacy marker cannot block certified enrolled data or hide a genuine failure.
    - **Dependencies**: Task: Publish a checked recovery pair
  - [ ] **Task: Publish complete restore sets under the hold**
    - **Description**: Journal replacements and archives, remove inherited WAL/SHM, and durably archive the live refusal after verifying legacy schema and certification.
    - **Acceptance criteria**:
      - [ ] Faults before and after archive moves replay under hold; newer-only files and old sidecars are absent, and the unchanged legacy start is not called until the marker is durably absent.
      - [ ] Replay after startup authorization does not remove files belonging to the restored running service.
    - **Dependencies**: Task: Enroll and enforce the storage floor; Task: Quit safely and exchange whole bundles
  - [ ] **Task: Restore older and fixed-newer generations**
    - **Description**: Select the explicit recovery target, preserve displaced data, and apply AI-off and any required held enrollment.
    - **Acceptance criteria**:
      - [ ] Legacy and numbered undo open the matching pair; fixed restore after failed first enrollment resumes with the same grant and ID after interruption.
    - **Dependencies**: Task: Publish complete restore sets under the hold
  - [ ] **Task: Gate readiness on health and provenance**
    - **Description**: Update the wire contract and probe the canonical job; use legacy readiness only for verified legacy completion.
    - **Acceptance criteria**:
      - [ ] The enrolled window rejects missing contract version. First-update failure with a live marker followed by unchanged legacy undo reaches PASS only after verified publication and matching legacy ready health.
    - **Dependencies**: Task: Restore older and fixed-newer generations
  - [ ] **Task: Show approved handoff and recovery states**
    - **Description**: Compose the shell and existing AI settings around the validated record and bundle the offline instructions.
    - **Acceptance criteria**:
      - [ ] UI tests match approved copy/actions, preserve the list on usable old versions, gate stale content and warn about AI without changing Triage.
    - **Dependencies**: Task: Gate readiness on health and provenance
- [ ] **Story: Qualify and document the owner path**
  - [ ] **Task: Exercise the interruption matrix in CI**
    - **Description**: Use existing Mac and service fixtures for numbered builds, the unchanged legacy bridge and both recoveries.
    - **Acceptance criteria**:
      - [ ] Each interruption table row has a failure or replay assertion; record safe fixture scope and measured added PR time.
    - **Dependencies**: Task: Gate readiness on health and provenance; Task: Restore older and fixed-newer generations
  - [ ] **Task: Document recovery and update the code map**
    - **Description**: Record the commands, health contract, floor, handoff, replayable archival and disk requirements.
    - **Acceptance criteria**:
      - [ ] Setup commands match the fixtures, CI evidence is distinguished from the one combined owner check, and changed modules and durable decisions are mapped in `context-agent/`.
    - **Dependencies**: Task: Exercise the interruption matrix in CI; Task: Show approved handoff and recovery states
