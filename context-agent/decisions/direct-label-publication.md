---
date: 2026-12-25
status: accepted
superseded_by: null
---
# Direct label publication

**Decision:** Compare reader-visible name wording and record identity-only field changes in the name transaction.

**Rationale:**
- Former names and handles only live in the current transaction. Compare after owner and derived writes settle.
- Search admitted row identities once per effective commit. Prove lead placements in ordinal blocks, parse only possible changed first-message references, and compare visible text and configured labels before writing fields.
- Reuse existing group proof and replay budgets; do not dirty placement for a cosmetic field. A cosmetic preview notice requests a new authorized read without rekeying the timeline; hard loss still purges.
- Do not rewrite source name spellings or let group handles confer membership, a target grant, or action authority.

**Constraints:** History directory pages can commit 200 names together; late profiles commit one account at a time. The sum of hold times over that tail is an acceptance gate, even if bulk replay fits a snapshot. No new store, migration, background job, or higher limit.

**Rejected:** Caching display text across reads, reverse indexing names, changing imports to batch profiles, and truncating dependency discovery while old labels are still displayed.


**Build gate:** The direct candidate did not pass the matched writer check.
See [the measurements](../wiki/readable-list-verification.md). This note records
the approved shape, not acceptance or permission to tune around the failed gate.
