---
date: 2026-12-25
status: superseded
superseded_by: ai-one-sender
---
# Claude Team handoff and holds

**Decision:** Use the immutable subscription target and a separate Team gate in the existing
writer/broker path; keep accounted handoffs, answered allowances and unanswered schedules separate.

**Superseded:** #234 replaced the grant, the single subscription record and the Team gate with
[check choices](ai-check-choices.md) and [one sender](ai-one-sender.md).

**Rationale:**
- Before each handoff, check the current account, workspace, model, runtime, route
  and grant. The writer commits the possible send, pin, budget and usage before handoff.
- The broker serializes the final begin and synchronous handoff with owner configuration commits,
  not with runtime preparation or completion. Positive identity or billing mismatch can fence a
  generation. A possible send is settled as indeterminate and keeps its
  next slot behind the owner gate. Resume requires a
  matching inspection; it releases the saved phase rather than resetting it.
  Missing session evidence does not replace the last confirmed binding or revoke a grant.
- The Jobs publication dependency is checked in the same transaction as the producer's guards.
  A revoked result parks the obligation and cannot replace the last permitted result.
- An unanswered handoff is accounted for without spending answered allowance. The first retry is
  prompt when the destination is eligible; later waits from the preceding send are 1, 2, 4, 8, 16,
  then 24 hours repeatedly. An unanswered or indeterminate delivery is not a valid finding.
- Regular splits allow one answered submission per unchanged window; other supported recipes allow
  two under existing repair rules. There is no Team next-day retry for unusable answers.
- Accomplice doesn't ask about workspace permission or billing, and doesn't ask before paid extra
  usage. The earlier form had ten fields, started on answers that blocked AI and expired every 30
  days. A note in Settings and the daily limit (#108) cover cost instead.

**Constraints:** No runtime, tool, auth or billing fallback, and no upstream request or dollar
ceiling. The official status/model control channel sends no prompt and is not execution proof.
The adapter requires pinned isolation, matching account, input framing and completion controls.

**Rejected:** Owner attestation with expiring billing authorization — it blocked use without
verifying permission or cost.
Use a fake Anthropic HTTP endpoint — it misstates authorization and usage provenance.
Reset allowance on route change — changing a route is not evidence that a prior prompt was not sent.
