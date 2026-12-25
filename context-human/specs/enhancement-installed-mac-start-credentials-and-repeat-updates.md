---
created: 2026-12-25
last_updated: 2026-12-25
status: draft
issue: 228
specced_by: autocatalyst
---
# Enhancement: Make the installed Mac app start, keep its passwords and update more than once

> **Owner notice — signed CI decision:** Rule 6 permits a throwaway Keychain file in the existing signing job; it does not override rule 1. Do not run today's signing script on the owner’s Mac: it rewrites the search list. The proposed replacement is the same job with a path-only fixture, but the repository records that `codesign` could not find the key until the search list was saved. Path-only signing is **unproven**. Approve the path-only feasibility check or arrange a separately authorized disposable Mac for signed CI. If neither produces signed evidence, run only the safe ad hoc smoke and fakes: these do not prove Keychain ACL enforcement or signed replacement, and the required signed package check remains blocked. Do not waive it or change the owner’s Keychain settings to turn it green.
>
> No database migration or change to Settings, Slack intake, the source writer, or list reads is needed. The import cutoff applies to the installed service's config writes; development keeps its existing behavior. A credential-breaking update requires advance owner approval and re-entry of installed Slack and AI credentials. In-app updates (#72), Developer ID (#73), and owner installation instructions are separate work. This draft is for human review, not implementation authorization.

## Safety rules

SAFETY RULES. These come before every other instruction and apply to every agent, test and script in this run.
The owner uses this Mac and this macOS account every day. A real Accomplice service is running here, and the Mac CI runner is this same Mac and account.
1. Never read, create, change or delete an item in the login Keychain or any other real Keychain. Never change the Keychain search list, the default Keychain or certificate trust.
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

[Self-signed Mac install](feature-self-signed-mac-install.md) bundles the per-user service with the Mac window and provides controls for manual replacement, maintenance and removal. Keep the self-signed Apple silicon macOS 14+ package, authenticated local HTTP, and offline database preparation.

## What

The installed app registers and starts its background service on first use, recovers after a crash, and respects a maintenance hold. It keeps its local password separate from development and preserves saved credentials across ordinary updates. A second database-changing update retains verified pre-update data. The owner can set and verify the first Slack import length from Terminal before connecting Slack.

## Why

The installed app cannot yet be used every day. It can exit before opening the database, confuse first use with a registration failure, and reject a second database-changing update. An update can also risk credential access even with the same signing certificate. Catch these failures before installation without endangering the working development app or the owner's account and data.

## User stories

- The owner can open a first install, distinguish approval from failure, and reconnect after a service crash.
- The owner can keep using the development app and update the installed app without silently losing credentials.
- The owner can prepare consecutive updates, resume an interruption, and roll back the latest held update.
- The owner can choose an import length from fish and see the value the service actually saved.

## Design changes

Keep the existing connection screen, Retry, Login Items handoff, removal and explicit setup. No new controls or visual styles.

```mermaid
flowchart TD
    A[Open installed app] --> B{Background service state}
    B -->|Never registered| C[Register through existing start flow]
    C -->|Approved| D[Connect to ready service]
    B -->|Enabled| D
    C -->|Needs approval| E[Show Login Items action]
    B -->|Needs approval| E
    C -->|Registration failed| F[Show registration error and Retry]
    B -->|Development job loaded| G[Ask owner to stop development service]
    B -->|Paused or removed| H[Show existing paused or removed state]
```

Use **Could not register the background service. Check Login Items, then retry.** for a real registration failure, not for first install or pending approval. Show the existing development-service conflict message when that job is loaded, even if HTTP is not answering. Do not stop it, connect to it as a substitute, or imply that both services can run at once.

Use the existing Keychain error and Retry surface, but do not ask the owner to authorize the window directly. Missing during bootstrap is a wait; locked, denied, and malformed are failures. Never offer a silent reset. Before a credential-breaking update the owner sees which credentials must be entered again and why the previous build must be retained.

Preparation and restore keep the app paused. Re-running preparation resumes the same interrupted update. Restore uses the latest update's verified backup, never silently falls back to an earlier update, and refuses to discard subsequent protected changes. If preparation was interrupted before any live write or verified backup, restore can cancel that attempt without changing the database.

