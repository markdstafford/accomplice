# Change log and jobs

The service composes jobs in its existing SQLite writer thread. No jobs, change-log data, or
test hooks are exposed over HTTP. The service becomes ready after schema migration, stored-job
validation, interrupted-lease recovery, and idempotent recovery hooks.

## Writing producers

- Register each change kind using `database.changeLog.registerKind`. A strict field map allows
  identifiers, lists of identifiers, and closed enums of change kinds. Lexical checks don't turn
  arbitrary text into an identifier: only use actual reference IDs, never content or secrets.
- In one `database.transaction(tx => ...)`, write the domain record with `tx.db`, call
  `tx.recordChange`, and enqueue follow-up work with `jobs.enqueue(tx, ...)`. Pass the same scope
  to helpers. Transactions, reads, and publication callbacks must not return promises. Escaped
  scopes and prepared queries expire. If you can safely derive missing obligations from durable
  state, register a startup hook that checks and seeds them in a short transaction instead.
- Use `database.changeLog.snapshot` for a consistent head and snapshot read. `readAfter` only
  reads retained rows; it is not an authorization or resume check. Subscribe to heads as local
  wake signals, not delivery. Retention runs inside `commitIfCurrent`, and commits one bounded
  prune batch, the next occurrence, and completion together.

- **Keep source transactions cheap.** A hook that runs for every imported message
  (a CommonRecords projection, a placement or material callback) runs on the single
  writer inside the history page's transaction. Do no reads of content, versioning or
  candidate search there. Record what changed (one row or an invalidation through a
  reverse index) and enqueue one debounced job that drains it when intake is quiet.
  A priority class alone does not help: free slots let a background job run beside
  import, and both need the writer. `conversations.grouping.refresh` is the pattern.
  The 12-place import test in `source-history-import.int.test.ts` logs uninterrupted time
  and rejects model jobs that cannot run. See the budget in [commands](commands.md#verification-budgets-76).

- **Keep per-row catch-up out of the way.** Background jobs with the same base priority run in
  due-time order, and nothing ranks below the default. So N jobs queued in one transaction
  run ahead of every background job queued after them, and the transaction pays for N
  enqueues. Record the rows and let one drain job queue a few per step
  (`attention.judge.drain`, `conversations.grouping.refresh`): its continuation is younger
  than the jobs it queued, so other work interleaves. A short multi-step chain that must
  stay responsive after an import takes the top base priority in its class instead, as
  `slack.participant-directory` does; that is safe only because one such job exists at a time.
  Reserve the `live` and `user-visible` classes for what the user just did.
- **`requiresResnapshot` is global.** Any stream replaying across the entry is rejected,
  whatever views it follows. A row leaving a view is `withdrawal: true`; the kind's live
  provider turns that into a `withdrawn` event.

## Writing handlers

- Register a stable type and synchronous Zod schema through `jobs.defineJobType`. Keep payloads
  JSON-safe: use reference IDs, not source content, credentials, or attempt-local evidence.
  Keys start with `<type>:` and the suffix names an opaque obligation. Reuse the key when the
  newest pending trigger can replace older ones. Debounce moves eligibility, not the maximum-wait
  deadline. A retry or defer floor can delay an eligible window; a local key gate prevents overlap.
- Before slow work, use `ctx.read` to capture evidence, and then use `ctx.call` for destination I/O.
  Register per-destination rates, bursts, and in-flight caps through `defineDestination`. Respect
  cancellation and bound how many calls you begin in each unit. Throw `ProviderRetryAfter` for a
  typed provider delay; it holds that destination and doesn't replay the call. Permits remain held
  until calls settle. The worker releases its slot during waits and ranks runnable continuations
  beside new claims.
- Publish only via `ctx.commitIfCurrent`. Supply read-only `accessIntact`, `notSuperseded`, and
  `inputsUnchanged` guards against the current database. Check all supporting material against
  captured evidence. The worker tests ownership first, and applies those guards in that order.
  If only inputs changed, write with `stale: true`; a refresh reruns the obligation with its
  original payload (or preserves a newer pending successor). Only retention and synthetic
  fixture types use the composition allowlist for `noDomainGuards`.
- Use `blocked(reason)` for a setup dependency and `jobs.unblock(tx, reason)` in the setup
  producer; use a stable safe reason such as `needs-setup:route:summary`. The global sequence is a
  claim watermark; `job_wakes` tracks each reason separately, including a wake racing finalization.
  A parked handler absorbs new inputs and is not made eligible by an enqueue or unrelated wake.
  Use `defer(until)` only for a real clock boundary. It preserves a due-time floor through subsequent
  triggers. Neither disposition spends an attempt. See [parking fences](../decisions/parking-wake-fences.md).
- For the #9 and #12 backfills, keep the authoritative checkpoint in the database, keyed by the
  obligation. Read it at the start of every handler. In one `commitIfCurrent` callback, persist
  the completed batch, update its checkpoint, and return `continueWith(payload)` if work remains.
  The batch, checkpoint, and successor commit together. A newer pending trigger wins over
  `continueWith`; its payload need not carry a cursor because it reads the saved checkpoint.
- A provider may accept a call before the service records the result. Use safe retry only when
  replay is safe even then. An expired normal claim counts as a failed attempt. With
  `onLeaseExpired: 'reclaim'`, the worker replays the handler only if the type declares
  `retry: { kind: 'safe', ... }` and has attempts left. With `retry: { kind: 'never' }` or an
  exhausted budget, the job goes `dead`.
- `reconcile-only` switches the existing obligation to its reconciler; it never merges it into
  an ordinary successor. Reconciliation is parked with an internal reason in `blocked` so it
  can coexist with a pending successor without bypassing the key gate. An explicit reconciliation
  failure is terminal.

## Upgrades and operation

Keep persisted schemas compatible or ship a transactional migration covering pending, blocked,
and interrupted work. Preserve key identity, durable timing, and recovery safety. A deliberate
identity migration must also preserve/recreate the immutability trigger. Startup quarantine is
a fallback, not an upgrade strategy: unknown types and invalid payloads are kept as dead jobs and
any open attempt closes with a fixed code, before handlers or recovery hooks run. Quarantine
doesn't log invalid names or payloads and doesn't block readiness.

Job events travel over worker IPC to the private service log. Block events include a safe dependency
reason and say `parked` or `recheck`. Never include payloads, secrets, or provider error text. Expired attempts cannot publish; a handler that
won't unwind within the grace period fails the worker so supervision can restart it.
Transient SQLite busy errors in the runtime pump and completion/timeout bookkeeping get
three retries (10, 20, 40 ms) before supervision takes over. This does not replay a handler
or consume a job attempt for a failed claim. See [writer contention](../decisions/sqlite-writer-contention.md).

## ADR-009 mechanisms

| Mechanism | Implementation |
| --- | --- |
| Record jobs with the change | `packages/store/src/database.ts` owns the writer scope; `packages/jobs/src/queue.ts` enqueues in that scope. |
| One job per obligation | `packages/jobs/src/schema/jobs.ts` enforces waiting/running key uniqueness; `queue.ts` merges triggers and `worker.ts` holds the local key gate. |
| Debounce and maximum wait | `packages/jobs/src/queue.ts` persists each pending window and its deadline. |
| Priority | `packages/jobs/src/worker.ts` ranks eligible work; `tuning.ts` defines class bands. |
| Leases and attempts | `packages/jobs/src/queue.ts` claims, renews, and recovers attempts; `worker.ts` drives timers and cancellation. |
| Conditional commit | `packages/jobs/src/queue.ts` fences publication, checks guards, and completes the attempt atomically. |
| Stale but useful | `packages/jobs/src/queue.ts` publishes permitted stale results and preserves or queues a refresh. |
| Safe retry and reconciliation | `packages/jobs/src/queue.ts` enforces budgets, backoff, and reconcile-only recovery. |
| Send ledger and dispatch | Not implemented. Reconcile-only recovery and no-retry policies in `packages/jobs/src/queue.ts` are extension points, not an exactly-once guarantee. |
| Rate limits per destination | `packages/jobs/src/destinations.ts` owns token buckets, permits, and provider delays. |
| Bounded units and yielding | `packages/jobs/src/queue.ts` records continuations with progress; `worker.ts` dispatches each unit separately. |
| Release slots during I/O | `packages/jobs/src/worker.ts` releases slots for destination waits and schedules resumptions. |
| Live reserve | `packages/jobs/src/worker.ts` reserves live slots and admission; `tuning.ts` holds defaults. |
| Aging | `packages/jobs/src/worker.ts` adds uncapped eligible wait to shared-slot scores. |

## Exact keys and claimed trigger metadata

The default key is still `type:suffix`. A type can opt into a synchronous, deterministic
`keyFor(parsedPayload)`; enqueue, continuation, and recovery validate the exact key. The
`property:` namespace is reserved to matching `property.<itemKind>.<name>` types, including
both kind and property name in the canonical key. Never share a key across types. A running
attempt reads its immutable `ctx.job.lastTriggerSeq`; enqueueing a successor never changes
that claim's sequence. Use it as a domain guard rather than as a clock.
