---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Conversation identity

**Decision:** Divide old identities before ranking join candidates; keep the earliest member's part
on a split, and the earliest input on a merge, using immutable creation order to break time ties.

**Rationale:**
- A late older message on its own does not rename an established identity.
- A shared identity and a viewer address answer different questions. A viewer address derives from
  a birth operation and a readable anchor, not from the shared winner or its redirect.
- A saved address follows its last retirement cohort. That cohort is replayed from the authorized
  before-state of the transition, not read from a current-row cache or a successor's membership.
- Explicit cuts travel with members across later structural reflow. Joins retain independent,
  anchored proof bundles instead of treating a combined identity as proof of any later join.

**Constraints:** Write placement with the CommonRecords transaction. Project grouping using current
access and do not use the historical address registry as an authorization store.

**Rejected:** Redirect retired shared IDs to their winner, or freeze the most recently cached row.
Both lose members after a split; shared redirects also disclose hidden joins.
