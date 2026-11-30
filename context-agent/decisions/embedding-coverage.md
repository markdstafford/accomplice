---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Embedding coverage
**Decision:** Use a versioned desired-set ledger and a bounded, transactionally fenced log tail to promote each embedding activation.

**Rationale:**
- Counts can stay unchanged across an edit or a remove/re-add; they cannot prove coverage.
- Replaying identifier-only changes and checking current source and material evidence keeps the proof durable without retaining recipe text in open jobs.
- Scope dispatch and publication to immutable active membership so an unavailable old profile cannot block a rebuild.

**Constraints:** Promotion must share the writer transaction with retirement and must not expose the building table to similarity queries.

**Rejected:** Polling for equal row counts — can switch to a half-built or stale index under load.
