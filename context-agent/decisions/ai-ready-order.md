---
date: 2026-12-28
status: accepted
superseded_by: null
---
# Ready AI order

**Decision:** Use an AI-only rank and grouping snapshot inside the existing Jobs worker, without changing its shared-lane arbitration or persisting a park verdict.

**Rationale:**
- The strongest *ready* legacy AI bid competes with the ordinary head for the lane. Only the job that takes an AI place uses the conversation and step rank.
- Reserve the existing destination before claiming. Recheck the order and grouping at the writer's send permit, not by withdrawing a send that already started.
- A pending contender on a different destination cannot take a send turn when its limiter has no room. A pending ask still gets its ordinary debounce turn and remains a dependency for attention.
- Unsent preparations still constrain their conversation even on a different
  connection. At the final permit they are input to the same hold/rank policy,
  not contenders for a place on the healthy connection.
- Persist active time, not a stall flag or an expiry timestamp. A current grouping obligation and its covering facts can change while a check is unsent.
- Grouping behind newer ready work is waiting its turn, not stuck. Each clock pauses then, judged only by the connections its own work could use. Newer work on one connection can't hide a stuck judge, or keep a check parked, on another.

**Constraints:** No extra queue, provider preparation in the candidate scan, daily wake outside `DailyChecks.reconcile`, or cross-authority Settings counts. Existing grouping algorithms and publication guards still decide what changes.

**Rejected:** A FIFO of admitted AI checks — it spends shared admission on a stalled connection. Wall-clock grouping deadlines — they age out work behind the front and while the service is down.
