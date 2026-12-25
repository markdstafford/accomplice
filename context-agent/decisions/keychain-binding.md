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

- During signed replacement, reuse the exact signed helper even if new toolchain output
  is available. An append-only source digest binds each generation; a credential reset
  needs explicit acceptance and a fresh namespace. No migration or fallback reads touch
  older installed or development items.
- The installed and development helpers are separate source files. The development helper is
  ad hoc signed, so its saved items trust one exact compiled program. Sharing a file meant an
  installed-only edit changed that program and would have refused the development app its items.

**Constraints:** macOS builds require the Command Line Tools. Memory mode never
executes the helper. The signing job checks only its throwaway file;
login-Keychain reuse and launchd behavior still need a spare-account check. Private
`HOME` does not redirect the installed helper.

**Rejected:** The `security` CLI for writes — a password argument is visible
in process metadata. Plaintext or silent memory fallback — would rotate or
expose the credential.
