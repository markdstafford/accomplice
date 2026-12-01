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
- Reviewed membership survives merges, splits, retries and appends. The next window needs only unchecked messages and bounded previous context.
- Recurrence applies to a resolved person's visible native accounts, not to unrelated starts.

**Constraints:** Keep permission and freshness checks at dispatch and commit; pin the reviewed overlap to the first outcome; do not move omitted messages.

**Rejected:** Global re-seeds on intake and restart-from-zero model scans — both turn routine events into historical work on the single writer.
