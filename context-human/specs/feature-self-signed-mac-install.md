---
created: 2026-12-02
last_updated: 2026-12-03
status: complete
issue: 24
specced_by: autocatalyst
---
# Self-signed Mac install

## What

The owner installs Accomplice by dragging one app from a disk image to Applications. The app sets up a background service that keeps working when the window is closed. The service prepares the local embedding model on first start without holding up work that does not need embeddings.

The owner can replace the app with a newer build without losing local data or reauthorizing the background service and its Keychain access. The owner can also remove the service and explicitly set it up again later without deleting their data.

## Why

Running Accomplice should not require a checkout, a separately installed runtime, or a hand-configured background job. The owner should be able to work while the model downloads and know which capabilities are still waiting. For owner-only distribution, a self-signed build avoids the cost of the Apple Developer Program while preserving a consistent identity across builds.

## Personas

- **Priya: product manager** ([app personas](../app.md#personas)) — represents the owner installing Accomplice on their Apple silicon Mac and opening it to see current conversations. Distribution is limited to the project owner.

## Narratives

### Install and start working

Priya opens the disk image, drags Accomplice to Applications, and launches it from there. macOS blocks the unnotarized app, so she allows it in Privacy & Security. Accomplice says it is starting. If macOS asks separately for background permission, the app points her to Login Items and connects when she approves it and the service is ready.

Priya opens her views while the model is downloading. In AI Settings she can see how much has downloaded and the current rate. The app shows whether the file passed verification separately from whether similarity is ready. The next time Priya logs in after a restart, the service runs before she opens Accomplice.

### Replace, remove, and restore the background service

Priya stops the service using the documented maintenance command and replaces the app in Applications with a newer build signed with the same identity. She opens the replacement before starting the service. Instead of waiting on a spinner, she sees that the service is paused for replacement and finds the exact start command in Settings. She runs it in Terminal and the app reconnects. Her views, verified model, and existing Keychain and Login Items approvals carry over.

Later, Priya confirms **Remove background service**. Accomplice verifies that the service stopped and unregistered, explains what it kept, and points to instructions for deleting data. Reopening or reinstalling leaves the service off. When Priya wants it back, she chooses **Set up background service**, follows any Login Items approval instructions, and reconnects to her retained data.

## User stories

**Install and start working**

- Priya can install from a disk image without installing Node.js or build tools.
- Priya can distinguish permission to open the app from permission to run its background service.
- Priya can use ingestion and ordinary views before the model is ready.
- Priya can see download progress, verification, and recovery instructions in AI Settings.
- Priya can close the app and have the service run at the next login without opening it.

**Replace, remove, and restore the background service**

- Priya can stop the service for replacement without revoking its authorization.
- Priya can tell when the service is still paused after replacement or reboot and find the command to resume it.
- Priya can start the replacement using the same data, model, and permissions.
- Priya can review what will be kept before confirming removal.
- Priya can verify that uninstalling leaves no registered service and that reinstalling does not silently restore it.
- Priya can explicitly set up the service again and recover from a failed registration without losing data.

## Goals

- On a clean Apple silicon Mac, install from one disk image, make macOS approvals as needed, and reach authenticated readiness without system Node.js. After reboot and GUI login, reach readiness before opening the client unless the owner left the service paused or removed.
- On arm64 CI, verify the packaged signatures and prove that the bundled service takes the lock, migrates SQLite, loads sqlite-vec and node-llama-cpp, and serves authenticated `GET /health` without model weights or model network access.
- With a controlled download, prove that core work continues during transfer, the pinned checksum gates use, and a valid file survives restart and replacement without another download.
- On the owner's Mac, prove that same-identity replacement preserves the database, model, and existing Keychain and Login Items approvals without fresh prompts for those permissions. Prove that a leftover maintenance hold is visible and recoverable, and that removal survives relaunch and reinstall until explicit setup.

## Non-goals

- In-app updates, update-specific draining, pre-migration backup, a downgrade fence, versioned health, or a release workflow (#72).
- Developer ID, notarization, or bypassing macOS launch approval for unnotarized software (#73).
- Intel or universal builds, Mac App Store distribution, or App Sandbox.
- Hosted deployment or transfer of a user's database to a host.
- A different model, automatic model upgrades, or new model/profile switching. The first-run wizard belongs to #23; use this feature's status there when #23 lands.

## Design spec

### Install and connect

```mermaid
flowchart TD
    A[Install and open Accomplice] --> B{macOS allows app to open?}
    B -- No --> C[Allow in Privacy and Security, then open]
    C --> D{Local lifecycle intent and registration}
    B -- Yes --> D
    D -- Maintenance hold --> J[Paused for replacement: open Background Service Settings]
    J --> K[Copy the start command and run it in Terminal]
    K -- Hold cleared; client rechecks --> D
    D -- Approval required --> E[Starting: enable Accomplice in Login Items]
    E -- Approval granted --> D
    D -- Removed --> F[Show removed state and explicit setup action]
    D -- Registered or first registration --> G[Starting Accomplice service]
    G -- Authenticated ready --> H[Show views and AI status]
    G -- Startup or registration error --> I[Show specific problem and Retry]
    I --> D
```

Use the existing shell status and Retry patterns. For known approval waits say **Starting Accomplice. Allow its background service in Login Items.** **Open Login Items** opens the system pane through the native shell. Recheck on focus, bounded polling, or Retry; a known approval wait is not an ordinary readiness timeout. Report locked or inaccessible Keychain, failed registration, and readiness timeout separately.

For a native `maintenance-hold`, show **Background service paused for app replacement** in the shell, with **Open Background Service Settings**. Settings shows the same state, explains that the hold survives reboot, and offers **Copy start command** with the exact `start-after-replacement` command in [Stop and start for manual replacement](#stop-and-start-for-manual-replacement). Tell the owner to finish replacing the app, then run the command in Terminal. Copy is available offline and does not execute anything. Do not show Starting, run a readiness timeout, or start/register the service while held. Connection Retry never clears the hold or a removal opt-out. When the command clears the hold, the open app returns to normal connection handling without a relaunch.

### Follow model setup

Extend the status below the embedding route in **Settings → AI**. Translate the existing states into waiting, downloading with bytes and rate when known, verifying, file verified, waiting to retry, or failed. During network backoff say the transfer was interrupted and will retry. For low disk space ask the owner to free space and say the service will check again. For a checksum rejection awaiting retry say the file was not used and will be downloaded again. Show runtime or dimension failures separately from corrupt download bytes. Keep file verification, embedding route readiness, and index coverage distinct; a model problem does not take over the window. Share this status with #23 when its first-run UI exists.

Reuse the [design system](../../context-agent/wiki/design-system.md), Settings specimen, and [embedding status component](../../apps/mac/src/ai/embedding-status.tsx) as visual references. No new visual treatment is needed. Label the progress control; announce phase changes and failures, not every byte update. Follow the [UI standard](../../context-agent/standards/ui.md) for keyboard, focus, reduced motion, themes, and density.

### Remove or set up the background service again

```mermaid
flowchart TD
    A[Choose Remove background service] --> B{Confirm removal?}
    B -- Cancel --> A
    B -- Confirm --> C[Stop and unregister]
    C -- Unloaded and unregistered --> D[Removed: show what was kept and how to delete it]
    C -- Not verified --> E[Removal incomplete: Retry removal]
    E --> C
    D -- Set up background service --> F[Register bundled agent]
    F -- Approval required --> G[Starting: open Login Items]
    F -- Enabled --> H[Starting: wait for ready]
    F -- Failed or interrupted --> I[Setup incomplete: Retry setup or Remove]
    I -- Retry setup --> F
    I -- Remove --> C
```

Keep the local Background Service Settings section available offline and link to it from the disconnected shell. Confirmation explains that background work stops but the database, model, logs, and Keychain items stay. Cancel is the safe default. Disable repeat submission during native operations. A completed removal exposes **Set up background service**; reconnect, connection Retry, launch, and reinstall do not substitute for that action. If setup fails or is interrupted, say the service has not been restored, keep the data, and offer explicit setup retry or removal to clean up a partial registration. After successful registration that still needs approval, use the normal Starting and Login Items flow. A maintenance hold uses the distinct paused state and command above, not the removed state or setup action.

## Tech spec

### Introduction and overview

Build on [service boot (#2)](feature-boot-per-user-service.md), [Mac native transport (#5)](feature-mac-client-native-http-transport.md), and [local embeddings (#12)](feature-local-embeddings.md). Reuse production composition, worker and migrations, the native connection controller, and the managed downloader. The [ADR index](../adrs/index.md) links the governing runtime, tooling, topology, persistence, API, AI readiness, embeddings, client, and Keychain decisions (ADR-001 through ADR-007, ADR-010, and ADR-011).

`SMAppService` is Apple's API for registering services bundled with an app. The Node ABI is the native module interface used by the bundled runtime. Core readiness means the authenticated service has migrated SQLite and initialized its core reader and worker. Model file verification, embedding route readiness, and a serving vector index are separate milestones.

### System design and architecture

```mermaid
flowchart LR
    NX[Nx: build and cache unsigned native inputs] --> B[Unsigned service bundle]
    B --> P[Tauri assembly, signing and disk image]
    P --> C[Installed client and Rust shell]
    C -- Read local lifecycle intent --> R[Per-user lifecycle record]
    C -- Register or request start --> L[SMAppService and GUI launchd]
    L -- Bundle-relative Node --> S[Service and database worker]
    S -- Read local lifecycle intent --> R
    C -- Authenticated loopback HTTP and SSE --> S
    S --> D[Per-user SQLite and models]
    C -- Local bearer only --> K[Login Keychain]
    S -- Signed Keychain helper --> K
    S -- Pinned artifact only --> M[Model publisher]
```

```mermaid
sequenceDiagram
    participant C as Mac shell
    participant L as Login supervisor
    participant S as Bundled service
    participant D as SQLite
    participant M as Embedding worker
    C->>C: Read lifecycle intent before connection or registration
    alt Maintenance hold
        Note over C: Show paused and offline start instructions; no start request
    else Normal setup or run allowed
        C->>L: Check status and register if eligible
        opt Approval required
            L-->>C: Requires approval
            Note over C,L: Show Starting and Open Login Items; wait for approval
        end
        C->>L: Ask to start if not answering
        L->>S: Run bundled Node and service entry point
        S->>S: Check lifecycle intent, take account lock, obtain bearer
        S->>D: Open and migrate database; recover core work
        C->>S: Authorized GET /health
        S-->>C: Core ready and database available
        S->>M: Release optional vector setup
        C->>S: Read embedding status with progress selected
        M->>M: Verify file, validate runtime and wake eligible jobs
    end
```

### Detailed design

#### Build and sign

- Add `service:bundle` to the existing short-name Nx project. Stage emitted JavaScript and worker entries, workspace runtime packages, migrations at the paths their loaders expect, locked production dependencies, the Keychain helper, better-sqlite3, the arm64 sqlite-vec loadable, node-llama-cpp with its Metal binaries, and the exact darwin-arm64 Node.js LTS from `.node-version`. Verify the pinned runtime artifact before staging. Never fetch or compile native modules at runtime.
- Cache unsigned native output by platform, architecture, recorded and actual Node version and ABI, lockfiles, native sources and build scripts, compiler and SDK/toolchain identity, build flags, and deployment target. Declare inputs and outputs and fail when the requested and actual runtime disagree. After relocation, all symlinks and non-system dependencies must resolve within the bundle. Exclude dev dependencies, fixtures, model weights, and build tools.
- Add `mac:package` on top of the Tauri build. Stage the service at `Accomplice.app/Contents/Resources/service/` and the plist at `Contents/Library/LaunchAgents/` before signing. Build a drag-to-Applications disk image from the finished app. Declare the service output, web and Rust inputs, Cargo lock and toolchain, Tauri configuration, plist, and packaging scripts. Keep signing and its output outside the reusable cache.
- Target Apple silicon (native arm64) and macOS 14.0 (Sonoma). The bundled Node.js 26.13.1 requires macOS 13.5, and sqlite-vec 0.1.6 and the node-llama-cpp Metal payload 3.22.3 require 14.0. Those payloads set the minimum, not the first release that offers `SMAppService`. Check the actual runnable minimum of the pinned Node binary, Tauri, helper, and all native payloads, including Metal. If any cannot run on the baseline, resolve it with a compatible pinned build or bring a minimum-version change back to review rather than advertising untested support.
- Sign all Mach-O code and nested containers inside out with the selected identity and stable code identifiers and designated requirements; sign the outer app last. Use hardened runtime and prove which, if any, Node-only runtime exceptions are necessary for JIT and native loading. Record each exception in `context-agent/decisions/`. Keep the app bundle identifier and launch-agent label stable. Independently inventory every Mach-O and run `codesign --verify --deep --strict` on the app from the finished disk image.
- Reuse one owner self-signed certificate and key for distribution builds, selected from trusted CI credentials or the owner's login Keychain. Never commit the private key. If no identity is configured, produce an ad hoc **unsigned for distribution** local build. If a configured identity fails, fail the build instead of falling back. Keep selection independent of certificate type for #73. Ordinary PR CI verifies the signing path with a disposable test identity in an isolated Keychain, never with the owner's key.

#### Register and supervise

- The packaged Rust shell uses `SMAppService.agent(plistName:)`, not the dev plist parser or dev label. Give the production plist a distinct, stable label and associate it with the Accomplice bundle identifier for Login Items attribution. Use `BundleProgram` for bundle-relative Node and a fixed bootstrap that resolves the service entry from Node's executable directory, never from the working directory, shell, `PATH`, or user input. Start at GUI login, not before login. Use run-at-load and conditional keep-alive: restart after an unexpected exit; an intentional lifecycle hold exits successfully and does not respawn.
- Resolve the effective account's home, not `HOME`. Use `~/Library/Application Support/Accomplice/` for database, lock, and model, and `~/Library/Logs/Accomplice/` for private logs. Take the canonical account lock before opening the database, accessing secrets, or starting work. Check lifecycle intent before doing work, including on a racing launch. On eligible connection attempts use existing shared loopback settings and a coalesced, non-forcing supervisor request when the service is not answering. An occupied port, stale dev agent, or supervisor error must not cause a direct spawn, dev fallback, or alternate HTTP origin. Document stopping the dev agent before moving to the installed app.

#### Persist removal, setup, and maintenance intent

- Store `background-service.json` in the effective user's canonical Application Support directory. Version 1 is a strict JSON object `{ "version": 1, "intent": "enabled" | "maintenance-hold" | "removal-pending" | "removed" | "setup-pending" }`. Missing record means normal initial setup. A corrupt, unreadable, or unknown-version record is not equivalent to missing: fail closed, preserve it, and show a local diagnostic. The native shell and service share the format. Replacements under this feature must honor v1 without resetting intent. No database schema change is needed.
- Serialize native registration, start, remove, explicit setup, and maintenance across processes using a private per-account control lock and atomic record replacement. The service reads the atomic record without waiting on that lock; all intents except `enabled` (or no record) prevent opening storage or starting work. Accept only account-owned private state. Confirm stop or unload before reporting success for a process already past the initial check.
- Expose native lifecycle status to the client independently of HTTP. Read it on launch, on focus, and before reconnect or Retry, and refresh it at a bounded cadence while the app shows the held state. Guard supervisor mutations with a fresh intent check under the control lock. On observing `maintenance-hold`, cancel any in-flight readiness wait and replace stale startup errors with the held state. Do not clear the record or run a supervisor start from the held state. Once the command changes the record to `enabled`, reenter the normal coalesced connection path and show connected only after authenticated readiness.
- On confirmed removal, persist `removal-pending` before unregistering and suppress queued starts. Use `SMAppService` to unregister, then confirm the production job is unloaded and registration is absent. Only then record `removed` and report success. Failure or interruption retains off intent and allows **Retry removal**. Do not delete the database, model, logs, or Keychain items.
- **Set up background service** from `removed` or **Retry setup** from `setup-pending` is the only way back after removal. Persist `setup-pending`, reconcile any previous partial registration, and register the same bundled agent through `SMAppService` when necessary. Only when status confirms `enabled` or `requiresApproval` persist `enabled`, clearing the opt-out. Make a non-forcing supervisor start request if eligible, or wait with the Login Items link. If registration fails, status is unknown, or the app exits before the commit, retain `setup-pending` and keep the service off. Relaunch shows setup incomplete and offers explicit **Retry setup** or **Remove**; it never commits setup on its own. If persistence succeeds but startup later fails, show the ordinary startup error and Retry. Normal first registration for an account with no opt-out is unchanged.

#### Stop and start for manual replacement

The wiki documents these exact commands, handled by the installed Tauri executable `accomplice-mac`. Background Service Settings displays the second command verbatim while held.

```sh
"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service stop-for-replacement
"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service start-after-replacement
```

- Parse this fixed command surface before GUI initialization, window-single-instance handling, or automatic registration. It can run next to an open client and never forwards to it or opens a window. Only the non-root user acting in their own GUI login domain can operate their account's private state and fixed production job. This is account scoping, not authentication against other programs running as the same user. Do not accept account, domain, label, or path overrides or expose the commands over HTTP.
- `stop-for-replacement` requires the existing enabled registration, writes `maintenance-hold`, and asks launchd to stop the job using the existing shutdown path. Do not unregister. Return success only after confirming that no service process remains. If stop cannot be verified, leave the hold and return nonzero with a diagnostic. The hold persists across reboot; a GUI login does not clear it or allow background work. Once stopped, quit the client, replace the app at the same Applications path, and invoke the second command from the new build.
- `start-after-replacement` is the only operation that releases the maintenance hold to resume service. It requires the v1 hold and the existing enabled registration. If either check fails, return nonzero without clearing off intent or re-registering. If both pass, set `enabled`, request a non-forcing supervisor start, and wait for authenticated core readiness. A post-release timeout or failure returns nonzero with a diagnostic; it does not imply that the service is stopped or start another process. Maintenance never clears removal or pending setup. This is a manual handoff, not a new drain protocol or updater.

#### Verify and report model setup

- Keep the single pin in `packages/ai/src/default-embedding-model.ts`: `Qwen3-Embedding-0.6B-f16.gguf`, publisher revision `370f27d7550e0def9b39c1f16d3fbaa13aa67728`, 1,197,629,632 bytes, SHA-256 `421a27e58d165478cc7acb984a688c2aa41404968b0203e7cd743ece44c54340`. Store models under `~/Library/Application Support/Accomplice/models/`, named by checksum, outside the app.
- On each service process start, after core readiness, check the size and fully hash an existing size-matching candidate before use. Report `verifying` during the read. This costs about 1.2 GB of local reads per process start, with no model traffic and no delay to core readiness. Do not persist verification trust. Within the process reuse evidence for the same device, inode, size, modification time, and change time. Verify identity before and after hashing; invalidate evidence on a change and verify again before use. A valid file causes zero fetches, including after restart or replacement.
- Extend #12's single-flight downloader. Check usable space on the destination volume before fetching: remaining bytes plus 128 MiB of headroom. Credit partial bytes only for a plausible resume with a saved strong validator, require a matching range before appending, and recheck space for a full response that restarts from zero. Treat mid-write exhaustion as insufficient space, preserve a usable partial, and recheck automatically. On length or digest mismatch in a completed candidate, discard corrupt bytes and resume metadata and retry from zero. Atomically promote only verified bytes. Network, disk-space, and checksum retries use bounded exponential delay (1 second initially, at most 5 minutes) while the service runs, with no retry budget limit. Other storage errors and runtime rejection are failures, not requests to re-download valid bytes.
- Extend only `GET /v1/ai/embeddings/status`. No selector returns the existing strict schema. The optional `?detail=progress` selector returns the same object with `download.bytesPerSecond` (nonnegative finite number or `null`) and permits `insufficient-space` as an additional `download.reason`. Use the existing route catalog, Zod, SDK, and OpenAPI patterns for selector-aware response decoding. Both forms project one worker snapshot with identical counts, states, serving status, and rebuild data. The only legacy projection differences are dropping rate and mapping `insufficient-space` to `storage`. Do not add a second poll or endpoint. Keep `GET /health` and AI readiness responses unchanged.

  | Condition | `download.state` | `download.reason` in `detail=progress` |
  | --- | --- | --- |
  | Optional setup has not begun | `not-started` | `null` |
  | Transferring bytes | `downloading` | `null` |
  | Checking bytes on disk | `verifying` | `null` |
  | Checksum passed; no runtime rejection for this identity | `verified` | `null` |
  | Scheduled retry after network interruption | `retrying` | `transport` |
  | Scheduled space recheck after preflight or write exhaustion | `retrying` | `insufficient-space` |
  | Scheduled clean retry after rejecting and removing a bad file | `retrying` | `checksum-mismatch` |
  | Storage error with no scheduled retry, including failure to remove a bad file | `failed` | `storage` |
  | Verified bytes rejected by runtime or dimension check | `failed` | `runtime-unavailable` or `dimension-mismatch` respectively |

  Keep runtime rejection attached to the verified file identity; it must not mask a newer download or verification phase. Retain a checksum-valid file on runtime rejection and leave embedding readiness unavailable. `verified` alone does not promise a working runtime or a serving index. Count bytes written for the current candidate, including a valid resume offset; reset on restart from zero. Compute rate from newly written bytes over monotonic elapsed time during transfer, excluding the resumed offset. Use `null` until meaningful and outside `downloading`.

  Authorize the selected read exactly as the default read. Reject invalid selector values with `400`; keep existing local-access errors and readiness gates (`401`, `403`, `413`, `503`, `500` as applicable). Download failure is a successful status read with a reason, not an HTTP error. Poll the selected snapshot in AI Settings. If an older service returns the exact legacy shape or rejects the unsupported selector with `400`, use legacy status without rate or detailed low-disk text. Do not fall back on auth errors or malformed extended responses.

- While no serving space is ready, the embedding route is not ready and vector claims remain pending. Grouping uses structure and references, topic assignment uses mappings and the model judge, and search uses full text. Reuse readiness reconciliation to wake eligible work after verification and runtime validation. Do not mark coverage complete on download completion.

### Security, privacy, and compliance

Keep IPv4 loopback, exact Host and port, no browser Origin, and bearer checks on every HTTP route and live stream as required by [Access to the service](../spec.md#access-to-the-service). Use fixed, main-window-only native functions for lifecycle actions and the Login Items link. Do not accept arbitrary paths, labels, URLs, or commands. The maintenance recovery control copies fixed text; it does not execute a command.

Keep `com.accomplice.service / local-access` as the unchanged per-installation bearer. Grant access to the signed Mac client and the service via its signed helper using requirements for the exact executables, not all code signed by the same certificate. Only the helper is authorized for direct reads of source and AI items. Preserve ADR-011 slots, activation, cleanup, and private-pipe transfer. Never put secrets in arguments, environment, logs, or responses. Only confirmed absence permits initial creation. A locked Keychain or denied read fails closed without rotation or memory fallback. Document any owner-assisted authorization for pre-existing dev items separately from signed-to-signed upgrade.

Document the normal Privacy & Security approval and separate Login Items approval if required. Certificate continuity is not notarization; a newly quarantined copy can receive a separate Gatekeeper check. Use an owner-local same-identity rebuild for the no-new-prompts replacement proof and verify that Keychain and Login Items approvals were not reset. Only request the public pinned artifact from its publisher; send no private data or credentials.

### Observability

Use private structured logs and fixed client diagnostics for registration and approval, maintenance hold and command results, lock contention, core readiness, download phases and retry reasons, and native load failures. Report byte-level progress through status, not logs. Exclude secrets, conversation data, raw publisher redirects, and private paths from public CI evidence. No remote telemetry or new alerting.

### Testing plan

- **Unit and client:** Exercise approval waits, coalesced start, cancellation, partial removal, failed or interrupted setup and explicit retry, and v1 decoding across replacement. On cold launch with `maintenance-hold` and when it appears during an active connection attempt, assert the paused state, offline Settings link, and exact copyable command. Advance past the ordinary readiness deadline and exercise focus and Retry; assert no registration, supervisor start, or readiness timeout while held. Change native intent to `enabled` and assert normal connection resumes without relaunch. Verify invalid records fail closed. Table-test each download state and reason in both projections of the same snapshot, old strict decoding, selector validation, authorization, and legacy fallback. Use a controlled clock for retry and rate. Check keyboard confirmation and phase announcements.
- **Service integration:** Hold a stub transfer at a barrier; prove authenticated readiness, synthetic ingestion and views, fallbacks, and pending vector work. Release it and prove jobs wake after verification and runtime acceptance. Exercise low disk before transfer and during writing, mismatched ranges, corrupt bytes followed by a valid transfer, and both runtime rejection reasons without re-download. On restart with a valid existing file, hold hashing at a barrier and assert core readiness, `verifying`, no runtime use before verification, and zero publisher requests. Verify in-process identity reuse and re-verification on change.
- **Packaged arm64 CI:** Mount the image, verify signatures, and relocate the packaged service. Run its exact bundled Node with no system Node on `PATH`, temporary account/data/log paths and port, and a synthetic bearer via the existing subprocess fixture pattern. Keep the harness and injected modes out of the artifact. Fail on attempted model networking. Verify SQLite migration, query sqlite-vec, initialize the selected bundled node-llama-cpp Metal backend without weights or runtime compilation, and independently check authenticated readiness and database availability. A second copy in the same account root exits on the lock even with a different data path and port; the first stays healthy. Record a compatible cache hit and a native rebuild after changing `.node-version` with its matching runtime.
- **Owner Mac acceptance:** Install the self-signed image in a clean account with synthetic credentials. Prove Login Items attribution, approval and recovery, first download verification, and ready after reboot and GUI login before normal client launch. Verify prompt-free allowlisted reads and denial of a direct client read of a managed item. Run the old binary's stop command with the old client open and confirm no restart. Quit and replace the app, then open the new app without running the start command. Confirm the paused state and exact command; reboot and log in, verify that the service is still off, and open the app to verify the same recovery instructions without a timeout. Run the displayed command while the replacement client remains open. Verify it reconnects and preserves data, model, bearer, and approvals without a model fetch. Cancel removal once, then confirm it, relaunch and reinstall without automatic registration, explicitly set up again and reconnect to retained data, and finally remove and uninstall with no leftover launch agent. Record OS version and sanitized results in the implementation PR. CI cannot prove the OS approval behavior.

### Alternatives considered

- **Keep the dev installer:** it depends on checkout paths and lacks app-bundled registration and Login Items attribution. Keep it for development only.
- **Add a GUI resume operation:** it would add another path that can release a maintenance hold. Show the exact documented Terminal command in the offline UI and keep one release path.
- **Bundle the model or block readiness on download:** this adds about 1.2 GB to each artifact or blocks useful work offline. Keep model work optional at core startup.
- **Add a separate download endpoint:** a second vocabulary or poll can drift from runtime and model status. Use one snapshot with an opt-in projection.
- **Persist a cheap verification marker:** it avoids a boot-time read but creates cross-process trust and invalidation rules. Use the in-process identity check and hash after core readiness on each process start.
- **Use ad hoc signing for distribution:** useful for local checks, but not a stable owner signing identity.

### Risks

- Native payloads may raise the runnable OS minimum or fail hardened loading despite valid signatures. Prove the baseline and loader on arm64; bring a required baseline change or broader entitlement back to review.
- macOS registration, attribution, same-path replacement, and Keychain access need proof on a real Mac. Do not weaken access controls or reset approvals to pass the walkthrough.
- Losing the owner certificate or changing signing requirements can require new approvals. Document creation, trust setup, encrypted backup, installation, and recovery. Do not assume #73 preserves approvals across identities.
- Slow storage, low disk space, or network failure can delay model readiness. Keep core work available, show the reason, and never use a partial or corrupt file.

## Task list

- [ ] **Story: Build a portable arm64 service**
  - [ ] **Task: Stage the production service bundle**
    - **Description**: Add `service:bundle` and stage emitted service and workers, runtime workspace packages, migrations, pinned Node, native payloads, and the helper.
    - **Acceptance criteria**:
      - [ ] Relocation works without a checkout or system Node; no external non-system links, dev dependencies, fixtures, weights, or toolchains ship.
      - [ ] Runtime matches `.node-version`; all native payloads are darwin-arm64 and checked against the deployment baseline.
    - **Dependencies**: #2 and #12.
  - [ ] **Task: Key the unsigned native cache**
    - **Description**: Declare native outputs and fingerprint pinned and actual runtime, ABI, target, dependencies, sources, and toolchain.
    - **Acceptance criteria**:
      - [ ] An identical build hits the cache; a controlled `.node-version` change with its matching runtime misses and rebuilds native output, with evidence recorded.
      - [ ] Lockfile, native source, toolchain, and target changes invalidate relevant output; signing stays outside the cache.
    - **Dependencies**: Task: Stage the production service bundle.

- [ ] **Story: Produce a signed disk image**
  - [ ] **Task: Assemble the app and disk image**
    - **Description**: Add `mac:package` with required Nx inputs, Tauri payload paths, the production plist, and disk image assembly.
    - **Acceptance criteria**:
      - [ ] The service and plist are in the specified paths; the plist validates and the image supports drag to Applications.
      - [ ] Service output, Rust sources, Cargo lock and toolchain, Tauri configuration, plist, and packaging scripts are declared inputs.
    - **Dependencies**: Task: Stage the production service bundle.
  - [ ] **Task: Sign the nested code and outer app**
    - **Description**: Add uncached inside-out signing, stable requirements, hardened runtime, and proved Node-only exceptions before making the image.
    - **Acceptance criteria**:
      - [ ] The mounted app passes `codesign --verify --deep --strict`; inventory checks every Mach-O, signer, and entitlement scope.
      - [ ] Absent identity gives a labeled ad hoc build; unusable configured identity fails. Document each Node entitlement; untrusted PR jobs never receive owner key material.
    - **Dependencies**: Task: Assemble the app and disk image.

- [ ] **Story: Run, replace, remove, and restore the installed service**
  - [ ] **Task: Register and start through the login supervisor**
    - **Description**: Implement installed Rust supervision and bundle-relative startup separate from dev, with client approval and startup status.
    - **Acceptance criteria**:
      - [ ] Approval required stays Starting with a working Login Items action. Approval allows connection without direct spawn or duplicate registration.
      - [ ] The approved service appears as Accomplice and starts at GUI login without opening the client. Data, logs, and lock resolve from the effective user's home.
    - **Dependencies**: #2 and #5; Task: Assemble the app and disk image.
  - [ ] **Task: Apply Keychain access for signed code**
    - **Description**: Use the bundled signed helper and separate bearer and managed-item access without changing ADR-011 activation.
    - **Acceptance criteria**:
      - [ ] Signed client and service read the same bearer without prompts; the helper reads managed items without prompts and a direct client read is denied.
      - [ ] Denied or locked access fails closed with no rotation, memory fallback, or disclosure; same-identity replacement retains access in the owner check.
    - **Dependencies**: Task: Sign the nested code and outer app; Task: Register and start through the login supervisor.
  - [ ] **Task: Persist lifecycle intent and implement removal and setup**
    - **Description**: Implement shared v1 state, independent native status reads, and serialized native unregister and explicit re-registration.
    - **Acceptance criteria**:
      - [ ] Removal succeeds only after unload and unregistration. Pending removal, removed state, and interrupted setup do not auto-register or run on reconnect, launch, or reinstall.
      - [ ] Explicit setup clears off intent only on enabled or approval-required status. Failure stays off and can be retried or cleaned up. Invalid records fail closed.
    - **Dependencies**: Task: Register and start through the login supervisor.
  - [ ] **Task: Add manual replacement commands**
    - **Description**: Implement the two fixed `accomplice-mac background-service` commands before GUI initialization using the v1 record and supervisor.
    - **Acceptance criteria**:
      - [ ] Stop works next to a running client, persists the hold, and confirms process exit without unregistering. Racing starts do no service work; reboot leaves the hold intact.
      - [ ] A newer build honors the old v1 hold. Start checks existing registration and waits for authenticated readiness. Neither command clears removal or pending setup, accepts another account, or silently succeeds on failure.
    - **Dependencies**: Task: Persist lifecycle intent and implement removal and setup.
  - [ ] **Task: Add offline background-service Settings controls**
    - **Description**: Wire confirmation, removal retry, explicit setup, and the paused-for-replacement state and copyable recovery command to native lifecycle status.
    - **Acceptance criteria**:
      - [ ] Cancel changes nothing; repeat clicks do not duplicate an operation. Removal results, deletion instructions, and explicit setup stay available offline; failed setup offers retry or removal, and required approval enters the Starting flow.
      - [ ] A held startup or interrupted connection shows Paused and the exact documented start command offline, without automatic registration, supervisor start, or readiness timeout. Retry cannot release the hold. After the explicit command releases it, the open app reconnects without relaunch.
    - **Dependencies**: Task: Persist lifecycle intent and implement removal and setup; Task: Add manual replacement commands.

- [ ] **Story: Set up the pinned model without blocking core work**
  - [ ] **Task: Harden download and verification recovery**
    - **Description**: Add space checks, deterministic retry states, rate sampling, and checksum-gated reuse to the existing downloader.
    - **Acceptance criteria**:
      - [ ] Tests exercise initial, resumed, and full-response space checks, mid-write exhaustion, bad ranges, and corrupt bytes followed by good bytes. Scheduled recovery is `retrying` with the defined reason and no rate.
      - [ ] Restart with a valid file shows `verifying` during its full hash and performs zero fetches. Identity evidence is reused only within the process and invalidated on change.
    - **Dependencies**: #12.
  - [ ] **Task: Expose and display additive model progress**
    - **Description**: Add `detail=progress` to the existing typed status route, SDK, and AI Settings.
    - **Acceptance criteria**:
      - [ ] Default status passes the old strict decoder. Both projections agree on shared fields and runtime or dimension failures; only rate and the low-disk reason differ as specified.
      - [ ] Tests cover selector validation, authorization, and legacy fallback. AI Settings shows progress and accurate retry or failure copy without confusing verified bytes with a serving index.
    - **Dependencies**: Task: Harden download and verification recovery.
  - [ ] **Task: Prove degraded operation and embedding wakeup**
    - **Description**: Test core operation with a stub transfer held before verification and released afterward.
    - **Acceptance criteria**:
      - [ ] Authenticated health, ingestion, and views work while vectors are pending and applicable fallbacks are used.
      - [ ] Verification and runtime acceptance wake eligible work; corrupt bytes and runtime-rejected candidates never serve vectors.
    - **Dependencies**: Task: Expose and display additive model progress.

- [ ] **Story: Verify and document owner installation**
  - [ ] **Task: Add the packaged arm64 CI smoke test**
    - **Description**: Check signatures and boot the final packaged service from an isolated path on native arm64 CI.
    - **Acceptance criteria**:
      - [ ] CI verifies the mounted image and uses bundled Node, temporary paths, and no model network access.
      - [ ] CI proves migration, sqlite-vec, llama/Metal loading without model weights, authenticated readiness, and second-instance exit on the lock.
    - **Dependencies**: Task: Sign the nested code and outer app; Task: Register and start through the login supervisor; Task: Key the unsigned native cache.
  - [ ] **Task: Document installed operation and run the owner acceptance check**
    - **Description**: Update the code map and operating notes, then run the clean install, reboot, replacement, removal, and explicit setup walkthrough with synthetic data.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` records targets, plist, and installed layout. The wiki records build, package, sign, exact maintenance and uninstall commands, paused-state recovery, supported OS minimum, certificate creation/backup/install, Keychain access, dev transition, and optional data deletion.
      - [ ] The implementation PR records approval, normal reboot readiness, verified first download, and old-to-new maintenance handoff. It shows the paused state when opening the replacement before the start command and after reboot, then successful recovery using the displayed command without new Keychain or Login Items prompts.
      - [ ] The PR also records removal surviving reinstall, explicit setup restoring retained data, and final uninstall with no job left.
    - **Dependencies**: Task: Apply Keychain access for signed code; Task: Add offline background-service Settings controls; Task: Add manual replacement commands; Task: Prove degraded operation and embedding wakeup; Task: Add the packaged arm64 CI smoke test.
