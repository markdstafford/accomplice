---
date: 2026-12-25
status: accepted
superseded_by: null
---
# Browse preparation rotation

**Decision:** Mark the verified preparation finished after certification and move its
whole directory aside only when the next held preparation needs a new backup.

**Rationale:**
- A finished record describes the pre-update basis, not authority after later writes.
- Directory publication and parent sync put a checked pair in place before migrations.
- If only the aside exists, live data has not been changed by the new attempt. An
  interrupted published pair remains authoritative for both resume and guarded restore.

**Constraints:** One verified pair at rest, two during rotation, plus the verification
copy and existing reserve. Keep protected-data comparison and failed-store preservation.
Never treat cleanup as free space before it happens.

**Rejected:** Timestamp selection or restoring the aside — could silently discard
protected writes made between updates.