The planned command from fish in the checkout is `node tools/reingestion/set-depth.mjs --installed 35`. Run it after the installed service is ready and before connecting Slack. It reports `Import depth set to 35 days.` only after successful readback. The existing `<profile folder> <days>` form remains available for development and rehearsals. This is a command contract, not permission to run the installed form during this run.

## Technical changes

### Affected files

- `apps/mac/src-tauri/LaunchAgents/com.accomplice.service.installed.plist`, `apps/service/src/{installed,boot,database-client}.ts` and their tests — keep a relocatable eval launcher and give the installed file-backed worker explicit flags.
- `tools/mac/{smoke-service,bundle-service,package,package-selected}.mjs`, `tools/mac/ci-package.sh`, `tools/verify/groups.mjs` and related tests — exercise shipped launch arguments, gate helper continuity and isolate signed CI.
- `packages/store/src/keychain-helper.m`, `apps/mac/src-tauri/src/connection/{keychain,mod,installed}.rs` and `apps/mac/src/connection/controller.ts` — isolate installed credential names, limit direct Keychain access to the helper, and reconcile registration through existing surfaces.
- `apps/service/src/{browse-preparation,prepare-browse-routing}.ts` and preparation tests — publish, resume and restore backup generations without changing replay or migrations.
- `tools/reingestion/{set-depth,service}.mjs`, `apps/service/src/{actions,boot,database-protocol,database-worker}.ts` and tests — add installed authentication and readback, and transactionally guard installed config writes.
- `context-agent/wiki/{installed-mac,browse-routing,clean-reingestion,code-map}.md` and `context-agent/decisions/` — document behavior and wiring, including `keychain-binding.md`. Human ADR changes are proposals in this spec only.

### Changes

#### Keychain and release continuity

**The installed app gets its own password.** Its bundled helper is the only program that reads installed items directly from Keychain. The window asks it only for the local connection password. The service uses the helper for that password and for Slack and AI credentials. A window-only update does not change the program Keychain trusts. If the trusted helper changes, the main risk is that saved credentials stop working; packaging must catch that before installation.

At `1533eee`, the installed helper creates the bearer with both the helper and the window in its trusted list; other installed items list only the helper. The window and maintenance readiness probe call `local_access_secret()`. Installed callers disable interaction and select the login file; the installed and development bearer names currently match. The owner observed a self-signed build with no team ID, exact-program hashes in access lists, and two builds with the same helper hash but different window hashes. A window lockout after replacement is a risk supported by that evidence, not a reproduced result.

| Option | Consequence |
| --- | --- |
| Separate bearer names and keep direct window reads | Fixes the development collision but still depends on the changing window binary. |
| Separate bearer names and use the bundled helper | **Choose this.** One binary is trusted and there is no dependency on a running service to get the password. |
| Get the password from the running service | Requires a separate trusted channel before authenticated HTTP works. Do not add an unauthenticated local endpoint or a second credential transport. |

Compile the installed helper with credential generation `N`, initially `1`. Map the existing logical service and slot identifiers internally to `com.accomplice.service.installed.v<N>` and `com.accomplice.service.installed.v<N>.slots`; keep `local-access` as the bearer account. Reject unknown namespaces. No installed operation, including fallback, staging or cleanup, may address development items. Leave the non-installed build, names, ACLs and prompts unchanged. Do not migrate older installed items or change ADR-011 slot activation, guards or transactional storage. Use an explicit helper-only trusted list for each new installed item. Never allow all applications. Create the bearer only on confirmed absence and never overwrite a concurrent creator.

The installed window, maintenance readiness probe and Terminal command use a fixed bearer read with no caller-supplied item, namespace, executable or Keychain path. Resolve the helper inside the same verified bundle at a stable bundle-relative location; validate the resolved target and do not search `PATH`. Read bounded stdout through a private pipe with a deadline and require a canonical unpadded base64url encoding of 32 bytes. Distinguish explicit absence from failure or invalid output. There is no generic native or frontend bridge and no endpoint for reading secret bytes.

