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

**Constraints:** Keep Job admission and time rules, the 121-second source hold, and all generated-work proofs. Close SQLite only after the worker drains. Only the gap body has a 7,000 ms hang guard; endpoint uses the 5,000 ms default. Cleanup retains the separate Vitest hook deadline and the existing virtual drain and clock-turn bounds.

**Guard rationale:** On the full-window fixture, [matched Linux runs](https://github.com/markdstafford/accomplice/actions/runs/49434917715/job/152169263057) and [endpoint-first Linux probes](https://github.com/markdstafford/accomplice/actions/runs/49434921957/job/152169275474) hit the old guard during gap release/drain even with successful cleanup. The longest whole case was 5,191.756 ms, including 182.900 ms of cleanup. The first revised guard is about 1.81 s above that censored total, not a proven margin against completion. Measure full successful phases and whole-case margin on the exact candidate. Retain and pause on any unforced miss; do not raise the guard again.

**Repair:** The exact-head PR check timed out again at 7,000 ms, despite the
matched supplemental suite completing at 5.567 s (4.023 s in release/drain).
Keep both deadlines and remove transport work from the gap fixture. Its
scripted call port uses the fixed, credential-free endpoint observation but
still runs the real final writer admission and records every paced call. The
endpoint case still uses the real broker to classify its synthetic HTTP 402.
The phase data locates the expensive phase, not its internal CPU costs; confirm
the savings and isolation on the repaired head before accepting it.

**Rejected:** Resetting global fake timers between cases, which does not join a timed-out body; changing worker pacing, shortening the virtual window, or raising global timeouts.
