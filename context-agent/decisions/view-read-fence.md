---
date: 2026-12-13
status: accepted
superseded_by: null
---
# View read fence

**Decision:** Prepare built-in REST snapshots and directories across short committed read scopes, fenced by database ID, log head, and a transactional revision of their serving inputs.

**Rationale:**

- A directory can cost more than its selected snapshot. Count indexed, currently authorized members without building other views' rows.
- The log head detects live changes but cannot detect same-head changes to access, support, or placement. SQLite's value comparisons leave the revision stable for identical updates, while inserts and deletes always invalidate.
- Group occurrences have their own ordinal index; a page doesn't have to join and sort a whole group. Re-derive groups anyway: saved placements alone cannot prove current bucket values or names.

**Constraints:** Only built-in REST uses continuations. Re-enter the publication FIFO after a real event-loop yield. Keep the 25 ms reader-thread CPU limit and yield near 12 ms. Only the final fenced turn submits a response. Never retain a read scope across turns or use the private revision as a live marker. A changed fence discards the entire attempt, including proofs and bytes.

**Rejected:** Single longer permit, whole-response serialization, partial HTTP responses, or pinning a WAL read transaction across yields.
