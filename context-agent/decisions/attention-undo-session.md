---
date: 2026-12-18
status: accepted
superseded_by: null
---
# Attention Undo session

**Decision:** Keep confirmed choice history in the service-session controller; keep preview reads, selection effects, and notices in the active view and mode.

**Rationale:**
- One serialized lane dispatches applies, toggles, and Undo. Undo asks the service about an action ID, not whether its original row still appears. The receipt's final active choice, not a saved row or suppression, drives the affordance and triage outcome.
- A known replacement makes its predecessor dormant. A receipt can restore that exact ID at its old stack position. A conflict, denial, confirmed undo, or access barrier retires an entry; no later receipt re-enrolls it. Directly toggling an authorized active choice still works.
- The receipt fence compares access at submission with current barriers for both known scopes and every part in the response. Session replacement cancels even pending work. View switches discard their projection and feedback, not barriers or history.
- Lists advance against committed occurrences in the captured order, skipping duplicates of the same item. Undo may wait for the affected projection to settle, but navigation and withdrawal cancel the return. Triage applies outcomes and returns only within its fixed authorized queue.

**Constraints:** No durable history replay, new command, or change to companion opens. Only the active mode handles Undo. Native Edit keeps its text Undo; the separate item-action entry emits a click without claiming the configured keyboard shortcut.

**Rejected:** Use marker expiry as stack lifetime, use a cached row to restore selection, or ask the original row to prove scope before an Undo.
