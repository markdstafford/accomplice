---
date: 2026-12-03
status: accepted
superseded_by: null
---
# View projection reconciliation

**Decision:** Materialize identifier-only placements in the SQLite writer and
publish built-in view payloads only from a settled, permitted read.

**Rationale:**
- One transaction commits ordinals, unread bits and the predecessor edit script.
- Ref-keyed jobs carry obligations, not stale values; the final transaction
  rereads the owner ports and coalesces inputs already committed together.
- A preview read assembled by the worker is admitted under the HTTP permit
  only while its checkpoint still matches the committed writer head.

**Constraints:** Access changes fence publication at the writer commit. A
structural transition supersedes only the exact positions recorded by the
transfer, after the provider rechecks its currently readable witnesses.

**Rejected:** Client-side membership and sort — would duplicate owner policy
and allow different clients to disagree at the same checkpoint.
