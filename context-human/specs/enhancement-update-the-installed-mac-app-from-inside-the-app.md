---
created: 2026-12-29
last_updated: 2026-12-29
status: draft
issue: 72
specced_by: autocatalyst
---
# Enhancement: Update the installed Mac app from inside the app

**Size and recommendation:** Large; do not implement in one run. If the owner approves sequencing, use at most two parts. **Part 1 — Safe manual updates:** deliver numbered, signed local builds, the script bridge, verified shutdown, versioned health, the release floor, both recovery paths, and safe AI resumption after restore. The owner-built Part 1 bootstrap enrolls the app without a GitHub release or feed. **Part 2 — Published releases and in-app updates:** add hosted publication, discovery, and consent on the same update path. Each part has its own tests and owner runbook. This spec does not split the issue or authorize implementation.

| Area | Patch or replacement |
| --- | --- |
| Build and release | Extend the installed packager and exact helper reuse. Add signed local assets in Part 1 and owner-triggered hosted publication in Part 2. Keep the identity and bundle layout. |
| Update and recovery | Add a native coordinator. Replace the enrolled script's independent move/copy sequence with calls to the coordinator. Keep the script as fallback and one-time bridge. |
| Service and storage | Patch maintenance hold, launchd stop/start, worker drain, browse preparation, and backup. Add a durable floor and paired recovery. Keep SQLite, the ownership lock, and one supervisor. |
| Client | Extend the shell, connection gate and existing Background Service and AI Settings. Do not change the Triage list. |

**Contract clarifications for review:** No issue criterion is dropped. An interruption before exchange resumes the untouched old install; after exchange it recovers forward. A failed migration leaves the complete new app in health-only mode with the verified old pair available for explicit recovery. The script bridge may migrate to enroll; the first in-app update must not migrate. Bridge undo stays paused because legacy AI and credential cleanup cannot enforce the new safeguards. Enrolled restore pauses paid checks until the owner reviews the rewind; resuming AI is not permission to resend possibly sent checks. The signed migration-failure prerelease is never offered by the normal feed. GitHub's environment ref filter is not a workflow filename allowlist; named approval and protected-main review are also required. Only the owner's Mac can prove that no new approvals are needed.

## HARD LIMITS, FOR EVERY AGENT IN THIS RUN, IN EVERY STEP

- NEVER touch the owner's installed app or anything it uses: `/Applications/Accomplice.app`, the `com.accomplice.service.installed` job, `~/Library/Application Support/Accomplice*`, `~/Library/Logs/Accomplice`, `~/accomplice-app`, `~/accomplice-installed`, port 43127, the real login Keychain, or login items. Not even to read them. The owner is using this app now.
- Never run `installed.sh`, `spare-account.sh`, `switch.sh`, the signing script, `smoke-keychain.mjs` or the host packaging probe on this Mac outside the fake-Mac tests that already exist.
- Do not create releases, tags, secrets, certificates, signing keys or GitHub environments. Those are the owner's steps. List each one in the spec, with what it's for and roughly how long it takes. Tests use throwaway keys they generate themselves.
- Tests use made-up data, a throwaway Keychain, a throwaway home folder and random ports. No model calls and no Slack calls.

**Review gate:** Stop at `spec.human_review`. Wait for the fix to `apps/service/src/live/` and shutdown on a save that cannot get its turn. Recheck the shutdown section, migration numbering, and CI selection against refreshed main before approving implementation. Repository facts were checked at `3a7f5ebab4bc82ac7f6f80fd65a0a728e154b3ee`. No tests or verification commands ran during authoring.

## Parent feature

[Self-signed Mac install](feature-self-signed-mac-install.md) installs the app and service together. This enhances [installed Mac start, credentials, and repeat updates](enhancement-installed-mac-start-credentials-and-repeat-updates.md), the [per-user service](feature-boot-per-user-service.md), and the script's wrong-copy check (#255).

## What

The owner publishes a release when it is ready. The installed app offers the version without interrupting work. When the user chooses **Restart to update**, Accomplice saves a copy of the previous app and data, replaces the app and service together, and opens the new version from Applications. If startup cannot finish, the app explains what is safe and how to recover.

## Why

A routine update should not need Terminal, another sign-in, or new macOS approvals. An interrupted update should not cost the user their conversations, settings, or connections, or let an older service write newer data.

## User stories

- The owner can publish a particular tested version without publishing on every merge.
- The user can see a new version, defer it, and choose when to restart.
- The user can reopen with the same views, connections, and settings and continue background work.
- The user can tell whether an update is progressing, another copy started, or data needs recovery.
- The owner can restore the previous app and data together or recover data with a fixed newer release, then resume eligible AI checks without repeating possibly sent checks.

