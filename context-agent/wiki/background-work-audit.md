# Background work and read admission audit (#83)

Code inspection at `4404480`; these are existing paths, not claims that a fix shipped.
See [jobs](jobs.md), [model work](../standards/model-work.md), and the
[publication permit decision](../decisions/publication-permit.md).

- `packages/jobs/src/queue.ts`: enqueue coalesces pending rows, not parked handler rows.
  Finalization can also requeue a blocked claim on a pending successor or a later global
  unblock sequence. Neither proves this key's dependency changed. Reconciliation-only
  rows are separate and intentionally coexist with successors.
- `packages/conversations/src/grouping/writer.ts`: discovery tests candidate revisions
  against grouping work rows; other producer paths call `#enqueue` directly. A blocked
  attempt need not record an evaluated revision. Track admitted input separately from
  evaluation. Preserve the per-part pending-vector obligation, not one per neighbor.
- `apps/service/src/ai-jobs.ts` returns shared dispositions to callers with no literal
  `blocked()`. Check credential unavailability, revision mismatches, and exhausted
  readiness rechecks as well as missing routes. Preserve execution pins and cost accounting.
- `apps/service/src/live/permit.ts` already alternates waiting readers and writers;
  it cannot preempt a long owner transaction. `live/transport.ts` separately caps
  rendering at 25 ms. Measure wait, hold time, and render time separately. Replay
  rejection can also be intentional (true gaps, unsafe projections).
- `apps/mac/src/connection/controller.ts` waits for the initial view before declaring
  the connection ready. Audit this with SDK resnapshot, first-run reads, and Settings:
  a healthy transport and a view that is catching up are distinct states.
- Audit runtime registrations, not only literal job names: generated-property and
  attention types register through loops, generic property computers derive names,
  and AI and Slack helper dispositions pass through callers.

## Build coverage for #83

The queue migration and scoped wake changes are described in [jobs](jobs.md). The
grouping reopen path now keeps dirty unit work and wakes it without scanning the
whole source. The synthetic 12-place emitted-worker fixture probes Browse, health,
onboarding, view directory, and AI read/save mid-import. Separate fake-provider
coverage holds configured lifecycle and asks work across multiple former recurrence
windows and checks one inference on reopen. The test inventory above is not yet
a registration-enforced CI coverage matrix. Large snapshots still serialize whole
views; the CPU budget and access/projection refusal remain in force.

## Issue comment of 2026-12-04: fresh database with a model configured

The triage could not reach GitHub, so these findings were copied in from the #83
comment at the owner's request. They are part of the issue's scope and its acceptance criteria.

Setup: an empty data folder, AI configured first (an OpenAI-compatible endpoint), then
Slack connected. First run and Settings load. Browse all conversations shows "Accomplice
service is unavailable" while the Slack import runs.

Why Browse shows "unavailable":

- A view snapshot must be built within 25 ms of wall-clock time (`maxWorkMs` in
  `apps/service/src/live/transport.ts`). Under background load it isn't, so the service
  logs `snapshot_work_budget_exceeded`, then `publication_unavailable`.
- The client waits up to `attemptMs` (30 s) for the view, then ends in `unavailable`
  (`#deadlineExceeded` in `apps/mac/src/connection/controller.ts`), though the service is
  up and answering.
- The database holds only 53 conversations. Contention is the cause, not view size.

More job types block and re-queue. With a model configured the grouping judge works, but
over 2 minutes:

| Job type | Runs | Blocked | Claims for one key |
|---|---|---|---|
| `lifecycle.evidence` | 347 | 339 | 9 (about every 13 s) |
| `attention.asks.generate` | 114 | 114 | 8 |

The log doesn't record why a job blocked. Blocked runs make no model calls, and no job
called the model twice. The service still runs about 1,800 job claims a minute for 53
conversations; about 230 are `slack.history-page`, each channel's page key claimed around
30 times a minute.

Additional acceptance criteria:

- [ ] A blocked job logs why it blocked (the missing input or route), so a park can be
  told apart from a loop.
- [ ] `lifecycle.evidence` and `attention.asks.generate` park like the grouping judge and
  don't re-queue on a timer.
- [ ] The snapshot budget can't be exhausted by background work alone. Snapshots win over
  background jobs, or the budget measures the snapshot's own work, not wall-clock time. A
  test runs a busy import and asserts that Browse all conversations loads.
- [ ] When a snapshot is refused, the client shows "still catching up" (or keeps the last
  view), not "Accomplice service is unavailable", and retries without hitting the
  30-second connection deadline.
