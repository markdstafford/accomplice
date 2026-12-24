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
- In a settled view, remove all dirty refs from committed distinct order before
  inserting admitted dirty refs by binary search. Retain clean rows' unread
  bits. Only a rebuild enumerates, re-admits and sorts every candidate. One
  changed row can still use the single-move script; batches use the predecessor
  diff.
- A preview read assembled by the worker is admitted under the HTTP permit
  only while its checkpoint still matches the committed writer head.

**Constraints:** Access changes fence publication at the writer commit. An
invisible row encountered during a sort probe fences the view and schedules a
rebuild rather than using its sort values. Group placement derivation is separate
and unchanged. A structural transition supersedes only the exact positions
recorded by the transfer, after the provider rechecks its currently readable
witnesses.

**Rejected:** Client-side membership and sort — would duplicate owner policy
and allow different clients to disagree at the same checkpoint.
