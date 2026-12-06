---
date: 2026-12-06
status: accepted
superseded_by: null
---
# Conversation generation intervals

**Decision:** Keep installed rows as generation zero and select positive versions by a viewer's serving generation and per-key validity intervals.

**Rationale:**
- An authorized warm installation can serve without copying rows or opening the old basis.
- Appending a new version closes only its predecessor's interval. Drafts never shadow the current key, and a cold rebuild can exclude the old base without scanning it.
- A single marker selects a coherent snapshot. SQLite supplies snapshot isolation for reclamation.

**Constraints:** Fence every draft turn by binding, authority, base and cursor revision. Remove an abandoned draft before a later generation can cover its intervals. Let authorization queries, not storage versions, determine visibility.

**Rejected:** A parent chain of generation overlays — a hot indexed lookup would get slower with each promotion. Copying all rows during migration — it takes the writer away from warm installations.
