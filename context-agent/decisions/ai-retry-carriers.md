---
date: 2026-12-24
status: accepted
superseded_by: null
---
# AI retry carriers

**Decision:** Store provider retry eligibility beside the usage ledger rather than changing Jobs'
lease, claim limit, priority, or defer policy.

**Rationale:**
- A possible send counts in usage; an unanswered send does not use an answered allowance.
- The retry record has an opaque logical key for scoped wakes and a separate Jobs key for a
  producer to verify before it creates a successor. An existing same-key carrier
  can adopt the slot after reproducing its basis. Never recover by reading a terminal payload.
- Use absolute UTC deadlines for the next slot. The destination owns FIFO and a grant-started
  guard independently of the saved deadline and the lease.
- A first API timeout can have a diagnostic without opening a destination pause. Failed writes
  close admission in the writer rather than relying on a cached HTTP health projection.
- Record authorized execution before admission. Ordinary Jobs exhaustion stops that
  basis; it does not reissue or erase an admitted lease interruption. Completion
  and retirement of the carrier hide its row while bounded cleanup runs.
- Moving a task off Team moves its waiting slot to the API endpoint without
  moving the deadline. The old Team pin stays in history. The guarded route
  continuation takes over the slot and any reply owner in the same commit
  that finishes the old carrier, so retention never sees the slot as finished.

**Constraints:** Never write a property just to advance a deadline or a batch. Incomplete status
projects current conversation, source and place proof; omit ownerless work whose complete proof
cannot be checked.

**Rejected:** Raise Jobs' attempt ceiling — it does not preserve an input's retry phase and would
change execution and recovery policy for unrelated work.
