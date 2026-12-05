---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Publication permit representation

**Decision:** Share one atomic word between the writer worker and HTTP thread;
track owner, one waiting bit per class and next preference, and keep the HTTP
FIFO local. Only the writer can block on the word; HTTP waits asynchronously.

**Rationale:**
- One writer and one ready HTTP publication contend at the shared boundary.
- The non-owner class wins next when both wait, independently of SQLite's busy
  handler. The owner releases before any post-commit notification or log call.

**Constraints:** Never steal a timed-out permit. Writer timeout latches the
worker unhealthy before it opens SQLite. Content is rendered and admitted
synchronously under the permit, with no drain wait or retry of rendered bytes.
The work guard uses the reader thread's CPU time, not elapsed time under concurrent
writer load. The permit still caps waiting by wall time. Tests can inject the
transport's work clock, not the permit's wait clock.

**Rejected:** WAL plus a second head read — still races socket admission.
`BEGIN IMMEDIATE` in the HTTP thread — adds SQLite writer contention.
