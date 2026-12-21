---
date: 2026-12-21
status: accepted
superseded_by: null
---
# Source message body storage
**Decision:** Store the Markdown and evidence in one optional message-keyed tuple, separate from legacy message reads and maintained by the existing common-record transaction.

**Rationale:**
- Two non-null fields in one tuple distinguish missing normalization from a successfully translated empty string.
- Body evidence has its own accepted revision; observation and reaction changes need not repeat translation or rewrite evidence.
- Legacy reader queries neither fetch nor decode the new payload.

**Constraints:** Connector-owned synchronous normalization only; use admitted fields and source-local identity anchors, not names or access grants. No migration backfill or emoji catalog.

**Rejected:** Embedding the evidence in the legacy message row — it would make existing full-row reads fetch and decode unused data.
