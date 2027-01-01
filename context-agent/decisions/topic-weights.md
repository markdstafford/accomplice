---
date: 2026-12-31
status: accepted
superseded_by: null
---
# Topic weights

**Decision:** Work out a topic's weight from the user's strongest relationship and the topic's status, using this table. It came from the topics concept when it was shortened.

| Relationship | Active | Upcoming | Archived |
| --- | --- | --- | --- |
| Owner | high | medium | low |
| Contributor | medium | medium | low |
| Following | medium | low | low |
| None | low | low | low |

**Rationale:**
- "None" is a topic with no relationship label, for example after the user removes their only one. The topic and its assignments stay, and `attention` still receives it.
- A weight the user set directly wins, and survives changes of status and relationship.

**Constraints:** `weight.ts` in the topics package implements the table. Change both together. Expect to tune the values against real use.

**Rejected:** Keeping the table in the concept, because its values will change and the idea won't.