**Out of scope:** Automatic install, rollback, or restore; Developer ID signing, notarization and first-install Gatekeeper (#73); shared installs; automatic reconciliation after Finder replacement; support for other users' older installs. Scope is one user, Apple silicon, macOS 14 or later, and one app in Applications.

## Design changes

```mermaid
flowchart TD
    A[Open Accomplice] --> B{Verified newer release?}
    B -- No or check failed --> C[Keep working]
    B -- Yes --> D[Show version and choices]
    D -- Not now --> E[Keep working; offer stays in Settings]
    D -- Restart to update --> F[Prepare while service runs]
    F -- Failure --> G[Explain; app not replaced]
    F -- Ready --> H[Show Updating; copy data and restart]
    H --> I{New service result}
    I -- Ready --> J[Return to app]
    I -- Progress --> H
    I -- Wrong copy --> K[Show Applications and restart steps]
    I -- Wait limit or error --> L[Show status and recovery help]
    L -- Owner completes enrolled restore --> R[Settings: review paused AI checks]
    R -- Resume AI checks --> S[Allow eligible checks only]
```

- **Offer:** Show “Accomplice {version} is available” in a dismissible shell notice with **Restart to update** and **Not now**. Mirror it in Background Service Settings, including offline Settings. Not now dismisses that version's notice without changing the installation; the Settings action stays. Discovery does not steal focus or interrupt work.
- **Progress:** “Preparing Accomplice {version}” leaves the app usable and disables duplicate starts. Once handoff starts, show “Updating Accomplice,” with phases such as “Saving a copy of your data” and “Updating your data.” Hold back stale rows and actions. Reopening the app is part of the confirmed restart. Return through normal access reconciliation only when ready.
- **Before exchange:** For space: “Free {amount} of space to update. Accomplice was not changed.” For stop timeout: “The background service did not stop in time. Accomplice was not replaced.” While the old process drains, show “Waiting for the previous version.” Offer another update only after the old service is ready. If macOS refuses replacement, link to the manual path.
- **After exchange:** For a proven wrong copy: “Another copy of Accomplice started. Open Accomplice from Applications, quit it, restart your Mac, then open it from Applications again.” For incompatible versions: “This app and its background service are different versions.” On wait expiry: “Accomplice is taking longer than expected. The new app is installed.” Do not call the migration failed on a timeout. On `migration_failed`: “Accomplice could not update your data. Your backup is safe” only if verified. For a downgrade refusal: “This version cannot open data from a newer version.” Link to **Recovery instructions**; no generic Retry against a partly migrated store.
- **After enrolled restore (Part 1):** Show a persistent notice, “AI checks are paused after restoring your data,” with **Review AI checks** opening **Settings → AI → Incomplete checks**. Explain: “The restored copy may contain checks that already ran. Accomplice won't send those checks again.” Show the restored boundary and counts of checks eligible to resume, checks not repeated because they were sent or may have been sent, and any checks whose history cannot be verified. Show conversation labels only through current access checks; use counts or check kinds for hidden or deleted conversations. **Resume AI checks** opens an explicit confirmation that only eligible work can resume. Dismissal, restart, changing provider, and toggling **Use AI** do not clear the restore pause. If evidence cannot be verified, disable resume and link to recovery help. If Use AI is off, confirmation clears only the restore pause and leaves AI off.
- Use existing shared notice, Settings actions, dialogs, feedback and offline states from `@accomplice/ui`. Use the design-lab Settings and feedback examples as visual references. Register actions once with no new default shortcut. Preserve focus on dismissal, announce state changes rather than polls, and check light/dark, both densities, narrow windows, keyboard use and reduced motion. No one-off styles.

## Technical changes

### Affected files

- `tools/mac/{package,bundle-service,helper-continuity}.mjs`, installed Tauri config, and package audit — stamp version, verify helper continuity and produce signed assets.
- `.github/workflows/ci.yml`, new `.github/workflows/release-mac.yml`, and `tools/verify/{groups,ci}.mjs` and selection tests — qualify exact commits and variants, run fake-Mac checks, and gate publication.
- `apps/mac/src-tauri/src/connection/installed.rs`, new native update modules, `apps/mac/src/connection/`, shell and `apps/mac/src/settings/background-service.tsx` — verify assets, coordinate handoff, enforce provenance, and display update status.
- `apps/service/src/{boot,app,background-intent,database-client,database-worker,browse-preparation,managed-secrets}.ts`, source drain paths, and `packages/store/migrations/` — stop, snapshot, enrollment, and health-only startup. Recheck live paths after the prerequisite merges.
- `apps/service/src/{ai-runtime,ai-send-ledger,ai-jobs,ai-broker}.ts`, `apps/mac/src/ai/{settings,incomplete-checks}.tsx`, and `packages/contract/src/ai/` — reuse send evidence to fence rewound checks and add a guarded restore review and resume action.
- Contract route catalog, `packages/contract/src/service.ts`, generated OpenAPI and SDK, and native decoders — versioned health and restore-review contracts.
- `tools/reingestion/installed.sh`, fake-Mac test support, and `context-agent/wiki/{installed-mac,installed-setup,code-map}.md` — bridge, recovery, retention and release runbooks. Record durable implementation decisions under `context-agent/decisions/`.

### Changes

#### Baseline and boundaries

[ADR-003](../adrs/adr-003-service-topology.md) keeps launchd as the service supervisor. The coordinator can launch the app, not a serving process. [ADR-004](../adrs/adr-004-persistence.md) governs SQLite and snapshots; ADR-005 keeps the local guards; [ADR-010](../adrs/adr-010-client-stack.md) puts native operations behind Tauri; [ADR-011](../adrs/adr-011-keychain-activation.md) keeps credentials in Keychain. Propose ADR updates for clean-stop/path proof, floor and paired recovery, update trust, and pinning credential references. Do not edit ADRs here.

At the inspected revision, `installed.sh` checks Node's true path with `lsof`, moves the old bundle out before moving in the new one, and preserves newer data on undo. Native stop and ready waits each allow 30 seconds; stop does not require a clean receipt. `boot.ts` starts drain on termination; writer close does not prove a checkpoint. `installedBrowseAllowed` checks exact schema and certification read-only, and browse preparation already uses SQLite's backup API. The packager copies the previous helper and checks its code hash. Health reports `starting` or `ready`, `version`, and `database`; app and service versions are scaffold values. `ai-jobs.ts` saves a `possible` send before the broker can dispatch; `ai-runtime.ts` derives the exact input key without the provider model. The ordinary ledger can release some uncertain checks through its retry policy; restore fences must not inherit that expiry.

```mermaid
sequenceDiagram
    actor User
    participant App as App and native coordinator
    participant Agent as launchd
    participant Service
    participant Disk as Bundle, journal and data
    User->>App: Confirm exact version
    App->>Disk: Verify and stage complete bundle
    App->>Disk: Record transaction and hold
    App->>Agent: Stop for replacement
    Agent->>Service: SIGTERM
    Service->>Disk: Drain, checkpoint, record clean stop
    App->>Disk: Verify recovery pair and exchange bundles
    App->>Agent: Start after replacement from Applications
    Agent->>Service: Start registered service
    Service->>Disk: Check path and floor; prepare data
    App->>Service: Confirm authenticated health and process identity
```

#### Part 1: Numbered local builds and asset verification

Stamp one explicit `MAJOR.MINOR.PATCH` into the signed Tauri bundle, bundled service and manifest. Use three bounded nonnegative numeric components, no leading zeros or suffixes, and compare numerically. Reserve `0.0.0` for scaffold and legacy fixtures. Never reuse a number for changed code. The owner records increasing local build numbers (for example bootstrap `1.0.0`, successor `1.0.1`, repair `1.0.2` if needed) and verifies the first is higher than the actual installed version.

Part 1 adds the updater public-key pin, asset signing and verifier. The owner uses the same self-signed identity and the existing `--installed-app` helper-reuse path to build the **local Part 1 bootstrap** from a full-Mac-qualified main commit. The owner enrolls with its verified local assets; no hosted release, tag, feed, or protected signing environment is needed. CI uses disposable keys to prove local enrollment, an update with distinct release numbers but identical schema, downgrade refusal, and both restores. Part 2 uses the same trust root. Record the highest locally used version in reviewed main release policy before hosted publication; the first hosted version must exceed it. If already enrolled, the first hosted successor can be the first in-app update; otherwise the first hosted release is the script bridge and the next is the first in-app update. Either way, the first in-app update uses exactly the installed database schema.

Produce a DMG, a Tauri-compatible `.app.tar.gz` with detached signature, and a canonical manifest with detached Tauri signature over its exact bytes. The manifest names format, channel (`stable` or `owner-migration-trial`), version, source commit and hosted tag when applicable, `darwin-arm64`, minimum OS, archive name/size/digest/signature, expanded-size limit, and full helper digest. Local verification needs no feed URL or GitHub credentials. Use the established signature format and verifier, not the stock installer. Verify signature before parsing or extracting; enforce size, entry and path limits, and reject special files, unexpected roots, traversal, and escaping links. Verify bundle signature and identity, platform, app and service version, payload, and exact helper equality with the installed app. Compare full-file SHA-256 before and after signing and in the final archive and mounted image; never re-sign the reused helper. Prove asset format with disposable signatures; fake `codesign` output alone is not signature proof.

#### Part 2: Hosted release qualification and publication

- **Trigger and proof:** The owner manually dispatches `.github/workflows/release-mac.yml` on protected `main` with an existing protected `vMAJOR.MINOR.PATCH` tag, variant, and qualifying CI run ID. No merge, tag push, PR, or `pull_request_target` publishes or signs. Verify the peeled tag commit is reachable from main. Require trusted `.github/workflows/ci.yml`, same repository, full `workflow_dispatch` on `main`, exact SHA and variant, and completed success on the latest attempt with full Mac service integration, Rust, fake-Mac and disposable packaging executed. Reject skipped groups, static-only green, PR SHAs and cached substitutes for full integration. Report failed gates. Serialize publication and recheck the ref, tag, version and qualification before signing and publishing. Protect tags against unauthorized creation, movement and deletion.
- **Machine and secrets:** Build the exact qualified commit on a clean GitHub-hosted arm64 Mac with pinned tools. Move selected PR and candidate native jobs hosted too; the owner removes the personal Mac from public-repo runner scheduling, not just `MACOS_RUNNER` from YAML. A Mac executing PR code is not an acceptable signer. Transfer verified immutable build inputs from the same release run only; no PR artifacts or caches. Pin action revisions. Use a short-lived signing Keychain, no dependency installation or PR code in the secret-bearing job, and `contents: write` only for publication. Put the identity export, import password, Tauri private key and optional passphrase only in the release environment. Allow **branch `main` only**, not tag refs or branch wildcards. Require owner's approval of the named workflow, ref, run, tag, variant and tested SHA; no bypass. Permit that one owner to approve their separate deployment prompt. Protect main and workflow edits. A PR adding the environment runs on a disallowed ref; its edit cannot supply the workflow for a main dispatch. Never introduce a privileged job that checks out PR code. The owner rejects other workflows' environment requests; the ref filter is not a filename allowlist. No secrets in logs, caches, repo-wide secrets or artifacts; keep both identities backed up offline.
- **First hosted helper:** The owner exports exactly `Contents/Resources/service/bin/keychain-helper` from the app already installed, whether original or Part 1, to an owner-controlled HTTPS artifact URL. Pin the URL, full SHA-256, generation and certificate identity in reviewed main. Verify the exact signed bytes, arm64, generation/identifier and leaf certificate. Upload no Keychain export, private key, data or other bundle material. Never rebuild or reset credentials to get past a mismatch.
- **Later helpers and abandoned tags:** Walk protected tags and take the helper from the immediately preceding **published** release, including a trial. Verify the predecessor's signed manifest and archive, tag and commit, and compare the extracted helper to its signed digest and the original continuity pin. An unpublished failed tag can be retried unchanged or permanently abandoned in reviewed `tools/mac/release-policy.json`, recording tag, peeled SHA and reason and verifying it has never been public and has no public assets. A recorded skip advances the sequence; only if there is no published predecessor may signing use the seed. An unrecorded gap, unavailable evidence, altered or missing published asset, or attempt to skip a published release blocks publication. Verify the exact helper again in both final artifacts.
- **Publication:** Upload all assets to a draft, download and reverify them, then publish as one immutable release. Drafts and trial prereleases never enter the stable feed. Bind asset fetching to the named repository, immutable release tag and expected asset endpoints.

#### Discovery and staging

Check once at launch and every six hours while the app runs. On wake, make one overdue check. Bound requests and coalesce checks and confirmation revalidation. Verify the pinned signature before parsing metadata or following asset references. Accept only supported stable manifests, strictly newer versions, exact arm64 platform and supported OS. Check failures are quiet. Download and verify the archive only after consent, before any stop. If the offer changed on confirmation, show the new version and ask again. The webview passes an offer ID, not a path, URL or command. Stage privately on the Applications volume, verify the whole bundle, and check write access and exchange support without elevation or changes to macOS protections. A denial leaves the old app and offers the manual path. Local installs use the same verifier and staging rules.

#### Clean shutdown and resuming work

Recheck this whole section after the live-save fix. Reuse `background-service stop-for-replacement` and `start-after-replacement`. Record the transaction and registered PID/start identity, durably persist the existing maintenance hold and one-use stop nonce, then request SIGTERM through launchd. The enrolled stop budget is **30 seconds total**. Require proved quiescence for the last instance or a verified no-writer state. After an unproved exit, establish a clean stop from the unchanged old app first.

1. Set `updating`. Stop mutations, streams, source work, claims and model sends. Cancel queued reads and ungranted writer turns using the post-fix cancellation path. Let a transaction holding the writer commit or roll back. Drain admitted credential work without deleting potentially active slots. Close readers before the final checkpoint.
2. Stop Slack reconnects and paging. Commit an admitted batch with its cursor or return its lease without moving the cursor. Restart at the committed cursor with access recheck and gap recovery; claim coverage only when proved.
3. Close broker send admission, including work still preparing. Release unsent leases. Let possibly sent checks settle within the budget or durably preserve their unknown send status and spend reservation before relinquishing their leases. Preserve and reconcile the send ledger before claiming new work. An update is not a retry reason; no paid check is sent twice because of the update, including through a different provider. Show unknowns in Incomplete checks. Fail the update if the fence cannot be saved.
4. Require a successful, non-busy `wal_checkpoint(TRUNCATE)` on the owning writer, then close SQLite. Durably record transaction nonce, release version, PID/start identity and checkpoint success under ownership. Release the lock and exit with no new writes. Copy only after matching receipt, verified job exit and acquisition of the same ownership lock. An HTTP disconnect, stale receipt or exit code alone proves nothing.
5. On timeout or failure, abort the nonce, do not exchange or force-kill, and resume the unchanged old bundle by non-forcing start after verified exit. If it is still draining, show that state; if it cannot exit, document a normal Mac restart and reopen from Applications. No second writer or late-receipt retry. Respect explicit off or removal intent; install is not offered when the service cannot participate.

#### Snapshot, enrollment, and floor

Under maintenance hold and ownership, take a SQLite backup through the backup API, including committed WAL changes. Copy the model, settings files, database, floor and preparation evidence. Exclude live locks, sockets, WAL/SHM files, transient updater state, logs and Keychain bytes. Verify database integrity, generation and commit boundary, product file digests and sizes, and old-app identity. Sync files and directories and publish the verified recovery manifest last. A failed copy does not change the database, floor or bundle. Reuse the copy for migration only if it matches the locked source and commit boundary; otherwise require a new verified snapshot. Extend existing preparation and backup code, not a separate writer.

Store owner-only `storage-release.json` beside `accomplice.sqlite`: `{format: 1, storeId, minimumWriterVersion}`. The matching generated store ID is in a singleton enrollment row. Under ownership validate both and reject lower versions before any writable open, preparation, migration, source/credential mutation or workers. Missing, invalid or mismatched enrolled records fail closed. Advance the floor monotonically for the running version with a private temporary file, data flush, atomic rename and parent-directory sync **before** mutation. Treat a failed sync as failure. Use the same check for boot and all installed maintenance writers.

**One-time bridge:** Choose the next free migration on refreshed main and add the preceding schema to `priorBrowseSchemas` (the inspected tree ends at `0051`). Enrollment creates the singleton ID and changes the exact schema expected by the legacy boot guard. Use the unchanged old startup and preparation code to prove it rejects enrolled data. The owner holds and stops legacy, verifies exit and ownership, saves the old pair, and installs the numbered bootstrap. Only this bridge lacks the new clean-stop receipt; take an actual SQLite backup rather than treating exit as checkpoint proof. Write the bootstrap floor before enrollment mutation. Keep the durable existing hold and bridge journal fencing the legacy job until the path and enrolled schema are established. After bridge authorization an interruption can finish enrollment with that bootstrap or explicitly restore the legacy pair; never enable the old job on the active enrollment store.

**Later starts:** Bind guarded health and validate backup evidence before migration. Advance the floor, then use transactional migration and resumable browse preparation. Admit no ordinary routes or workers before validation. Resume only from a verified boundary or surface health-only `migration_failed`. A crash after floor advance does not lower it. An enrolled undo restores the lower floor only alongside the complete lower generation. A fixed newer release can authorize recovered data at or above the former floor. The owner is not forced to run old code on newer data to regain access.

**Credential retention:** Under the existing collection gate, pin slot IDs and legacy Keychain references reachable from all retained recovery copies, including preserved newer data. Fail safe on unreadable pin metadata. Never copy credential bytes, loosen ACLs or fall back from a tombstone. Revoked credentials still need normal reconnect. Legacy collection does not honor these pins.

#### Bundle exchange, provenance, and startup wait

Use a signed native coordinator that stays runnable while the app is closed. Bind it to the canonical app and private account paths. Under an account update lock, sync a journal of transaction, expected identities, prior intent, stop receipt, recovery ID and data generation. Keep control paths and the ownership lock inode stable through restores. Record intent then perform a same-volume atomic `renameatx_np` exchange with `RENAME_SWAP`; sync both parents and verify the result. If interrupted between exchange and journal update, detect the side by actual verified identity in Applications. No two live-path moves or launch from staging. Save the old app without a launchable `.app` suffix.

Keep the `SMAppService` label, plist and approval. Reopen explicitly from Applications and ask the existing resume path for a non-forcing start. Do not unregister an enabled item to force a rebind. Before startup mutation, the service checks its actual bundled path and expected identity. Native independently checks registered PID/start identity and actual executable path and file identity and binds authenticated health to that process. Matching version or `launchctl print` alone cannot distinguish copies. When possible record instance-bound refusal before a stale service exits. On positive wrong-copy evidence, hold it without force and show the open/quit/restart/open steps; keep the new bundle and backup intact. Stop rollout if the normal-account trial cannot retain approvals and launch the right copy.

**Separate launch from readiness:** For enrolled handoff, `start-after-replacement` releases the appropriate hold and requests one start; the coordinator waits for readiness. Keep the existing 30-second ready wait for legacy commands. Allow **30 seconds** to see authenticated, provenance-checked health on handoff. Once starting/updating, allow **two minutes without a newer verified work checkpoint** and **30 minutes total** from the start request in the blocking update view. Count completed phases or batches for the transaction and process, not heartbeats, repeat responses, or a replacement PID. A long SQL step can lack a checkpoint without having failed. After a limit, record `startup_attention` with last verified phase, instance and fixed timeout reason. Show nonblocking startup status and do bounded read-only health checks while open and on focus. Reopen does not reset the wait. Later verified ready completes the journal; a typed error or proven wrong copy is surfaced immediately. Timeout alone never starts another job, re-runs migration or rolls back. Explicit recovery still requires verified quiescence.

| Stage | Durable state | Failure, crash, or power loss; next complete version and data |
| --- | --- | --- |
| Discover, consent, download, verify, stage | Old app and live data; optional private candidate | Discard or reverify staging. Old app opens its unchanged store. |
| Journal, hold, and drain | Old app and data; nonce and possibly receipt | Abort before exchange. Resume old on its own data after verified exit or normal restart; no late receipt reused. |
| Copy and verify recovery pair | Old live pair; partial or verified backup | Ignore partial copies; verified copies stay. Resume old with unchanged data. |
| Atomic exchange | Both bundles, verified old pair, and hold | If Applications has old, resume old. If it has verified new, recover forward on eligible data. Refused swap leaves old intact. |
| Relaunch and bind job | Complete new app, pre-update live data until authorization, old pair retained | Reconcile at next open. A stale job is held or denied writes. Only the verified new app may open the live store. |
| Bind backup and flush floor | Complete new app, verified old pair, old or raised floor; no startup mutation yet | New continues after checks. Missing evidence keeps it health-only; the previous app and its matched readable data remain available for explicit restore. |
| Migration or wait expiry | Complete new app, durable raised floor, verified backup; live store may contain newer writes | New resumes at a verified boundary or stays health-only on failure. On wait expiry keep current startup running and gated. Old pair remains openable through explicit restore, not automatic rollback. |
| Ready and finish journal | Complete new app and compatible live data | Reconfirm and finish idempotently; no repeat migration or send on replay. |
| Owner confirms restore | Both original generations retained; hold and journal identify target | Before restore intent, keep original matched pair or its existing health-only state. After intent, finish the selected restore under hold, committing the AI recovery fence before enrolled resume. The legacy pair stays held. |

A surviving coordinator or the next open from Applications reconciles the journal. Login alone never releases an unresolved hold. Missing verified material or disk damage outside exchange guarantees leads to held recovery, never a claim that an unmatched store is writable. Test interruptions around actual syncs, exchanges and restore moves.

#### Recovery, space, and retention

Budget compressed and expanded staging, a complete independent old bundle and product-data copy, migration/checkpoint workspace including WAL and temporary SQLite files, and **1 GiB headroom per affected volume**. Do not count clone savings. Recheck before stop, after stop and during copy. Restore needs room for a verified working copy and preserved newer state. No space means no exchange or automatic deletion. Keep one verified pair per completed exchange and older pairs until owner deletion.

- **Enrolled undo:** `installed.sh undo-update` verifies and stages the old pair, holds and drains, and preserves the newer store and floor. Restore the app and whole product payload, including its floor, under the stable ownership lock. Journal component moves and keep the hold until the entire generation and AI recovery fence are verified. Resume the selected app from Applications without consuming the backup.
- **Fixed newer release:** `installed.sh restore-with-release <asset-directory>` accepts verified stable assets newer than the failed version and at least its floor. Preserve the failed store and restore a copy of the saved data. Authorize the fixed release durably at or above the former floor before its first write, do guarded startup, and check provenance. Works with Part 1 local assets. Never retry the failed binary on partly migrated data.
- **Bridge undo:** Restore the unchanged legacy app and unenrolled data together, preserve newer data, and leave the existing `maintenance-hold` across quit, open, login and reboot. Say background work has **not** restarted. Legacy honors this hold but does not honor the new broker or credential pins. The supported safe resume is a repaired enrolled build from verified assets. If the owner deliberately resumes legacy, the restored point must already have **Use AI off**; the owner must review unsettled paid work before switching it back on. If that cannot be established, leave it held. Even with AI off, explicitly resuming legacy can let cleanup delete items the preserved newer copy needs; acknowledge that going forward may require re-entering credentials. Prefer to verify AI off before the bridge copy. Use unchanged legacy boot, broker and collector code to test that held startup runs neither dispatch nor collection, and separately demonstrate the explicit-resume limitation in fixtures.
- **After restore:** Slack refetches what remains available under current access and retention; report gaps. Post-update local choices and settings stay in the preserved newer data, with no automatic merge. Both enrolled restore paths use the AI review below. A successful ordinary update preserves the current ledger and does not impose the restore pause.
- **Retention:** `installed.sh list-recovery` reports IDs, versions, sizes and protection reasons. `installed.sh prune-recovery <id>` confirms with the owner and under update and ownership locks refuses the newest pair and any copy referenced by an unfinished transaction. Journal deletion; release pins only after the selected copy is removed durably and remaining references are accounted for. A shared reference stays pinned. Manual deletion, missing metadata, or interrupted prune does not release pins. Document rerunning the command to finish a known prune. No legacy pruning.
- **Manual fallback:** `installed.sh update <asset-directory>` uses the same verifier and coordinator. If native exchange is denied, document owner-controlled held replacement from a verified image with clean stop, verified paired backup, explicit move and resume from Applications. Arbitrary Finder replacement is not reconciled automatically.

#### Review and resume AI after an enrolled restore

Before enabling the selected service, commit an owner-private restore review record **outside the restored product payload**, under the update and ownership locks. Bind it to the restore ID, target store generation, and verified source and target recovery evidence. Persist both the pause and the cumulative non-repeat fences. Keep the record through reboot, future updates, subsequent restores and pruning. An enrolled restore target must understand this contract; an older legacy target follows the held bridge-undo path instead. Missing, unknown-format, stale or incomplete review evidence fails closed for AI, without holding unrelated Slack ingestion or ordinary views on an otherwise ready store.

- **Build the review from send evidence, not job IDs.** While the source is quiescent, compare its preserved `ai_subscription_calls`/usage snapshot with the target snapshot. Include source sends not reflected at the restored boundary, open or indeterminate sends at that boundary, and inherited fences. Treat every open, indeterminate or confirmed handoff from the rewound interval as non-repeatable unless durable evidence says `not-sent`. Preserve the exact provider-independent input key (`callBasis.input` for ordinary checks), and use the existing stable maintenance input where available. A recreated job ID, changed provider, retry counter reset or restored clock does not change the fence. Compare send identities and verified snapshot boundaries rather than relying on wall-clock cutoffs. Retain no prompts, tokens, or provider response bodies in review metadata. If a request kind lacks comparable input evidence, quarantine that kind rather than assume it is safe. If the source ledger cannot be verified, keep the pause and explain that safe resumption needs a readable verified source; accepting the risk is not a resume option. Use the pre-update copy instead of an unreadable failed store only when durable startup evidence proves that no sends were admitted after that copy, as in the trial.
- **Enforce before spending.** The service's writer-side dispatch admission and broker permit path consult the pause and non-repeat fences before saving a new send or issuing a permit, including retries, probes, and alternate providers. A definite unsent check can resume through the ordinary scheduler. A confirmed or possibly sent matching input stays suppressed after resume and is shown as not repeated, not marked as successful in the restored view. Do not feed these fences through the ordinary unknown-send retry timer. Newly derived, provably different inputs remain eligible; the resume action never changes a quarantined check into an eligible one. Where proof is incomplete, state which work remains held rather than expose a resend override.
- **Review and confirmation.** Add guarded `GET /v1/ai/restore-review` and `POST /v1/ai/restore-review/resume` to the existing catalog, SDK and Settings. The read returns inactive or a current restore/review revision, safe counts and paged check summaries subject to existing access rules; expose no input hashes or private paths. Resume takes the displayed restore ID and review revision, requires a ready matching service and normal local guards, and is an explicit confirmed, idempotent action. Reject stale revisions, incomplete source evidence or an active update/restore; reject stale confirmation after another restore even if the request is replayed. Serialize with dispatch admission, durably confirm the same non-repeat fences, then clear only this restore's dispatch pause and wake eligible work. Until that commit, no permits. A crash after fence persistence but before release leaves the pause in place. Leave Use AI off if it was off, and respect all ordinary account, retry and budget controls.
- **Runbook completion:** After undo or fixed restore, open **Settings → AI → Incomplete checks** via **Review AI checks**. Inspect eligible, not-repeated and unverifiable groups. If evidence is unavailable, leave AI paused and follow recovery help; do not delete metadata. Otherwise choose **Resume AI checks** and confirm safe-only resumption. Verify that the pause clears, eligible work can proceed when Use AI is on, and previously sent or possibly sent inputs stay suppressed. Do not re-enable AI just to finish a trial if the owner had it off. Apply this step to the migration-failure trial as well as routine enrolled undo.

#### Health and observability

Keep `GET /health`, existing loopback, Host, Origin and single-bearer guards, `Cache-Control: no-store`, and `401`/`403`. Strict response: canonical `version`, `contractVersion: 1`, `status`, `database`; `200` only for `ready`/`ok`; `503` for `starting`, `updating` or `error` with `database: unavailable`. Errors carry fixed reasons `backup_failed`, `migration_failed`, `downgrade_blocked`, `storage_floor_invalid` or `startup_failed`. An enrolled non-ready reply may include `handoff: {id, instance, phase, checkpoint}` with fixed phase enum and a monotonic completed-work counter. Native verifies binding before counting progress; no heartbeat increments. No anonymous health fallback. Deny ordinary routes until ready. Update catalog, serializer, SDK, OpenAPI and native decoder together. Require version, contract and provenance match before installed SDK use; use journal state for Updating while stopped. Development uses the shared shape without installed path and floor checks. Log fixed stage and reason codes, versions and timings locally and test qualification in CI. No secrets, prompts, real home paths or external telemetry.

#### Published migration-failure trial

Build a **separate trial variant** from reviewed main. Include a trial-only migration entry absent from stable builds; no runtime fault switch in stable. After verified backup and floor advance, run one bounded migration transaction that creates a harmless probe table then throws before commit. Require verified rollback and guarded `migration_failed` through the ordinary handler. Do not add a numbered migration or mark the trial step applied. Qualify the exact tagged commit and variant on the full Mac suite: general tests pass normally, and the trial-specific packaged test proves the backup, raised floor, rolled-back probe and fixed stable restore. A higher numeric protected tag publishes as a signed immutable prerelease with `channel: owner-migration-trial`, never latest. Both normal discovery and ordinary local update reject it. After the successful migration-free in-app update, only the owner explicitly confirms `installed.sh update --migration-trial <asset-directory>`. Keep the trial release for helper lineage, never offer it before or after the trial. Publish a still-higher fully qualified stable build with no trial entry and use `restore-with-release`; finish with the AI review and safe-only resume. Do not start without verified backup, space and fixed restore prerequisites.

#### Verification and release gates

**Locations:** **L** = hosted Linux static/unit, browser, or existing CI integration shard; **M** = selected hosted arm64 Mac fixture checks; **Q** = full on-main qualification and release preflight; **O** = owner only in the normal account. Automated integration runs only in CI. `tools/verify/groups.mjs` picks up the installed-script tests in Linux static checks, where they skip. Explicitly select them on M for installer/updater/packaging/workflow changes and on Q; fail rather than pass if a required group skips or executes no cases. Test selection. No extra Mac job or package build for unrelated PRs. Reuse selected Mac setup; target under one added minute of Linux checks and under two of selected Mac execution apart from existing setup. Measure time and put long matrices in Q while keeping targeted PR tests.

| Issue acceptance criterion | Test and location |
| --- | --- |
| Owner publishes by tag, never by merge | Main dispatch and no merge/PR publication policy tests; owner approval. L/Q/O. |
| Higher comparable version shown | Same-schema distinct numbered Part 1 builds, numeric ordering, repeat/mismatch rejection and displayed offer. L/M/Q. |
| Exact main commit passed full Mac tests | Wrong SHA/ref/repo/workflow/attempt/variant and skipped group rejected with reason. L/Q. |
| Signed DMG, archive and manifest | Disposable packaged-asset verification; incomplete draft stays invisible; real publication by owner. M/Q/O. |
| Protected secrets, no PR access, offline backups | PR workflow edit and denied-ref cases, unprivileged jobs, explicit approval; owner checks protection and backups. L/Q/O. |
| Exact old helper including seed | Check full bytes after signing/unpacking; reject altered/missing release, wrong identity and generation; valid skip advances, unrecorded gap and skip of published release fail. L/M/Q/O. |
| Launch/six-hour verified checks, no overlap, quiet failure | Fake clock, sleep/wake, signatures, platform/OS, channel, stale offer and bad network. Verify archive before stop. L/M. |
| Version, Restart to update and Not now | Deferral leaves Settings offer and no stop or install; changed version requires fresh consent. L/M. |
| Verified whole candidate before stop | Partial/tampered bundle and space or staging denial never stop the job. M. |
| Stop, copy, replace and reopen; old resumes if swap fails | Exchange denial leaves old app and compatible database ready; no partial launch. M. |
| New service from Applications; wrong-copy help | Wrong version, same-version wrong path/identity, stale PID and early refusal; real job check O. L/M/O. |
| Interrupted update leaves complete versions | Faults before and after each durable transition and exchange, including sync faults; compare app/data/floor to phase table. M/Q. |
| No new Keychain or Login Items approval | Disposable credential continuity M; real no-prompt replacement and reboot O. |
| Clean drain, checkpoint, lock and instance proof | Stalled save/read, busy checkpoint, stale nonce, HTTP drop and committed WAL fixtures. L/M. |
| Timeout or failed checkpoint resumes old without force | Expire 30-second stop; no swap, force or second writer. L/M. |
| AI checks and Slack import continue | Stub before/after-send, unknown and settled checks plus cursor commit boundary. No repeat send or skipped batch. L integration. |
| Previous complete pair; documented undo | Views, settings, model and credential references round-trip; newer data kept. Legacy hold and explicit resume use unchanged code. M/Q. |
| Consistent migration snapshot; copy failure leaves data untouched | SQLite backup sees committed WAL; partial, corrupt, stale and low-space copies fail. L/M. |
| Durable floor and older floor restored with older data | Kill before/after flush and mid-migration, defeat lower enrolled and legacy writer, reject malformed floor; lower only with the paired data. L/M/Q. |
| Failed migration is health-only and retains copy/floor | Fault before/after commit boundaries; trial probe rollback, guarded error and fixed restore. L/M/Q/O. |
| Both recovery paths tested and documented | Local-only assets, interrupted recovery, correct provenance; list/prune protection, shared pins and crash recovery. M/Q/O. |
| AI safely resumes after both enrolled restores | In L integration use a fake provider, test no sends before or during review, through reboot/reopen, after stale confirmation or toggling Use AI, or when evidence is unreadable. After valid resume, an unsent/new input proceeds; matching confirmed and possibly sent inputs do not resend even with a new job ID, provider, retry, elapsed timer, pruning or repeated restore. Browser tests cover notice, review counts, confirmation, disabled resume, and preserving AI off. M/Q exercise the complete restore-to-Settings path including failed store with verified no-send proof; O follows the runbook. |
| Versioned health and existing guards | Test every status and reason across catalog, SDK, OpenAPI and native; negative guard and readiness cases. L/M. |
| Updating and mismatch client gate | Known journal, typed mismatch, migration past 30 seconds, stalled checkpoints and wait limits, reopen and later ready without duplicate start. L/M. |
| Synthetic automated update, interruption and migration failure | Enforce fake home/Keychain, disposable keys, random ports and provider/source stubs; Mac fixture suite must execute. L/M/Q. |
| Normal-account script bridge and migration-free first in-app update | Owner uses reviewed fallback, verifies schema equality and records outcome in normal account. O. |
| Wiki, setup and code map | Cross-check release, health, handoff, floor, both restore paths, AI review, retention and commands against checks. Q/review. |

#### Owner runbook and normal-account proof

Only the owner performs these steps after reviewing the way back. Estimates exclude long copies and queues unless noted.

| Owner step | Purpose and time estimate |
| --- | --- |
| Export the existing self-signed certificate and key with a password and back it up offline | Preserve approval identity. 10–15 minutes once. Stop if the key is unavailable; no new certificate can meet exact continuity for this update. |
| Generate and back up the Tauri keypair; approve its public key for installed builds | Establish the local and hosted trust root. 5–10 minutes once. |
| Remove the personal Mac from public PR runner scheduling | Keep untrusted PR jobs off the owner machine. 5–10 minutes once. |
| Qualify and sign the numbered local Part 1 bootstrap, then use the script bridge | Enroll without publication. Review the legacy restore limits and verify AI off before the bridge copy if legacy resume may be needed. 15–30 minutes hands-on plus CI/build/copy. Record used versions. |
| Create protected tag/branch controls, release environment and secrets | Allow reviewed main signing after owner approval. 15–25 minutes for controls and environment, plus 5–10 minutes for the identity export/password and updater key/optional passphrase secrets. Back up and verify both keys offline. |
| Export the exact helper seed and approve its pin and local version ceiling | Allow hosted builds to retain the approved executable. 10–15 minutes once. |
| Qualify exact main commit, create protected version tag, dispatch release and approve signing/publication | Deliberate publication. 5–10 minutes hands-on per release plus full Mac CI/packaging, budget about an hour. Review an abandonment record instead of moving an unpublishable tag, about 5 minutes. |
| If not enrolled, use first hosted release for the script bridge; then choose schema-identical **Restart to update** | Show first in-app upgrade without a migration. If already enrolled, first schema-identical hosted candidate suffices. 15–30 minutes plus copies. |
| Qualify and publish the isolated trial and higher stable fix; explicitly install trial, then restore with the fix | Show typed migration failure with intact backup and verify restore. 20–45 minutes hands-on plus releases and copies. |
| After enrolled undo or fixed restore, use **Review AI checks**, inspect both eligible and not-repeated work, then confirm **Resume AI checks** if evidence is complete | Prove that the owner can finish recovery, that possibly sent work stays suppressed, and that Use AI off remains off if configured. 5–10 minutes per restore, including the migration-failure trial. If evidence is unavailable, leave the pause and follow recovery help. |

**Only the normal-account check can prove:** real Keychain access with no new prompt; Login Items approval through reboot; permission for the actual Applications exchange; the real service running from the correct copy after restart; real views, settings and connections unchanged; and the owner completing trial restore and AI review with their existing settings. Record sanitized outcomes and OS version. Fixture tests prove behavior and disposable signatures, not the owner's approvals or actual power loss. Stop rollout on an approval, provenance or recovery failure.

#### Alternatives and risks

The stock installer and the script's two moves do not couple clean stop, backup, and an atomic exchange. Use one coordinator. Signing on the personal PR runner gives convenient helper access but shares a machine with untrusted PR code; use a hosted signer with a pinned seed. Schema-only checks miss data changes without a migration; keep the release floor. Clearing all AI fences on resume is easier but can charge the owner twice; clear only the restore pause. Keeping an isolated trial build prevents failure code from getting into stable releases. Name and test the macOS approval and disk boundaries instead of weakening permissions or treating fixture restarts as proof of real power-loss behavior.

## Task list

- [ ] **Story: Part 1 — Ship a safe numbered manual update**
  - [ ] **Task: Stamp versions and verify signed local assets**
    - **Description**: Add version stamping, key pin, manifest and archive signing, exact helper checks and reusable local staging.
    - **Acceptance criteria**:
      - [ ] Disposable builds carry ordered matching versions; tampered assets and helper mismatches fail before stop.
      - [ ] Bootstrap and fixed local builds require no hosted release, feed or environment.
    - **Dependencies**: None.
  - [ ] **Task: Recheck and implement verified maintenance drain**
    - **Description**: Recheck merged cancellation paths. Add current-instance stop proof, checked checkpoint and durable job/send boundaries.
    - **Acceptance criteria**:
      - [ ] CI covers stalled save/read, stale evidence, checkpoint failure and timeout without force-kill, skipped Slack batch or repeat send.
    - **Dependencies**: Prerequisite live-save fix merged and this spec rechecked and approved.
  - [ ] **Task: Add guarded health and bounded startup status**
    - **Description**: Ship common health and decoders, split launch from readiness and journal wait expiry and validated progress.
    - **Acceptance criteria**:
      - [ ] CI covers progress beyond 30 seconds, idle/overall deadlines, reopen and later ready without a second start, and incompatible service guards.
    - **Dependencies**: Task: Stamp versions and verify signed local assets.
  - [ ] **Task: Enroll and enforce the release floor**
    - **Description**: Add store identity and durable pre-write gate to installed boot and maintenance; limit legacy to the bridge.
    - **Acceptance criteria**:
      - [ ] Older same-schema release and unchanged pre-enrollment code cannot write newer data; failed sync and invalid floor deny writable open.
    - **Dependencies**: Task: Stamp versions and verify signed local assets; Task: Add guarded health and bounded startup status.
  - [ ] **Task: Verify recovery copies and implement retention controls**
    - **Description**: Publish paired copies and credential pins and deliver list/prune commands with durable deletion bookkeeping.
    - **Acceptance criteria**:
      - [ ] WAL-only committed rows survive; incomplete and low-space copies do not permit exchange.
      - [ ] List reports sizes and prune refuses newest and active copies, preserves shared pins, and only releases eligible pins after durable removal.
    - **Dependencies**: Task: Recheck and implement verified maintenance drain; Task: Enroll and enforce the release floor.
  - [ ] **Task: Exchange and reconcile installed bundles**
    - **Description**: Journal atomic exchange, bind launchd startup to the true Applications copy, and use the same path from the script.
    - **Acceptance criteria**:
      - [ ] Fake-Mac failures and interruptions leave a complete version, with no stale-copy write or partial launch.
    - **Dependencies**: Task: Verify recovery copies and implement retention controls; Task: Add guarded health and bounded startup status.
  - [ ] **Task: Fence and review paid checks after a restore**
    - **Description**: Derive the rewind review from preserved send evidence, persist the pause and non-repeat fences outside restored data, and add guarded Settings review and explicit safe-only resume.
    - **Acceptance criteria**:
      - [ ] L integration proves no send before valid release, including after reboot, stale confirmation, setting changes, crash before release, and missing evidence.
      - [ ] After release, new or proved-unsent work can run; sent and possibly sent matching inputs cannot repeat through new jobs, provider changes, retries or another restore.
      - [ ] Browser tests prove the notice, check categories, confirmation, blocked review when evidence is missing, and unchanged Use AI off; the owner runbook includes the same steps.
    - **Dependencies**: Task: Verify recovery copies and implement retention controls; Task: Add guarded health and bounded startup status.
  - [ ] **Task: Deliver the bridge and both recovery modes**
    - **Description**: Integrate local bootstrap, enrolled undo and fixed-build restore, publish the AI fence before either enrolled resume, and preserve the legacy hold on bridge undo.
    - **Acceptance criteria**:
      - [ ] CI executes both restores using local signed assets, including crash recovery, migration error/floor, and review-to-resume with eligible work only.
      - [ ] Unchanged legacy startup proves no broker or collection under the bridge hold; the owner's instructions explain explicit-resume limits.
    - **Dependencies**: Task: Exchange and reconcile installed bundles; Task: Fence and review paid checks after a restore.
  - [ ] **Task: Run fake-Mac verification on hosted Mac CI**
    - **Description**: Select relevant native tests on PR CI and all required groups in full qualification.
    - **Acceptance criteria**:
      - [ ] Installer checks run, not skip on Linux; irrelevant changes do not start Mac; qualification detects skipped groups and reports timing.
    - **Dependencies**: None.
- [ ] **Story: Part 2 — Publish releases and let the user choose to update**
  - [ ] **Task: Gate hosted release publication**
    - **Description**: Deliver protected main dispatch, exact full Mac qualification, signing, helper lineage and deliberate tag abandonment.
    - **Acceptance criteria**:
      - [ ] Invalid qualification or missing assets cannot publish; valid abandonment advances the sequence without permitting unrecorded gaps or missing published predecessors.
    - **Dependencies**: Task: Stamp versions and verify signed local assets; Task: Run fake-Mac verification on hosted Mac CI.
  - [ ] **Task: Discover releases and wire consent and recovery UI**
    - **Description**: Connect the native check timer and verified stable offers to the shared coordinator and shell/Settings states.
    - **Acceptance criteria**:
      - [ ] Fake clocks, assets and browser fixtures prove nonoverlap, deferral, explicit consent, and no use of an unready or incompatible service.
    - **Dependencies**: Task: Gate hosted release publication; Task: Deliver the bridge and both recovery modes.
  - [ ] **Task: Qualify and isolate the migration-failure trial**
    - **Description**: Build the trial-only fixture, check its channel and explicit install path, and verify stable recovery and AI resumption.
    - **Acceptance criteria**:
      - [ ] Exact-variant full Mac qualification proves rolled-back probe, preserved backup, raised floor and health-only failure; a higher stable build restores and safely resumes eligible checks.
      - [ ] Stable packages omit injection code and ordinary discovery and local update never choose the trial.
    - **Dependencies**: Task: Gate hosted release publication; Task: Deliver the bridge and both recovery modes.
  - [ ] **Task: Finish the owner runbook and record real-Mac acceptance**
    - **Description**: Document publishing, first schema-identical update, both ways back, AI review and retention. Update the wiki and code map. Only the owner uses the live installation.
    - **Acceptance criteria**:
      - [ ] Owner separately records prompt-free upgrade, right service after reboot, unchanged data and connections, and completed failure/restore/AI-review trial.
      - [ ] Implementation completion reports `pnpm verify` and relevant CI results, listing unrun checks and reasons.
    - **Dependencies**: Task: Discover releases and wire consent and recovery UI; Task: Qualify and isolate the migration-failure trial.