The ACL limits direct reads, not what a program running as the owner can ask the trusted helper to do. Today a same-user caller can invoke the generic helper and get bytes if it knows the item identifiers. The fixed read makes the already obtainable bearer easier to request correctly; it does not give another class of caller access. It must not enumerate managed slots, resolve Slack or AI references, return tokens, or relax their ACLs. The window gains no token-reading interface. This design does not claim to isolate arbitrary hostile native code running as the owner from pre-existing helper operations.

**Match the signed code identity, not signed file bytes.** Source, compiler, SDK, deployment target, signing flags, entitlements, requirements and certificate can affect it. Include the credential generation and relevant build inputs in the helper cache key. After signing, verify the exact packaged arm64 helper and compare its CodeDirectory hash, canonical designated requirement, leaf signing certificate fingerprint and credential generation. A signed-file digest may identify an artifact, but it is not a continuity criterion: signing metadata can change file bytes without changing the code identity. Re-sign the candidate normally; automatic carry-forward of old helper bytes is not part of this change. Test that signing the same helper twice under the same identity and policy matches; changed code or signing identity does not.

**Private release record.** Reserve one canonical `installed.json` in an owner-selected private release directory outside the checkout, separate from CI and the app. The packager emits a schema-versioned candidate manifest alongside each verified distribution image. It records a unique build ID, image digest, helper identity tuple and generation; it contains no credential bytes. The owner manually attests which build became active only after confirming readiness, by using a planned `confirm-installed --release-dir <private-dir> --manifest <candidate.json>` action in the packaging tool. Verify the manifest against its retained image, then atomically replace `installed.json` under a release-directory lock. Do the same after a rollback, using the retained previous artifact. Packaging alone never advances the record; neither ad hoc nor test builds qualify. The action reads only release artifacts, not `/Applications`, live app data or Keychain.

Each distribution packaging call uses that directory and an explicit owner-supplied `--expected-installed <build-id>` from the build they attest is active. Reject a missing, malformed or unconfirmed record or a mismatch between that ID and the canonical record. Explicit `--first-install` is allowed only if no confirmation exists, the generation is `1`, and the owner attests that no build using this scheme has been installed. These checks catch a wrong local baseline or a forgotten confirmation when the owner supplies the actual ID; without inspecting the installation they cannot detect a mistaken attestation or a manually replaced private record. If the owner cannot identify the active build from their retained artifacts, stop distribution rather than guess. Do not log real IDs, hashes or paths.

A continuity mismatch blocks distribution. For a necessary credential reset, show the notice before producing a distribution image: the new generation creates its own bearer; existing Slack and AI bindings no longer resolve to readable slots for the new build, and the owner must re-enter credentials through existing flows. Require the normal expected-build input plus `--approve-credential-reset <installed-build-id>:<next-generation>` with exactly `N+1` in the candidate. Store the notice and approval in the private release metadata; neither an environment default nor a CI fixture grants that approval. Never copy credentials or change old ACLs. Keep the old generation and previous signed artifact; SQLite restore alone cannot recover credentials removed through ordinary credential changes.

**Proposed ADR wording:** ADR-005: the installed client gets the bearer through the bundled helper; HTTP authorization is unchanged. ADR-010: the installed shell requests only the bearer from that helper; the development reader is unchanged. ADR-011: installed bearer and slot names are generation-scoped, only the helper reads them directly, and existing activation and cleanup semantics remain.

#### Start with the shipped launch arguments

The shipped plist passes `--input-type=module` to Node's eval launcher; the file-backed Worker inherits it and Node rejects it. Keep `BundleProgram` pointed at bundled Node and keep `--no-global-search-paths`. Replace the module eval with one CommonJS-compatible `--eval` bootstrap that uses dynamic `import()` to load `installed.js` relative to `process.execPath`. Use no `--input-type` or top-level `await`; handle import failure with a fixed diagnostic and nonzero exit. The app is relocatable, so the plist cannot use a fixed absolute script path or assume launchd's working directory. Also set explicit `execArgv: ['--no-global-search-paths']` on the installed file-backed database worker; leave development unchanged. The plist check rejects incompatible flags independently of that worker defense.

