---
date: 2026-12-24
status: accepted
superseded_by: null
---

# Publish conversation rules with the serving cohort

**Decision:** Recompute the five shared rules from the final indexed visible cohort in its
publication transaction, and fill old slots through a binding-scoped continuation of
`conversations.refresh`.

**Rationale:**
- Neither opening a preview nor selecting a grouping is needed to seed dates. Reflow and
  import use the same serving projection observer; readable message changes are coalesced
  before commit. A tombstone keeps its original time and structural count but no author.
- Ordinary placement does not withdraw any neighborhood's collection. The reverse index
  carries raw member IDs, exact witness refs, source/place access and author/target keys.
  Loss propagates through those keys or retained direct evidence in the accepting commit.
  A message can be a readable tombstone in one cohort and a retired witness in another.
- The collection clock represents authority, not growth. Publish only slots whose value
  or proof changed, and insert/delete only new/removed reverse keys.
- The four-address continuation commits with the slots and uses normal view invalidation.
  A failed lease keeps the old cursor and values; a different source or viewer cannot
  inherit that cursor. Existing readiness remains independent of legacy fill progress.

**Constraints:** Use current installed reader permissions, not source liveness or saved
address aliases. Do not recover a partially denied old placement as though it had been
republished with smaller membership. Keep direct row, collection, place, target, author
and active join proof, and keep other projections' evidence unchanged.

**Rejected:** Materializing grouping values on demand for every row, blanket place
invalidation on append/prepend, and holding all view reads while filling legacy dates.
