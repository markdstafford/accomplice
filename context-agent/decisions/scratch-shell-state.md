---
date: 2026-12-01
status: accepted
superseded_by: null
---

# Scratch shell state

**Decision:** Keep window layout and source warnings separate from the committed scratch projection.

**Rationale:**
- One viewport width drives shell mode, keyboard behavior, and rendered slots. Explicit in-place,
  explicit overlay, and peek are independent. Only in-place visibility changes the content width.
- App keeps the unclamped preview share by view ID. The effective width is clamped when rendered;
  resizing the window or stacking never overwrites the share. Layout changes rebase motion geometry.
- The listbox resolves selection against the current projection before rendering either pane.
  Neither the shell nor Settings owns a duplicate copy of scratch rows. Emptying a focused
  list hands focus to the current toolbar heading; holdback still defers list focus restoration.
- The skeleton timer belongs to the continuous loading interval, not to the keyed list or
  credential session.
- The shell source read is bound to the ready session and view generation. Sources temporarily
  owns reads while open and forwards its accepted observation for warning classification.
  Settings can restore focus against that observation without waiting on another request.
  A shell epoch change fences health reports but never tears down a Sources action.

**Constraints:** No width or health persistence, separate preview fetch, new action transport,
or new Settings mode in #49. #51 adds a separate page mode while keeping these view and health lifetimes.
The local scope and native HTTP/navigation guards are unchanged.

**Rejected:** CSS-only breakpoints paired with separate input thresholds — the overlay could
render in one mode but dismiss or focus as if it were in another.