`database-client.ts` creates the production Worker. The file-backed fork in `claude-runtime.ts` already sets `execArgv: []`. `claude-inspect.ts` launches external tools with explicit args; the service launch-agent CLI starts `launchctl`, and the store starts the native helper. None of those inherit the problematic Node flags. The Rust maintenance entry invokes bundled Node with its own script arguments. Leave these paths alone. Keep `RunAtLoad`, `KeepAlive.SuccessfulExit = false` and the hold guard before opening the database, port or stores.

Parse the source plist in required Linux static verification and the shipped plist in the existing Mac package smoke. Recognize exactly the chosen eval form and permitted flags; reject ambiguous or unknown expressions. Substitute only its one import target for the scratch entry; do not run or fall back to the production target. Preserve the flags, bundle Node selection and eval shape. For the red reproduction permit the exact old form only in the isolated regression fixture. Keep the network guard separate. Fixture boot must require a scratch account and data folder, a spare loopback port, and fake bearer and slot stores together; no production environment or command-line redirect. Keep existing native payload, lock and wrong-bearer coverage. Select the package check on PRs touching service entry, boot, worker creation or script, or the plist, as well as existing packaging inputs.

#### Treat unregistered and failed registration differently

The source maps macOS status 3 to `NotFound` but treats it differently from `Absent`. Normalize both recognized results to unregistered at the SMAppService boundary. Null service, unknown status and supervisor errors remain failures. A failed register/unregister call is not success unless an authoritative recheck confirms the desired state; removal also requires a verified unloaded job.

| Operation | Unregistered | Approval and failure |
| --- | --- | --- |
| Status | `NeedsRegistration` under enabled intent; no mutation | Report approval or typed failure; preserve pause, preparation and removal states. Under enabled intent, check development before HTTP. |
| Start | Register and re-read; kick only if enabled | Approval never kicks; preserve intent, preparation and development guards. |
| Explicit setup | Persist setup pending, register, verify, then enable intent | Approval hands off to Login Items without kicking. Keep retry and removal available; distinguish a post-registration kick failure. Never auto-setup after removal. |
| Remove | Skip unregister, verify unloaded and still unregistered | Approval state can be unregistered as for enabled. Keep removal pending on failure. Never clear a maintenance hold or touch development. |
| Start after replacement | Reconcile under hold after preparation and development checks | Pending approval or registration failure retains hold. Release hold just before a verified-enabled kick; re-establish it if the kick fails synchronously while the control lock is held. After a successful kick use existing readiness and refusal handling. |

Stop for replacement still requires enabled registration and retains a hold on a failed stop. Cover registration and supervisor decisions with fakes only.

#### Keep and restore the latest usable pre-update data

The current preparation only has one `verified.json` and `backup.sqlite`. It compares a finished preparation's ledger, publication and read-fence boundary with the current store. Ordinary writes make that comparison fail on the next update. Keep the existing held-and-stopped checks, account/data locks, SQLite backup and integrity checks, original-table comparison, replay batches and cursor, and blocker. Change the lifetime of the record, not migrations or the Browse writer.

Use private generation directories and one versioned, atomically replaced state record under `browse-routing-preparation`. State records the retained verified generation, an optional current attempt (`staging` or `active`), and an optional restore transaction. Each verified generation has an immutable `backup.sqlite`, checksum, source schema and authority boundary, and candidate migration-journal identity and routing format. No path from state can point outside the private directory. Reject unknown state, old artifact layouts, unsafe paths and unsupported schema hashes; never guess from timestamps or delete unrecognized files.

