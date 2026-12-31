---
date: 2026-12-31
status: accepted
superseded_by: null
---
# Rejected Slack events
**Decision:** Record a decoder-rejected event's ID in the write that opens its gap, acknowledge later copies without a new gap, and describe rejected events in the local log only when the owner turns that on.
**Rationale:**
- Slack resends an unacknowledged event about 1 minute and then 5 minutes later. From Dec 28 to 31, 9 rejected edits opened 27 gaps this way.
- The decoder is deterministic, so a resend can never succeed, and the first copy's gap already covers it.
- The gap record says that something was rejected, not what. The detail names the fields so the decoder can be widened from evidence.
**Constraints:** An unreadable event still opens a gap. The receipt commits with that gap or not at all, and it isn't an accepted event. Log only fixed names and codes: never values, IDs, text or names Slack invented. The setting is off by default.
**Rejected:**
- Acknowledging the first copy: the gap closes its socket before the write settles.
- Receipts for writer-side rejections: a future-dated event or a locale candidate can succeed on a later copy.
- Re-reading the thread for any unknown difference: that read cannot establish a deletion, so one could be missed silently.
