---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Incremental grouping work

**Decision:** Scope ordinary grouping wakeups to changed material and persist split progress at each accepted window.

**Rationale:**
- The changed side of a candidate is responsible for finding new neighbors. Unchanged parts need not repeat that work.
- A connection renewal is an authorization fence, not a semantic model input change.
- Reviewed membership survives merges, splits, retries and appends. Small conversations fit a complete check; only over-budget scans need unchecked messages and bounded overlap.
- A full partition does not need a related link. An unsupported partial partition leaves its messages unchecked rather than silently completing the window.
- Recurrence applies to a resolved person's visible native accounts, not to unrelated starts.

**Constraints:** Keep permission and freshness checks at dispatch and commit; pin the reviewed overlap to the first outcome; do not move omitted messages.

**Rejected:** Global re-seeds on intake and restart-from-zero model scans — both turn routine events into historical work on the single writer.