1. **Stage before any live write.** Under hold and locks, if there is no pending attempt and the store already meets the requested schema and routing certificate, clear the blocker without rotating backups. Otherwise latch the blocker and durably record `staging` with the target and source identity. Create the backup and verify it using the existing restore-copy integrity, boundary and checksum checks. Sync both files and their directory, then atomically publish the verified generation as `active`. No live mutation is allowed before that publication. After a crash, resume recognized staging only if the source schema, authority and stopped database still match; otherwise fail closed.
2. **Resume and finish.** An `active` generation is tied to one target. Check the backup and live authority before resuming the existing cursor; reject a different target while active. Check schema, routing certificate and recorded authority at completion and make the database commits durable. Then atomically promote the active generation to retained, clear the active pointer, and clear the blocker. If certification was already durable when the process died, finish publishing instead of taking a new backup. Prune the superseded backup only after the new generation is durably selected. Ordinary writes after completion do not reopen the attempt.
3. **Choose restore or cancel.** The restore command runs under hold with the same locks. If state is `staging`, verify the live database still matches the recorded source and that no verified active generation was published. Atomically cancel the staging attempt, leave the live store and prior verified backup untouched, and report that nothing was restored. Delete only recognized scratch staging files after committing the cancellation. Preserve the blocker and hold so the selected build certifies before start. If those checks fail, refuse. If state is `active`, select that backup, even if the process died immediately after publication. Otherwise select the retained verified generation. Never treat staging as a reason to restore the previous generation. If there is no applicable backup and no cancellable staging, return a typed refusal.
4. **Restore and close the attempt.** Verify checksum and integrity, and keep the existing authority and original-table comparisons, including migration of the comparison copy as needed. Refuse if replacement would discard protected data. Create and verify the restore copy; preserve the failed live store by durable same-volume hard link where supported (or a verified copy), and record restore-in-progress with the selected generation and swap evidence before the atomic replacement. Sync the swap, then verify the restored database against the selected backup. In one durable state transition clear both `active` and restore-in-progress and retain the selected backup as restored rollback material. Leave the blocker and hold set. If interrupted, only restore may finish that transaction: use the recorded copy/digest and failed-store evidence to distinguish a completed swap from a pending one, and verify before finalizing or replaying it. Prepare and start refuse an unfinished restore rather than starting a new attempt. Keep the prior retained backup and failed-store snapshot until the new retained backup and failed-store snapshot are durable and reachable.
5. **Choose the build after restore.** With the newer target no longer active, the previous build that understands this state format may certify the restored store at its own target and clear the blocker without rotating the backup; restoring does not itself start the service. If retrying the same newer target, reuse the immutable retained backup only if the held source is still exactly the restored database and the recorded target matches; otherwise require a new verified backup before writing. An unsupported build must fail closed. Run restore from the candidate that understands the attempted update, before returning to the earlier build. This is rollback of a held update, not permission to discard later writes after resume.

**Disk and retention.** At rest keep one verified pre-update backup `P`, plus at most one failed-store snapshot `F` after a restore. Extra steady space excluding the live database is `P + F` (roughly two database sizes after restore; `F = 0` before one). In preparation, for current database size `B`, keep the prior `P` and `F` plus up to `2B` for the new backup and its verification copy. Budget routing/WAL space and the existing 64 MiB reserve on top. At restore, verify then remove the comparison copy before staging the restored database so only one copy-sized temporary is needed at a time; use the larger of the verification-copy peak (including its migration/WAL) or swap-copy peak. Also budget for the old failed snapshot `F` and the new failed live-store bytes `L` to coexist until commit. With a same-volume hard link `L` already occupies space as the current live DB before swap; if copying, reserve `L` additional free bytes. Report retained bytes and check incremental allocations against actual free space without crediting future pruning. Keep runtime space checks. Retain a failed-store snapshot until a verified successor is durably published by a later restore, or the owner explicitly authorizes disposal outside this change. A failure to prune is reported, and cleanup retries before allocating another generation. Never delete the only copy to make room. Before the first verified backup exists, the untouched live database is the usable copy.

#### Set import length with the installed service's bearer

The current script reads a profile database, uses the development helper, and can print success even if its per-key GET fails. The API exposes `GET /v1/config/slack`, not that per-key GET. Use the existing authenticated `PUT /v1/config/slack/backfillDays` with a fresh idempotency key and `{ value: <days> }`. Accept only safe integers of at least 30. Read the namespace back and require its `backfillDays` record to equal the request. Missing, mismatched or failed readback exits nonzero; it is not success.

