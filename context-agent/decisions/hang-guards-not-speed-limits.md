---
date: 2026-12-15
status: accepted
superseded_by: null
---
# Hang guards, not speed limits

**Decision:** Pull request checks assert behavior. Time limits in them only catch hangs; speed is recorded, and the synthetic import is compared on one machine in a [separate workflow](paired-import-and-quarantine.md).

**Rationale:**
- From 2026-12-05 to 2026-12-15, 10 of 15 pull request runs were red. Three were only timing or CPU limits and two were only the owner's Mac going offline. Two contained a clear code defect.
- Hosted Linux runners varied about 2x on identical code. Across 33 runs, the 12-place import time tracked the speed of unrelated tests in its shard (r = 0.89).
- Raising a limit a little (45 to 60 s for import, 5 to 7 s for the Slack gap case) bought days, then failed again.

**How it applies:**
- Unit and integration tests default to 30 s. Set a longer guard where a normal run needs it, several times the slowest hosted run.
- CI job caps are hang guards too. Keep PRs inside the 10-minute target by splitting or cutting work, not with a tight cap.
- Log elapsed, hold, and work times. Do not assert them.
- The 25 ms reader-turn CPU limit stays in `apps/service/src/live/transport.ts`. `live/transport.test.ts` checks its logic with a controlled clock. The large Browse fixtures retry a `*_work_budget_exceeded` or `view_request_timeout` 503 up to four times, as the app does, and log each retry. Any other 503, or a fifth refusal, fails.
- A handoff timeout is not retried: that would hide a lost wake.

**Constraints:** The separate comparison covers import only. Other timing logs still need inspection.

**Rejected:** Retrying whole tests or jobs, which hides real races; raising limits case by case; relaxing the product limit.
