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

- **Keep per-row catch-up out of the way.** Ordinary background jobs with the same base priority run in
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
  If an access or supersession rejection needs a successor or a wake, use the synchronous
  `onRejected(tx, outcome)` hook. It sees the rejected attempt as done and commits its changes
  with that rejection, including after an unstarted save was deferred. Re-read current
  owners there; never publish the discarded result or call a destination.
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

## Job mechanisms (ADR-009)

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
| Send ledger and dispatch (ADR-027) | Not implemented. Slack facts for building it are under "Checking a Slack send". Reconcile-only recovery and no-retry policies in `packages/jobs/src/queue.ts` are extension points, not an exactly-once guarantee. |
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

Use `hasObligation` with an exact key to observe pending, running, or parked work.
A cursor producer can also narrow that lookup to matching payloads. First evidence
uses it only for its short-properties key and the single generated seed cursor.

## Runtime waits and wake retention

- `ai.endpoint.probe` waits for the persisted endpoint deadline. Binding retirement
  fences an obsolete probe; generation-matched usable inference wakes the shared
  endpoint reason once.
- `ai.recover-dead` pages the migration's job-ID high-water mark without waiting for
  AI. It records one private disposition per row and never replays a saved payload.
- `slack.live-access` has a source-keyed handler. The scan owns its checkpoint and
  fences; the socket checkpoint affects Slack RPCs, not model waits. Original fetching
  parks on the Slack session reason. Only an explicit coverage break parks inference.
- Final wakes for a completed/obsolete gap run or retired embedding space are marked
  terminal. Retention keeps the row while any parked job needs it or a running claim
  has an older persisted watermark. Recurring source and address reasons are not
  aged out. IDs sent through the final-wake path cannot be reused.

`apps/service/src/database-client.int.test.ts` checks the table below and the fixture names against
sealed registrations reported on private worker IPC, with full Slack composition enabled.
The fixture inventory ends at the `Fixture-only registration names:` line; later prose is not parsed.
Registration parity alone is not execution coverage for the import matrix.

## Expected production registrations

| Registered type | Waits for; wake or next trigger |
| --- | --- |
| `store.retention` | Maintenance clock; startup or bounded prune continuation. |
| `slack.history-page` | Repaired binding, source read access and method floor; binding/access commit, deadline or committed next page. |
| `slack.history-reconcile` | Staged history checkpoint; backfill queues a bounded sweep and continuation. |
| `slack.participant-directory` | User binding, pacing or refresh deadline; binding repair, deadline or next directory page. |
| `slack.live-access` | Trusted current session and method floor; usable session, staged evidence, real gap or scan continuation. |
| `slack.receipt-expiry` | Maintenance deadline and trustworthy time; clock/startup or prune continuation. |
| `slack.catch-up` | Session, scan-to time, staged-run drain and method floor; readiness, drain commit, clock or checkpoint continuation. |
| `slack.reconcile` | One clock/ledger key and one background pump key per read method and source. Shared method waits and binding-local dispatch floors remain durable. |
| `slack.emoji` | Current grant and binding, daily or discovery deadline and the saved emoji rate floor; verified grant, Recheck, reconnect, due startup or next page. |
| `participants.seed` | Missing seed; startup/seed and continuation. |
| `participants.refresh` | Dirty participant evidence; record/projector change and continuation. |
| `participants.importance` | Dirty scoring inputs; participant, behavior or relationship change. |
| `participants.reply-expiry` | Reply deadline; updated reply ledger or clock. |
| `conversations.reflow` | Structural source/config work; seed, topology change or continuation. |
| `conversations.refresh` | Seeded topology and eligible history; first permitted page, committed history, ordered prefix continuation or import finish for remaining bulk work. |
| `conversations.grouping.seed` | Seeded units; startup/seed or page continuation. |
| `conversations.grouping.scope` | Changed access/scope; indexed invalidation producer. |
| `conversations.grouping.refresh` | Dirty units, explicit-gap barrier; input change, barrier completion or continuation. |
| `conversations.grouping.discover` | Dirty candidates, explicit-gap barrier; unit or serving-vector change, barrier completion or continuation. |
| `conversations.grouping.reference-removed` | Removed-reference bucket; withdrawal producer or continuation. |
| `conversations.grouping.judge` | Model and current operands/proof; changed evidence or matching readiness. Vector arrival triggers discovery, not repeated judges per neighbor. |
| `conversations.generated-seed` | Configured route, import and projection readiness; setup, history/seed readiness or continuation. |
| `conversations.conversation-properties` | Model and property inputs; recipe material change or matching readiness. |
| `lifecycle.evidence` | Current recipe and model; evidence/activity change, changed outcome text, or the scoped generated-aim readiness wake. |
| `lifecycle.inactivity` | Current row and deadline; activity replaces deadline and clock fires it. |
| `lifecycle.seed` | Current projection and admitted rows; recovery/setup/history/seed or continuation. |
| `lifecycle.original` | Slack read readiness and retry deadline; session readiness, changed missing-original work or clock. |
| `attention.judge` | Formal rules only; live accepted input or reply. |
| `attention.judge.background` | Formal rules only; import/profile/material work from drain. |
| `attention.judge.drain` | Dirty scope or address backlog; producer and bounded continuation. |
| `attention.sweep` | Current route/policy generation and safe projection; config/seed, projection readiness or continuation. Runtime pause is not a route change. |
| `attention.unstructured` | Model, current formal judgment and asks/check state; formal inputs, ask/check result or matching readiness. |
| `attention.unstructured.background` | Same plus import completion; `history-finished` or matching readiness. |
| `attention.asks.generate` | Model and no active check taking precedence; changed recipe, check settlement or matching readiness. |
| `attention.asks.check` | Model and current pending reply; accepted reply, check recovery or matching readiness. |
| `attention.asks.seed` | Import complete and usable projection; history/projection readiness, setup/seed or continuation. |
| `topics.scan` | Active topics and usable projection; roster, mapping, setup, projection readiness or continuation. |
| `topics.assign` | Model and current candidates/evidence; conversation/roster/vector change or matching readiness. |
| `embed` | Storage, space and current material; startup/space readiness or input change. Remote jobs also use endpoint/input waits. |
| `embed.rebuild` | Storage and building space; startup, space selection or bounded continuation. |
| `embed.cleanup` | Storage and retired-space deadline; startup, clock or cleanup continuation. |
| `embed.withdraw` | Storage and changed supporting material; startup, withdrawal producer or continuation. |
| `views.reconcile` | Dirty view inputs and safe projection; view/source/property change or projection promotion. |
| `views.calendar` | Calendar boundary; zone/date-dependent view change and clock. |
| `ai.endpoint.probe` | Current binding and persisted deadline; timer/recovery or binding change. |
| `ai.recover-dead` | Versioned upgrade audit; startup or bounded continuation. Uncertain billing is held for review. |
| `ai.retry.claude-length-transition` | One-time, paged reconsideration of pre-transition Claude subscription length stops. |
| `ai.retry.drain` | Saved retry deadlines for one AI destination; earliest due time, settlement, provider recovery, route change or startup. |
| `ai.timeout.diagnostic` | First unanswered timeout on a remote endpoint; one provider test per open round, resumed at startup. |