For `--installed`, use the fixed bundled bearer read and the installed loopback origin, require authenticated readiness and forbid redirects. Do not open the installed DB, require a development build, or put a password in arguments, environment or output. Automated runs inject a scratch resolver, fake helper and spare port; they never use the production resolver. Preserve the profile form's dev/rehearsal connection, configured port and existing fixed-run refusal, and give those modes the corrected readback too.

Enforce the installed cutoff in the config mutation transaction before writing `slack.backfillDays`. Carry an installed-mode bit from boot to the writer; it is not a request parameter. Refuse when the persisted Slack source is connected, even without a history run, or when a first-import run exists after disconnection or reauthorization. An unconnected draft with no run is allowed. Return the existing `invalid_config` 4xx for that refusal and give the script a fixed-import message for this validated key/value. The writer serializes connection and config writes: a new request cannot slip between a client precheck and a connection commit. A receipt replay is not a new write. No change to the source writer, intake or the first-run depth reader.

The existing development integration test `a legacy connection gets one configured run and empty successful discovery is complete` intentionally writes 45 after connecting without history, then stores 60 after the 45-day run exists without resizing it. Keep that test as written; the cutoff is installed-only, not a change to the shared development contract. For the installed variant set 45 before connecting, force a connected/no-run attempt and a post-run attempt, and assert both refuse. Confirm the eventual first run still uses the saved 45 days.

### Observability and verification

Report typed registration and connection errors, backup phase and space/refusal summaries, and signing continuity or approval status. Do not log local account identifiers, secret values, response headers, real paths or hashes. No new metrics service.

**Signed CI feasibility and ownership.** Keep `tools/mac/ci-package.sh` as the only job allowed to open the test Keychain. Its current create/search-list/restore sequence is prohibited. The script and installed Mac wiki are negative evidence for an assumption that `--keychain` alone suffices, not proof that every path-only setup fails. First test a small sign-and-verify fixture, before adding an image or ACL matrix: use the job's own scratch directory and explicit fixture path for identity selection and signing. Require proof of usable signed code without a default/search-list/trust change or any access to real Keychain items. If the signing path cannot be bounded this way, do not try it on the owner’s runner. Keep the safe ad hoc packaging lane separate from the signed result.

For the path-only option, the owner or their designated CI maintainer provisions a synthetic certificate and fixture file off the owner’s Mac, outside this run, with no production identity. Store the encrypted fixture and unlock material in restricted CI secret storage, not source, PR artifacts or logs. A trusted signing job receives them, copies them into its restricted scratch area, opens only the named file, and cleans up only its own files. Do not expose them to untrusted PR code. The maintainer records fixture expiry privately, replaces it before expiry, and validates a new fixture with the same sign-and-verify gate; fail closed on missing, invalid or expired input. Use one fixture identity for both builds within a continuity test, never compare across fixture rotations. The test helper is a separate build that opens only the fixed scratch file and has no fallback or shipping path selector. If trusted fixture delivery, runner isolation or path-only signing is not approved or feasible, the owner must separately authorize a disposable Mac arrangement or leave signed verification blocked. Do not permit a workflow change that marks an ad hoc check as signed evidence or bypasses a required check. Actual login-Keychain behavior still needs the spare-account walkthrough even if the fixture passes.

**Regression evidence.** Show each new regression failing against main first using the safe harness, for the reason in the issue. Existing passing controls stay in the expanded regression; they need not be made to fail artificially. Force transitions with scripted results, readiness/exit events, transaction barriers and injected faults. Use deadlines only as hang guards. Do not execute an unsafe baseline to get a red result.

