---
date: 2026-12-13
status: accepted
superseded_by: null
---
# Step the shared Browse replay

**Decision:** Drive the same partition, cut, graph, and identity recurrence synchronously for writer replay and in small steps for Browse.

**Rationale:**
- Yielding once per ledger operation is insufficient. A single operation can touch many members, proof entries, or places.
- The stepped path uses stable merge sorting and checkpoints inside graph traversal and identity assignment. It performs no database reads after the routing and authority inputs are assembled.
- For a tuning-only placement, unchanged place kind and unchanged results of every adjacent non-thread gap test prove that no unit, graph edge, or birth changes. Cache that interval for the current timeline; a structural fact change clears the relevant intervals, and a threshold crossing runs the usual recurrence.

**Constraints:** The reader still proves complete routing coverage and replays historical births. Checkpoints do not extend the 12 ms soft target, 25 ms CPU guard, or 2 s request deadline. Unchanged tuning proof does not authorize omitting routed operations or reducing a production workload.

**Rejected:** Separate Browse partition or identity rules — they can drift from writer replay. Yielding only around native array sorts or entire graph operations — a single step can still cross the hard guard.
