---
date: 2026-12-23
status: accepted
superseded_by: null
---
# Unbuilt fields stay real fields

**Decision:** A field for a feature that is not built yet is a real, focusable, read-only input, never a styled `div`.

**Rationale:**
- The dispatcher ignores shortcuts by looking at the focused element. A `div role="searchbox"` could not
  take focus, so a click left focus on the page and typing "team" ran Triage, Done and Mute (#214).
- Read-only rather than `disabled`, because a disabled input also refuses focus and has the same fault.
- Keyboard and screen-reader users can reach it and hear that search is coming later.

**Constraints:** `editableTarget` in `keyboard/dispatch.ts` stays a list of native fields. It needs no special cases.

**Rejected:** Adding `[role=searchbox]` to the dispatcher — focus never reached the element. Removing the box —
Mark asked for it to be turned off, not removed.
