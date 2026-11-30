---
date: 2026-11-29
status: accepted
superseded_by: null
---

# Mac client transport

**Decision:** Build #5 against an injected SDK fetch now; ship no production
HTTP adapter until [#30](https://github.com/markdstafford/accomplice/issues/30)
wires the native plugin and passes the unsigned-bundle and disposable-login checks.

**Rationale:**
- Tauri and its CLI are pinned to 2.13.0. Only the main window can invoke the
  fixed local connection commands. The separate Slack setup command opens
  only the fixed Slack app-creation URL; it does not provide HTTP transport. The native shell resolves the origin once from
  the account’s launch-agent plist and optional environment override. It
  never reads a bearer for invalid or conflicting port settings.
- The native and service settings use generated modules checked in beside
  their consumers. This keeps the same configuration source without coupling
  the Mac and service projects or needing code generation during a build.
- The bundle and fixed Vite dev server share `connect-src ipc://localhost`.
  There is no static HTTP permission. The native command opens the user’s
  default (normally login) Keychain and queries only the reserved generic
  password; it does not change the item's ACL.
- The owner moved the transport wiring, bundle proof, and disposable-login
  smoke test to #30. The client now exercises the real SDK with fake fetch
  and native events in Vitest. `main.tsx` supplies no fetch; the controller
  fails closed without reading Keychain or requesting launchctl. There is
  no WebView fetch fallback.

**Constraints:** The service must keep its existing peer, Host, bearer and
Origin guards. The selected HTTP plugin must be pinned and strip Origin **after**
its automatic header injection, leave Host to the native client, preserve the
SDK’s headers, and disable redirects and proxies. Register only the resolved
origin and main window through the runtime capability API before creating the
WebView. Do not count unit tests or compilation as a transport proof.

**Rejected:** Direct WebView fetch with CORS, broad/static HTTP access, or a
plaintext Keychain fallback.

## What #5 verifies

- Vitest exercises the controller, SDK replays, DOM holdback, keyboard
  selection and Appearance, including synthetic sleep and wake.
- Locked Clippy and Cargo tests exercise the native adapter, including
  sleep/wake delivery on a local notification center. They do not demonstrate
  actual system sleep or real Keychain authorization.
- No plugin version, header handling, runtime HTTP scope, or bundle transport
  evidence exists yet. The loopback/GUI restrictions and unavailable registry
  are why this verification is assigned to #30.

## Required in #30 before enabling production transport

On a network-enabled Mac in a disposable GUI account, pin and inspect the
plugin. Patch the native post-injection request path if there is no suitable
hook. Test the final headers, including an attempted caller-supplied Origin.
Build the unsigned app and use a registered, Keychain-backed fixture service on
a nondefault port to verify all of the following:

- The app can read the service-created item with normal per-item permission.
- The service sees no Origin header and returns `200` for both authorized
  `/health` and `/v1/stream`. Record only the status and header presence.
- One scratch frame arrives before the response closes, and abort closes it.
- A direct plugin call without the bearer to a listening server on another
  loopback port is rejected before any request reaches that server.
- Direct WebView fetch to the service is blocked by CSP and native IPC works.

Record the actual plugin version, header handling and observations here.
If the plugin fails these checks, bring a revised transport decision to review
before continuing. Do not loosen the service guards or WebView policy.

The frozen #5 spec still describes the original end-to-end acceptance. The
owner moved execution of the
[Mac smoke plan](../../context-human/specs/feature-mac-client-live-view.md#testing-plan)
to #30, not the acceptance criteria themselves. After proving transport,
record stopped-agent startup and missing-agent Retry, fixture-off behavior,
mutation-to-render timing and snapshot parity, sleep/wake holdback and forced
resnapshot, and settings persistence. Check enter, ordinary leave, move and
Reduce Motion for each style; use synthetic `left` frames for ordinary
departures, since Scratch hide is a withdrawal. None of these native
observations is claimed by the fake-fetch suite.
