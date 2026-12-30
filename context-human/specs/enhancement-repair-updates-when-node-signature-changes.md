---
created: 2026-12-30
last_updated: 2026-12-30
status: draft
issue: 270
specced_by: autocatalyst
---
# Enhancement: Repair updates when Node’s signature changes

**Size:** Medium. Patch bundled Node signing, the numbered updater’s post-swap start, and the release workflow. **Riskiest step:** Wait for macOS to refresh the background item record, then survive an interruption between unregistering and registering. Reuse the progress, service-down, and Login Items screens. Add a repair failure reason and a **Resume Update** action; no new screen or style.

## HARD LIMITS, FOR EVERY AGENT IN THIS RUN, IN EVERY STEP

- NEVER touch the owner's installed app or anything it uses: `/Applications/Accomplice.app`, the `com.accomplice.service.installed` job, `~/Library/Application Support/Accomplice*`, `~/Library/Logs/Accomplice`, `~/accomplice-app`, `~/accomplice-installed`, `~/accomplice-signing`, port 43127, the real login Keychain, or login items. Not even to read them. The owner is using this app now.
- Never register or unregister a login item or launch agent on this Mac, not even a made-up one. Never run `installed.sh`, `spare-account.sh`, `switch.sh`, the signing script, `smoke-keychain.mjs` or the host packaging probe here outside the fake-Mac tests that already exist.
- Do not create releases, tags, secrets, certificates, signing keys or GitHub environments. Those are the owner's steps. List each in the spec with what it's for.
- Tests use made-up data, a throwaway home folder and random ports. No model calls and no Slack calls.

## Parent feature

