---
created: 2026-12-25
last_updated: 2026-12-25
status: approved
issue: 228
specced_by: autocatalyst
---
# Enhancement: Make the installed Mac app start, keep its passwords and update more than once

> **Owner notice:** No database migration or change to Settings, Slack intake, the source writer or list reads is needed. In-app updates (#72), Developer ID (#73), a window lock and owner installation instructions are separate work. This draft is for human review, not implementation authorization.

## Safety rules

SAFETY RULES. These come before every other instruction and apply to every agent, test and script in this run.
The owner uses this Mac and this macOS account every day. A real Accomplice service is running here, and the Mac CI runner is this same Mac and account.
1. Never read, create, change or delete an item in the login Keychain or any other real Keychain. Never change the Keychain search list, the default Keychain or certificate trust. Exception: the existing steps of tools/mac/ci-package.sh, run only by the CI workflow, keep creating, listing and removing their own throwaway keychain exactly as they do today. Do not widen them, and never run the script by hand or from this workspace.
2. Never open, run, replace, remove or re-sign anything in /Applications/Accomplice.app.
3. Never register, load, start, stop, kickstart or remove a launch job, and never write to ~/Library/LaunchAgents. This includes calling SMAppService from a test.
4. Never open, read, move or write anything under ~/Library/Application Support/Accomplice*, ~/Library/Logs/Accomplice, ~/accomplice-clean, ~/accomplice-debug or ~/accomplice-way-back.
5. Never use port 43127, and never stop a process this run did not start.
6. Use a throwaway home folder, a spare port and made-up data for everything. Use an in-memory or fake password store. A test that needs a real Keychain file uses a throwaway one opened by its path, only inside the existing disposable signing job (tools/mac/ci-package.sh), never in this workspace.
7. Copy this whole safety section, including the traps, into the spec as its first section after any owner notice. Build, review and repair sessions work from the spec and must follow it too.
8. The project's own verification (static-unit, browser) runs OUTSIDE the sandbox in the owner's account. A unit test that calls the real helper, `security`, `launchctl` or SMAppService would reach the real thing. Unit tests use fakes.

Three traps that break these rules by accident:
- The shipped launch arguments import `installed.js`, which ignores environment settings and opens the REAL account folder, REAL Keychain and port 43127. Do not run them unchanged. Take the Node flags and the eval form from the plist, and point them at a test entry that passes a throwaway home, port and password store.
- The helper built with ACCOMPLICE_INSTALLED finds the login Keychain through getpwuid, not HOME. A private HOME does not protect it. Never execute that build of the helper outside a path that selects a throwaway Keychain file, and that path must not exist in the shipped helper in a way that lets a caller redirect it.
- `security create-keychain` can change the owner's search list. tools/mac/probe-host-packaging.mjs must not be run here.

If something cannot be tested within these rules, say so in the spec and leave it for the owner's spare-account steps. Do not work around them.

## Parent feature

[Self-signed Mac install](feature-self-signed-mac-install.md) bundles the per-user service with the Mac window and provides controls for maintenance, manual replacement and removal. Keep its Apple silicon macOS 14+ package, authenticated local HTTP and offline preparation flow.

## What

The installed app registers and starts on first use, recovers after a crash and stays off under a maintenance hold. It uses a separate local password from development and keeps saved credentials across ordinary updates. Consecutive database-changing updates each keep verified pre-update data. The owner can set and verify the first Slack import length from Terminal before connecting Slack.

## Why

Startup, first registration and a second database-changing update can each fail today. Even an update signed with the same certificate can put credential access at risk. Catch these failures before installation without disturbing the working development app or the owner's account and data.

## User stories

- The owner can open a first install, distinguish approval from failure, and reconnect after a crash.
- The owner can use development alongside the installed app and update without silently losing credentials.
- The owner can resume an interrupted preparation and restore the latest held update.
- The owner can choose the first Slack import length from fish and see the value actually saved.

## Design changes

Keep the connection screen, Retry, Login Items handoff, explicit setup and removal. No new controls or styles.

```mermaid
flowchart TD
    A[Open app] --> B{Background service state}
    B -->|Never registered| C[Register]
    B -->|Enabled| D[Connect when ready]
    C -->|Enabled| D
    B -->|Approval required| E[Show Login Items action]
    C -->|Approval required| E
    C -->|Failure| F[Show registration error and Retry]
    B -->|Development job loaded| G[Ask owner to stop it]
    B -->|Paused or removed| H[Show existing paused or removed state]
```

Use **Could not register the background service. Check Login Items, then retry.** for a real registration failure, not for an unregistered first install or pending approval. Show the existing development conflict when its job is loaded, even if its HTTP port is not answering. Never stop that job or connect to it as a substitute. The apps can coexist; their background services cannot run at the same time.

Keep the existing Keychain error and Retry surface. Missing during bootstrap is a wait; locked, denied and malformed are failures. Do not tell the owner to authorize the window directly. Packaging must warn before an update that requires re-entering credentials. Preparation and restore leave the app paused. Restore never falls back to a previous update's backup or discards protected changes made after the update.

The planned fish command is `node tools/reingestion/set-depth.mjs --installed 35`, from the checkout after the installed service is ready and before connecting Slack. It reports `Import depth set to 35 days.` only after reading that value back. The existing `<profile folder> <days>` form remains for development and rehearsals. This is a command contract, not permission to run it against the owner’s installation during this run.

## Technical changes

### Affected files

- Installed plist, `apps/service/src/{installed,boot,database-client}.ts`, `tools/mac/{smoke-service,package-selected}.mjs` and `tools/verify/groups.mjs` — keep the launcher relocatable, isolate worker flags and exercise shipped arguments safely.
- `packages/store/src/keychain-helper.m`, `apps/mac/src-tauri/src/connection/{keychain,mod,installed}.rs`, `apps/mac/src/connection/controller.ts`, `tools/mac/{bundle-service,package}.mjs` and `tools/mac/ci-package.sh` — isolate credential access, reuse the signed helper, cover it in the existing job, and reconcile registration.
- `apps/service/src/{browse-preparation,prepare-browse-routing}.ts` and preparation tests — mark the existing record finished and rotate the existing backup folder.
- `tools/reingestion/{set-depth,service}.mjs` and script tests — add installed authentication, a pre-write check and verified readback. No new server route, config-write rule or worker protocol.
- `context-agent/wiki/{installed-mac,browse-routing,clean-reingestion,code-map}.md` and `context-agent/decisions/` — record the changed behavior and wiring, including `keychain-binding.md`. Do not change human ADRs in this run.

### Changes

#### Keychain and updates

##### What changes for the owner

The installed app gets its own password and does not touch the development app's passwords or permissions. Only the bundled helper reads installed items directly from Keychain. The window gets the local connection password through the native app; Slack and AI tokens stay on the service's existing helper path. An ordinary app update reuses the same signed helper, including when a compiler or SDK update would otherwise rebuild it. Expect a reset only when deliberately changing the helper's source or signing identity, or when the old helper cannot be recovered. The packager stops and warns that Slack and AI credentials must be entered again; it does not silently reset them. The throwaway Keychain check is useful evidence, but actual login Keychain behavior remains unproven until the spare-account check.

The current helper adds itself and the window to the installed bearer’s trusted list and only itself for other installed items. `local_access_secret()` is used by both the window connection and the maintenance readiness probe. Installed reads disable interaction and select the login file. The shared bearer name is confirmed in code. The absent team ID, exact-program hashes in access lists, and two builds with unchanged helper hash but changed window hash are owner observations. An update lockout is a risk, not a reproduced result.

| Option | Consequence |
| --- | --- |
| Separate names but keep direct window reads | Fixes the development collision, but updates still depend on the changing window binary. |
| Separate names and read through the bundled helper | **Choose this.** One binary needs direct access; the window does not depend on an already authenticated service to get its password. |
| Read from the running service | Needs a separate trusted channel before HTTP authentication. Do not add one or expose an unauthenticated bearer endpoint. |

Compile the installed helper with generation `N`, starting at `1`. Map logical bearer and slot namespaces to `com.accomplice.service.installed.v<N>` and `com.accomplice.service.installed.v<N>.slots`; keep the bearer account `local-access`. Use signing identifier `com.accomplice.service.keychain-helper.v<N>`. Reject unknown namespaces. Keep development names, access lists, prompts and behavior unchanged, including during fallback or cleanup. Keep existing slot activation and guards. Every new installed item has an explicit helper-only trusted list, never an all-applications list. Only verified absence allows bearer creation; do not overwrite a concurrent creator. Do not migrate, delete or fall back to older installed or development items.

The native window, maintenance readiness probe and Terminal script use a fixed bearer read with no caller-supplied item or namespace. Resolve the helper in the same bundle at a stable relative location, validate containment and signature, and never search `PATH`. Capture bounded private stdout with a deadline; require canonical, unpadded base64url for 32 bytes. Treat only explicit absence as missing. The page obtains the bearer through **one native function**. It cannot run the helper, obtain token bytes, or persist the bearer in page storage, files or the environment. Calling that function again works without restarting either app or service. A later window lock can refuse at that function; this change adds no lock code, setting or placeholder. The bearer item must not require a prompt, Touch ID or presence: the background service reads it unattended.

Today another program running as the owner can invoke the trusted helper and request a value if it knows its identifiers. An ACL protects direct reads, not against use of that callable helper. The new fixed read makes the local bearer easier to request, but does not give a new class of caller access. It must not make managed credentials easier to obtain: no lookup or enumeration of managed slots, token output through the window, or relaxed managed-item ACL. Do not claim isolation against hostile native code running as the owner.

**Reuse the exact signed helper.** Source, compiler, SDK, deployment target, signing flags, entitlements and certificate can all change a freshly built binary or its signing identity. Tie each generation to a checked-in digest of the shipped helper source inputs with an automated unit check. Compare the generation-to-digest entry with main in PR verification: do not permit rewriting the digest for an existing generation. A shipped source change requires bumping the generation, not merely refreshing an expected digest. Where a deliberate build-policy change requires different helper bytes, bump the generation as well.

For future owner-operated signed packaging, require `--installed-app <path>` or `--no-earlier-install`. In reuse mode, treat the supplied app strictly as read-only. Validate the previous app and the single helper at its packaged location, including signature, arm64 payload, generation in the signing identifier and leaf certificate. If the helper generation and certificate match, copy the **exact signed file** into staging. Skip it in the nested signing loop; do not deep-sign over it. Verify the finished app and check the helper's CodeDirectory hash in the mounted image against the verified input before publishing. The app path is supplied by the owner because it is the build whose credentials must remain usable. This run never reads the real installation; tests use fabricated bundles.

If the supplied app cannot be read or validated, or generation or certificate differs, stop before publishing and say plainly: **This build cannot keep the earlier helper. You will have to enter your Slack and AI credentials again.** `--accept-credential-reset` explicitly accepts that outcome on a retry. It signs the new helper and uses a new namespace: require a higher generation if the old generation is known; if it cannot be read, require the owner to choose a generation never used on their installation, or stop. A changed certificate alone is not permission to create items under the old name. Re-enter tokens through existing flows; leave prior items untouched. `--no-earlier-install` is a separate declaration, never an automatic fallback from a missing app. The disposable CI packaging invocation uses it because it has no earlier installation to preserve. Ad hoc builds skip continuity and remain marked not for distribution. No release manifest, confirmation command or private release directory is needed. Do not log real paths, hashes or identities.

**ADR proposals only:** ADR-005: obtain the installed HTTP bearer through the bundled helper; authorization is unchanged. ADR-010: the installed shell exposes one bearer-only native function; development keeps its reader. ADR-011: installed bearer and slot names are generation-scoped, helper-only, and keep existing activation and cleanup semantics.

#### Start with the shipped launch arguments

The plist's `--input-type=module` reaches the file-backed Worker via inherited flags. Keep bundled Node and `--no-global-search-paths`; use one CommonJS-compatible `--eval` bootstrap with dynamic `import()` of `installed.js` relative to `process.execPath`. No `--input-type`, top-level `await`, or assumption about the app path or launchd's working directory. Report import failure with a fixed diagnostic and nonzero exit. Give the installed file-backed worker `execArgv: ['--no-global-search-paths']`; leave development unchanged. The operator checked both forms with Node 26.13.1. The source-plist test must reject incompatible flags independently of the worker defense.

The production worker is in `database-client.ts`. The `claude-runtime.ts` file-backed fork already sets `execArgv: []`; `claude-inspect.ts` starts external tools with explicit arguments. The launch-agent CLI starts `launchctl`, the store starts the native helper, and Rust maintenance invokes bundled Node with its own script arguments. None needs this flag fix. Keep `RunAtLoad`, `KeepAlive.SuccessfulExit = false` and the hold guard before opening data, port or stores.

Parse the source plist on Linux and the shipped plist in package smoke. Recognize the one selected eval form, preserve its flags and bundle Node selection, and replace only its import target with a test entry. Reject unknown or ambiguous form; never run or fall back to the production entry. Use the exact old form only in the isolated red fixture. The test entry requires a scratch home/data directory, a spare loopback port and fake bearer and slot stores together. No redirect through a production env variable or CLI flag. Keep network guard, native payload, lock and wrong-bearer checks. Select the Mac package job on changes to installed entry/boot, worker creation or script, or plist, as well as its current inputs.

#### Reconcile unregistered and failed registration

`installed.rs` maps status 3 to `NotFound` but only registers `Absent` and rejects `NotFound` at removal. Normalize the two recognized results at the SMAppService boundary. Null service, unknown results and supervisor errors still fail. Treat a register or unregister race as success only if an authoritative recheck confirms the intended state.

| Operation | Unregistered | Approval, failure and guards |
| --- | --- | --- |
| Status | Needs registration under enabled intent; no mutation | Preserve approval, preparation and off states. Under enabled intent, check the development job before HTTP. |
| Start | Register, re-read, kick only when enabled | Approval does not kick. Preserve preparation, intent and development guards. |
| Explicit setup | Record setup pending, register, verify, then enable intent | Approval hands off to Login Items. Keep setup retry and removal; distinguish registration failure from a failed kick. Never auto-setup after removal. |
| Remove | Skip unregister; verify both unloaded and still unregistered | An approval-pending job can be unregistered. Keep removal pending on failure; do not clear a maintenance hold or touch development. |
| Start after replacement | After existing preflight, register while still held, then continue if enabled | Registration failure or pending approval retains the hold. After successful registration keep the existing release-hold-then-start order and failure handling. Do not add logic to re-establish the hold after a failed start. |

Stop for replacement still requires enabled registration and keeps its existing failure handling. Test all registration and supervisor paths through fakes.

#### Finish and rotate the existing preparation record

`prepareBrowseRouting` reuses `browse-routing-preparation/verified.json` and `backup.sqlite` even after certification. The next update compares ordinary new writes against the old ledger, publication and read-fence boundary and refuses. Keep the same directory, fields, locks, checks, backup, replay cursor and restore command. Add a `finished` flag to the verified record and one fixed sibling folder, `browse-routing-preparation.previous`. No new state file, migration or restore protocol is needed. Unknown or malformed artifacts fail closed; no compatibility layer for old installed state is required.

1. **Start or resume under the existing hold and locks.** An unfinished current record with a verified backup resumes as today: check checksum and authority, and refuse a mismatch. Once the requested schema and routing certificate are verified, atomically write `finished: true` with the existing record writer before clearing the blocker. If certification committed but the marker did not, the same checks let a retry finish the record without taking another backup. If the store already meets the requested build and there is no unfinished work to close, do not rotate backups just to clear a stale blocker.
2. **Rotate on the next preparation that needs changes.** Verify the finished pair before renaming its whole directory to the fixed sibling; sync the parent. Build the new pair using the existing SQLite backup, independent restore-copy check and checksum. Assemble and sync the pair in a private staging directory and rename that directory to the normal current name; sync the parent before any live migration or replay write. The new record starts unfinished. Delete the sibling only after the new pair has been verified and durably published. No timestamp-based selection and no overwrite of a pre-existing sibling.
3. **Recover from interruption.** Before the first rename, the old finished record and live DB are unchanged. Between the two directory renames, the old pair stays aside and the live DB has not been changed by the new attempt; discard only recognized incomplete scratch staging and retry from the live store. If this is the first preparation, the untouched live DB is the usable copy. After publication and before removal of the sibling, retry validates the current pair, completes cleanup and resumes it; do not rotate twice or overwrite the sibling. After a live write, the current unfinished record remains the resume record. A nonempty but unrecognized or damaged current pair is not permission to prune either folder. On cleanup failure, report it and retry cleanup before starting another rotation.
4. **Restore uses only the current pair.** Keep current schema, authority, integrity and original-table comparisons, and the existing preserved failed-store link and atomic DB replacement. Refuse when only the sibling exists; the current attempt has not touched live data yet. The wiki should explain that the previous app can be put back in this case and use its usual preparation check to clear any blocker. A crash before the restore swap leaves the live DB and verified backup; after the swap the restored DB and the same verified backup remain, with the hold and blocker intact. Keep the existing refusal if the live store has acquired protected changes. Restore is rollback of a held update, not a way to discard later writes.
5. **Prove both choices after restore.** With the earlier build, the restored store should pass its schema/certificate check and clear the blocker without replaying the newer update; then use existing start. With the newer build, an unfinished record whose basis matches the restored store can retry via the existing resume path; if its record was finished, a fresh preparation can rotate it. Check both against the existing flow. If the earlier certified fast path leaves an unfinished record that blocks a later retry, close it with the same atomic finished marker, only after validating the current pair and certified restored store. Make only the smallest fix the failing test requires. Do not add a target-retarget or restore journal.

**Space and retention.** One verified backup at rest; at most two during preparation, plus the existing temporary verification copy. For old backup size `P`, new database size `B` and retained failed-store bytes `F`, extra steady usage is `P + F` and rotation can use `P + F + 2B`, excluding the live DB, routing/WAL and the existing 64 MiB reserve. Count existing failed-store files in current occupancy and report them separately; do not assume future deletion gives free space for staging. Restore retains its existing temporary copy and failed-store link behavior. Failed-store files go aside with the whole directory and are removed only after the next backup is durable. Source review confirms that restore compares the live authority boundary and original table digest at the same recognized schema before linking/replacing the live file. It excludes derived Browse tables and migration bookkeeping, and compares vector companion data. Thus the saved failed store is useful for diagnosis, but a successful guard does not allow it to be the only copy of distinct protected owner data. Do not relax that guard or delete the only verified backup to make room.

#### Set import length in the script

Keep the existing script and profile mode. Add `--installed` to use the installed helper's fixed bearer read and authenticated installed loopback service. Require readiness; forbid redirects and non-loopback origins; keep the bearer out of arguments, environment and output. Resolve the installed DB for the same account the service uses, not an env-selected profile. Test modes inject a scratch DB, fake helper and spare port; they never run the production resolver.

Extend the existing `DatabaseSync` read-only precheck for both script modes: in one read snapshot check `sources` for `kind = 'slack' AND status = 'connected'` and check `slack_history_run` for an existing first run. Either condition means refuse without a PUT; an unknown or unreadable database is not permission to write. Keep development and rehearsal connection resolution unchanged. This is a script guard, not API enforcement: the owner accepts the gap if they manually connect Slack between the check and the write. Do not change boot, writer protocol, the config route, Slack intake, or the existing legacy history integration test for direct API writes.

Accept safe integers of at least 30. Use authenticated `PUT /v1/config/slack/backfillDays` with `{ value: <days> }` and a fresh idempotency key. Then use the existing `GET /v1/config/slack` to find and compare the saved record. The script’s old per-key GET does not exist in the route contract. If readback fails or differs, exit nonzero and say the value could not be verified; never echo the requested number as success.

### Observability and verification

Log typed failures, backup phase/space summaries and continuity status, not bearer or token bytes, authorization headers, real paths, account names, signing identities or hashes. Show each new regression failing against main in the safe harness first for the issue’s reason; leave passing controls intact. Force transitions with fixture responses, readiness/exit events and injected faults. Do not use sleeps to determine outcomes or run an unsafe baseline for red evidence.

**Signed Keychain check.** Keep the existing CI job and search-list setup/cleanup as they are; the operator reports it passed on `a1085fa` on 2026-12-25. After the existing package and smoke steps, before cleanup, run the new check against that job's own throwaway Keychain. Compile a separate test helper from the installed helper source with the scratch Keychain path fixed at compile time; open that file explicitly, disable interaction and provide no fallback. The new test adds no Keychain search-list, default or trust operations. Sign test binaries through the existing job inputs. Use two separately built signed window probes with the native bearer-read behavior and a direct-read negative probe compiled to address only that scratch file; never launch the shipping window/helper against login Keychain during the job. Assert that the listed helper reads its item, a differently built helper and the window are refused direct access with prompts off, and a second window build still obtains the bearer from the same helper. Compare the synthetic development item and ACL before/after and inspect installed items for a helper-only list. If macOS does not enforce a particular restriction for this throwaway file, record the exact observation and carry that assertion to the spare-account check. Never fake enforcement, widen the ACL or skip a regression in app behavior.

| Check | Evidence required |
| --- | --- |
| Start | Old argv fails safely; packaged fixture reaches authenticated ready, rejects a wrong bearer, is forced to exit abnormally, and a replacement reaches ready on the same fixture. Held boot exits 0 before opening resources. Assert plist restart policy without registering a job. |
| Credentials and packaging | Fakes cover absence vs failure, fixed-bearer scope and separate namespaces. In existing signed CI run the Keychain check above. Fabricated previous bundles prove reuse without re-signing (verified final image has the same helper hash), generation/source check, mismatch/unreadable refusal, explicit reset with a new name, and separate first-install behavior. |
| Registration | Fake `NotFound`, `Absent`, enabled, approval and real failures for status, start, setup, remove and replacement, including a loaded development job and the existing post-hold start-failure handling. |
| Preparation | Use two existing schema targets in small fixtures. Prepare A, resume, make normal service writes, stop, capture the pre-B state, then prepare B. Restore B before resuming it and compare the original data, including the intervening writes. Also interrupt B after live writes, restore, prove A can prepare/start, and prove B can retry in a separate branch. Force failures before rotation, between directory renames, after new-record publication before cleanup, during replay, after certification before marking finished and around the existing restore swap. Check refusal with only the aside folder, protected divergence, insufficient space and usable data at every interruption. |
| Import | In a scratch installed-style fixture exercise no development helper, connected without a run, disconnected with a run, failure to read state, mismatched readback, and successful set/readback. Confirm refusal sends no PUT and dev/rehearsal script modes still work. |

Estimate less than 2 seconds for Linux flag checks and 10–30 seconds added to the existing Mac package job for restart and small signed probes, not a second full build. Measure during implementation. Keep integration fixtures small; do not move shards or raise the 600-second budgets. Run `pnpm verify` only through safe groups; report any group not run and why. Do not run signing CI by hand. This spec claims no runtime verification of its changes.

### Owner checks after merge, in a spare macOS account only

1. Install and open the signed app, including Gatekeeper and Login Items approvals.
2. Confirm the window connects without a Keychain prompt.
3. Confirm the service returns after a crash, logout and restart.
4. Install beside a development password item and confirm both apps still connect, one service at a time.
5. Replace the app with a newer signed build and confirm the window, service and a saved made-up token still work. Check real login-Keychain enforcement for any negative case the throwaway file did not establish. If rehearsing a credential reset, confirm advance warning and successful re-entry.
6. Prepare update A and resume for ordinary use. Prepare update B under hold, then restore **before** resuming B. Verify the intervening data and that A can prepare and start. A restore tried after resuming B and making a protected write should refuse, not discard that write.
7. Remove the background service and set it up again.
8. Use the installed fish command with throwaway data; verify depth readback before connecting and refusal after connecting. Check that the window can request the bearer again without restarting the app or service.

## Task list

- [ ] **Story: Start the installed service and report registration accurately**
  - [ ] **Task: Fix and test plist-driven startup**
    - **Description**: Use the relocatable eval and explicit installed worker flags; drive safe fixture boot from the shipped arguments and wire source and package check selection.
    - **Acceptance criteria**:
      - [ ] The old flags fail safely; the new launch reaches ready twice around a forced crash; a held fixture exits 0 before opening resources.
      - [ ] Entry, worker and plist PR changes run the required checks; no test loads a job or uses a production resolver.
    - **Dependencies**: None
  - [ ] **Task: Reconcile registration outcomes**
    - **Description**: Normalize `NotFound` and `Absent` and preserve distinct approval, failure, development conflict and off states.
    - **Acceptance criteria**:
      - [ ] All five operations have fake coverage for both unregistered states, approval and real failures.
      - [ ] Replacement registers under hold, then follows existing start order; removal requires verified unload and absence.
    - **Dependencies**: None
- [ ] **Story: Preserve installed credentials across ordinary updates**
  - [ ] **Task: Separate names and narrow the native bearer path**
    - **Description**: Add generation-scoped helper-only storage and the fixed bearer read; route the page through one repeatable native function.
    - **Acceptance criteria**:
      - [ ] Development items and behavior are unchanged. No window token access, page persistence, prompt requirement or shipped test redirection exists.
      - [ ] The page can request the bearer again without an app or service restart.
    - **Dependencies**: None
  - [ ] **Task: Reuse the installed signed helper in packaging**
    - **Description**: Tie generation to source, copy the exact matching helper without re-signing, and implement the explicit first-install and reset paths.
    - **Acceptance criteria**:
      - [ ] A fixture unchanged in generation and certificate matches the final image's helper code hash, regardless of fresh compiler output.
      - [ ] Unreadable and mismatched inputs fail before publication unless reset is explicitly accepted with a fresh generation; same-generation source changes fail verification.
    - **Dependencies**: Task: Separate names and narrow the native bearer path
  - [ ] **Task: Add Keychain checks to existing signing CI**
    - **Description**: After existing smoke, exercise signed readers against only the job's throwaway file via separately compiled probes, without changing setup or cleanup.
    - **Acceptance criteria**:
      - [ ] Listed helper read, first install, development coexistence and second-window continuity are tested. Changed helper and direct window refusals are checked with prompts off, and any fixture enforcement gap is reported as such.
      - [ ] No test opens login Keychain or adds search-list, default or trust operations; no manual or workspace run of the signing script.
    - **Dependencies**: Task: Separate names and narrow the native bearer path; Task: Reuse the installed signed helper in packaging
- [ ] **Story: Prepare consecutive database updates and restore the latest**
  - [ ] **Task: Finish and rotate the existing backup pair**
    - **Description**: Mark the current record finished and durably publish the next verified pair before pruning the fixed sibling.
    - **Acceptance criteria**:
      - [ ] Ordinary writes between A and B produce a new verified backup rather than an incompatibility error.
      - [ ] Faults before and between renames, after publication and during replay leave a usable backup or untouched DB and support safe retry.
    - **Dependencies**: None
  - [ ] **Task: Verify rollback and retry against the existing restore path**
    - **Description**: Keep current restore guards and select only the current pair; test A after restore and B after retry before making any necessary minimal fix.
    - **Acceptance criteria**:
      - [ ] B restores the data just before B, including ordinary intervening writes. An interrupted B can be restored, A can prepare/start, and B can retry.
      - [ ] Aside-only, divergence and space failures refuse safely; hold, blocker and failed-store rotation follow the spec.
    - **Dependencies**: Task: Finish and rotate the existing backup pair
- [ ] **Story: Set the first import length from Terminal**
  - [ ] **Task: Add installed script mode and verified readback**
    - **Description**: Use the installed bearer, read connected/run state before writing, and verify the saved value through the existing namespace GET.
    - **Acceptance criteria**:
      - [ ] Connected or already-started Slack causes no PUT; wrong or unavailable readback exits nonzero without exposing a password.
      - [ ] Scratch installed, development and rehearsal modes pass. The service contract and direct-API legacy test stay unchanged.
    - **Dependencies**: Task: Separate names and narrow the native bearer path
- [ ] **Story: Leave accurate maintenance and verification records**
  - [ ] **Task: Update agent docs and report safe verification**
    - **Description**: Update the four agent wiki pages and credential/backup decisions. Record red/green evidence and CI time without writing owner installation instructions.
    - **Acceptance criteria**:
      - [ ] Docs explain helper reuse/reset, the aside-only rollback case and import script behavior. No human ADR edits or private identifiers are included.
      - [ ] Verification results distinguish passed, failed and unrun groups; no shard moves or budget increases.
    - **Dependencies**: Task: Fix and test plist-driven startup; Task: Reconcile registration outcomes; Task: Add Keychain checks to existing signing CI; Task: Verify rollback and retry against the existing restore path; Task: Add installed script mode and verified readback
