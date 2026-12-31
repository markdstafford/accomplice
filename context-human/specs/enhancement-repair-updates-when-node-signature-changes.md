---
created: 2026-12-30
last_updated: 2026-12-31
status: complete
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

An update from the Update button opens the new version with its background service running, even when Node’s signing fingerprint changes. Automatic repair needs no reboot, Terminal command, or manual registration. When macOS needs approval or startup cannot finish, Accomplice gives the next step. Undo between later versions uses the same repair. The operator tests the signed candidate before the owner approves publication.

## Why

With the current self-signed certificate, macOS binds the service to Node’s exact code-signing fingerprint, or cdhash. The same Node bytes acquired different fingerprints when signed with 4K and 16K pages. The app swap succeeded, but macOS would not launch the service. Pinning the fingerprint prevents accidental changes; repairing registration handles stale records when the fingerprint changes.

## User stories

- The user can update from the app and keep working even if Node’s fingerprint differs.
- The user can resume an interrupted update, grant approval in Login Items when asked, or follow checked recovery instructions if startup fails.
- The user can undo a later update using the saved app and data pair. If undo itself cannot start, the user can recover with a fixed build without repeating the undo.
- The owner can review the operator’s test of the exact signed download and withhold publication if it fails.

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
  F -->|Failed start left a possibly stale job on this boot| G[Restart Mac before running recovery]
  B -->|Other startup failure| H[Existing failure behavior]
