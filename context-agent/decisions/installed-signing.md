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
- A designated requirement names the exact executable and leaf certificate. The generation-scoped installed bearer
  and managed slots trust only the helper. Replacements preserve its exact signed bytes,
  not just the leaf identity. See [Keychain binding](keychain-binding.md).

**Constraints:** No broader unsigned executable memory or DYLD environment exceptions.
The signed-image smoke is required to prove the exceptions. Don't widen entitlements to get
a test to pass. See [installed Mac](../wiki/installed-mac.md) for the native deployment evidence
and pending GUI proof.

**Rejected:** Share Node entitlements with the UI or trust every executable signed by
the owner's certificate — either would unnecessarily expand Keychain or runtime access.