[Self-signed Mac install](feature-self-signed-mac-install.md), extended by [safe numbered updates and recovery (#259)](enhancement-safe-installed-mac-updates.md) and [in-app updates and signed publication (#72)](enhancement-update-the-installed-mac-app-from-inside-the-app.md). Keep the existing drain, backup, exchange, and start stages.

## What

An update from the Update button opens the new version with its background service running, even when Node’s signing fingerprint changes. Automatic repair needs no reboot, Terminal command, or manual registration. When macOS needs approval or startup cannot finish, Accomplice gives the next step. Undo between later versions uses the same repair. The owner tests the signed candidate before approving publication.

## Why

With the current self-signed certificate, macOS binds the service to Node’s exact code-signing fingerprint, or cdhash. The same Node bytes acquired different fingerprints when signed with 4K and 16K pages. The app swap succeeded, but macOS would not launch the service. Pinning the fingerprint prevents accidental changes; repairing the registration handles deliberate ones.

## User stories

- The user can update from the app and keep working even if Node’s fingerprint differs.
- The user can resume an interrupted update, grant approval in Login Items when asked, or follow checked recovery instructions if startup fails.
- The user can undo a later update using the saved app and data pair. If undo itself cannot start, the user can recover with a fixed build without repeating the undo.
- The owner can test the exact signed download and withhold publication if it fails.

Out of scope: undo to 1.0.0, a separate launcher, Apple Developer ID (#73), old-copy cleanup, slow stops, and compatibility machinery.

## Design changes

*(Added by design specs stage — delta on the existing update and recovery screens.)*

```mermaid
flowchart TD
  A[Update → Restart to update] --> B[Getting ready]
  B -->|Verified ready| C[Open new version]
  B -->|Approval required| D[Open Login Items]
  D -->|Approval confirmed| E[Resume Update]
  B -->|Interrupted or wait expired| E
  E --> B
  E -->|No safe repair and recovery verified| F[Existing recovery instructions]
  B -->|Other startup failure| G[Existing failure behavior]
```

- Keep **Getting ready** while the coordinator owns startup. Do not show a second start or resume action while it is active.
- For approval: “Allow Accomplice in Login Items to finish.” Recheck approval on window focus; opening Settings does not count as approval.
- For an interrupted in-app update: “Accomplice hasn’t finished starting its background service. Resume Update to continue.” If removal already happened, resume finishes the registration first.
- For a pending Terminal undo or restore, do not show **Resume Update**. Show the bound command in the existing recovery instructions: `tools/reingestion/installed.sh undo-update`, or `tools/reingestion/installed.sh restore-update <source-id> <original-image-path>` for the pending restore. If approval is required, show **Open Login Items** first and tell the user to rerun that command after approval.
- After a failed undo or restore is retired, say “Accomplice couldn’t start after restoring your data. Use a fixed newer build with your saved copy.” Show `restore-update` with the source recovery ID, not another undo. For a failed update, show only verified recovery options. Never say a completed swap was unchanged or offer undo to 1.0.0.

## Technical changes

### Affected files

- `tools/mac/{package.mjs,release-pipeline.mjs,release-trust.json}` and signing/release tests — page size, release pin, and signed-file evidence.
- `.github/workflows/release-mac.yml` and hosted rehearsal tooling — publish approval and an isolated disposable pair trial.
- `tools/reingestion/{numbered.sh,installed.sh}`, `apps/mac/src-tauri/src/connection/{installed,maintenance,update,mod}.rs`, and the service startup-approval guard — bounded startup repair, journal replay, and checked recovery after failure.
- Mac connection controller, existing failure UI, and fake-Mac, native and UI fixtures — resume, approval, and action-specific recovery guidance.
- `context-agent/wiki/{installed-mac,installed-setup,code-map}.md` and `context-agent/decisions/installed-maintenance-replay.md` — signing inputs, macOS behavior, and recovery. Propose corresponding `context-human/` overview changes for approval; do not edit those documents in this step.

### Changes

*(Added by tech specs stage — delta on the signed release and numbered updater.)*

#### Sign Node consistently

- Pass `--pagesize 4096` when signing bundled arm64 `service/bin/node` on every packaging Mac. Leave other sign commands, entitlements, the designated requirement, and outer-app-last signing order unchanged.
- Keep strict signature checks. Inspect Node in the final mounted image and require a 4096-byte arm64 CodeDirectory page size. The real-certificate job also requires exactly one valid arm64 `CDHash` matching the reviewed 1.0.0 pin, `091930021060b31d59d2e33733bae1ce582d39d9`. Missing, ambiguous, or different evidence blocks signing output. Disposable signing does not compare against the real pin.
- Document how to reproduce and review a pin change using the pinned Node bytes, entitlements, requirement, page size, certificate, and signature reservation. Never learn a new pin automatically. A certificate change also needs review under existing app, updater and helper trust rules; a pin edit does not authorize rotation.

#### Classify and repair the post-swap start

At `3292cc6`, the source app verifies and stages the update, then `numbered.sh` runs the pinned candidate’s maintenance bundle. After exchange, `request-start-after-replacement` runs from the canonical destination app. Undo runs the older destination app, so both later-version test builds need this code. Use the same start repair for numbered `update`, `undo-update`, and `restore-update`. Leave legacy starts and pre-swap aborts alone.

1. In numbered phase `start`, under the existing Terminal lease and native control checks, verify the canonical target, displaced source, data and recovery identities. Require different arm64 Node cdhashes from the verified bundles before enabling repair. Keep the account, domain, no-dev-job, intent, and writer-ownership checks.
2. Capture a baseline for the fixed job before the normal non-forcing start. Persist a **fresh** `OS_REASON_CODESIGNING` observation with no PID or typed startup failure. Then require a subsequent launch attempt to report `78: EX_CONFIG` without a PID. Correlate observations to the same boot and loaded job, with an advancing launch count or equivalent evidence. On macOS 27.2/27.2.1 this transition marked the refreshed record while the loaded job still referenced the stale one. Verify the signal in the VM. A fixed sleep, lone exit 78, stale counters, or unknown output never authorizes removal.
3. Write and sync intent for **one** remove/register cycle before calling `SMAppService` for the fixed plist. Recheck that the stale job is stopped. After unregistering, confirm absence and unload before registering. An enabled registration makes `register_if_absent` a no-op; it is not a repair by itself.
4. Invalidate stale approvals before mutation. After registering, use the verified `RunAtLoad` instance or request one non-forcing start if the job is still positively stopped. Approve only the exact PID and process start identity for this transaction and release, within the worker’s existing approval window. Approval-required pauses without repeating removal. Use the existing verified readiness check to declare success.

Keep normal startup’s 3-second native process wait, 30-second no-proof limit, and 120-second health limit. On the changed-fingerprint path, allow up to 30 seconds per start request for launch evidence and up to 15 more seconds for registration and process proof. Bound probes and native mutation calls from the coordinator. After an ambiguous reply or timeout, re-observe OS state under the locks before another call. Suspend the ordinary no-proof limit during bounded repair; use the existing health budget after process approval. Do not automatically open another observation window.

#### Resume a pending start

Keep an owner-only, bounded, no-symlink record in the fixed transaction directory. Atomically write and sync the stage, attempt and boot identity, observations and deadline, bound bundle identities and cdhashes, and any fixed outcome. Read repair intent before the enabled-registration gates in `probe_replacement` and `request_start`. Keep `check` read-only. Window start, Setup, and Remove cannot mutate registration while the transaction is pending.

| Interruption | On disk | Registration | Next run |
| --- | --- | --- | --- |
| Before removal is authorized | Baseline and any observed signing failure | Original registration | Resume observation if still valid; otherwise use the explicit resume rules below. |
| During unregister or before absence is recorded | Removal pending | Stale, transitioning, or absent | Re-observe. If absent, wait for unload and continue. If present, remove only with current proof it is the stale stopped job. |
| Before register or before its reply is recorded | Registration pending, written after absence and unload | Absent, enabled, or needs approval | Register only if absent. Adopt enabled or approval-required without unregistering again. |
| After registration or process approval, before ready | Registration stage or process receipt | Enabled or needs approval | Wait for approval if needed. Recheck the current process and health; if a fresh start is needed, do not repeat removal. |
| During failed-start retirement | Failure and retirement intent; recovery pointers may be partly written | Enabled and stopped at retirement check | Re-verify and finish pointer writes and archival. Do not request another start for the retiring transaction. |

**Same boot.** Resume Update uses the existing detached coordinator for the same bound in-app `update`; undo and restore use their matching Terminal replay commands. None redownloads, exchanges again, or starts a new transaction. Re-verify the pair and job. If the same loaded job and its first signing failure are still proven, an explicit resume can observe for a late exit 78 in a fresh bounded window without another kickstart. Otherwise take a new baseline, request one non-forcing start only if positively stopped, and observe in a fresh bounded window. Inspect a running or transitioning job without kicking it; still require exact-process proof.

**After reboot.** Discard pre-reboot launch counters. If the refreshed registration starts normally, approve the verified process and finish on health. A fresh ordered failure can authorize repair; a lone exit 78 cannot. If the job is absent after an already authorized removal, finish the outstanding registration without waiting for another launch failure.

#### Retire a failed start for checked recovery

1. **Verify before retiring.** After a bounded repair cannot safely finish startup, keep the matching resume path available until retirement begins. Under the Terminal lease and native control, verify the pending post-swap transaction, canonical pair, saved recovery pair, positive stop, and writer quiescence. If registration is absent, uncertain, or still needs approval, leave the journal pending and direct the user to complete registration or approval first. Do not start the failed writer or back up its failed live folder.
2. **Write intent, then pointers, then archive.** Persist the typed repair failure and retirement intent before changing any pointer. Block ordinary startup of the failed pair. For failed `update`, keep `latest-update` pointing to that update’s recovery ID. For failed `undo-update` or `restore-update`, follow the existing typed-failure path in `finish_numbered_start`: write and sync `latest-update` to the transaction’s source recovery ID and `failed-recovery` to the failed transaction’s ID. Only then rename `pending.json` to `finished.json` and sync using the existing journal close path. Replay of a retiring transaction rechecks identities and idempotently finishes those writes before archival. It never restarts the failed target, even after a crash between the two writes or before archival.
3. **Allow the right next command.** A checked recovery command can finish retirement of the matching failed start rather than being rejected as the wrong replay action. For a failed update, allow eligible `undo-update` or `restore-update` under the existing checks. For a failed undo or restore, direct the user to `restore-update <source-id> <absolute-path-to-fixed-dmg>`, not another undo. The restored pointers bind the saved pair to the failed canonical target through the archived journal. Verify the fixed image, its version and storage floor before a new exchange. A crash after archival leaves the same recovery command usable. Unrelated transactions remain blocked; `check` only reports the next step.

Keep existing migration, backup, floor, wrong-copy, and other failure handling. Log fixed stage and outcome codes, not raw supervisor output or private paths. No service API or database changes.

#### Hold Publish for the tested artifact

- Keep Qualify → Hosted preflight → Build and sign → Publish. Put Publish behind a separate `mac-publish` environment: main only, named owner review, no bypass. Extend `requireProtectedEnvironment` to check both environments at qualification and fail before signing or deployment if policy is missing, unreadable, or weak. Keep `mac-release`, protected tags, full-CI and same-attempt evidence, immutable releases, and Publish as the only job with release write permission. Ordinary PRs need neither environment nor release secrets.
- Upload `Accomplice.dmg`, `update.json`, and `notes.md` before the pause. Bind their digests to the sign output for the exact run, attempt, tag, and commit. The owner downloads those files, checks their digests and records the VM result before approval.
- Publish downloads the same artifact and checks those digests, signatures, notes, tag and predecessor. Preserve draft readback and immutable promotion; compare the draft asset bytes as well as verified metadata. No rebuild, re-sign, or substitute artifact. Two days is too short for scheduling the trial; keep files for seven days. Missing or expired files or mismatched evidence stop publication. A fresh full attempt requires a fresh test and approval.

#### Verification and owner actions

Normal PRs add deterministic cases to existing static/unit, native, fake-Mac, and UI suites. No new required job, signing build, VM, or wall-clock sleep. Run the page-size assertion when signed packaging already runs. Use controlled clocks and report incremental CI time. At implementation verification run `pnpm verify` in a compliant isolated setup and report any unrun groups and why. No tests or VM trials ran during authoring.

Only macOS can prove the launch failure sequence and record refresh, the repaired job’s actual launch with `RunAtLoad`, and readiness after reboot. The owner runs both trials in isolated virtual Macs. For **both trials**, route the app’s fixed GitHub HTTPS URLs to a VM-only fixture using isolated DNS and a TLS certificate trusted only in that VM. Route the standard HTTPS endpoint to a random fixture listener port. Serve the signed `latest/download/update.json` and the DMG at the versioned path it names. Confirm delivery in advance without an app URL override, verification bypass, real release upload, or exposure of the pending candidate.

1. **Disposable changed pair.** Build two later versions on a GitHub Mac with different compatible pinned Node inputs and verified different cdhashes; both use 4096-byte pages. In the isolated build checkout, embed the same disposable updater public key, signing leaf, and helper trust pins in both apps; keep the exact same signed helper bytes. Sign both apps with that leaf and the feed and DMG with the matching disposable updater private key. No tags, releases, or production secrets. Update from the button and verify one repair and readiness without reboot or Terminal. Reboot, check readiness, then undo and verify the old pair. From clean snapshots, interrupt the wait across a reboot, interrupt between unregister and register, and undo after a controlled failed start. If macOS requests approval, verify the Login Items path.
2. **Real candidate.** Start with verified, unmodified published 1.0.0. During the Publish pause, serve the exact signed 1.0.1 manifest and DMG from that attempt’s artifact through the private fixture. Update from the button. Verify the canonical 1.0.1 app and ready service, intact fake data, and no prompt, reboot, or manual repair. Record the macOS version, signing attempt, file digests, and results before approval. A rebuilt or manually installed candidate does not count. Do not undo to 1.0.0.

**Owner only:** Create `mac-publish` for the post-test gate and maintain `mac-release` for protected signing. Maintain `MAC_SIGNING_P12` and `MAC_SIGNING_PASSWORD` for the approved signing identity, and `TAURI_SIGNING_PRIVATE_KEY` and optional `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` for update signatures. No new production certificate, key, or secret is needed. Authorize the disposable signing certificate and updater keys for rehearsal and the VM-only TLS certificate and key for private delivery. Approve notes, create the protected candidate tag for the qualified commit, confirm immutable releases, dispatch, approve signing, run the trials, and approve or deny publication. Only owner approval authorizes the workflow to create and promote the public release.

## Task list

Planning only; this list does not authorize implementation or owner actions.

- [ ] **Story: Keep signed Node stable and publish the tested candidate**
  - [ ] **Task: Pin the final Node signature**
    - **Description**: Set the Node page size and inspect the mounted image in both signing lanes.
    - **Acceptance criteria**:
      - [ ] Only Node gets the explicit page-size option; both lanes check the final arm64 page size.
      - [ ] Missing, ambiguous or wrong release cdhash blocks protected signing output; disposable signing does not compare against the real pin.
    - **Dependencies**: None
  - [ ] **Task: Gate Publish on approval and exact bytes**
    - **Description**: Validate both environments and bind signed artifacts and draft readback to signing evidence.
    - **Acceptance criteria**:
      - [ ] Missing or weak policy, wrong attempt, expired files, and changed artifact or draft bytes all fail closed.
      - [ ] Files are downloadable before approval; PR checks need no protected environment or credentials.
    - **Dependencies**: Task: Pin the final Node signature
- [ ] **Story: Repair or recover a changed-fingerprint start**
  - [ ] **Task: Classify the launch failure**
    - **Description**: Bind ordered launch observations to the verified pair and enforce bounded startup windows.
    - **Acceptance criteria**:
      - [ ] Unchanged fingerprints, stale or lone exit 78, unknown output, live jobs, and other startup failures do not authorize removal.
    - **Dependencies**: None
  - [ ] **Task: Replay interrupted or expired starts**
    - **Description**: Persist repair intent, reconcile registration and exact-process approval, and resume the same transaction safely.
    - **Acceptance criteria**:
      - [ ] Fault injection at each write and OS call covers lost replies, absent registration, approval, and stale PID proof without a second unregister after re-registration.
      - [ ] Tests resume a slow retry after expiry and replay across reboot with reset counters: healthy start completes, a fresh ordered failure repairs, and lone exit 78 never removes registration.
    - **Dependencies**: Task: Classify the launch failure
  - [ ] **Task: Retire failed starts for checked recovery**
    - **Description**: Extend the existing typed-failure archival path and allow only the matching verified recovery command to cross a failed journal.
    - **Acceptance criteria**:
      - [ ] A failed update can be archived and undone or restored without starting the failed writer; unresolved registration or approval leaves the journal pending.
      - [ ] Failed undo and failed restore write the original source ID to `latest-update` and the failed transaction ID to `failed-recovery`. Tests interrupt after each pointer write and at archival; replay finishes retirement without another start or swap, and a fixed newer `restore-update` can proceed using the saved pair.
    - **Dependencies**: Task: Replay interrupted or expired starts
  - [ ] **Task: Show the matching resume or recovery step**
    - **Description**: Reuse existing screens for approval, in-app resume, Terminal replay, and checked recovery.
    - **Acceptance criteria**:
      - [ ] UI tests cover reload, start suppression, approval and resume. A pending undo or restore shows its matching Terminal replay command; a retired failed undo or restore shows only fixed-build restore. Ordinary failures keep their existing behavior.
    - **Dependencies**: Task: Retire failed starts for checked recovery
- [ ] **Story: Prove and document the signed update**
  - [ ] **Task: Prepare the isolated release trials**
    - **Description**: Document private feed delivery and prepare the disposable pair and paused-candidate trials.
    - **Acceptance criteria**:
      - [ ] Both VM trials use the Update button with matching embedded trust and signed payloads; the disposable path has no publication rights.
      - [ ] The owner records the macOS-only proof and matching candidate digests before approval; fake-Mac results do not substitute.
    - **Dependencies**: Task: Gate Publish on approval and exact bytes; Task: Show the matching resume or recovery step
  - [ ] **Task: Record the operating rules and verify the patch**
    - **Description**: Update agent decisions and the code map; record safe verification results.
    - **Acceptance criteria**:
      - [ ] Agent docs explain cdhash binding, why re-registration waits, deliberate Node or certificate changes, and recovery. Any human-doc follow-up is proposed for approval.
      - [ ] Verification records actual results, unrun groups and CI cost without touching owner resources.
    - **Dependencies**: Task: Gate Publish on approval and exact bytes; Task: Show the matching resume or recovery step