```

- Keep **Getting ready** while the coordinator owns startup. Do not show a second start or resume action while it is active.
- For approval: “Allow Accomplice in Login Items to finish.” Recheck approval on window focus; opening Settings does not count as approval.
- For an interrupted in-app update: “Accomplice hasn’t finished starting its background service. Resume Update to continue.” If removal already happened, resume finishes the registration first.
- For a pending Terminal undo or restore, show the matching command instead of **Resume Update**: `tools/reingestion/installed.sh undo-update` or `tools/reingestion/installed.sh restore-update <source-id> <original-image-path>`. If approval is required, show **Open Login Items** first, then tell the user to rerun that command.
- After a failed undo or restore is retired, say “Accomplice couldn’t start after restoring your data. Use a fixed newer build with your saved copy.” Show `restore-update` with the source recovery ID, not another undo. For a failed update, show only verified recovery options. Never say a completed swap was unchanged or offer undo to 1.0.0.
- If the recovery restart guard applies, the existing failure screen and `check` say “Restart your Mac before running this recovery command.” Show the eligible command alongside that instruction. After a verified reboot, show the command without the restart instruction. This applies only to checked recovery from a failed start, not to an update, repair, or resume that can still finish normally.

## Technical changes

### Affected files

- `tools/mac/{package.mjs,release-pipeline.mjs,release-trust.json}` and signing/release tests — page size, release pin, and signed-file evidence.
- `.github/workflows/release-mac.yml` and hosted rehearsal tooling — publish approval and an isolated disposable pair trial.
- `tools/reingestion/{numbered.sh,installed.sh}`, `apps/mac/src-tauri/src/connection/{installed,maintenance,update,mod}.rs`, and the service startup-approval guard — bounded startup repair, journal replay, and checked recovery after failure.
- Mac connection controller, existing failure UI, and fake-Mac, native and UI fixtures — resume, approval, and action-specific recovery guidance.
- `context-agent/wiki/{installed-mac,installed-setup,code-map}.md` and `context-agent/decisions/installed-maintenance-replay.md` — signing inputs, measured macOS behavior, and recovery. Propose corresponding `context-human/` overview changes for approval; do not edit those documents in this step.

### Changes

*(Added by tech specs stage — delta on the signed release and numbered updater.)*

#### Sign Node consistently

- Pass `--pagesize 4096` when signing bundled arm64 `service/bin/node` on every packaging Mac. Leave other sign commands, entitlements, the designated requirement, and outer-app-last signing order unchanged. The only exception is the isolated disposable trial below; production signing accepts no page-size override.
- Keep strict signature checks. Inspect Node in the final mounted candidate and require a 4096-byte arm64 CodeDirectory page size for production signing and regular hosted preflight. The real-certificate job also requires exactly one valid arm64 `CDHash` matching the reviewed 1.0.0 pin, `091930021060b31d59d2e33733bae1ce582d39d9`. Missing, ambiguous, or different evidence blocks signing output. Disposable signing does not compare against the real pin.
- Document how to reproduce and review a pin change using the pinned Node bytes, entitlements, requirement, page size, certificate, and signature reservation. Never learn a new pin automatically. A certificate change also needs review under existing app, updater and helper trust rules; a pin edit does not authorize rotation.

#### Classify and repair the post-swap start

At `3292cc6`, the source app verifies and stages the update, then `numbered.sh` runs the pinned candidate’s maintenance bundle. After exchange, `request-start-after-replacement` runs from the canonical destination app. Undo runs the older destination app, so both later-version test builds need this code. Use the same start repair for numbered `update`, `undo-update`, and `restore-update`. Leave legacy starts and pre-swap aborts alone.

1. In numbered phase `start`, under the existing Terminal lease and native control checks, verify the canonical target’s signature, the displaced source, and the data and recovery identities. Keep the account, domain, no-dev-job, intent, and writer-ownership checks. Do not compare the bundles’ Node cdhashes or reuse launch-failure proof from another transaction. A prior failed swap can leave macOS tied to an earlier fingerprint even when the displaced and destination bundles match.
2. Capture a baseline for the fixed job before the normal non-forcing start. Require a fresh `OS_REASON_CODESIGNING` observation with no PID or typed service startup failure, followed by a subsequent launch attempt showing `78: EX_CONFIG`, `job state = spawn failed`, and no PID. Persist the first observation. Correlate both to the same boot and loaded job, with an advancing launch count or equivalent evidence. This ordered signal, with the verified target, authorizes repair. A fixed sleep, lone exit 78, stale counters, or unknown output never authorizes removal.
3. Write and sync intent for **one** remove/register cycle before calling `SMAppService` for the fixed plist. Recheck that the stale job is stopped. After unregistering, confirm absence and unload before registering. An enabled registration makes `register_if_absent` a no-op; it is not a repair by itself.
4. Invalidate stale approvals before mutation. After registering, watch for the verified `RunAtLoad` instance; request one non-forcing start only if no launch is pending or has been attempted under the new registration. A first `78: EX_CONFIG` after re-registering is not a failed repair. In about 2 of 28 stand-in trials, launchd retried about 10 seconds later and started normally. Keep watching within the budget; do not unregister again. Approve only the exact PID and process start identity for this transaction and release within the worker’s existing approval window. If approval is required, pause. Declare success only on verified readiness.

Keep the ordinary 3-second native process wait, 30-second no-proof limit, and 120-second health limit. If the verified post-swap start reports the fresh signing refusal, allow up to 30 seconds from that start request to establish the ordered evidence, then up to **30 more seconds** for registration and process proof, including a launchd retry. Bound probes and native mutation calls from the coordinator. After an ambiguous reply or timeout, re-observe OS state under the locks before another call. Suspend the ordinary no-proof limit during bounded repair; use the existing health budget after process approval. Do not automatically open another observation window.

#### Resume a pending start

Keep an owner-only, bounded, no-symlink record in the fixed transaction directory. Atomically write and sync the stage, attempt and boot identity, observations and deadline, verified bundle identities, and any fixed outcome. Read repair intent before the enabled-registration gates in `probe_replacement` and `request_start`. Keep `check` read-only. Window start, Setup, and Remove cannot mutate registration while the transaction is pending.

| Interruption | On disk | Registration | Next run |
| --- | --- | --- | --- |
| Before removal is authorized | Baseline and any observed signing failure | Original registration | Resume observation if still valid; otherwise use explicit resume. |
| During unregister or before absence is recorded | Removal pending | Stale, transitioning, or absent | Re-observe. If absent, wait for unload and continue. If present, remove only with current proof it is the stale stopped job. |
| Before register or before its reply is recorded | Registration pending, written after absence and unload | Absent, enabled, or needs approval | Register only if absent. Adopt enabled or approval-required without unregistering again. |
| After registration or process approval, before ready | Registration stage or process receipt | Enabled or needs approval | Wait for approval if needed. Recheck the current process and health; do not repeat removal. |
| During failed-start retirement | Failure and retirement intent, including any restart guard; pointers may be partly written | Enabled and stopped at retirement check | Re-verify and finish pointer writes and archival. Do not restart the retiring transaction. |

**Same boot.** Resume Update uses the existing detached coordinator for the same bound in-app `update`; undo and restore use their matching Terminal replay commands. None redownloads, exchanges again, or starts a new transaction. Re-verify the pair and job. If the same loaded job and its first signing failure are still proven, explicit resume can open a fresh bounded observation window for a late exit 78 without another kickstart. Otherwise take a new baseline and request one non-forcing start only if positively stopped. Inspect a running or transitioning job without kicking it; still require exact-process proof.

**After reboot.** Discard pre-reboot launch counters. The macOS 27.2 stand-in restart trials observed each outcome twice in two tries:

- **Before refresh:** The ordered failure recurred, with exit 78 about 10 seconds after the signing refusal. Use fresh evidence from this boot to repair once.
- **After refresh, before repair:** The job started by itself. Approve the verified instance and finish on health without changing registration.
- **Between unregister and register:** The job stayed absent. Finish the recorded registration once without requiring another launch failure.
- **After repair:** The job started on the next login without another repair.

A lone exit 78 remains insufficient to authorize removal on any boot. The stand-in trials establish expected OS behavior; the disposable Accomplice trial must still verify actual replay and startup.

#### Retire a failed start for checked recovery

1. **Verify before retiring.** After a bounded repair cannot safely finish startup, keep the matching resume path available until retirement begins. Under the Terminal lease and native control, verify the pending post-swap transaction, canonical pair, saved recovery pair, positive stop, and writer quiescence. If registration is absent, uncertain, or needs approval, keep the journal pending and direct the user to finish registration or approval first. Do not start the failed writer or back up its failed live folder.
2. **Record the recovery restart guard when needed.** If retiring with the original registration and an unresolved fresh signing refusal or a fresh no-PID `78: EX_CONFIG` with `job state = spawn failed`, record the failure boot in the retirement intent. This covers a job still using an old record ID after macOS has refreshed the record. It remains possible for a fixed build with the same Node fingerprint to see only exit 78 on that boot. The guard is bound to the retired transaction and verified canonical pair. It only requires a restart before checked recovery; it never authorizes removal or supplies evidence for the next transaction. Do not set it for unrelated typed startup failures or after confirmed re-registration.
3. **Write intent, then pointers, then archive.** Persist the typed repair failure and retirement intent before changing any pointer. Block ordinary startup of the failed pair. For failed `update`, keep `latest-update` pointing to that update’s recovery ID. For failed `undo-update` or `restore-update`, follow the existing typed-failure path in `finish_numbered_start`: write and sync `latest-update` to the source recovery ID and `failed-recovery` to the failed transaction’s ID. Then rename `pending.json` to `finished.json` and sync using the existing close path. Replay rechecks identities and finishes those writes without restarting the failed target, even if interrupted between writes.
4. **Allow the right next command.** A checked recovery command can finish retirement of the matching failed start instead of being refused as the wrong replay action. For a failed update, allow eligible `undo-update` or `restore-update` under the existing checks. For a failed undo or restore, allow `restore-update <source-id> <absolute-path-to-fixed-dmg>`, not another undo. If the restart guard applies, refuse to open or stage a new recovery transaction until the boot identity differs from the recorded failure boot. Show the same instruction in the command output, `check`, and the failure screen. If boot identity cannot be verified, do not exchange. After reboot, allow the checked command without requiring a new signing refusal: a refreshed registration may start normally, or a fresh ordered failure may qualify for repair. Keep the existing image, version, storage floor, and saved-pair checks. Neither a crash during archival nor a same-boot refusal consumes the saved recovery copy.

Keep existing migration, backup, floor, wrong-copy, and other failure handling. Log fixed stage and outcome codes, not raw supervisor output or private paths. No service API or database changes.

#### Hold Publish for the tested artifact

- Keep Qualify → Hosted preflight → Build and sign → Publish. Put Publish behind a separate `mac-publish` environment: main only, named owner review, no bypass. Extend `requireProtectedEnvironment` to check both environments at qualification and fail before signing or deployment if policy is missing, unreadable, or weak. Keep `mac-release`, protected tags, full-CI and same-attempt evidence, immutable releases, and Publish as the only job with release write permission. Ordinary PRs need neither environment nor release secrets.
- Upload `Accomplice.dmg`, `update.json`, and `notes.md` before the pause. Bind their digests to the sign output for the exact run, attempt, tag, and commit. The operator downloads those files, checks the digests, and gives the owner the trial results and artifact identity before approval.
- Publish downloads the same artifact and checks those digests, signatures, notes, tag and predecessor. Preserve draft readback and immutable promotion; compare the draft asset bytes as well as verified metadata. No rebuild, re-sign, or substitute artifact. Two days is too short for scheduling the trial; keep files for seven days. Missing or expired files or mismatched evidence stop publication. A fresh full attempt requires a fresh test and approval.

#### Verification and owner actions

Normal PRs add deterministic cases to existing static/unit, native, fake-Mac, and UI suites. No new required job, signing build, VM, or wall-clock sleep. Run the page-size assertion when signed packaging already runs. Use controlled clocks and report incremental CI time. At implementation verification run `pnpm verify` in a compliant isolated setup and report any unrun groups and why. No tests or VM trials ran during authoring.

Only macOS can establish the launch failure sequence and record refresh, actual launch with `RunAtLoad`, and readiness after reboot. The **operator** prepares and runs both trials in isolated virtual Macs. For both, route the app’s fixed GitHub HTTPS URLs to a VM-only fixture using isolated DNS and a TLS certificate trusted only in that VM. Route the standard HTTPS endpoint to a random fixture listener port. Serve the signed `latest/download/update.json` and DMG at the expected versioned URL. Confirm delivery in advance without changing the app’s URLs, bypassing verification, or exposing a candidate on the real feed.

1. **Disposable changed pair.** Build two later versions on a GitHub Mac from the same pinned Node bytes. Sign one Node with 4K pages and the other with 16K through a test-only path confined to the isolated rehearsal. Verify both page sizes and different cdhashes. Both apps embed the same disposable updater public key, signing leaf, and helper trust pins and use byte-identical signed helpers. Sign the apps with that leaf and the feed and DMG with the matching updater private key. No tags, releases, or production secrets. Update from the button and verify one repair and readiness without reboot or Terminal. Reboot, check readiness, then undo and verify the old pair. From clean snapshots, check reboot before refresh, after refresh but before repair, and between unregister and register. Also undo after a controlled failed start and verify Login Items guidance if approval is required.
2. **Same-fingerprint recovery case within the disposable trial.** Prepare a newer fixed image with the same Node cdhash as the destination in the disposable pair. In a clean snapshot, interrupt the changed-fingerprint update after the ordered failure establishes refresh but before any registration change. Let the bounded attempt expire and retire it for recovery. Record the retained job’s exit 78 without a fresh signing refusal; do not inject the failure signal. Verify `check`, the failure screen, and the same-boot restore refusal give the restart step without unregistering or staging a new exchange. Reboot and run the checked restore with the newer image. Verify the intended app and saved data become ready without another reboot, without requiring a fresh signing refusal, and without unnecessary re-registration. Record what macOS actually reports; a simulated fresh failure is not proof of this case.
3. **Real candidate.** Start with verified, unmodified published 1.0.0. During the Publish pause, serve the exact signed 1.0.1 manifest and DMG from that attempt’s artifact through the private fixture. Update from the button. Verify the canonical 1.0.1 app and ready service, intact fake data, and no prompt, reboot, or manual repair. Record the macOS version, signing attempt, file digests, and results. A rebuilt or manually installed candidate does not count. Do not undo to 1.0.0.

**Owner only:** Create `mac-publish` for the post-test gate and maintain `mac-release` for protected signing. Maintain `MAC_SIGNING_P12` and `MAC_SIGNING_PASSWORD` for the approved signing identity, and `TAURI_SIGNING_PRIVATE_KEY` and optional `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` for update signatures. No new production certificate, key, or secret is needed. Provide or authorize creation of the disposable signing certificate and updater keys for hosted rehearsal and the VM-only TLS certificate and key for private delivery. Approve notes, create the protected candidate tag for the qualified commit, confirm immutable releases, and dispatch. Review the disposable VM results and hosted preflight before approving production signing. Review the operator’s signed-candidate VM results and matching artifact digests before approving Publish. Only owner approval authorizes the workflow to create and promote the public release.

## Task list

Planning only; this list does not authorize implementation or owner actions.

- [ ] **Story: Keep signed Node stable and publish the tested candidate**
  - [ ] **Task: Pin the final Node signature**
    - **Description**: Set Node’s production page size and inspect the mounted candidate in signing and preflight.
    - **Acceptance criteria**:
      - [ ] Only bundled Node gets the explicit page-size option. Production and regular preflight require 4096 on the final arm64 Node; production has no override.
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
    - **Description**: Use the fresh ordered macOS failure for the verified target, not a bundle-to-bundle fingerprint comparison.
    - **Acceptance criteria**:
      - [ ] Only a fresh signing refusal followed by exit 78 with `job state = spawn failed` and no PID authorizes removal. Lone exit 78, stale evidence, wrong job or boot, live jobs, and other startup failures do not.
      - [ ] A clean B-to-B update does not unregister; a B-to-B restore with the fresh ordered failure can repair. No launch-failure proof carries over from the retired attempt.
    - **Dependencies**: None
  - [ ] **Task: Replay interrupted or expired starts**
    - **Description**: Persist repair intent, reconcile registration and exact-process approval, and resume the same transaction safely.
    - **Acceptance criteria**:
      - [ ] Fault injection covers interruption at each write and OS call, including lost replies, absent registration, approval, and stale PID proof, without a second unregister after re-registration.
      - [ ] Tests cover resume after expiry and the measured reboot outcomes: fresh failure repairs, refreshed registration starts without repair, absent registration is completed, and a completed repair starts again.
      - [ ] Initial exit 78 after re-registration followed by automatic launch within 30 seconds reaches ready without a second removal. Expiry reports the next step without another repair cycle.
    - **Dependencies**: Task: Classify the launch failure
  - [ ] **Task: Retire failed starts for checked recovery**
    - **Description**: Extend typed-failure archival, enforce the restart guard for a retained stale job, and accept only matching verified recovery commands.
    - **Acceptance criteria**:
      - [ ] A failed update can be archived and undone or restored without starting the failed writer; unresolved registration or approval leaves the journal pending. Unrelated typed failures do not acquire the restart guard.
      - [ ] Failed undo and restore write the source ID to `latest-update` and the failed transaction ID to `failed-recovery`. Tests interrupt after each write and at archival; replay finishes retirement without another start or swap.
      - [ ] After A-to-B fails after refresh but before re-registration, a lone exit 78 does not trigger removal. Same-boot recovery to a fixed build with B stops before staging; after a simulated reboot the same restore starts normally without a fresh signing refusal. The restart guard survives interrupted archival and does not apply to unrelated transactions.
    - **Dependencies**: Task: Replay interrupted or expired starts
  - [ ] **Task: Show the matching resume or recovery step**
    - **Description**: Reuse existing screens for approval, in-app resume, Terminal replay, and checked recovery.
    - **Acceptance criteria**:
      - [ ] UI tests cover reload, start suppression, approval and resume. Pending undo and restore show their matching Terminal command; retired failed undo and restore show fixed-build restore. Ordinary failures keep their existing behavior.
      - [ ] `check`, the recovery command, and the failure screen agree when a restart is required. After reboot, `check` and the screen show the eligible command without asking for another restart.
    - **Dependencies**: Task: Retire failed starts for checked recovery
- [ ] **Story: Prove and document the signed update**
  - [ ] **Task: Prepare the isolated release trials**
    - **Description**: Prepare private delivery, the disposable changed pair and same-fingerprint recovery image, and the paused-candidate trial for the operator.
    - **Acceptance criteria**:
      - [ ] Both button-driven VM trials use matching embedded trust and signed payloads. The disposable page-size difference is not available to production signing, and the trial has no publication rights.
      - [ ] The operator records the same-boot lone exit 78 recovery case, the guarded refusal, and successful fixed-build restore after reboot on macOS. Fake-Mac results do not substitute.
      - [ ] The owner reviews disposable VM results before production signing, then the signed-candidate results and matching artifact digests before Publish.
    - **Dependencies**: Task: Gate Publish on approval and exact bytes; Task: Show the matching resume or recovery step
  - [ ] **Task: Record the operating rules and verify the patch**
    - **Description**: Update agent decisions and the code map; record safe verification results.
    - **Acceptance criteria**:
      - [ ] Agent docs explain cdhash binding, the ordered trigger, measured reboot and retry behavior, the recovery-only restart guard, and deliberate Node or certificate changes. Any human-doc follow-up is proposed for approval.
      - [ ] Verification records actual results, unrun groups and CI cost without touching owner resources.
    - **Dependencies**: Task: Gate Publish on approval and exact bytes; Task: Show the matching resume or recovery step
