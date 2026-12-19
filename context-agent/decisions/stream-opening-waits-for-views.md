---
date: 2026-12-19
status: accepted
superseded_by: null
---
# An opening stream waits for views to reconcile

**Decision:** When a stream's first batch finds built-in views unreconciled, it sends nothing and waits for the next committed wake, keeping first-batch semantics, for up to the 15 s heartbeat interval; only then does it fall back to `snapshot-required` / `not-replayable`.

**Rationale:**
- Every commit burst leaves views unreconciled until the `views.changed` reconciliation commit (about 6 ms on the Mac, longer on CI runners). Before this, a stream opened in that window was rejected, so a client connecting or reconnecting during live ingestion was forced to resnapshot, and each resnapshot raced the next burst (#180).
- An already open stream already waited through the same window. The opening path now matches it.
- First-batch semantics (headers, initial withdrawals from the current denial set, `gap-too-large`) apply to whichever batch is sent first, so waiting changes no reader-visible content.

**Constraints:**
- No heartbeat is written before headers. A waiting stream is re-admitted on every heartbeat tick even when the head has not moved, so a stuck reconciliation still ends in a resnapshot within about 15 s, well under the SDK's 45 s watchdog.
- The 25 ms per-turn CPU budget is unchanged; waiting holds no permit and does no work.

**Rejected:**
- Fixing only the test baseline — leaves real readers bouncing during ingestion.
- Waiting without a bound — a reconciliation that never settles would hang the client until its watchdog fires.
