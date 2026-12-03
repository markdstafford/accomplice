---
date: 2026-12-02
status: accepted
superseded_by: null
---
# Attention choice scope

**Decision:** Extend a choice only along a readable structural continuation of its recorded
coverage; do not use the surviving row ID as a growth witness.

**Rationale:**
- A post-intake structural cohort identifies the ordinary growth of each portion of a combined
  row without inferring continuity from a model join.
- Scoped predecessor links carry active and superseded coverage forward. A later split or undo
  can reverse one explicit replacement without reviving a reopened choice.
- The merge winner supplies default suppression and the undo target. Ask eligibility stays with
  each active footprint, including when its choice loses the merge comparison.
- Scope generations fence commands independently from choice, policy and content revisions.

**Constraints:** The writer uses Conversations' current viewer projection and intake positions.
If a structural cohort cannot establish continuity, do not widen a choice into it.

**Rejected:** Inherit by the shared winner or by the current row address — both can carry a personal
choice into a separately visible conversation.
