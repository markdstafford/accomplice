---
date: 2026-12-31
status: accepted
superseded_by: null
---
# Interface choices and why

**Decision:** Keep these interface choices, which came from the UX concept when it was shortened. The design system says how each one is drawn.

**Rationale:**
- **Settings is a page, not a dialog:** some sections need room.
- **Adding a source is a checklist, not a wizard:** part of the work happens on the source's own site, so the user leaves and comes back.
- **Surfaces have no borders, rather than hairlines or inset panels:** the list is for navigating and attention goes to the reading pane. A labeled separator marks a change of place in a conversation.
- **The toolbar crosses the window:** search and its shortcut are obvious there. There is no footer.
- **To do and pinned views show a plain title:** view chips are for browsing a collection.
- **The selected row keeps its own colors:** rows carry colored single-select values and several tags. Use a pale fill and an outline, not a solid fill.
- **The trouble banner appears in reading and triage modes too:** problems only the user can fix are rare and matter more than focus. A dismissed banner returns if the problem is fixed and then happens again.
- **The view settings menu follows Notion's closely:** it opens over the list, so the preview stays in sight while the user changes what it shows.
- **Defaults are Catppuccin, Inter and a dense layout.**

**Constraints:** The owner chose these between 2026-11-30 and 2026-12-26. Ask before reversing one.

**Rejected:** The alternatives named above.
