---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Property withdrawal hints

**Decision:** Retain opaque former support edges as recovery hints, retaining the property
content version only on former direct property dependencies.

**Rationale:**
- The access walk runs before any slot replacement, preserving both paths in a fan-in even
  when a later path targets a different slot. Inherited evidence tracks the consumed snapshot,
  not whatever an upstream property happens to expose now.
- If a zero-debounce rule tried to read a withdrawn model before the model could run again,
  the model can enqueue that direct pending dependent on its next visible content publication.
  An access failure must not publish empty or retry unconditionally.
- The recovery marker does not take part in cycle detection, access checks, or stale-only
  invalidation. Publication replaces all old hints.

**Constraints:** Only removal and recovery run on the withdrawal graph. An ordinary edit or
publication uses at most one hop and never restores old payloads, explanations, or name text.

**Rejected:** Reuse all old direct/inherited edges as live dependencies after withdrawal.
