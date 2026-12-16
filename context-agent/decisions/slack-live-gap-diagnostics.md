---
date: 2026-12-16
status: accepted
superseded_by: null
---
# Committed Slack gap diagnostics

**Decision:** Log new source-wide holds at `info` through the existing Slack
history callback, using fixed reason and rejection labels registered after commit.

**Rationale:**
- The transition from unheld to held counts a durable outcome, not a callback,
  a retry, or replacement recovery work.
- `stage`, `code`, `reason`, and the conditional `rejectionSite` and
  decoder-only `eventFamily` identify the opening check without Slack data.
- `sources/history-log.ts` explicitly selects those fields and leaves other
  history events at `debug`. Boot and emitted-worker tests use the same helper.

**Constraints:** Health and recovery strings stay separate. Access withdrawal
is part of the write; logging is best-effort and may be lost on a crash.

**Rejected:** Logging at rejection sites would count fenced and rolled-back
attempts. Promoting the entire history feed would add unrelated noise.
