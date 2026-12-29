---
date: 2026-12-29
status: accepted
superseded_by: null
---
# Browse input proof

**Decision:** Keep one reader-side Browse basis per service provider, supported by the transactional input keys in migration 0052 and the existing placement and visibility predicates.

**Rationale:**
- Same-head quiet writes and writes on other SQLite connections can change evidence without changing the public log. The 8,192-slot ring records typed keys (including old identities), not loss decisions.
- Placement proof and directory contributions have separate reverse edges. A membership/unread change does not dirty placement; a row proof rewrite is checked even if nobody depended on the old address.
- The directory only reuses positive existential witnesses. If that witness changes, check the current address and apply exact per-view contributions. Rendered fields, reference names and bodies never belong to this cache.

**Constraints:** Work is admitted at the current input revision beneath the shared permit. Old durable access fences, topology admission, coverage, clock-sensitive Slack admission, and the exact REST response fence are independent. Never bless stale stored placement with a corrected snapshot. On deferred replay close the live response at its last marker; the provider, not the stream, owns the unfinished proof.

**Rejected:** Classifying access losses on the writer; deriving input changes from the public head; reusing effective-property payloads across reads.
