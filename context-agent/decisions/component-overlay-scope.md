---
date: 2026-11-30
status: accepted
superseded_by: null
---
# Component overlay scope

**Decision:** Each set of shared overlays uses an explicit portal target; a dialog replaces that
target for its descendants with its own content element.

**Rationale:**
- The preview can be scrolled without clipping floating UI. Its target shares the derived colors
  and inherits density, type, and motion from the same lab root.
- A nested overlay remains within its modal's focus scope and accessible subtree. The dialog
  scrolls an inner body, leaving the nested portal target outside that scroller.
- Toast placement measures the invoking preview, not the portal. Dismissals carry the toast ID
  so a stale observer or timer cannot clear its replacement.
- Tooltips coordinate by the portal's document: a new hover or focus closes the previous tooltip,
  including when re-entering a trigger after a keyboard-driven label change. Radix still handles
  placement, accessible descriptions, and dismissal.

**Constraints:** The Mac host remains the outer modal. The portal and announcer must stay inside it.

**Rejected:** A default portal on `document.body` — loses scope and can be hidden by the active modal.
