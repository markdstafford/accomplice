---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Reconciliation and pending successors

**Decision:** Park runnable reconciliation in the original row with a reserved internal block
reason; resolve that row before admitting fresh handlers for the key.

**Rationale:**
- An interrupted side effect must retain its original obligation and execution mode.
- A fresh pending trigger keeps its payload, timing, and attempt budget alongside reconciliation.
- The running index and local gate cover live claims; the reserved block reason survives restart.

**Constraints:** SQLite allows only one pending and one running row per key. Public unblocking
cannot target the reserved reason.

**Rejected:** Merge reconciliation into a pending trigger — that loses the context needed to
reconcile. Keep a dormant running claim — that leaves state without a live lease or attempt.
