---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Appearance config reads

**Decision:** Keep motion's read schedule and deliver each accepted config response to the session-scoped appearance controller.

**Rationale:**
- One list reply covers motion, theme/layout, conversation preferences, shortcuts, and time zone. Each consumer checks its own record values.
- Per-key revision and read fences keep an older snapshot from replacing a committed value.
- A write whose reply was lost can use a suitable in-flight read or one bounded recovery read, then expose exact replay if still unresolved.

The conversation snapshot is derived from confirmed per-key state, fills absent values with
contract defaults, and excludes pending intents. Token overrides still use only theme/layout keys.
The sample receives the effective time zone from the reporter, not from a separate read.

**Constraints:** No new background requests, no default writes, and no preference state copied across service sessions.

**Rejected:** Separate visibility-triggered Appearance queries — they duplicate reads and leave runtime theme application dependent on opening Settings.
