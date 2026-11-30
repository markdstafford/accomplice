---
created: 2026-11-30
last_updated: 2026-11-30
status: complete
issue: 30
specced_by: autocatalyst
---
# Wire and prove the Mac client’s native HTTP transport

## What

The Mac client connects to its local Accomplice service when launched in development or from a built, unsigned app. The existing scratch view shows live changes without a refresh and returns to a current list after a service interruption or Mac sleep.

## Why

The [Mac live-view feature (#5)](feature-mac-client-live-view.md#scope-change-owner-approved-2026-11-29) built the client against an injected transport. Those tests verify how the client handles responses, but they cannot show that the packaged app can read its service credential, connect on the installed port, or receive and cancel a live stream. #30 closes that gap without weakening the service’s checks. #24 depends on this proof before packaging the app for distribution.

## Personas

- **Priya: product manager** — Opens Accomplice without managing the background service and can tell when the list is current.
- **Enzo: engineering manager** — Returns to a current list after sleep and keeps his saved motion choice. See the [product personas](../app.md#personas).
- **Contributor, with the project owner** — Verifies these behaviors with synthetic scratch data in a disposable macOS login. This is not a release of real views.

## Narratives

### Open the built app against a stopped service

A contributor opens the built app without Vite running. The development agent is registered but stopped. The window shows that Accomplice is starting; the supervisor starts the service, and the scratch list appears once it is current.

The contributor changes a scratch item and sees the update in the open window without refreshing. They verify that the app connects only to the service’s configured port and closes its live stream when it no longer needs it.

### Return to a current list after sleep

Enzo saves Spring in Appearance and leaves the app open. When he wakes his Mac after a service interruption, the window shows that it is reconnecting without showing old titles or counts. When recovery completes, the list reflects the service’s current state, including items hidden during the interruption.

When Enzo turns on Reduce Motion, future updates use Calm. Appearance still shows Spring as his saved choice, including after he reopens the app.

## User stories

**Open the built app against a stopped service**

- A contributor can open the client against a registered, stopped service without starting it by hand.
- A contributor can distinguish a missing agent from normal startup and recover with Retry once the agent is available.
- A contributor can see scratch edits and list changes without refreshing.
- A contributor can verify the packaged app’s connection boundaries and stream cancellation without exposing credentials.

**Return to a current list after sleep**

- Enzo can tell the app is reconnecting without seeing stale content.
- Enzo can resume after safe replay or a fresh snapshot when replay is unavailable.
- Enzo can keep his saved motion preference while macOS Reduce Motion takes precedence.

## Goals

- In the unsigned bundle on a nondefault service port, authorized `GET /health` and `GET /v1/stream` each return `200` with `Origin` absent at service ingress. A scratch frame arrives on the still-open stream, and abort closes it.
- The main window’s native HTTP capability rejects a direct plugin request to a listening server on another loopback port before it receives a connection or request. The WebView’s own fetch is blocked by Content Security Policy (CSP), while Tauri inter-process communication (IPC) still works.
- The [#5 Mac smoke test](feature-mac-client-live-view.md#testing-plan) passes in both `mac:dev` and the unsigned bundle. Each committed scratch mutation appears within one second while live, and no stale titles or counts appear during recovery.
- Record the resolved plugin versions, transport controls, and observed results in the [client transport decision](../../context-agent/decisions/client-transport.md). Distinguish executed checks from checks that were blocked or not run.

## Non-goals

- Signing, notarizing, installing, or updating the app (#24). Installing the existing development launch agent in a disposable login is test setup, not product installation.
- Changing bearer, peer, `Host`, or `Origin` guards, or adding Cross-Origin Resource Sharing (CORS).
- Changing the SDK protocol, data model, view and selection behavior, or Appearance design. No browser networking fallback, new production proof controls, or new service routes.

## Design spec

### User flow

```mermaid
flowchart TD
  Open[Open Accomplice] --> Resolve{Service port resolves?}
  Resolve -->|No| Unavailable[Open the window without HTTP access and show the existing unavailable state]
  Resolve -->|Yes| Scope{Runtime capability registers?}
  Scope -->|No| Exit[Exit with a diagnostic code and no window]
  Scope -->|Yes| Health[Open the window and check service health]
  Health -->|Ready| Current[Show the current Scratch view or the empty shell with fixtures off]
  Health -->|Registered but stopped| Starting[Show Starting Accomplice and ask the supervisor to start it]
  Starting --> Health
  Health -->|Missing agent or terminal failure| Retry[Show existing guidance and Retry]
  Retry --> Health
  Current -->|Sleep or disconnect| Hold[Show Reconnecting and withhold titles and counts]
  Hold -->|Safe replay or replacement snapshot completes| Current
  Hold -->|Recovery fails| Retry
```

The existing window, status messages, list and keyboard selection, native menus, and Appearance dialog from [#5](feature-mac-client-live-view.md#design-spec) remain the visual reference. No new components or controls are needed. If the local port settings are invalid or conflicting, the window still opens and shows the existing unavailable state and Retry. Retry cannot change the origin resolved at launch; correct the settings and relaunch. If an origin resolves but the capability cannot be registered, the app exits before showing a window or alert. That failure has no in-window Retry.

## Tech spec

### Introduction and overview

Depends on #5’s native shell, injected SDK `fetch`, connection controller, and scratch view. [ADR-010](../adrs/adr-010-client-stack.md) defines the Tauri client and SDK boundary; [ADR-003](../adrs/adr-003-service-topology.md) defines per-user supervision; [ADR-005](../adrs/adr-005-api-and-live-updates.md) defines authorized requests, action identity, and live updates. The [views concept](../concepts/views.md), [service storage notes](../../context-agent/wiki/service-storage.md), and [live-stream notes](../../context-agent/wiki/live-stream.md) remain authoritative for their existing behavior. No data migration or API change is needed. SSE means server-sent events, the open HTTP response the SDK reads incrementally. “Unsigned bundle” means the existing `mac:bundle` output without Developer ID signing; the linker’s ad-hoc signature may remain.

### System design and architecture

```mermaid
sequenceDiagram
  participant R as Rust shell
  participant W as Main WebView and SDK
  participant P as Tauri HTTP plugin
  participant S as Guarded loopback service
  R->>R: Resolve service port and register main-window HTTP capability
  R->>W: Create window after successful registration
  W->>R: Request existing connection info over IPC
  W->>P: Send SDK fetch over IPC
  P->>P: Check scope, sanitize final headers, disable redirects and proxies
  P->>S: Authorized health, snapshot, or stream request
  S-->>P: Response status and body chunks
  P-->>W: Deliver chunks without buffering the whole response
  W->>P: Abort active stream
  P->>S: Close the active response
```

The sequence shows the connected path. `apps/mac/src/main.tsx` supplies the adapter to `App`; the existing controller supplies it to the SDK for REST and SSE. `apps/mac/src-tauri/src/main.rs` registers the plugin and, when service discovery returns an origin, installs the scoped capability before building the main window. The service stays under launchd, behind its existing guards. The adapter does not own startup, retry, stream parsing, or snapshot recovery.

### Detailed design

1. **Pin and inspect the plugin.** On a registry-enabled Mac, select compatible exact versions of the Rust `tauri-plugin-http` crate and `@tauri-apps/plugin-http`, with the existing Tauri and CLI pins. Record the pins in the manifests and `Cargo.lock`/`pnpm-lock.yaml`. Inspect the pinned implementation for header injection, capability matching, redirect and proxy options, streaming, and cancellation. Use a supported native post-injection hook if present; otherwise carry a minimal reproducible patch against the exact pinned source. If `unsafe-headers` is needed, document why; enabling it is not a substitute for sanitizing the native request.
2. **Keep the SDK fetch contract.** Preserve method, body, authorized headers, response status, incremental response body, and `AbortSignal`, including abort before headers and during a pending body read. Disable redirect following and proxy use, including system or environment proxy defaults, in the native client. Do not rely on the SDK’s JavaScript redirect option or on callers choosing safe options. Both `mac:dev` and the normal bundle always inject the plugin adapter through `main.tsx`. Keep the controller’s no-fetch branch as a fail-closed guard for a composition that omits the adapter, not as a normal startup path or fallback. Do not fall back to `globalThis.fetch` or add a second retry loop.
3. **Sanitize after header injection.** At the native request-building point after automatic header injection and before sending, remove every `Origin` value regardless of casing, including empty or caller-supplied values. Do not honor caller overrides for `Host`; let the native client derive it from the target. Preserve `Authorization`, `Content-Type`, and `Idempotency-Key` when the SDK supplied them. The Rust tests must exercise the pinned plugin’s actual build path, including default injection, not only a standalone header helper. If the tests live in patched dependency source, explicitly run them from the native check path; the app’s Cargo test alone does not run dependency unit tests.
4. **Register one runtime origin when available.** Reuse `Connection::discover` and its stored resolution result from the installed agent plist, explicit `ACCOMPLICE_PORT`, and shared fallback. If resolution returns an error, register no HTTP capability and still create the main window. `connection_info` and `start_service` retain their existing typed settings errors and return before reading Keychain or calling launchd. The controller shows the existing unavailable state without sending HTTP. If resolution succeeds, use that same IPv4 origin for connection info and the runtime capability. Match only `http://127.0.0.1:<resolved-port>` across its API paths, with no wildcard scheme, host, or port. Match effective ports correctly when `:80` normalizes to an omitted HTTP port. Grant only the plugin commands needed for request, body, and cancellation to the local `main` window. Keep static capabilities free of HTTP grants. If registration fails, emit the fixed diagnostic and exit before `WebviewWindowBuilder` creates the window. Do not read credentials, kickstart the service, issue HTTP, or retry with a broader capability.
5. **Keep WebView connections IPC-only.** Retain `connect-src ipc://localhost` in `apps/mac/src-tauri/tauri.conf.json` and the matching CSP served by Vite. Keep HMR disabled and preserve the existing navigation and new-window restrictions. Do not add the service, the Vite origin, or another network destination to `connect-src`.

### Security, privacy, and compliance

Keep the service’s bearer, IPv4 peer, `Host`, and `Origin` guards unchanged. The service must still reject even an empty `Origin`; the native transport sends no such header. Read the service-created item using the existing Keychain command and normal per-item authorization. Do not copy or rotate the credential to make the proof pass, widen Keychain access, or add a plaintext fallback. Keep the bearer in transient native and SDK memory only. Use synthetic scratch data and a disposable Mac login; do not collect or commit user content, Slack data, or credentials.

### Observability

Keep existing bounded client diagnostics. If runtime capability registration fails, write exactly one diagnostic line, `native-http-capability-registration-failed`, to stderr and exit with status `1`. Do not print raw errors or configuration. A Finder launch shows no Accomplice window or alert; for diagnosis, run the bundle’s executable directly from a terminal to capture stderr and the exit status. Document this in the commands wiki.

For the ingress proof, record the endpoint label, HTTP status, and `Origin` presence boolean only; do not dump header names or values, the bearer, query strings, markers, or request and response bodies. Record closure and listener counts, CSP outcome, and bounded smoke timings separately. No new production telemetry or permanent proof endpoint.

### Testing plan

#### Automated transport and regression checks

- Exercise the native request builder with no supplied `Origin` while the plugin’s default injection path runs, and with supplied `Origin` values that include mixed-case names and an empty value. Verify the final request has no `Origin`, keeps the expected synthetic SDK headers, and derives `Host` from its target. Verify a redirect is not followed and a configured proxy is not contacted, using isolated test destinations and no real bearer.
- Check the effective runtime scope for the resolved origin and multiple API paths, including the effective HTTP default port. Verify rejection of another port, a different scheme or host, and a non-main window.
- Test the two startup failures separately. With invalid or conflicting settings, assert no HTTP capability is registered, the main window opens, `connection_info` returns the existing typed error, and the client shows its existing unavailable state with no credential read, kickstart, or HTTP request. With valid settings and a forced registration error, capture the native startup result and assert the fixed stderr line, exit status `1`, and no window creation, credential read, kickstart, or HTTP request.
- Cover already-aborted requests and abort during body reads. Verify the normal entry passes plugin fetch through to the SDK. Keep the no-fetch test in `app.test.tsx`, but make its name and setup explicit that this is a deliberately unconfigured composition, not the packaged app. It must show the existing no-transport message, make no connection-info, start, or HTTP calls, and still handle the native Settings event.
- Use the repository’s `pnpm nx run @accomplice/mac:rust-check` and `pnpm nx run @accomplice/mac:test` targets and retain the SDK and service guard regression tests. Fake fetch, successful compilation, and cached test results do not count as bundle evidence.

#### Unsigned-bundle proof

Use a registry-enabled Mac in an owner-assisted disposable GUI login. Register the existing development agent with Keychain mode, fixtures on, and a free nondefault `ACCOMPLICE_PORT` distinct from the Vite port. Build with `pnpm nx run mac:bundle` and launch the `.app` with Vite stopped and no client port override, so it must use the installed plist. Use the normal per-item macOS authorization if prompted. Confirm the app reads the item the service created.

| Check | Passing observation |
| --- | --- |
| Authorized health and SSE through the SDK | At actual service ingress, `/health` and `/v1/stream` each have `Origin` absent and return `200`. The observer checks the raw incoming request before guard evaluation and records only presence and status, without changing guard behavior. |
| Incremental delivery and cancellation | After catch-up, commit a synthetic scratch mutation. Its frame is consumed while the same response is still open. Abort that active request via its signal and observe both the client reader ending and service-side closure of that specific response within a bounded wait, without stopping the service. A later reconnect is not closure evidence for the old response. |
| Different-port denial | Verify a second server is listening on `127.0.0.1` at a different port, then reset its observations. Call the plugin directly from `main`, bypassing any SDK or adapter URL precheck and sending no bearer. Observe a native scope rejection and zero connections and requests at the second listener during the observation window. |
| CSP and IPC | From the same packaged WebView, attempt `globalThis.fetch` to the allowed service origin without credentials. Observe a `connect-src` violation and no corresponding request at the service, not merely an HTTP error. Verify an existing IPC command and the authorized native request still succeed. |

Use local test-only observation at ingress and at the SSE response lifecycle. If probes need a temporary bundle entry point, limit the change to triggering and observing the checks. Use the same locked native binary inputs, production CSP, capabilities, and request code. Do not enable a new inspector permission, use a dev WebView as a substitute, or ship the probe. Run the smoke test against the normal bundle with probes removed.

#### Owner-assisted Mac smoke test

Run the [#5 Mac smoke plan](feature-mac-client-live-view.md#testing-plan) against `pnpm nx run mac:dev` and the normal unsigned app. Record results separately for each:

1. Gracefully stop the registered agent, launch the app, observe “Starting Accomplice…”, and reach the scratch list with only launchd starting the service. Verify normal startup does not show the missing-transport message. With registration absent and no service answering, verify the missing-agent state. Restore registration and verify Retry recovers without relaunching the window.
2. Use the existing scratch mutator for create, title, rank, hide, and restore. Compare settled row order and count with the service snapshot. Measure from commit to the start of the visible update, within one second for each operation while live. Check keyboard selection during movement and fallback on removal. Hide is a withdrawal: its title disappears on receipt without an exit animation.
3. Stop the service while the app is open and exercise real sleep and wake. Include a hidden item during the gap and verify the first recovery render, including accessibility, shows no old titles or counts. Verify safe replay with a replayable gap. Separately force a resnapshot by using the existing `ACCOMPLICE_STREAM_REPLAY_LIMIT` setting with a small limit and committing more changes than that limit while the client is disconnected and still holds its old marker. Verify a replacement snapshot is used and the reconciled list matches the service before it is shown. Restart by itself is not resnapshot evidence.
4. Run with fixtures off: verify the empty shell and no scratch subscription. Check the Accomplice and Edit menus, Settings and `Cmd+,`, and that quitting the client does not stop the service. Save each motion choice (Slide, Spring, Crossfade in place, Highlight then move, Calm) and verify persistence on reopen. Check enter, ordinary leave, and move for each style with Reduce Motion off and on; with it on the effective style is Calm and the saved choice is unchanged. For ordinary `left` events use synthetic contract frames in a test harness, not Scratch hide and not a new production route. Label these harness observations separately from real-service smoke results.

### Alternatives considered

- **Direct WebView fetch with CORS.** Avoids a native plugin but requires widening WebView networking and changing the service’s Origin boundary. Reject it.
- **Static loopback HTTP access with a TypeScript port check.** Simplifies setup, but a direct plugin call can bypass the TypeScript check. Use native runtime capability enforcement instead.

### Risks

- A compatible plugin may still buffer SSE, keep the response open after abort, or lack the required capability or request controls. Inspect and test early, and validate the real bundle before calling the transport proven. If the pin or patch cannot satisfy the checks, record the blocker and return a revised transport decision for review. Do not relax the guards or CSP.
- The proof needs a real GUI login, normal Keychain authorization, registry access, and permitted loopback binds. The restricted runner cannot substitute for that environment. A missing owner session or blocked check leaves the proof incomplete and #24 blocked.
- Keep the two delivery increments separate: land pinned wiring, sanitization, runtime scoping, automated checks, and the current wiring documentation first; land bundle proof and smoke evidence second. Wiring alone does not close #30.

## Task list

- [ ] **Story: Wire the native transport and verify its controls**
  - [ ] **Task: Pin and sanitize the native HTTP plugin**
    - **Description**: Pin the crate and JavaScript package and wire the native post-injection request handling using the verified hook or a minimal pinned patch.
    - **Acceptance criteria**:
      - [ ] Exact compatible pins and both lockfiles are recorded; builds use the intended plugin source.
      - [ ] Rust tests exercise the actual native build path with default injection and with caller-supplied `Origin`, including an empty value. Final requests omit `Origin`, preserve SDK authorization, content type and action identity, and leave `Host` to the native client.
      - [ ] Native tests confirm redirects are not followed and proxies are not used; the native check runs the patch’s tests if applicable.
    - **Dependencies**: #5; a Mac with registry access.
  - [ ] **Task: Register the main-window capability before startup**
    - **Description**: Reuse native service discovery and install the exact runtime HTTP capability before creating the main WebView when an origin is available.
    - **Acceptance criteria**:
      - [ ] The resolved IPv4 HTTP origin is the only scoped destination, across its API paths, and only `main` has the necessary plugin commands. Tests cover another port, host, scheme, non-main window, and default-port normalization.
      - [ ] Invalid or conflicting settings register no HTTP capability but still open the window and show the existing unavailable state via the typed connection error. Tests verify no credential read, kickstart, or HTTP request.
      - [ ] With a valid resolved origin and forced registration failure, the startup test captures `native-http-capability-registration-failed` on stderr and exit status `1`, with no window, credential read, kickstart, or HTTP request.
      - [ ] No static HTTP grant, wildcard origin, or WebView network fallback exists. Packaged and Vite `connect-src` remain IPC-only, with HMR disabled and existing service guards unchanged.
    - **Dependencies**: Task: Pin and sanitize the native HTTP plugin.
  - [ ] **Task: Inject plugin fetch at the Mac entry point**
    - **Description**: Pass the plugin adapter through `App` to the existing SDK path without changing connection, retry, or reconciliation ownership.
    - **Acceptance criteria**:
      - [ ] The normal entry used by development and the bundle supplies plugin fetch for both REST and SSE. Fake-fetch tests still inject their own transport.
      - [ ] The no-fetch branch remains a fail-closed guard. `app.test.tsx` describes a deliberately unconfigured composition, asserts the diagnostic and no connection-info, start, or HTTP calls, and verifies the native Settings event still works.
      - [ ] Automated checks cover status and incremental body handling, pre-aborted requests, and abort during body reads, with no browser fallback. Mac TypeScript and native check targets and relevant SDK and service guard regressions pass.
    - **Dependencies**: Task: Pin and sanitize the native HTTP plugin; Task: Register the main-window capability before startup.
  - [ ] **Task: Document the wired client**
    - **Description**: Update the agent decision, commands, and code map alongside the wiring, without claiming bundle proof.
    - **Acceptance criteria**:
      - [ ] `context-agent/decisions/client-transport.md` replaces the “ship no production HTTP adapter” statement and other obsolete current-state text with the wired design, exact pins, header handling, and runtime scope. Any outstanding proof or smoke checks remain explicitly pending.
      - [ ] `context-agent/wiki/commands.md` no longer says normal dev or bundle builds show the no-transport message. It distinguishes unresolved settings from registration failure and explains how to capture the fixed registration error and exit status in a terminal.
      - [ ] `context-agent/wiki/code-map.md` maps the adapter, entry-point injection, and native changes.
    - **Dependencies**: Task: Inject plugin fetch at the Mac entry point.
- [ ] **Story: Prove packaged transport and complete owner-assisted smoke testing**
  - [ ] **Task: Prove transport in the unsigned bundle**
    - **Description**: Launch the built `.app` without Vite against a registered Keychain-backed fixture service on a nondefault port. Collect the packaged proof using observations that do not change the transport policy.
    - **Acceptance criteria**:
      - [ ] The bundle reads the service-created Keychain item under normal per-item authorization. At service ingress authorized `/health` and `/v1/stream` both return `200` with `Origin` absent; only status and presence are recorded for the request proof.
      - [ ] A scratch frame arrives on an open stream, and abort ends the reader and closes that response at the service.
      - [ ] A direct plugin request without the bearer to a verified listener on a different port yields a scope rejection and no listener traffic. A direct WebView request to the service yields a CSP violation while native IPC works.
    - **Dependencies**: Task: Document the wired client; owner-assisted disposable macOS GUI login.
  - [ ] **Task: Run startup, recovery, and scratch smoke checks**
    - **Description**: Execute the #5 smoke plan for service lifecycle and list behavior in `mac:dev` and the normal unsigned bundle.
    - **Acceptance criteria**:
      - [ ] Stopped-agent startup, absent-agent Retry, and fixtures-off behavior pass in both modes. Normal startup does not show the missing-transport message.
      - [ ] Create, title, rank, hide, and restore meet the one-second target during live operation; order and count match the snapshot, selection follows #5, and withdrawal does not animate out.
      - [ ] Real sleep/wake and stopped-service recovery withhold stale titles and counts; safe replay and a separately forced replacement snapshot both reach the correct final state.
    - **Dependencies**: Task: Prove transport in the unsigned bundle; owner-assisted disposable macOS GUI login.
  - [ ] **Task: Verify menus and persisted motion**
    - **Description**: Check the native menus, Appearance, and motion matrix in both smoke modes; use test-only synthetic contract events for ordinary departures.
    - **Acceptance criteria**:
      - [ ] Menus and Settings work, quitting leaves the service running, and each of the five choices persists after reopening.
      - [ ] Enter, ordinary leave, and move are checked for every style with Reduce Motion off and on. Reduce Motion uses Calm without changing the stored choice; harness evidence is labeled separately.
    - **Dependencies**: Task: Prove transport in the unsigned bundle; owner-assisted disposable macOS GUI login.
  - [ ] **Task: Record bundle and smoke evidence**
    - **Description**: Add the proof and smoke outcomes to the client transport decision and confirm the agent wiki matches the tested revision.
    - **Acceptance criteria**:
      - [ ] `context-agent/decisions/client-transport.md` records both plugin versions, patch or hook, header handling, redirect and proxy policy, scope, and evidence tied to the tested revision and Mac environment. It distinguishes proof, smoke by mode, automated tests, and any blocked check.
      - [ ] `context-agent/wiki/commands.md` lists the verified dev, test, and bundle commands, and `context-agent/wiki/code-map.md` remains current.
      - [ ] No raw headers, credentials, user data, or temporary proof instrumentation are committed. A failed or unrun proof or smoke item is not marked passed.
    - **Dependencies**: Task: Prove transport in the unsigned bundle; Task: Run startup, recovery, and scratch smoke checks; Task: Verify menus and persisted motion.
