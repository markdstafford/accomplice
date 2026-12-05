---
date: 2026-12-04
status: accepted
superseded_by: null
---

# Parking and wake fences

**Decision:** Enqueue replaces input on the same waiting handler, but only a
reason-matched readiness transition makes a parked handler runnable.

**Rationale:**
- Pending and parked handlers share one key slot. A running handler can still
  have one waiting successor; parking folds that successor into the wait.
- Claims capture a global watermark. Finalization compares only the returned
  reason's durable wake sequence and honors its not-before time. It never
  treats a different dependency or the existence of a successor as readiness.
- Preserve the newest waiting row's ID and historical jobs and attempts.
  The installed queue migration also carries forward the highest provider floor.

**Constraints:** Producers must emit wakes from the transaction that establishes
readiness. Job-trigger sequence is still immutable during a claim. Use a changed
JSON basis when a newer semantic input must allocate a new trigger sequence
while parked. Reconcile-only leases keep their own state and never merge with
handlers.

**Rejected:** Per-key retries for missing prerequisites — they spend worker turns
without making progress. Global wake comparison — unrelated activity restarts
stable waits.
