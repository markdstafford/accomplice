---
date: 2026-12-06
status: accepted
superseded_by: null
---
# Keep private View ranks sparse

**Decision:** Preserve clean placement ordinals when inserting or moving a
dirty row can fit between them; rebalance if installed ordinals leave no gap.

**Rationale:** A history page can add a few rows near the start of a large
View. Rewriting every later ordinal twice cost writer time without changing
those rows or their relative order. The read port uses a strictly increasing
ordinal cursor; the stream computes anchors from identities, not ordinals.

**Constraints:** Keep nonnegative unique ordinals and the same ordered index.
Vacate moved ordinals in a disjoint range in the same transaction. Don't
delete surviving rows just to move them; grouped membership references them.
Installed dense ordinals remain valid, so no migration is needed.

**Rejected:** Expose order ranks in the wire protocol — they are a storage
detail and can change during a rebalance.
