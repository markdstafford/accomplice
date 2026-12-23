# Slack history wiring

- Initial connection and verified repair call `SlackBackfill.seed` inside the connection writer
  transaction. Startup uses the same hook after job lease recovery. The source identity lock,
  frozen time/depth, discovery job, and initial health commit together.
- The writer owns the SQLite transaction and checkpoints. The main thread owns the private
  user-slot read and fixed-origin Web API call. A dedicated port transports bounded requests,
  safe responses, and cancellation; it never sends token bytes. Reading history does not open
  Socket Mode. Validation currently uses disjoint Web API methods.
- An exact stored job ID and generation fence each page. A page transaction writes accepted
  records, Properties material and provenance, changes, active successors, and coverage. The
  reconciliation job checks only pending obligations with assigned jobs. It accounts for a dead
  job with a gap, not a cursor advance. Directory and bot work do not hold the history barrier.
- Pages wait on `historyAccess(sourceId)` (`live/state.ts`) while Slack access is closed, and the
  sweep skips waiting pages, so a missed wake stops the import until a restart. Two things reopen
  access and both must wake it: a released hold (`source-gate`, in `backfill.ts`), and a
  confirmation after a lapse of more than 20 seconds, which records no hold and changes no gate
  (`sessionReady` in `catch-up/recovery.ts`). Not covered: a wall clock that steps back by under a
  second just after a confirmation closes access until it catches up, and nothing wakes a page that
  parked meanwhile until the next lapse, hold release or restart. `apps/service/src/sources/history-access.test.ts`
  covers the lapse, a response in flight at the lapse, a real loss, and a restart while waiting.
- History windows are UTC 24-hour intervals anchored at the run's fixed high-water mark. A window
  closes only after all its place history pages and newly discovered threads are accounted for.
  An explicit tombstone returned by replies counts as a seen root; its content stays deleted.
  A failed thread still makes the run Limited, but does not break ordinary place coverage. Its
  durable limit is keyed by root and projected as a thread-reply gap. Range originals apply known
  thread limits only to threads discovered in the requested range. Discovery never adds later joins
  after its traversal has ended. The next feature can create separate per-place obligations.
- History and originals share the destination gate, binding checks, material writes, and durable
  observation counter. Method-specific Retry-After floors persist independently of coverage
  and validation notices. A sequence orders matching revisions, not Slack edit chronology.
- `slack.backfillDays` is the `backfillDays` key of namespace `slack`. New runs default to 30;
  changing the setting does not mutate an existing run. The history import does not set Live
  coverage or expose an originals route.
- The emitted-service process-kill and worker integration in `apps/service/src/sources/source-history-import.int.test.ts` uses synthetic
  data only. Its faster pacing is private to the fixture. A gap can be durable while history
  still shows Loading, so the restart and gap tests poll the specific source for Complete or
  Limited before checking final coverage and SQLite rows. Allow separate settling time for the
  restarted and uninterrupted scans in the process-kill test. Poll coverage every 200 ms to avoid
  adding read load to the worker. The process test consumes the committed rate-limit event and
  checks the retry floor without trying to sample the brief delay in the health response.
  Focused package tests cover mapping, version ordering, properties withdrawal, and health at
  the retry floor using a controlled clock.

## Reusable import proof
New per-place history pages can record exact half-open bounds, the live binding key and place
epoch. Reconciliation proves the contiguous terminal import range against pages and limits;
an upgraded row without this provenance is not a checkpoint.
