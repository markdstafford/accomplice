---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Publication permit representation

**Decision:** Share one CAS word for ownership, timestamp/sequence, preference and intent, with a local HTTP FIFO. A continuous writer request allows a preferred reader 10 ms, then can bypass queued intent on a free gate, never ownership.

**Rationale:**
- A queued reader does not hold SQLite. The writer should not stop the service when the main thread is temporarily unscheduled.
- A save expires after one second. A younger owner is watched separately on its own one-second deadline by the writer isolate, including during later blocking waits.
- Release matches the acquisition and can latch its own overlong watched hold before a successor, even if the watcher has not run.

**Constraints:** Contention is a pre-transaction storage result, not permission to rerun the whole action. Jobs may retry bookkeeping only and use existing lease recovery for an unstarted publication. Keep the FIFO, fixed diagnostic kinds/fields and the reader CPU guard. No SQLite from the timer, telemetry or CAS.

**Rejected:** Treating queue intent as ownership; waiting past the save deadline for a younger read; stealing an owned permit; WAL plus a second head check.
