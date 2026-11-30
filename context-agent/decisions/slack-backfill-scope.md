---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Slack backfill scope
**Decision:** Limit initial Slack backfill to member places returned by the initial discovery traversal and threads found in those places' history.

**Rationale:**
- Scanning all readable public channels would spend paging capacity on much more history before reaching the user's own channels and DMs.
- The frozen set gives progress a stable denominator and keeps the completed claim meaningful on restart and reconnect.
- Full reply expansion preserves an older root when a broadcast exposes it; it does not discover replies Slack hides from channel history.

**Constraints:** Complete means the fixed run period for the initial places and their discovered threads. It is not Live coverage or proof that later places, hidden replies, or unreported deletions were covered.

**Rejected:** Expanding the run on reconnect — this would conflate initial history with later membership changes. #10 must seed a separately scoped historical import for new or regained places before claiming coverage for them.
