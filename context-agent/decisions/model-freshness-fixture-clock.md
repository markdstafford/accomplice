---
date: 2026-12-14
status: accepted
superseded_by: null
---
# Slack model-freshness fixture clock

**Decision:** Drive Jobs with a case-local virtual clock and join the case body in Vitest's awaited finish hook before draining Jobs.

**Rationale:**
- The #110 hosted baseline timed out inside gap release/drain in both the suite and focused runs; the checkpoint loop was not the bottleneck.
- Yield between scheduled callbacks so real promise continuations and Vitest cancellation run. Drive the full 95-second virtual release window before checking exact counts; the expected publications do not rule out a delayed duplicate dispatch.

**Constraints:** Keep Job admission and time rules, the 121-second source hold, and all generated-work proofs. Close SQLite only after the worker drains. Both cases use the real broker with fake HTTP and have a 60 s [hang guard](hang-guards-not-speed-limits.md). Cleanup retains the separate Vitest hook deadline and the existing virtual drain and clock-turn bounds.

**Evidence:** Tighter guards measured the runner. The same commit finished the gap case in 4.99 s and then hit a 7 s guard on hosted Linux. In that real failure cleanup completed and the endpoint case still passed.

**Rejected:** Resetting global fake timers between cases, which does not join a timed-out body; changing worker pacing or shortening the virtual window; scripting the provider below the broker, which dropped HTTP coverage and did not prevent the timeout.
