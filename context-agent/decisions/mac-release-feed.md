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
  coordinator exec. Only a live lease with a bound attempt reports handoff
  progress after webview reload. A lost process or IPC reply is not an unchanged
  result. An idle, healthy pair with no journal can discard an unexplained
  receipt and check the feed again without inferring an outcome.
- On in-app failure during drain or exchange, the coordinator's failure handler
  uses the existing abort path once if the old app still verifies. It reopens
  the window without waiting for readiness. The bound, probe-only `check` path
  can finish either a late start or a late abort.
- Cancel, the handoff and a failure leave the same atomic phase by compare-and-swap; the
  handoff does so immediately before `attempt.json` is written. Exactly one wins: Cancel removes everything and
  records no failure, or it does nothing and the coordinator owns the update. Cancel
  never signals the coordinator, whose journal is the only safe way back (#281).
- Retry unsuccessful background feed checks after 15 minutes; keep six hours
  after a valid answer. Images use a 60-second stall window at 1 KiB/s, with
  a six-hour backstop per transfer. The small feed keeps its short timeout.
- The owner checks the immutable releases setting before dispatch. Publish verifies
  immutability on the promoted release through the releases API; no workflow job gets
  a repository administration token.

**Constraints:** No runtime pin or feed overrides; incomplete reviewed trust
disables discovery. No new daemon, service endpoint, or migration. Manual CI
qualification is distinct from hosted rehearsal and protected signing.

**Rejected:** Canceling after the handoff — it would need a second way to stop the
coordinator partway. Stock Tauri installation or a second update archive — either would
separate restart from the checked app/data transaction or duplicate the install asset.
