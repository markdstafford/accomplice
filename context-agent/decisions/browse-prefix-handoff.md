---
date: 2026-12-13
status: superseded
superseded_by: rest-view-reconciliation-wait.md
---

# Browse prefix handoff

The proof and its writer still work as described below. The
[REST wait decision](rest-view-reconciliation-wait.md) replaces the wait
policy, including the import exclusion and the 750 ms allowance.

**Decision:** Wait once outside the publication permit for a proven terminal
rebuild handoff, then perform the normal authorized settled read.

**Rationale:**
- The lease-checked terminal step captures prior settlement. Once the
  observer hooks drain, an identifier-only private log entry binds the
  handoff to the committed head, conversation position, view input revisions,
  and view-read revision. Job reconciliation alone can extend or settle it.
- Empty view hints keep provenance out of live replay. A new head,
  independent serving change, or newer publication disqualifies the old proof.
- Waiters subscribe before rechecking the committed basis. They use the
  existing wake and preparation capacity, without retaining a read scope,
  permit, cursor, proof, or staged response while waiting.

**Constraints:** 750 ms to wait within the original 2 s response deadline.
No reset of the existing read restart or CPU budget. Recheck readiness and
access at final admission. Startup and import keep their current behavior.

**Rejected:** Inline reconciliation — the unchanged Ubuntu standalone job
already exceeded the rebuild turn budget. Serving an old response, waiting
on any unsettled view, and adding a serving generation weaken or broaden
the approved boundary.