| Check | Evidence required |
| --- | --- |
| Launch | Linux rejects the old flags; safe substitution with the old launcher reproduces the worker failure. The packaged check parses the shipped plist, reaches authenticated ready, rejects a wrong bearer, forces its own child to exit abnormally, starts the same fixture again, and reaches ready. A held fixture exits 0 before opening stores or port. Assert restart policy, native payload and account locking without a launch job. |
| Credentials | Fakes cover namespace, missing versus denied, add-only bootstrap and fixed-bearer scope. A safe signed fixture covers first install, an unchanged synthetic development password and ACL, changed window with same helper, helper-only installed ACLs, denied direct read and no managed token output through the window. Sign the same helper twice and expect continuity; changed helper or signer, missing/incorrect confirmed baseline and unapproved reset refuse before image publication. Test private confirmation and an explicitly approved reset with synthetic artifacts. |
| Registration | Fake `NotFound`, `Absent`, enabled, approval and real failures across status, start, setup, removal and replacement. Check calls, state and a loaded development job; no real supervisor calls. |
| Backup and rollback | Use two real existing schema targets in a small fixture, with test-only target selection and no new migration. Prepare A, resume, make normal service writes, then stop and capture the original pre-B data. Prepare and restore B before resuming it; compare schema and original data, including intervening writes. In a separate forced branch interrupt B after committed live writes, restore B, then certify using A and prove the blocker clears without retargeting the interrupted update. Force cancellation before active publication and recovery on both sides of the restore swap; test replay resume, state publication, retention, insufficient disk and refusal after protected divergence. |
| Import length | Exercise a scratch installed-style service without a development helper, both orderings of config/connection, connected without a run, and an existing run after disconnect. Check wrong/missing readback, no credential output and existing dev/rehearsal workflows. Keep the development legacy history test intact. |

Estimate under 2 seconds added to Linux static verification and 10–30 seconds on the existing Mac package job once signing is feasible, excluding one-time provisioning. Use a small signing fixture, not a second full package build. Measure the additions during implementation. Add only small integration fixtures; do not move shards or raise 600-second budgets. Run `pnpm verify` only with safe groups enabled and report any blocked groups, including required signed evidence. No runtime verification is claimed by this draft.

### Owner checks after merge, in a spare macOS account only

1. Install and open the signed app, including Gatekeeper and Login Items approvals.
2. Confirm the window connects without a Keychain prompt.
3. Confirm the service returns after a crash, logout and restart.
4. Install beside an existing development item and confirm both apps still connect, one service at a time.
5. Replace the app with a newer signed build and confirm the window, service and a saved made-up token still work.
6. Prepare the first update, resume and make ordinary changes. Hold and prepare the second update, then go back **before** resuming the second build. Verify the restored data includes the intervening changes and the previous build can certify and use it. If rehearsing a restore after resuming instead, force a protected write and expect a refusal without loss; merely starting is not a promise of safe rollback.
7. Remove the background service and set it up again.
8. Verify the installed fish command saves and reads back the depth before a synthetic connection and refuses after it. If rehearsing a credential reset, confirm advance notice, successful re-entry and old-build access to the previous generation. Real login-Keychain enforcement and actual launchd/SMAppService behavior are not established by fixture checks.

## Task list

- [ ] **Story: Start the installed service and report registration accurately**
  - [ ] **Task: Test and fix plist-driven startup**
    - **Description**: Keep one relocatable CommonJS-compatible eval launcher, isolate the installed worker flags, and drive packaged boot through a guarded scratch entry.
    - **Acceptance criteria**:
      - [ ] Old arguments fail safely; patched arguments reach ready before and after a forced crash and held boot exits 0 without opening dependencies.
      - [ ] Required Linux static and Mac package selection cover service entry, worker and plist changes; native payload and account-lock controls remain.
    - **Dependencies**: None
  - [ ] **Task: Reconcile installed registration states**
    - **Description**: Normalize unregistered statuses and test each controller operation with fake registration and supervisor inputs.
    - **Acceptance criteria**:
      - [ ] Both absent states, approval and failure stay distinct across all five operations; loaded development is never stopped or mistaken for installed readiness.
      - [ ] Failed replacement registration retains the hold, and removal requires verified unload and absence.
    - **Dependencies**: None
