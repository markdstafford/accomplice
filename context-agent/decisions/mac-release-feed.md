---
date: 2026-12-29
status: accepted
superseded_by: null
---

# Mac release feed

**Decision:** Use the signed DMG as the only install asset, with a detached Tauri
signature and an independently signed metadata envelope, then hand it to the
existing numbered coordinator.

**Rationale:**
- The version, fixed asset name, byte count, digest, updater signature and notes
  fit in one bounded, authenticated feed asset. The owner's bootstrap verifier
  and native discovery share the same Rust verifier.
- A stable certificate and exact helper bytes preserve the existing Keychain
  and launch identity. Only the first published release can use the pinned seed.
- The shell receives display notes and an opaque offer ID. Native checks the
  signed offer again on consent, and #259 still owns drain, exchange and recovery.
- The child inherits a private lease across its detached session and the pinned
  coordinator exec. A lost process or IPC reply is not an unchanged result.
- The owner checks the immutable releases setting before dispatch. Publish verifies
  immutability on the promoted release through the releases API; no workflow job gets
  a repository administration token.

**Constraints:** No runtime pin or feed overrides; incomplete reviewed trust
disables discovery. No new daemon, service endpoint, or migration. Manual CI
qualification is distinct from hosted rehearsal and protected signing.

**Rejected:** Stock Tauri installation or a second update archive — either would
separate restart from the checked app/data transaction or duplicate the install asset.
