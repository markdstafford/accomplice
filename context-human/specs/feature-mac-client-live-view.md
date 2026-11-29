---
created: 2026-11-29
last_updated: 2026-11-29
status: complete
issue: 5
specced_by: autocatalyst
---
# Open the Mac client and render a live view

## Scope change (owner-approved, 2026-11-29)

The following work moved to [markdstafford/accomplice#30](https://github.com/markdstafford/accomplice/issues/30):

- Wire `tauri-plugin-http` as the SDK's fetch, remove `Origin` after header injection, and register the runtime HTTP scope for the exact service port.
- Run the unsigned-bundle transport proof and verify the bundle's live stream (Goal 4).
- Verify that `mac:dev` reaches the scratch view from a stopped agent (the end-to-end portion of Goal 1).
- Run the Mac smoke test and the “Run the native startup and recovery demonstration” task.

The transport proof does not gate this increment. Until #30 lands, the app fails closed and says “This build has no native service transport.”

## What

Open Accomplice on a Mac and see a live list without starting its background service by hand. The window explains when it is waiting for the service or reconnecting. It does not show content it has not yet checked after a disconnect.

This feature proves the experience with a development-only scratch view. You can move selection with the arrow keys and choose how rows animate. Your motion choice is saved with your other settings; the Mac's Reduce Motion preference takes precedence without changing what you saved.

## Why

Opening Accomplice should not require knowing whether its background service is already running. A sleep or restart should not leave the window looking current when it isn't, or flash content that has since been hidden. The scratch view lets contributors verify startup, safe recovery, and live interaction before the app presents real views.

## Personas

- **Priya: product manager** — Wants to open Accomplice and know when the list is current, without managing the service herself.
- **Enzo: engineering manager** — Keeps Accomplice open through interruptions and wants to retain his place in a changing list without distracting motion.
- **Contributor** — Uses the development scratch view and scripts to demonstrate these behaviors on a Mac before real views ship. Priya and Enzo describe the intended experience, not a release of real views in this issue. See the [product personas](../app.md#personas).

## Narratives

### Open the window with the service stopped

A contributor opens the Mac client while the registered service is stopped. The window says “Starting Accomplice…” rather than reporting an error. Once the service is ready and the list is current, the window shows the scratch view and its count.

The contributor creates and reranks items from a script. New rows arrive and existing rows move without a refresh. The contributor selects a row with the keyboard and keeps their place when it moves. Hiding that item removes its title immediately and hands selection to the next remaining row.

### Return to a current list after sleep

Enzo chooses Spring in Appearance and sees that style on the next update. When he turns on Reduce Motion in macOS, updates use a fading accent instead; Appearance still shows Spring.

He wakes his Mac to “Reconnecting…” rather than the previous list. While the client checks what changed, it shows neither cached rows nor their count. Once the check finishes, the current list returns without an animation of old changes, and Enzo can carry on.

## User stories

**Open the window with the service stopped**

- A contributor can open the client without first starting the registered service.
- A contributor can distinguish normal startup from a missing launch agent or a timeout.
- A contributor can see the scratch list only when development fixtures are enabled.
- A contributor can see scripted changes without refreshing the window.
- A contributor can move selection with the arrow keys and keep it on an item that moves.
- A contributor can hide an item and see it disappear immediately.

**Return to a current list after sleep**

- Enzo can choose a motion style from the Mac application's Settings menu.
- Enzo can see his choice take effect immediately and find it again on relaunch.
- Enzo can use Reduce Motion without losing his saved choice.
- Enzo can tell that the app is reconnecting without seeing stale titles or counts.
- Enzo can recover automatically when the service returns, or choose Retry if recovery times out.

## Goals

1. In a logged-in Mac session with the development agent registered but stopped, `pnpm nx run mac:dev` opens a window, shows “Starting Accomplice…”, and reaches the scratch view. Only the supervisor starts the service. **Moved to #30:** the end-to-end `mac:dev` check.
2. With an active local stream, a committed scratch create, title edit, rank change, hide, or restore is reflected in the window within one second. For motion, measure the start of the visible update, not the end of the effect. A withdrawal removes content on receipt, without an exit animation.
3. On sleep/wake or a detected disconnect, hold back rows and counts until safe replay or snapshot recovery completes. A Mac smoke test and a rendered test verify that withdrawn content does not flash on recovery. **Moved to #30:** the Mac smoke test only.
4. All five motion choices persist via the service, and Reduce Motion selects Calm for all five. `pnpm nx run mac:bundle` creates an unsigned `.app` whose live stream works outside the Vite development server. **Moved to #30:** the unsigned bundle's working live stream.

## Non-goals

- Real views, To do and pinned sidebar views, chips, preview, and triage (#21, #22).
- Settings › AI and Settings › Sources › Slack (#7, #8).
- First run (#23), signing, notarization, and installing the app and launch agent together (#24).
- Keyboard workflows beyond list selection and standard behavior of native menus and dialog controls.

## High-level requirements

- The supervisor owns process startup. The service owns view membership, order, permissions, counts, and persisted settings. The client owns presentation, focus, selection, and motion, not judgment.
- The Mac UI calls the service only through the SDK and treats its cache as disposable. The bearer and service data are not persisted by the WebView.
- The native development app and unsigned bundle use the existing per-user development launch agent; neither installs it.

## Related features

Depends on [the Nx scaffold (#1)](feature-nx-monorepo-scaffold.md), uses [per-user boot and configuration (#2)](feature-boot-per-user-service.md), and depends on [the typed contract, SDK, and scratch stream (#4)](feature-typed-contract-sdk-live-view-stream.md). Blocks #7, #8, #17, #21, and #24. If split, deliver the native shell, connection states, and safely reconciled scratch view first; add persisted motion and Appearance second. Neither phase may animate or expose withdrawn content.

## Design spec

### User flows

```mermaid
flowchart TD
  Open[Open Accomplice] --> Check[Check authorized service health]
  Check -->|No answer or first-start secret missing| Start[Show Starting and ask supervisor once]
  Check -->|Service reports starting| Wait[Show Starting and wait]
  Start -->|Registered| Wait
  Start -->|Confirmed absent| Missing[Show Service not installed]
  Check -->|Ready with healthy database| View{Scratch snapshot available?}
  Wait -->|Ready with healthy database| View
  View -->|Not found| Empty[Show No views available]
  View -->|Yes| Sync[Hold content back until caught up]
  Sync --> Live[Show current rows and count]
  Live -->|Sleep or disconnect| Recover[Hide rows and count; show Reconnecting]
  Empty -->|Sleep or detected loss| Recover
  Recover -->|Same service; resume or replace snapshot| Sync
  Recover -->|Service stopped| StartAgain[Ask supervisor once; keep Reconnecting]
  StartAgain -->|Service ready| View
  Check -->|Terminal failure or timeout| Unavailable[Show Service unavailable]
  Wait -->|Timeout or failure| Unavailable
  Recover -->|Timeout or failure| Unavailable
  StartAgain -->|Confirmed absent| Missing
  StartAgain -->|Timeout or failure| Unavailable
  Sync -->|Timeout or failure| Unavailable
  Missing -->|Retry| Check
  Unavailable -->|Retry| Check
```

```mermaid
flowchart LR
  Menu[Settings…] --> Appearance[Appearance: saved motion choice]
  Appearance --> Choose[Choose a style]
  Choose --> Apply[Apply immediately and save]
  Apply -->|Committed| Saved[Keep the choice]
  Apply -->|Failed| Retry[Explain and offer retry]
  Saved --> Effective{macOS Reduce Motion?}
  Effective -->|Yes| Calm[Use Calm without changing saved choice]
  Effective -->|No| Selected[Use selected style]
```

### Window, states, and selection

The native app menu includes About, Settings…, and Quit, with a standard Edit menu. Settings… opens a Radix dialog at Appearance. The window has a sidebar placeholder, a main list area, and a header with the scratch view title and, when safe, its count. There are no placeholder navigation actions or previews. Use Tailwind and Radix defaults as the baseline; this feature does not establish a new design system.

| State | What the window shows |
| --- | --- |
| `connecting` | “Connecting to Accomplice…” on the first check. |
| `starting` | “Starting Accomplice…” while requesting startup or waiting for initial readiness. |
| `ready` | Scratch rows and count after catch-up; “No items yet” with count zero for an empty scratch view. “No views available” without a count if scratch is disabled. |
| `reconnecting` | “Reconnecting…” with no held-back titles, counts, selection details, or exit effects. Also use this message for SDK reconciliation after service readiness. |
| `not-installed` | “Accomplice service isn’t installed.” Offer Retry for after the agent is registered. Do not install it from the window. |
| `unavailable` | “Accomplice service is unavailable.” Offer Retry. Use short, safe guidance for a known setup error, such as denied Keychain access. |

Announce status changes politely to assistive technology. Held-back content is not mounted in the DOM or accessibility tree. The focusable list supports Up/Down without intercepting keys in the dialog or elsewhere. The first arrow key selects the first row for Down or the last row for Up if nothing is selected; navigation stops at the ends. Track selection by item reference, so movement does not change the selected item. If it leaves, choose the next surviving row from its previous position, then the previous surviving row, then none. Keep focus on the list rather than a removed row; if the list is held back, restore list focus only if the user has not moved focus elsewhere.

### Appearance and motion

Show five radio choices, the saved or pending choice, and a short note when macOS overrides it. Keep Apply implicit: selecting a choice changes the effective style immediately. While saving, indicate progress and prevent overlapping writes from this dialog. For a definite failure, restore the last confirmed choice and offer Retry. For an uncertain result, read the current setting when reachable; if the write still needs a retry, keep its original action identity. Do not claim success before confirmation. When there is no connection or the setting cannot be loaded, explain why and disable writes. Restore focus after closing the dialog.

| Style | Enter | Ordinary leave | Move |
| --- | --- | --- | --- |
| Slide (default) | Slide into place | Slide a blank row outline out | Slide to the new position |
| Spring | Spring into place | Spring a blank row outline out | Spring to the new position |
| Crossfade in place | Fade in at the final position | Fade an outline in place out | Fade between positions, without translation |
| Highlight then move | Accent the incoming slot, then reveal the row | Accent the slot, then close it | Accent the old position, then move the row |
| Calm | Fade an accent at the final position | Fade an accent where the row left | Switch positions immediately and fade an accent |

Ordinary exits can animate only a content-free, non-interactive placeholder. Withdrawals remove the row, its data, and any associated effect at once; no ghost of the item remains. Do not animate initial load, replay, or snapshot replacement. Cancel active moving effects if Reduce Motion turns on or the list is held back. Under Reduce Motion there is no translation, spring, or animated layout; only the fading accent remains.

### Visual reference

```text
Accomplice
┌──────────────┬────────────────────────────┐
│              │ Scratch view           2  │
│   sidebar    │ First                      │
│ placeholder  │ Second   ← selected        │
└──────────────┴────────────────────────────┘
```

During startup or recovery the main pane contains only the appropriate status and, where applicable, Retry. Do not leave the header count visible behind a status overlay.

## Tech spec

### Introduction and overview

[ADR-010](../adrs/adr-010-client-stack.md) defines the client split, [ADR-003](../adrs/adr-003-service-topology.md) defines supervision, [ADR-004](../adrs/adr-004-persistence.md) defines storage, and [ADR-005](../adrs/adr-005-api-and-live-updates.md) and the [technical overview](../spec.md#the-api-and-live-updates) define authorization, actions, and safe resume. The [views concept](../concepts/views.md) defines motion and selection. The scaffold already has the Tauri entry point, Vite/Tailwind, a placeholder React app, and a native bundle target. The service and SDK already implement health, namespaced configuration, and single-view recovery. The service storage and live-stream wiki notes document those contracts; this feature does not introduce a new database schema or API protocol.

A *marker* is an opaque service token for a committed stream position. *Holdback* means the UI renders none of the cached data until the SDK has safely caught up. *SSE* means server-sent events, the HTTP stream used by the SDK.

### System design and architecture

```mermaid
flowchart LR
  UI[React: connection, list, selection, Appearance] --> Query[TanStack Query: view and settings cache]
  UI --> SDK[SDK and typed contract]
  SDK --> Plugin[Tauri HTTP fetch]
  Plugin --> Service[Loopback service: health, snapshot, SSE, config]
  Service --> Store[(Per-user SQLite)]
  UI --> Shell[Rust: connection info, menu, power events, start]
  Shell --> Keychain[Login Keychain]
  Shell --> Agent[Per-user launch agent]
  Agent --> Service
```

```mermaid
sequenceDiagram
  participant UI as React client
  participant R as Rust shell
  participant L as launchd
  participant S as SDK and service
  UI->>R: connection_info
  UI->>S: Authorized health if bearer exists
  Note over UI: Show Starting Accomplice… if not answering
  UI->>R: start_service
  R->>L: kickstart GUI target without -k
  L->>S: Start registered process
  loop Bounded backoff
    UI->>R: Re-read Keychain if needed
    UI->>S: Authorized health
  end
  UI->>S: Scratch snapshot
  UI->>S: Open SSE after snapshot marker
  S-->>UI: Withdrawals, ordered changes, caught-up
  Note over UI: Commit catch-up and reveal current list
```

### Detailed design

#### Native shell and transport

- Generate Rust and TypeScript constants from one checked-in configuration source for the IPv4 loopback host, default port `43127`, development label `com.accomplice.service.dev`, and the Keychain service/account pair. Consume them in the service settings, launch-agent writer, Keychain adapter, and shell. No client TypeScript dependency on service packages. At app startup resolve `ACCOMPLICE_PORT` with the same decimal `1..65535` validation as the service. For the supervised setup, read the installed agent plist's captured override so a Finder launch agrees with launchd even without the installer's environment. Reject invalid settings or a conflicting explicit override rather than guessing. If there is no installed plist, use the explicit override or the shared default. Use the resulting origin for the life of the window; reopen after changing the installed port.
- Expose two parameterless commands to the main window. `connection_info` returns `{ baseUrl, secret: string | null }`; read only the existing generic-password item `com.accomplice.service` / `local-access`. Only item-not-found returns null. Locked, denied, or invalid reads are typed failures, not missing credentials. Use Security.framework, allow normal narrowly scoped macOS authorization if required, and verify that the unsigned app reads the service-created item in a disposable GUI account. Do not copy or rotate the item, weaken its ACL to allow all applications, or add a plaintext fallback. Keep OS calls off the UI thread and abstract them behind test traits.
- `start_service` calls `/bin/launchctl` with `kickstart` and `gui/<uid>/<label>` as separate arguments, without `-k`, a shell, or caller-supplied arguments. Return `not-installed` only for verified missing registration; map other failures and deadlines to a separate typed error. Coalesce overlapping start requests. Do not bootstrap, kill, or spawn the service from the shell. Quit closes the app and stream, not the service.
- Use Tauri's HTTP plugin as the SDK's injected `fetch`. The service rejects any `Origin` header, including an empty one, and the plugin can add the WebView's origin after the JavaScript adapter runs. Discard caller-supplied `Origin` and remove the header in the native plugin request path **after** automatic header injection and **before** sending the request. Verify the pinned plugin's handling; use its `unsafe-headers` feature only if needed and do not treat that feature alone as proof of removal. If there is no suitable post-injection hook, make a small pinned plugin patch at that point and test the final outbound header set. Do not allow arbitrary header overrides: preserve the SDK's authorization, content type, and action identity headers, and leave `Host` to the native HTTP client. Preserve the service's bearer, peer, Host, and Origin guards; do not add CORS.
- Use Tauri's runtime capability API to register the plugin's URL scope during native setup, after resolving the port and before the main WebView can issue IPC calls. Grant only that window the necessary HTTP plugin commands for the exact `http://127.0.0.1:<resolved-port>` origin, across its API paths. Do not grant HTTP access in a static capability or use a wildcard port, host, or scheme. The packaged WebView's static CSP `connect-src` allows only the platform's required Tauri IPC endpoints, not the service origin: service traffic goes through native HTTP, not WebView fetch. Serve dev assets from the fixed local Vite server, with HMR disabled so no additional `connect-src` destination is needed. Reject redirects and proxies for service traffic. If scope setup fails, do not start networking or broaden the allowlist.
- Gate further client work on the unsigned bundle proof. For a service on a nondefault port, assert at service ingress that authorized `/health` and `/v1/stream` contain no `Origin` header and each returns `200`, not `403`. Record only whether the header was present, not request headers or the bearer. Show that a scratch frame arrives while the response remains open and that abort closes the stream. Exercise a request directly through the plugin to a listening test server on a different loopback port, without the real bearer, to prove the native capability rejects it before that server receives anything. Verify that direct WebView fetch to the service is blocked by CSP. Record the pinned plugin version, header handling, scope, and evidence in `context-agent/decisions/client-transport.md`. If the plugin cannot meet these checks, record the blocker and bring a revised transport decision back for review before building on it; do not soften the checks.

#### Connection controller (`apps/mac/src/connection/`)

Keep one active SDK client per validated origin and bearer; replace it only if credentials change. No requests without a bearer. Bound startup or recovery to 30 seconds per attempt, including snapshot/catch-up for the scratch list, with per-call deadlines capped by the remaining budget. Begin polling at 100 ms and double to a 2 s cap. Use cancelable timers, abort pending requests, and ignore late work from superseded attempts or a closed window.

| Trigger | Transition and side effect |
| --- | --- |
| Open or Retry | Enter `connecting`, obtain connection info, and check health if authorized. Retry uses a fresh budget and cancels the previous attempt. After a prior live session, keep rows and counts withheld. |
| Initial request has no answer, or the bearer is not created yet | Enter `starting`, paint the message, then request one non-forcing kickstart per attempt. Re-read the missing bearer while polling. An already-running agent is not restarted. |
| Health answers `starting` | Wait and back off; show `starting` on initial launch or keep `reconnecting` during recovery. Do not kickstart an answering service. |
| Health answers `ready` with database `ok` | Establish or resume the live view. The controller can mark transport `ready`; the list still gates rendering separately on SDK `live`. `ready` with database `unavailable` is not usable and keeps waiting within the budget. |
| Registration verified absent | Enter `not-installed`. An authorized answering service does not need a registered agent to render. |
| Loss, including sleep/wake | Enter `reconnecting` before exposing data. Use native Mac sleep/wake notifications to gate content and force a resume on wake even if the prior socket appears open. On socket failure or SDK holdback, poll health within the same recovery attempt. If the service stops answering, kickstart once and keep the reconnecting message. Use a bounded health check while visible when there is no scratch stream. |
| `401 unauthorized` | Re-read Keychain and retry with a changed bearer; replace the SDK and invalidate old view state if it changes. An unchanged rejected bearer reaches `unavailable`. Do not kickstart on an auth rejection. |
| `403 forbidden` or other terminal failure | Enter `unavailable` and stop automatic work until Retry. Do not treat a forbidden response as no answer, re-read the bearer for it, or kickstart. Malformed replies, denied Keychain access, and an expired budget also reach `unavailable`. |

The SDK owns normal SSE backoff and marker acknowledgment. Do not create a parallel stream retry loop. For a forced resume close the old handle before opening a new one at its last acknowledged marker. Close and discard old view state on a credential change or view disposal. A half-open connection while awake uses the SDK watchdog; wake must not wait for it.

#### Live view and query cache (`apps/mac/src/live/`)

1. `useLiveView(viewId)` fetches `getViewSnapshot` through the SDK and installs rows, count, and marker in an in-memory TanStack Query entry keyed by service session and view ID. For `scratch`, only a typed snapshot `not_found` means the fixture view is absent; show the empty shell and open no stream. Other failures enter the connection recovery path. Disable independent query refetches for live rows so a stale response cannot overwrite a stream commit.
2. Call `openViewStream` with that single view and snapshot marker. Keep the last acknowledged cache and the current batch's working state in the query cache. Apply ordinary frames to working state and publish them together at `caught-up`. Start a new attempt from the last acknowledged cache if the connection drops mid-batch, without restoring any purged data. Acknowledge `caught-up` only after the cache commit succeeds. Do not advance the checkpoint on ordinary frames, early withdrawals, or heartbeats. Fence callbacks by session and subscription so late snapshots and frames cannot update a new view.
3. `applyViewEvent(state, event)` is pure. Key rows by `(kind, id)`. `entered` upserts the full row and placement; `left` removes membership; `moved` changes placement and merges supplied fields; `property` merges fields only for an existing row; `count` assigns the absolute value. Keep the service's order, not arrival order or client judgment. Scratch replay can supply several placements from the same final projection: for scratch, use its service-supplied rank and ID tie-break to materialize order at commit, and verify it against the service snapshot. Do not make that comparator a generic view rule. Process ordinary frames in delivered position order, allow distinct frames sharing a position, and suppress repeats within a batch by event identity. Do not append duplicate rows or increment counts on replay.
4. Process `withdrawn` on arrival before ordinary updates. Remove the referenced items from the visible cache, acknowledged base, working batch, and any item-derived cache or effect, even if the refs are outside the active view. Mask a count that could still include a withdrawal until an authoritative count or completed batch is applied. Never use the withdrawal's position as a global watermark: a lower-position ordinary frame for a different item can legitimately follow. Ignore non-enter updates for a withdrawn item; only a newer authorized `entered` or a replacement snapshot restores it. Reset batch deduplication on resumed replay so a repeated withdrawal is harmless and a legitimate re-entry can be reapplied. Control frames do not mutate row content.
5. Gate rendering on both healthy connection and the SDK's `heldBack: false`. During `connecting`/`reconciling`/`snapshot-required` SDK states, withhold titles and counts, and clear any animations that could reveal old state. On `snapshot-required`, invalidate unreconciled cached data. Consume the SDK's `replacementSnapshot` in its next reconciliation state, replace the cache atomically, and wait for the SDK's next `live` notification. Do not issue a second snapshot request from the hook. Keep selection as a content-free local reference; resolve it against the reconciled rows before rendering.

#### Service-backed motion (`apps/mac/src/motion/`)

Export a strict motion enum and default from `packages/contract`. Register `ui` in both service compositions with `motion` as its only accepted key for now. Reuse `config_records` with namespace `ui`, key `motion`, and a JSON string value of `slide`, `spring`, `crossfade`, `highlight-then-move`, or `calm`. An absent record means `slide`; no migration, seed row, or backfill. Validate the namespace key and enum in the trusted writer path before a write. Do not relax other namespaces' validation.

- Read with SDK `listConfig` (`GET /v1/config/ui`): `200` with the existing records envelope. Treat a missing motion record as the default, not an error. An unsupported namespace (`404 unknown_namespace`) disables Appearance writes and does not block the live view.
- Save with SDK `putConfig` (`PUT /v1/config/ui/motion`, body `{ value: <motion> }`): `200` returns the committed record and revision. Keep one idempotency identity per intended choice and reuse it for network and user retries of that choice. Invalid key or value returns `400 invalid_config`; invalid envelope returns the existing `400 invalid_request` or size error; auth, readiness, and receipt conflicts retain the catalog's existing typed behavior (`401`/`403`, `503`, `409`). The same action does not bump the revision twice. No new endpoint or wire format.
- Load on client session start; refresh on reconnect and when opening Appearance so another client can read the same persisted choice. This does not add a settings stream. Confirm or roll back the optimistic style according to the save outcome, and avoid overwriting a pending choice with a late read. Derive the effective style from the preference and a live `prefers-reduced-motion` subscription. The motion module decorates committed visual changes; it never controls whether a row is allowed to render.

### Security, privacy, and compliance

Keep the local bearer in Keychain and transient Rust/SDK memory only; never put it in URLs, process arguments, environment, settings, WebView storage, the query cache, or logs. Return it only to the trusted main window over parameterless native IPC. Do not load remote pages or grant generic shell or keychain permissions. Treat service titles as plain text. Do not persist view data or include content in diagnostics. Test that holdback and withdrawal affect both visible markup and accessibility, not merely styling. Use synthetic scratch data and a disposable account for native tests; do not use or commit Slack data.

### Observability

Log only bounded, structured state or failure codes: start requested, agent absent, readiness elapsed time, reconnect, resnapshot reason, and deadline exceeded. Keep successful retries quiet and never log headers, credentials, markers, row data, native stderr, or request bodies. Capture startup and stream update timings locally during verification; no telemetry or alerting in this feature.

### Testing plan

- **Rust:** fake Keychain, settings, and `launchctl` behind traits. Test argument construction, default and override agreement, missing versus denied reads, absent agent versus other OS failures, and no forced restart. Test the native outbound header handling with and without a supplied `Origin`, including the plugin's default injection path. Keep `cargo test --locked` in the scaffolded `@accomplice/mac:rust-check` path.
- **Vitest:** fake the SDK, native commands, clock, and sleep/wake events. Cover all controller transitions, timeout/Retry, single kickstart, forbidden replies without retry or kickstart, service stopping while open, stale callbacks, and cleanup. Exercise each stream frame, duplicate and off-view withdrawals, out-of-order withdrawal prefixes, same-position frames, partial batch replay with re-entry, replaying events twice, and replacement snapshot. Assert DOM holdback including count and effects, fixture-off empty state, arrow navigation and selection fallback, all ten motion-setting/Reduce Motion combinations, runtime preference changes, and save failure handling.
- **Service integration:** cover `ui` in both compositions, default on an absent record, all valid values, invalid key/value and auth, same-identity replay without a second revision, and persistence across restart. Keep the existing Origin rejection under test. Verify contract compatibility and run layer boundary tests.
- **Mac smoke test:** in a disposable login, install the development agent with fixtures enabled and Keychain mode, gracefully stop the service while leaving it registered, and run `pnpm nx run mac:dev`. Run the unsigned-bundle transport proof on a nondefault port, including ingress header absence, `200` for both authorized requests, incremental SSE and cancellation, denial of a different loopback port, and CSP blocking direct WebView fetch. Use the existing scratch mutator for create, title, rank, hide, and restore. Compare settled order and count with the snapshot and measure the one-second target. Stop the service while open and sleep/wake; check no stale content, safe replay, and recovery from a forced resnapshot. Check absent agent, Retry, fixtures off, menus, and setting persistence. Include a PR checklist for enter, ordinary leave, move, and Reduce Motion across the five styles. Scratch hide emits `withdrawn`, not `left`; use synthetic contract events in a test harness for ordinary departures rather than weakening hide or adding a production route.

### Alternatives considered

- **WebView fetch with exact-origin CORS:** fewer native transport dependencies, but requires changing the service's current Origin rejection and handling platform-specific WebView origin and preflights. Choose the plugin with native Origin removal and an exact runtime capability; the bundle proof must pass before relying on it. CORS is not an automatic fallback.
- **Snapshot on every reconnect:** simpler cache code, but skips the already implemented safe-resume path. Resume from the acknowledged marker and replace the snapshot only when required or when service identity changes.
- **Store motion only on the Mac:** simpler settings plumbing, but the choice would not follow the user. Reuse service configuration and let Reduce Motion override presentation locally.

### Risks

- **Native streaming, scoping, and Keychain authorization:** prove early in a built app with a real service-created item and nondefault port. Automatic Origin injection, buffered SSE, access to another port, or failed Keychain authorization are acceptance failures, not reasons to relax service guards or WebView policy.
- **Stale data on wake or during animation:** test the first rendered recovery frame, partial replay, and a withdrawal during an ordinary exit. Never bring back removed content to complete an effect or rebuild a replay base.
- **Incorrect order after replay:** use multi-item rank edits and hide/restore, then compare full rows, order, and count with a fresh snapshot. Do not infer correctness from a single move.

## Task list

- [ ] **Story: Open the Mac app through the existing per-user supervisor**
  - [ ] **Task: Share connection settings and implement native commands**
    - **Description**: Wire shared constants and validated port discovery into the service and Rust shell. Add Keychain and launchctl adapters for the two commands.
    - **Acceptance criteria**:
      - [ ] Native tests cover default, installed override, conflicting or invalid override, and the exact Keychain identity and fixed `kickstart gui/<uid>/<label>` arguments.
      - [ ] A missing item returns null; denial is distinct. A missing registration returns `not-installed`; other launchctl failures are distinct. No command spawns the service or forces a restart.
    - **Dependencies**: #1 scaffold and #2 per-user service.
  - [ ] **Task: Wire the window, menus, SDK transport, and Nx entry points** — **Moved to #30:** plugin wiring, post-injection Origin removal, runtime exact-port scope, and bundle proof only.
    - **Description**: Add the native menu bridge and `mac:dev` and `mac:bundle` entry points. Preserve the scoped Nx targets. Register exact-port plugin access at runtime, make the WebView's connection policy IPC-only, and sanitize the native request after plugin header injection.
    - **Acceptance criteria**:
      - [ ] About, Settings…, Quit, and standard Edit entries work; native Quit leaves the service running.
      - [ ] The Mac UI imports only contract and SDK from the repository, and boundary tests pass.
      - [ ] **Moved to #30:** On an overridden port, the unsigned app's authorized `/health` and `/v1/stream` each reach service ingress without an `Origin` header and return `200`, not `403`. A scratch event arrives before the stream closes, and abort closes it.
      - [ ] A direct plugin call in the bundle to a listening server on another loopback port is denied before sending, even without the SDK wrapper. No static broad HTTP permission or wildcard exists, and CSP blocks direct WebView fetch to the service while permitting Tauri IPC. **Moved to #30:** the end-to-end bundle checks only.
      - [ ] **Moved to #30:** `context-agent/decisions/client-transport.md` records the pinned version, header handling, runtime scope, and proof. If any transport check fails, record the blocker for review before dependent work; do not widen the scope or change the service guard.
    - **Dependencies**: Task: Share connection settings and implement native commands; #4 SDK and stream.
  - [ ] **Task: Implement startup and recovery states**
    - **Description**: Add the connection controller, native sleep/wake bridge, calm status screen, and Retry path.
    - **Acceptance criteria**:
      - [ ] Vitest with fake commands, SDK, and clock covers every transition in the connection table, including a starting response, first-start secret creation, stopped service, forbidden response, missing agent, timeout, and successful Retry.
      - [ ] A stopped registered service displays “Starting Accomplice…” before waiting for readiness; recovery displays “Reconnecting…” and attempts at most one non-forcing kickstart per attempt. **Moved to #30:** verification with a real registered agent only.
    - **Dependencies**: Task: Wire the window, menus, SDK transport, and Nx entry points.
- [ ] **Story: Render only current scratch content**
  - [ ] **Task: Implement and test the pure view reducer**
    - **Description**: Implement ordered ordinary changes, immediate reference-based purge, batch deduplication, and scratch ordering from the contract data.
    - **Acceptance criteria**:
      - [ ] Vitest covers each frame, a withdrawal outside the view, duplicate withdrawal on resume, re-entry, and unchanged final state when replaying the same events twice.
      - [ ] Tests cover an early withdrawal before a lower-position change, multiple frames sharing a position, and multiple moves yielding the same order and count as the service snapshot.
    - **Dependencies**: #4 contract and scratch stream.
  - [ ] **Task: Connect the live hook to TanStack Query**
    - **Description**: Install snapshots, apply stream batches, handle holdback and invalidation, and coordinate marker recovery and cancellation with the SDK.
    - **Acceptance criteria**:
      - [ ] Tests show snapshot-to-stream catch-up, partial replay from the last acknowledged marker without restoring purged content, and SDK snapshot replacement without a second client fetch.
      - [ ] Render tests find no held-back row title, count, or effect during reconciliation or recovery. Stale callbacks from a disposed stream cannot alter the cache.
    - **Dependencies**: Task: Implement and test the pure view reducer; Task: Implement startup and recovery states.
  - [ ] **Task: Build the scratch list and selection**
    - **Description**: Render titles and count beside the sidebar placeholder. Add local selection, focus behavior, and the fixture-off state.
    - **Acceptance criteria**:
      - [ ] Tests distinguish fixture-off from an empty scratch view and verify arrow navigation, selection on moves, and next/previous/none fallback on leave or withdrawal.
      - [ ] Scripted local mutations visibly update within one second; hide removes the item immediately with no exit effect. **Moved to #30:** measurement with the native app and local service only.
    - **Dependencies**: Task: Connect the live hook to TanStack Query.
- [ ] **Story: Save and apply the global motion preference**
  - [ ] **Task: Add the service motion setting**
    - **Description**: Share the enum and default, register `ui` in both compositions, and enforce the record key and value through the existing action writer.
    - **Acceptance criteria**:
      - [ ] Tests prove absent-record default, every valid value, invalid key/value with no write, same-identity replay with one revision, and persistence across a service restart.
      - [ ] Existing authentication and contract compatibility checks pass; no migration or new route is needed.
    - **Dependencies**: #2 configuration records and #4 idempotent actions.
  - [ ] **Task: Add Appearance and SDK-backed save states**
    - **Description**: Open the Radix dialog from Settings…, load the saved value, and apply and save selections with stable action identities.
    - **Acceptance criteria**:
      - [ ] Tests cover menu opening, immediate local application, saved value after relaunch, unsupported service, failed save, and safe retry after an uncertain result.
      - [ ] Reduce Motion is explained without changing the saved radio choice; dialog dismissal restores focus.
    - **Dependencies**: Task: Add the service motion setting; Task: Wire the window, menus, SDK transport, and Nx entry points; Task: Implement startup and recovery states.
  - [ ] **Task: Implement five row motion styles**
    - **Description**: Apply the motion matrix to committed list changes, subscribe to Reduce Motion, and cancel effects on withdrawal or holdback.
    - **Acceptance criteria**:
      - [ ] Vitest covers all five styles with Reduce Motion both on and off, runtime preference changes, withdrawal during an effect, and no animation during catch-up or replacement.
      - [ ] **Moved to #30:** Manual PR checklist verifies each style's enter, ordinary leave, and move behaviors, plus immediate hide and no movement under Reduce Motion.
    - **Dependencies**: Task: Build the scratch list and selection; Task: Add Appearance and SDK-backed save states.
- [ ] **Story: Verify and document the native client**
  - [ ] **Task: Run the native startup and recovery demonstration** — **Moved to #30**.
    - **Description**: Run the Mac smoke plan against the dev app and unsigned bundle with disposable data, and record outcomes without credentials or item content.
    - **Acceptance criteria**:
      - [ ] **Moved to #30:** A registered stopped agent starts through launchctl; connect, edit, hide, sleep/wake, stopped-service recovery, forced resnapshot, missing-agent Retry, and fixtures-off checks pass.
      - [ ] Vitest and `cargo test --locked` pass, the `mac:dev` command opens the app, and `mac:bundle` produces an unsigned `.app` that passes the transport proof. **Moved to #30:** the native dev and bundle checks only.
    - **Dependencies**: Task: Build the scratch list and selection; Task: Implement five row motion styles for the full feature. The startup and live-view subset can be verified before the motion split.
  - [ ] **Task: Update agent documentation**
    - **Description**: Document native discovery, dev/test/bundle and fixture commands, cache ownership and recovery, and motion wiring in the agent wiki.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` locates the Rust commands, connection controller, live hook and reducer, and motion module, and explains how the client finds the service.
      - [ ] `context-agent/wiki/commands.md` includes verified client dev, test, and bundle commands and the existing disposable-agent setup. The storage and live-stream notes describe the `ui.motion` record and client holdback rules. **Moved to #30:** documenting verification of the native dev and bundle commands only.
    - **Dependencies**: Task: Run the native startup and recovery demonstration.