- [ ] **Story: Preserve installed credential access**
  - [ ] **Task: Narrow and separate installed credential reads**
    - **Description**: Implement generation-scoped names, helper-only ACLs and a fixed bearer reader for the native window, maintenance and Terminal.
    - **Acceptance criteria**:
      - [ ] Development names, ACLs and behavior do not change; confirmed absence alone permits add-only bootstrap.
      - [ ] Window-facing calls cannot retrieve Slack or AI tokens, and no shipped test path selector exists.
    - **Dependencies**: None
  - [ ] **Task: Gate signed release continuity**
    - **Description**: Emit candidate manifests, confirm the actual installed artifact in a private record, and enforce signed code continuity or explicit next-generation approval.
    - **Acceptance criteria**:
      - [ ] Two signatures of equivalent helper code under the same policy match; code or identity change, wrong expected build and missing confirmation stop ordinary distribution.
      - [ ] Packaging does not advance the baseline; explicit owner confirmation or rollback does. A reset requires advance notice, the exact approval input and the next generation without migrating or deleting credentials.
    - **Dependencies**: Task: Narrow and separate installed credential reads
  - [ ] **Task: Establish safe signed fixture evidence**
    - **Description**: After owner review, gate path-only feasibility in the existing signing job before running the ACL matrix; keep the unsafe old path disabled.
    - **Acceptance criteria**:
      - [ ] Fixture custody and expiry are documented and the job never accesses real Keychain items or changes search, default or trust settings. If it cannot run safely, required signed verification is reported blocked, not passed.
      - [ ] The signed fixture proves coexistence, unchanged-helper replacement, changed-helper refusal and approved reset without allowing an unlisted reader or weakening token access.
    - **Dependencies**: Task: Narrow and separate installed credential reads; Task: Gate signed release continuity; Task: Test and fix plist-driven startup
- [ ] **Story: Prepare and roll back consecutive updates**
  - [ ] **Task: Publish crash-safe preparation generations**
    - **Description**: Stage and publish verified backup pairs under existing locks, resume by target and cursor, and promote only after durable certification.
    - **Acceptance criteria**:
      - [ ] Normal writes between updates lead to a fresh B backup; interrupted replay and completion recover without overwriting the only backup.
      - [ ] Space checks include retained and temporary files; failed allocations and pruning interruptions preserve a usable store or backup.
    - **Dependencies**: None
  - [ ] **Task: Restore or cancel the latest held update**
    - **Description**: Cancel provably untouched staging or restore the selected generation with atomic swap recovery and durable closure of the attempt.
    - **Acceptance criteria**:
      - [ ] Restore picks B, preserves the intervening writes and can finish after interruption on either side of the swap. Interrupted B after live writes restores and then certifies under A without an active-target conflict.
      - [ ] Staging cancellation never restores A's older backup. Protected divergence refuses; failed-store retention and blocker/hold behavior match the spec.
    - **Dependencies**: Task: Publish crash-safe preparation generations
- [ ] **Story: Set installed import length before connecting Slack**
  - [ ] **Task: Guard installed import length at the config write**
    - **Description**: Apply the connected-source and fixed-run checks transactionally only for installed `backfillDays` mutations.
    - **Acceptance criteria**:
      - [ ] Connection-first, connected/no-run and fixed-run writes refuse without mutation; config-first sets the depth used by the first run.
      - [ ] The existing development legacy-history test still passes unchanged. Slack intake and other config keys are untouched.
    - **Dependencies**: None
  - [ ] **Task: Add installed script mode and verified readback**
    - **Description**: Use the installed helper and namespace GET while preserving development and rehearsal entry points.
    - **Acceptance criteria**:
      - [ ] Fish-compatible invocation against a scratch installed-style fixture reports only a verified value; invalid input and failed readback exit nonzero without credential output.
      - [ ] The script never uses the live resolver in tests; profile and rehearsal invocations still work.
    - **Dependencies**: Task: Narrow and separate installed credential reads; Task: Guard installed import length at the config write
- [ ] **Story: Leave accurate maintenance and verification records**
  - [ ] **Task: Update agent docs and report verification**
    - **Description**: Update the installed Mac, Browse routing, clean reingestion and code map wikis and record the credential and backup decisions. Report safe red/green evidence and measured CI time.
    - **Acceptance criteria**:
      - [ ] Docs match the final behavior without writing installation instructions, editing human ADRs or exposing private artifacts.
      - [ ] `pnpm verify` results identify all blocked groups, including signing if applicable; no shard moves or budget increases.
    - **Dependencies**: Task: Reconcile installed registration states; Task: Establish safe signed fixture evidence; Task: Restore or cancel the latest held update; Task: Add installed script mode and verified readback
