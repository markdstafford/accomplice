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
- A limit is about the provider until the same question meets one again after the provider worked.
  Then it uses the unanswered phase and deadlines. `sentAt`, `dueAt`, `reason` and `generation` on
  the saved row are enough to tell, so there is no new column. `dueAt = sentAt` means due now.
  A release sets the phase to 0, but only for a check whose current wait came from a limit. If it had
  earlier unanswered sends, their part of the phase goes too, since one number holds both.
- Refused checks go last and take turns by due time. Ordering them by phase let a bad check with a
  lower phase win every trial on a quiet account.
- A slot belongs to a connection and moves with its step's choice, without moving the
  deadline. See [check choices](ai-check-choices.md).

**Constraints:** Never write a property just to advance a deadline or a batch. Incomplete status
projects current conversation, source and place proof; omit ownerless work whose complete proof
cannot be checked.

**Rejected:** Use `repeat-after-healthy-probe` for limits — it marks only the one question that
opened the pause, turns the failure into a permanent stop, and accounts have no test prompt.

**Rejected:** Raise Jobs' attempt ceiling — it does not preserve an input's retry phase and would
change execution and recovery policy for unrelated work.
