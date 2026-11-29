---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Service lock

**Decision:** Hold a dedicated rollback-mode SQLite `BEGIN EXCLUSIVE` with a zero
busy timeout in the account's canonical Accomplice directory, then in the
canonical data directory if it differs. Never unlink the lock file.

**Rationale:**
- The OS drops locks even on `SIGKILL`; no stale-file race is needed.
- The account lock prevents overrides from bypassing the per-user rule. The
  data lock prevents two accounts that can access the same directory from
  opening the same application database concurrently.
- Acquire before credential bootstrap, binding, or opening `accomplice.sqlite`.
  Only SQLite busy contention means exit 2; I/O errors mean exit 1.

**Constraints:** Resolve the home with `os.userInfo()`, not `HOME`. Keep
connections open until after HTTP drains and the application worker closes.
Release in reverse order.

**Rejected:** PID files — process death leaves stale markers; reclaiming them
introduces a race.
