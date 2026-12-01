---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Settings shell mode

**Decision:** Keep the normal shell mounted but hidden and inert while the active Settings section renders in its own shell layout.

**Rationale:**
- The live subscription, selected item and view widths survive entry and exit.
- The hidden list updates its selection from commits but suspends effects; return establishes fresh geometry without replay.
- App can hand Sources sole ownership of its read lifecycle and restore focus against the latest accepted warning.
- Each section releases its observers and drafts when it unmounts; the overlay target stays outside the scroller.

**Constraints:** Settings is not another window or a modal. Section confirmations remain modal and handle Escape first.

**Rejected:** Swap out the whole normal shell — loses its active selection and pane state even when the view remains live.
