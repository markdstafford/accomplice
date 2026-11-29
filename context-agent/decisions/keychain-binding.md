---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Keychain binding

**Decision:** Use a small macOS Security.framework helper for generic passwords
in the login keychain. The service identifier is `com.accomplice.service` and
the account name for the local bearer is `local-access`. These names are the
integration contract for issue #5.

[ADR-011](../../context-human/adrs/adr-011-keychain-activation.md) changes storage
for service-managed secrets: new values live in the private
`com.accomplice.service.slots` namespace, selected by SQLite bindings. Only the
bearer keeps a direct public name. Unbound managed names may read a legacy item
until the first activation or deletion; the service then retires that item.

**Rationale:**
- The registry was inaccessible in the implementation sandbox and the proposed
  `@napi-rs/keyring` package was not cached; its pinned-toolchain compatibility
  could not be verified. The helper compiles against the macOS SDK and provides
  the adapter without an unverified dependency.
- Password bytes use private stdio pipes, not shell command lines, environment
  variables, or files. Only `errSecItemNotFound` is treated as missing. The
  helper refuses interaction, and errors fail closed.

**Constraints:** macOS builds require the Command Line Tools. Memory mode never
executes the helper. The disposable GUI integration suite must confirm that the
built helper can reuse an item across launchd restarts without prompting; a
successful build or plist lint does not prove that.

**Rejected:** The `security` CLI for writes — a password argument is visible
in process metadata. Plaintext or silent memory fallback — would rotate or
expose the credential.
