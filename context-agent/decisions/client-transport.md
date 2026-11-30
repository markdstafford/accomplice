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

## Proof still required for #30

Use the [approved bundle proof and smoke plan](../../context-human/specs/feature-mac-client-native-http-transport.md#testing-plan)
in a disposable macOS GUI login with synthetic scratch data and the existing
Keychain-mode development agent on a nondefault port. Do not substitute Vitest,
a debug WebView, compilation, or cached results.

Record the tested revision and environment, separately for bundle ingress,
transport closure/scope/CSP, and smoke in each mode. For ingress record only the
endpoint label, observed HTTP status, and Origin presence; keep listener counts,
closure, and bounded timings separate. Do not log the bearer, request details,
or user data. Until the proof passes, #30 remains incomplete and #24 is blocked.
