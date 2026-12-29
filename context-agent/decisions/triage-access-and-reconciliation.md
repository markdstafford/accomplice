---
date: 2026-12-03
status: accepted
superseded_by: null
---
# Triage access and reconciliation

**Decision:** Keep triage's fixed item order and confirmed outcomes separate from the live projection and its Undo stack.

**Rationale:**
- Group rows are placements; the capture uses the distinct service order, not display order.
- The source selection reconciles while hidden without preview dwell or the open-row exception.
- A content-free withdrawal ledger survives cache replacement; reconnect checks off-view refs before restoring progress or enabling actions.
- The queue keeps its last known authorized titles for tooltips. Committed projection and preview
  reads refresh titles; a filter exit leaves them alone, and withdrawal removes them with their refs.
- One dwell open per visit, as in the list. A visit starts when a different item becomes current; a new
  stream generation doesn't start one. Keying the open on the generation looped: the open's own update
  could force a resnapshot, which recorded another open. An open refused with `attention_scope_changed`
  wasn't recorded, so triage tries it again.

**Constraints:** Only confirmed unavailability removes a ref. No queue, title, or outcome persists. The preview and attention endpoints keep their permission and scope fences.

**Rejected:** Rebuilding the queue from current membership — ordinary filter changes would remove revisitable items and change the tally.
