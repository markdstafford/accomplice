---
date: 2026-12-18
status: accepted
superseded_by: null
---
# Narrow list and preview

**Decision:** Keep window rules in shell geometry, size conversation affordances by their
own panes, and hand off focus only when a measured width change removes its owner.

**Rationale:**
- The splitter changes pane widths without changing the window. Named CSS queries compare the
  list content box with 460px and each summary slot with 8ch; the inner text cannot affect
  the slot's allocation.
- Preview actions compare the unrounded preview border box with 400px. The shared header
  keeps one More trigger and menu and uses ref detachment to capture removed focus. It only
  restores when the same authorized preview is current and focus is still unowned.
- A virtual anchor uses either the list's top edge and collision rectangle or the toolbar
  trigger and viewport. Its real context element lets Radix observe pane resize and scroll
  without replacing the settings panel, input, or focus scope.
- Tooltip suppression counts open surfaces per overlay scope. Dropdowns keep it active through
  close autofocus so a handoff can open the next surface in the same commit.

**Constraints:** Window cutoffs stay inclusive at 900, 680 and 440px. Width never writes a
preference or action, changes selection, or changes Undo lifetime. Triage does not use
the list-preview overflow rule. A withdrawal clears the projection's view directory until the
view catches up; `mac-shell.tsx` keeps the same live view's definition through that gap so
View settings stays open, and a different view, session or removed view still closes it.

**Rejected:** Window-only CSS breakpoints for pane actions, a minimum summary width that
competes with the title or chips, and separate popovers or More menus for each layout.
