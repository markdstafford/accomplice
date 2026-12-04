---
date: 2026-12-04
status: accepted
superseded_by: null
---
# Profile discovery
**Decision:** Store profile discovery cursors separately from row backlog entries and page those cursors in the existing Attention drain.

**Rationale:**
- A profile edit can commit one scope without paying for one job per conversation.
- The drain finishes discovering candidates before applying the priority tier and row-ID order.
- One backlog address collapses overlapping author, channel, and requester evidence.

**Constraints:** Authorization is checked when editing; discovery and judgment use the current binding and permission evidence. Topic hooks still own mapping and membership changes.

**Rejected:** One live job per hit — an edit during a long import could queue an unbounded number of jobs.
