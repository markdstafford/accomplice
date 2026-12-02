---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Lifecycle fences

**Decision:** Keep the outcome snapshot in Properties, with separate visible membership, freshness,
and authorization fences; use the missing-original ledger only for fetch dispositions.

**Rationale:**
- A quiet refresh or an ordinary append must not erase the last permitted outcome, whereas a
  visible repartition or withdrawal must not carry the outcome into the next cohort.
- An expected original can be known through a readable reference without permission to read
  the target. Keeping fetch dispositions separate makes access withdrawal independent of recovery.
- Event-deduplication markers are not a second read path for lifecycle properties.
- Live and seed evidence refreshes share a background key per row. One key preserves the debounce
  window and publication sequence without putting post-import evidence ahead of other background
  work (directory and embeddings).

**Constraints:** Apply changes in the writer transaction; fence asynchronous model and recovery
results at publication as well as admission. Use Jobs' replaceable deadlines for inactivity and
debounce only for model refresh.

**Rejected:** Recompute inactivity on detail read, or accept a saved-address redirect as evidence of
row continuity. Neither provides the required durable, authorized transitions.
