---
date: 2026-11-29
status: accepted
superseded_by: null
---
# SQLite writer contention

**Decision:** Take the SQLite write lock before starting an owner write callback,
and bound retries of transient busy errors in runtime job bookkeeping.

**Rationale:**
- With WAL, a deferred write can acquire a read snapshot, then fail immediately
  with `SQLITE_BUSY_SNAPSHOT` if another connection commits before the first
  write. `BEGIN IMMEDIATE` lets SQLite's busy timeout apply before reading.
- The job scheduler retries a busy pump with fresh state after 10, 20, and
  40 ms. Finalization and timeout retries repeat bookkeeping, not the handler
  or an already-dispatched provider call.

**Constraints:** There is still one service writer. Service fixtures seed SQLite
before launch or after stop. To inject a Slack failure during a run, use the emitted
writer's test-only IPC and connection-local triggers. Committed readers remain
deferred, and the service holds the publication permit before taking the
SQLite write lock.

**Rejected:** Retry the entire handler on a busy finalization; the provider
may already have accepted its call. Add a second live writer to tests; that
violates the service's ownership model.