Fixture-only registration names: `fixture.refresh`, `property.fixture.number`, and `fixture.grouping-judge`.

Use `Jobs.enqueueAfter` for relative maintenance wakes. Slack receipt expiry evaluates
eligibility against trusted wall time, but schedules the next sweep in the worker's
clock domain. Using a Slack receipt timestamp as a Jobs deadline can repeatedly queue
already-due work when the emitted fixture advances Jobs independently of Socket Mode.

### Publication and recovery of model calls

Every provider uses `AiJobs.generateStructured` and the normal queue. The writer saves the send as
possible before it leaves; see [one sender](../decisions/ai-one-sender.md).
`JobContext.protectPublication` checks the model and connection in the same transaction as the
producer's own guards. A blocked publication skips the producer's write and parks the newest
obligation. A stale answer may settle its own usage, not publish.

`ai_subscription_calls` keeps an opaque digest of each input whose send may be with a provider. The
hold covers every route and provider. A connection with an unowned send takes nothing new until the
send is settled. Only API keys get an `ai.endpoint.probe`.

A split that ended without a usable answer parks on its input. `Jobs.waitsOnModelInput` tells the
grouping writer so, and a material change to one of its messages asks again. The failed window is
never marked as checked.


### Combined details dependency

The generated recipe releases the Lifecycle dependency at current publication/no-op. Jobs'
`onDead` and `onBlocked` hooks let the owner wake it after terminal failure or an actual parked
provider wait, not after an unsuccessful park race. Normal capacity defers do not release it.

## AI-only ordering (#88)

`ready-model-work.ts` is the startup-registered scheduler overlay consumed by `worker.ts`.
A null rank leaves a pending row unclaimed. Ready contenders still bid into each existing
lane by the strongest original score/ties. If the winning bid is AI, pick the best ranked AI
contender eligible for that lane. Replay's exact reservation takes precedence. A due job
with a full destination does not bid. Do not let setup/stop bookkeeping bid as ready AI.

`destinations.ts` can reserve rate and in-flight capacity without joining the FIFO. Use that
reservation before an opted-in claim; keep the normal FIFO for other kinds of work. Return
an unused reservation on no-op, abort, changed route or a lost claim. The running slot is
released during provider work and reacquired for publication as before. The send permit
checks current ranked contenders before accepting the handoff. A lost turn defers without
retaining an attempt or spending a daily place.

The final turn still compares same-destination contenders against the reserved place.
On a different destination, a pending same-conversation check competes only if that
destination can reserve now. The service applies that same rule to a due ask's turn
before details and outcome. It wakes at the end of ordinary ask debounce even when the
ask's destination is full. Attention's ask dependency and grouping clocks do not use
momentary limiter capacity.

## Checking a Slack send

Sending isn't built. These are facts from Slack's API documentation, read 2027-01-01, for whoever builds
the check in ADR-027.

- `chat.postMessage` documents no way to ignore a repeated request. `client_msg_id` appears only in two
  error descriptions, so don't rely on it.
- `fatal_error` and `internal_error` can be returned after part of the operation succeeded. Treat both as
  unknown, not rejected.
- The documentation doesn't say how soon a posted message appears in `conversations.history` or
  `conversations.replies`. Measure it before choosing how long to look.
- Message metadata could mark our own message, and both read methods return it with
  `include_all_metadata`. But everyone in the workspace can read it, and the documentation doesn't confirm
  that a user token can post it. Without it, match on author, destination, content and time.
