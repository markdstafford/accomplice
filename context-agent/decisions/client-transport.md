---
date: 2026-11-29
status: accepted
superseded_by: null
---

# Mac client transport

**Decision:** Use the Tauri HTTP plugin for SDK requests in `mac:dev` and the
unsigned bundle. Enforce a single resolved IPv4 service origin in the native
main-window capability. Transport wiring is not the bundle proof for
[#30](https://github.com/markdstafford/accomplice/issues/30).

**Rationale:**
- `@tauri-apps/plugin-http` and the Rust `tauri-plugin-http` are both exactly
  `2.9.0`; the JS lock also resolves `@tauri-apps/api` to `2.13.0`. Tauri and
  its CLI are `2.13.0`, and the locked plugin uses reqwest `0.12.28`. The Rust
  build uses the patched distribution under `apps/mac/src-tauri/vendor/`
  directly, not an unpatched registry dependency.
- The pinned crate has no supported post-injection hook. The native request
  builder strips all Origin values after the plugin's normal WebView Origin
  injection, discards caller Host values, and preserves the SDK's Authorization,
  Content-Type, and Idempotency-Key. Reqwest derives the nondefault Host; for
  HTTP port 80 the native builder derives the explicit authority the service
  guard requires, because the URL parser elides the default port. The native
  client uses `Policy::none()` and `no_proxy()` regardless of IPC options or
  environment. No `unsafe-headers`, cookie store, system proxy, or tracing
  feature is used.
- Startup uses the existing stored settings resolution for both connection
  info and the dynamic HTTP capability. Its local `main` window permission
  scopes only the fetch command to that exact origin across paths; send, read,
  and the two cancel commands use window-local resource IDs. A normalized
  empty port in the HTTP URLPattern represents only HTTP port 80. No static
  capabilities grant HTTP. Invalid/conflicting settings leave the window
  available for guidance and Retry but no grant, credential read, or kickstart.
  Failure to register a resolved origin exits before creating the window.
  Tauri 2.13 unwraps ACL resolution internally. A thread-local startup guard
  routes a registration panic to the fixed diagnostic without suppressing
  diagnostics for unrelated panics.
- The JS adapter delegates to the pinned fetch and carries a per-request
  abort signal to it. It releases a response when headers win the abort race
  and detaches the caller signal on EOF or cancellation. Native body reads keep
  only a chunk in flight. The patched resource wakes a pending read on cancel
  so it releases the response rather than keeping an SSE connection open.
  Controller startup, recovery, and SDK replay are unchanged. The no-fetch
  guard remains for deliberately unconfigured compositions only.

**Constraints:** The service's peer, Host, bearer, and Origin guards are
unchanged. Vite and the packaged WebView retain `connect-src ipc://localhost`,
with HMR disabled; navigation and new-window restrictions are unchanged. The
existing Keychain command reads only the reserved item using normal per-item
authorization. No proof code ships in the app.

**Rejected:** Direct WebView fetch with CORS, broad/static HTTP access, a
plaintext Keychain fallback, or trusting caller options for redirects and proxies.

## Verification

- The Mac Vitest suite exercises the production entry through the SDK and the
  pinned JS plugin with simulated IPC. It also checks the no-transport guard,
  typed settings errors and Retry, incremental delivery, and cancellation
  before and after headers. This does not launch a WebView or contact a service.
- In this Apple Silicon macOS build run, the uncached Mac suite passed 61
  tests, the SDK suite passed 11, and the focused service app/guard suite
  passed 11. Mac lint and type checks passed.
- The native check built the Web assets, passed formatting and locked Clippy,
  passed all 10 app tests (including real Tauri mock-runtime IPC scope,
  unresolved settings, and forced registration-failure exit), and passed 14
  patched plugin tests, including the actual request builder's final headers.
  The three startup tests also passed with Tauri's packaged custom-protocol
  feature.
- Reviewer verification on a Mac with IPv4 loopback enabled passed both
  native wire tests: the client derived Host from the destination, did not
  follow redirects or contact the configured proxy, and closed the same
  response on cancellation. After the test server set accepted sockets to
  blocking mode, the cancellation test passed five consecutive runs and
  still failed when the native cancellation wake was removed.
- `pnpm nx run mac:bundle --skip-nx-cache` built the unsigned `Accomplice.app`.
  The bundle retained the linker's ad-hoc signature and had no team identifier.
  Compilation is not launch, ingress, or smoke evidence.
- Not run: owner-assisted unsigned-bundle transport proof, normal `mac:dev`
  smoke, normal unsigned-bundle smoke, and the synthetic ordinary-departure
  motion matrix. This run did not have an owner-assisted disposable GUI login.

## Owner hands-on proof (2026-11-29, revision db4838e)

Disposable macOS 27.2 account (Mac17,4), Keychain-mode development agent with
fixtures on, port 43199. Accepted by the owner with the gaps below; #30 is
closed, and #24 is no longer blocked by it.

- **Ingress:** unauthenticated `/health` returned 401; authenticated `/health` returned 200 ready.
- **Scope and CSP (packaged WebView console):**
  - `globalThis.fetch` to the service was blocked by `connect-src`.
  - The plugin fetch to another 127.0.0.1 port was rejected by scope.
  - The plugin fetch to the service's own port reached it (401 without a bearer).
- **`mac:dev` smoke passed:**
  - connect;
  - all six scratch mutations live;
  - keyboard selection when a row is hidden (restoring the row doesn't move selection back);
  - stop and recover;
  - menus, Settings and Cmd+,;
  - the service stays up after the client quits;
  - all five motion styles persist, and Reduce Motion works.
- **Unsigned bundle smoke passed:** connect, stop and recover, Settings opens, and fixtures off shows an empty shell.
- **Not run:**
  - sleep/wake (both modes);
  - in the bundle: live-update timing, keyboard, menus and the post-quit check, and motion;
  - stream abort and closure timing;
  - zero-connection listener counts.
  Recheck sleep/wake with the design pass.
- **Found:**
  - First launch can time out while Keychain prompts are open (#44).
  - The motion styles are hard to tell apart (design pass).
- **Setup gotcha:** rustup needs `rustup default 1.100.1` before `mac:dev`.

## First-connection authorization (#44)

**Decision:** Await `connection_info` without a per-call timer and suspend the
30 s attempt budget only while waiting for that lookup.

**Rationale:** Aborting a JS wait cannot stop the native `spawn_blocking` read.
Retry does nothing during this phase. A replacement attempt in the same
controller (wake or reopen) can join the unsettled read, but canceled consumers
cannot apply it. Discard the shared promise on settlement so later reads still go
to Keychain.

Keep the current status for the first 250 ms of a lookup so fast missing-item
polls do not interrupt the starting status or its live announcement. Only the
status is delayed; the deadline pauses and Retry is ignored from the start of
the lookup.

**Constraints:** Keep the remaining budget on missing-item polls and the one
401 reread. Health, kickstart, and catch-up still consume that budget; the readiness
elapsed diagnostic excludes Keychain waits. Per-item authorization, bearer validation,
and ingress guards are unchanged.

**Rejected:** Lengthening either timeout. The OS authorization has no predictable
duration, and other operations still need their deadlines.

**Native verification still needed:** This run did not have a disposable GUI login;
no real prompts were observed and no service-side change was made. Both processes
use `com.accomplice.service / local-access`. The service reads or creates it before
binding HTTP, but its helper disables user interaction and has a 10 s subprocess
deadline. The reported second dialog's label does not establish the requesting process,
and an unsigned rebuild has not been confirmed as the cause.

In a disposable logged-in account, run `pnpm nx run mac:dev` against a healthy,
Keychain-mode development agent, then repeat with the agent registered but stopped.
Use fresh client authorization in each case. Leave the first prompt unanswered for
more than 30 s, approve prompts in order, and verify readiness without Retry. If
a second prompt appears, correlate its timing with launchctl and the fixed startup
stages in private `service.log` (especially `secrets` versus `bind`); record only
non-secret diagnostics. An independent prompt that still prevents readiness blocks
acceptance. See [workspace commands](../wiki/commands.md) for safe agent setup and health checks.
