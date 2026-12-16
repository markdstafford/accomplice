---
date: 2026-12-15
status: accepted
superseded_by: null
---

# Slack reconciliation

**Decision:** Use a binding-owned positive-read ledger beside gap recovery, with one frozen recent target and one coalesced successor.

**Rationale:**

- A healthy socket and a history traversal are independent evidence.
- Per-place coverage and opaque cursor continuations preserve work across outages. Coverage never leaps across a restricted window.
- Receipt-backed triggers do not wait for provider I/O. The three keyed provider pumps share the existing user-token transport and method gates.
- Older selections are not an exhaustive edit or reply audit. Rotate edit buckets by offset in the
  moving lookback and reply roots by exact key. Provider reads never prove a deletion.

**Constraints:** Keep historical bounds exact; filter inclusive Slack requests to half-open seams. A seven-day unproven bootstrap costs up to 28 quiet windows per place (3,360 at 120 places); a 72-hour established interval with overlap costs 1,560. These are workloads, not completion promises. No credentials, payloads or provider error text in the work ledger.

**Rejected:** Per-click jobs, seek cursors synthesized from message timestamps, and fake socket gaps.
