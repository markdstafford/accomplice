---
date: 2026-12-02
status: accepted
superseded_by: null
---

# Installed Mac signing

**Decision:** Apply the hardened runtime to all Mach-O payloads, sign the outer app last,
and reserve the two candidate exceptions for the bundled Node executable.

**Rationale:**
- `com.apple.security.cs.allow-jit` is for V8's JIT mappings; the UI and Keychain helper
  don't need executable writable memory.
- `com.apple.security.cs.disable-library-validation` lets Node load SQLite and llama
  native code with an owner self-signed identity that has no Apple-assigned Team ID.
  Every Mach-O still has an individual strict signature check.
- A designated requirement names the exact executable and leaf certificate. New bearer
  Keychain items trust the client and helper. New managed items trust only the helper.

**Constraints:** No broader unsigned executable memory or DYLD environment exceptions.
The 13.0 native payload audit is blocking the signed-image smoke, so necessity and
sufficiency of the exceptions on a compatible artifact remain unverified. Don't widen
entitlements to get a test to pass. See [installed Mac](../wiki/installed-mac.md) for
the native deployment evidence and pending GUI proof.

**Rejected:** Share Node entitlements with the UI or trust every executable signed by
the owner's certificate — either would unnecessarily expand Keychain or runtime access.
