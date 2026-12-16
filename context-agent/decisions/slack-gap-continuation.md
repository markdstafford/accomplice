---
date: 2026-12-16
status: accepted
superseded_by: null
---
# Slack gap continuation
**Decision:** On a same-session intake interruption or transport loss, preserve the first unfinished gap scan and coalesce later gaps into a single successor.
**Rationale:**
- Resetting the two-minute overlap on every new opening can indefinitely postpone the first history request.
- Fixed bounds preserve cursor validity. The original job loses ownership immediately. Its replacement starts only after the new access check, with the new generation and existing place epoch checks.
- The latest run owns staging. Only its completion can report current and release the scheduled reply lane. After gap history and thread seeding finish, scheduled history and discovery can use their own methods while gap replies drain.
**Constraints:** Restart, binding change, wake, credential failure or incompatible bounds require a fresh scan. Preserve coverage limits, page evidence and rate floors. No schema change.
**Rejected:** Extending the in-flight scan end invalidates previously checked windows. Dropping the overlap removes protection against delayed events.
