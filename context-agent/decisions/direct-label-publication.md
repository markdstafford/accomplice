---
date: 2026-12-25
status: accepted
superseded_by: null
---
# Direct label publication

**Decision:** Compare reader-visible name wording and record identity-only field changes in the name transaction. For up to 32 effective account and place changes, narrow candidate rows in one SQL read before the existing proof. Above 32, use the full pass.

**Rationale:**
- Former names and handles only live in the current transaction. Compare after owner and derived writes settle.
- The SQL read adds rows with a changed ID in the first eligible normalized prefix, a member in a changed DM or group DM, or a saved view that displays a changed property kind. A substring hit is only a candidate. Prove the lead, parse exact references, check permission, and compare displayed wording before writing fields.
- Reuse existing group proof and replay budgets; do not dirty placement for a cosmetic field. The owner approved optional `soft: true` on the existing ID-free preview notice. It requests an authorized reread without purging the timeline; a hard notice still wins.
- Do not rewrite source name spellings or let group handles confer membership, a target grant, or action authority.

**Constraints:** History directory pages can commit 200 names together; late profiles commit one account at a time. The sum of hold times over that tail is an acceptance gate, even if bulk replay fits a snapshot. No new store, migration, background job, or higher limit.

**Rejected:** The unfiltered search for small commits, caching display text across reads, reverse indexing names, changing imports to batch profiles, and truncating dependency discovery while old labels are still displayed.

See [writer measurements and verification](../wiki/readable-list-verification.md).
