---
created: 2026-11-29
last_updated: 2026-11-29
status: complete
issue: 3
specced_by: autocatalyst
---
# Change log, durable jobs, and the in-process worker

## What

Accomplice keeps a durable record of changes that affect views and the follow-up work those changes require. If the service stops after accepting a change, it picks up unfinished work on restart. Repeated updates to the same item can share one refresh, but ongoing activity cannot keep pushing that refresh back.

Live work has room to start without stopping a backfill. The service refuses to publish results that would bring back withdrawn information or replace a newer result.

## Why

Users should not need to repeat an action or wonder whether an item stayed out of date because the service restarted. A long import or slow provider should not hold up unrelated work. A late result is useful only if it is still permitted and does not displace something newer.

## Personas

- **Priya: product manager** — Relies on timely updates to To do and on withdrawn material staying out of sight.
- **Enzo: engineering manager** — Relies on Accomplice to keep up with current conversations while it catches up on older ones. See the [product personas](../app.md#personas).

## Narratives

### Pick up work after a restart

Priya answers a rollout question. Accomplice saves the change, then stops before it can recheck what is still waiting on her. When the service restarts, it picks up that check without Priya having to reply again.

Several more messages arrive. Accomplice groups the refreshes that can be done together. If the conversation stays busy, it makes another refresh eligible without waiting indefinitely for silence.

### Keep live work moving during a backfill

Enzo opens Accomplice while it is catching up on older conversations. New activity starts getting processed while the import continues in small units, even on a busy day.

Enzo loses access to a channel while a refresh is underway. When the refresh finishes, it cannot bring the channel's material back. For a conversation he can still read, a result based on changed inputs may be saved as stale while a refresh is pending, but only if it does not replace a newer result.

## User stories

**Pick up work after a restart**

- Priya can rely on accepted changes and their follow-up work to survive a restart together.
- Priya can get one refresh for a short burst instead of one for each update.
- Priya can get periodic refreshes for a conversation that never goes quiet, without simultaneous calls for the same refresh.

**Keep live work moving during a backfill**

- Enzo can get live updates while older work is still in progress.
- Enzo can rely on older work making progress during steady live activity and on unrelated work continuing while a provider is slow.
- Enzo can trust that a late result cannot restore withdrawn material or overwrite a newer result.
- Enzo can get permitted stale results while Accomplice catches up.

## Goals

1. A subprocess test commits a view change and a keyed job, kills the process before the job starts, and observes one durable effect and one successful completion after restart. A rolled-back producer transaction creates neither the change-log entry nor the job.
2. With a fake clock, ten triggers one second apart with a five-second debounce and a 60-second maximum wait produce one run. A six-second gap splitting those triggers produces two. Continuous triggers make the next run eligible at each pending window's deadline, with no overlapping local calls for the key.
3. A test fixture demonstrates all five publication outcomes, including a reclaimed attempt that cannot publish, mid-run access loss that cannot republish, and a stale result that leaves a refresh pending.
4. Scheduling tests show live work using reserved capacity, background work advancing within the specified fixture bound under sustained live and normal load, and unrelated work finishing while a destination call waits.
5. Log reads and notifications follow writer commit order. Rollback exposes nothing, and pruning advances the retention boundary without resetting the head.

## Non-goals

- Send dispatch and the send ledger. Provide recovery and no-retry hooks, not send behavior or exactly-once external effects.
- Stream rendering, resume decisions, markers on the wire, and snapshots (#4).
- Property-specific versions, supporting material, and withdrawal guards (#6).
- AI and Slack adapters and their real limits (#7, #9). Test with fake destinations.
- Job inspection API, new UI, or a separate worker process.

## High-level requirements

- Record a view-affecting change and its log entries together. Record downstream jobs in the same transaction or provide a recovery hook when the obligation can be rebuilt from durable state.
- Keep slow work outside write transactions. Check ownership, authorization, and freshness when publishing, not only when work starts.
- A crash cannot silently discard work. Pending and interrupted work resume under the type's policy. Blocks, rejections, exhausted attempts, and jobs made incompatible by an upgrade have recorded outcomes.

## Design spec

Backend only. There are no new screens, visual components, or client interactions. The existing readiness signal stays `starting` through migrations and job recovery. An individual blocked or quarantined job does not keep the service from becoming ready. Downstream features own how users see pending work, stale results, and setup needs.

## Tech spec

### Introduction and overview

Depends on [the per-user service (#2)](feature-boot-per-user-service.md): one process protected by a per-user lock, one SQLite writer, synchronous transactions, schema discovery and migrations, static service composition, and readiness. This implements [ADR-009](../adrs/adr-009-background-work.md) except the send ledger, the change log from [ADR-004](../adrs/adr-004-persistence.md), and the generic setup pause from [ADR-006](../adrs/adr-006-ai-provider-configuration.md). It supports [Durability and recovery and Visibility](../spec.md) and [property freshness](../concepts/properties.md#freshness). It blocks #4, #6, #7, #9, and #12. There are no wire changes under [ADR-005](../adrs/adr-005-api-and-live-updates.md).

An **obligation key** identifies one unit of work whose latest trigger can replace earlier pending triggers. A **lease** is a time-limited claim; an **attempt ID** prevents obsolete claims from writing. A **slot** limits active handler work, not calls already admitted by a destination. **Maximum wait** caps postponement by triggers; it is not a completion deadline and does not bypass a key gate, retry hold, slot limit, or destination limit. The subprocess proof is one durable effect, not a promise that interrupted code or remote calls execute only once.

### System design and architecture

```mermaid
flowchart LR
  Client[Existing clients] --> HTTP[Service HTTP and readiness]
  HTTP -->|Typed IPC| Writer[Existing database worker thread]
  subgraph WriterThread[Inside the service process]
    Writer --> Store[Store transactions and change log]
    Writer --> Jobs[Job registry and scheduler]
    Jobs --> Store
    Jobs --> Handlers[Package-owned handlers and guards]
    Store --> SQLite[(Per-user SQLite)]
  end
  Handlers -->|ctx.call| Dest[Destinations]
```

`packages/store` owns the transaction scope, change-kind registration, log and metadata reads, and post-commit hooks. `packages/jobs` depends on store and owns job schemas, enqueueing, claims and recovery, handler context, destinations, and scheduling. `apps/service` composes both inside the existing writer thread alongside configuration. It passes a composition ID and serializable settings across IPC, not callbacks, transactions, or Zod schemas. The service registers the retention job with store pruning functions; store does not import jobs.

```mermaid
sequenceDiagram
  participant P as Producer
  participant DB as Store / SQLite
  participant W as Job worker
  participant D as Destination
  P->>DB: One transaction: domain write, recordChange, enqueue
  DB-->>P: Commit
  DB-->>W: Post-commit wake
  Note over W,DB: If killed here, restart finds the pending row
  W->>DB: Claim with attempt ID and lease
  W->>D: Call outside transaction; release slot
  D-->>W: Result
  W->>DB: Reacquire slot, check guards, and commit
  DB-->>W: Result and completion are atomic
```

### Detailed design

#### Transaction and change-log contracts

Extend `ApplicationDatabase.transaction` with a scoped `tx` handle for Drizzle access and `recordChange`. Preserve synchronous callbacks and rejection of thenables. `recordChange`, `enqueue`, and `unblock` require a live handle from the owning store. Reject escaped, foreign, or closed handles. Reject nested write transactions and compose writes by passing the existing `tx`. Only the outer commit can dispatch post-commit signals. Handlers do not get a general write-transaction entry point.

| Storage | Columns and constraints |
| --- | --- |
| `change_log` | Positive `position INTEGER PRIMARY KEY`; `committed_at INTEGER NOT NULL` in epoch ms; registered `kind TEXT NOT NULL`; `subject_kind TEXT NOT NULL`, `subject_id TEXT NOT NULL`; nullable `view_hints TEXT` containing a JSON list of view identities; `withdrawal INTEGER NOT NULL` and `requires_resnapshot INTEGER NOT NULL` as checked booleans; `data TEXT NOT NULL` containing a validated JSON object of identifiers and change kinds only. |
| `meta` additions | `change_log_head INTEGER NOT NULL DEFAULT 0`, `change_log_oldest_retained INTEGER NOT NULL DEFAULT 1`, `change_log_last_committed_at INTEGER NOT NULL DEFAULT 0`, and durable job trigger and unblock sequences (nonnegative integers, initially zero). Keep the existing singleton and database ID. |

The single writer allocates consecutive positions from the stored head within the transaction. A rolled-back position never becomes a committed marker. No committed position is reused, even after pruning. Stamp all new rows in a commit with the same writer-clock timestamp, clamped to the previous log timestamp if the clock moved backward. Validate entries against strict identifier-only schemas registered by their owners. Producers must record every view-affecting commit; the store cannot infer what arbitrary SQL changes will do to a view. Internal job bookkeeping and log pruning are not view changes.

- `store.changeLog.head()` returns the last committed position (`0` before any append), even if all entries were pruned. Provide a transaction-consistent read for #4 to get the head with snapshot data.
- `store.changeLog.readAfter(position, limit)` returns up to `limit` retained rows in ascending order, strictly after the supplied nonnegative position. Reject invalid positions and nonpositive limits. This storage read does not authorize delivery or decide whether to resume.
- `store.changeLog.oldestRetained()` returns the first retained position, or `head + 1` when empty. A marker below `oldestRetained() - 1` has missed a pruned position; equality has not. #4 owns other resume checks.
- Notify local subscribers once per appending transaction with the new head, outside the transaction and in commit order. Isolate listener errors from the commit and other listeners. Notifications are wake signals, not durable delivery.
- Register a keyed background maintenance job. Defaults are 14 days of retention and daily maintenance. In its internal `commitIfCurrent` callback, delete a bounded prefix with `committed_at < now - retentionWindow`, update `meta`, and use an internal transaction-scoped scheduling helper to record the next batch or occurrence. Deletion, recurrence, and attempt completion commit together. Startup seeds missing maintenance without advancing or duplicating an already scheduled occurrence. Pruning never changes the head or emits an append notification.

#### Jobs schema, registration, and compatibility

| Storage | Columns and constraints |
| --- | --- |
| `jobs` | `id INTEGER PRIMARY KEY` (generated, not reused); immutable `type TEXT NOT NULL`, `key TEXT NOT NULL`; JSON-checked `payload TEXT NOT NULL`; `state TEXT NOT NULL` checked to `pending`, `running`, `blocked`, `done`, or `dead`; checked `priority_class TEXT NOT NULL`; `base_priority INTEGER NOT NULL`; `run_after`, `first_triggered_at`, `max_wait_until`, `last_trigger_seq`, `not_before`, `created_at`, and `updated_at` as non-null integers; nonnegative `attempts INTEGER NOT NULL DEFAULT 0`; `current_attempt_id TEXT` and `lease_expires_at INTEGER` required together only in `running`; `blocked_reason TEXT` required only in `blocked`; nullable `last_error TEXT`; `execution_mode TEXT NOT NULL` checked to `handler` or `reconcile`. Times are epoch ms; `not_before = 0` means no separate hold. |
| `job_attempts` | `id TEXT PRIMARY KEY` (unique per claim); `job_id INTEGER NOT NULL` referencing `jobs.id`; `started INTEGER NOT NULL`; nullable `finished INTEGER`, `outcome TEXT`, and `error TEXT`. Finished attempts have an outcome. |

Use partial unique indexes on `jobs(key)` for `pending` and for `running`. Index pending due work, running lease expiry, blocked reason, and history by job. The running index covers expired claims too: recover or close the old claim before admitting a successor. Use the existing Drizzle discovery glob for `packages/jobs/src/schema/` and the store migration directory. Add the migration, snapshot, and journal; support fresh and #2 databases without rewriting existing records. Start with an empty log and queue apart from explicit recovery seeding. Job history pruning is out of scope.

- `defineJobType({ type, payload: zodSchema, handler, retry, debounceMs, maxWaitMs, priorityClass, onLeaseExpired, reconcile? })` registers a stable name and JSON-safe payload schema at startup. Reject duplicate registrations, invalid settings, and `reconcile-only` without `reconcile`. Reject unknown types and invalid payloads at enqueue.
- Before changing a persisted type name or narrowing a payload schema, keep a compatible registration or ship a transactional data migration. Cover pending, blocked, and interrupted running work. Preserve obligation identity, timing, and recovery safety; do not turn an uncertain running attempt into a fresh dispatch. Retire a type only after draining it or migrating its obligations to a supported path. Forward-compatible registrations and deliberate migrations are the normal upgrade path, not the quarantine policy.
- As a fallback, startup validates all `pending`, `running`, and `blocked` rows after migrations and before lease recovery and recovery hooks. Move an unknown type or invalid payload to `dead` in a transaction, keep the original row and payload, clear claim or block fields, and finish any open attempt with a quarantine outcome. Use fixed codes `unknown-job-type` or `invalid-job-payload`; do not invoke a handler, reconciler, or retry. Emit a sanitized diagnostic with the job ID and code. Healthy jobs and readiness continue. A later migration or an owning package's recovery hook may reconstruct work from durable state if safe; there is no automatic replay of quarantined rows. Database or migration failure still fails startup.

#### Enqueue and merge

`jobs.enqueue(tx, { type, key, payload, priority? })` records work and arranges a post-commit worker wake. Keys are type-namespaced and contain no user content or credentials. A writer-assigned trigger sequence orders updates with the same timestamp. The type sets the priority class; the optional numeric base priority must be in the configured range.

On insert, set `first_triggered_at = now` and `max_wait_until = now + maxWaitMs`. Repeated triggers to a pending key replace the payload, raise base priority to the higher value, and keep its first trigger time and deadline. On insert and merge, set `run_after = min(now + debounceMs, max_wait_until)`. Eligibility uses `max(run_after, not_before)` so a trigger cannot cancel a retry or defer hold. While a key runs, triggers create or merge a separate pending successor with its own window. An overdue successor is eligible as soon as its key clears and the required capacity is available.

When a running or blocked row must become pending and that key already has a pending row, coalesce in the writer transaction. Preserve the newest trigger's payload, the existing pending window, the higher base priority, and any explicit defer floor. An older retry does not spend a newer trigger's retry budget or replace its payload. Close the absorbed row with an auditable outcome. Reconciliation stays on its original obligation and is never folded into a fresh handler attempt.

#### Worker lifecycle, leases, and recovery

1. After migrations, compose types and destinations and apply the stored-job compatibility policy. With the per-user lock held, treat all running leases left by the previous process as expired. Apply expiry policy and run `jobs.registerRecovery(fn)` hooks before normal claims and `ready`. Hooks use short transactions, rebuild missing obligations from stored state, and can rerun after partial startup without creating duplicates.
2. Select the highest effective priority among eligible jobs with a free key and usable capacity. In one short transaction, set `running`, allocate an attempt ID and lease, increment the chargeable attempt count, and insert attempt history. On expiry, finish the old attempt and apply recovery policy before admitting a successor. Recovery creates a fresh attempt ID when it claims work.
3. Renew while a handler is alive, including waits for a destination or a slot. Update only if the attempt still owns an unexpired lease. At `now >= lease_expires_at`, renewal and publication both fail. Bound handler lifetimes and destination waits; renewal cannot extend a hung handler indefinitely.
4. Hold a local key gate until the old handler and its tracked calls settle, even after lease expiry. Fence writes on expiry and signal cancellation; admit replacement work only after the gate clears. If an async handler will not unwind within bounded abort grace, fail the service worker so supervision can restart it under the lock. Handlers may not block the writer thread with unbounded synchronous work. After process death there is no old local handler, but a request may have taken effect remotely; replay still requires safety or reconciliation.
5. Wake on committed enqueues, slot or key release, and timers for relevant due times, lease events, or limiter admission. Install listeners before the first scan. Do not spin on a due job that cannot claim. On shutdown, stop claiming, allow bounded drain and cancel remaining waits, then close the writer and release the lock. Leave unfinished claims for expiry or restart. Keep the existing unexpected-worker-exit failure path.

#### Conditional commit and handler outcomes

Handlers read and perform slow work without a write transaction. `ctx.commitIfCurrent(guards, (tx, { stale }) => { ... })` is their only write entry point. Guards and write callbacks are synchronous. The owning type supplies domain guards and captures evidence of the inputs it read before slow work. Bookkeeping-only types with no protected inputs or competing result explicitly use an internal no-domain-guards declaration. Restrict that declaration to the service's retention type and synthetic test composition in this issue; domain handlers cannot use it.

The first delivery slice implements this same entry point for those internal types: a valid lease permits an atomic result or no-op and attempt completion; an invalid lease cannot invoke the callback. The retention job and restart fixture both use it. The second slice adds the domain guard interfaces and remaining outcomes before any domain handler publishes. No slice grants handlers a general write transaction.

| Check, in order | Outcome and effects |
| --- | --- |
| The job is `running`, the attempt ID matches, and the lease is unexpired | On failure, return `rejected-lease`. Do not call the callback, schedule a refresh, or mutate a replacement attempt. |
| `guards.accessIntact(tx)` for every input read | On failure, return `rejected-access`; no result writes or follow-up enqueue. |
| `guards.notSuperseded(tx)` against currently committed results | On failure, return `rejected-superseded`; no result writes or follow-up enqueue. |
| `guards.inputsUnchanged(tx)` | If this check alone fails, return `committed-stale`: invoke the callback with `stale: true`, finish the attempt, and leave a refresh pending in that transaction. |
| All pass | Return `committed-current`: invoke the callback with `stale: false` and commit result writes, any log entries or jobs, and attempt completion together. |

For `committed-stale`, keep any existing pending successor untouched, including one enqueued by the callback. Otherwise, enqueue the same type and key using the attempt's original schema-validated job payload and base priority. A type that can publish stale must use that payload to identify the obligation and reread current inputs on each run; captured versions and input data belong to attempt-local evidence, not the refresh payload. Start a fresh pending window at publication time: `first_triggered_at = now`, `max_wait_until = now + maxWaitMs`, and `run_after = min(now + debounceMs, max_wait_until)`. Use a fresh attempt budget and no inherited retry or defer hold. A zero debounce allows immediate eligibility once the key clears.

A rejected publication transaction writes nothing. For access or supersession rejection, the worker records the terminal history outcome separately, only while it still owns the lease; it does not alter a pending successor. Lease rejection leaves finalization to recovery or the current owner. A thrown guard or callback rolls back and follows failure policy only if the attempt still owns its lease. Successful completion is terminal; a late exception cannot requeue it.

- **Failures:** `retry: { kind: 'safe', maxAttempts, baseDelayMs }` uses exponential delay from the first failure, with bounded jitter and an injected random source for tests. `maxAttempts` includes the initial chargeable attempt. Save a sanitized error and mark `dead` on exhaustion. `retry: { kind: 'never' }` marks `dead` on the first failure. An expired normal claim counts as a failed execution: `onLeaseExpired: 'reclaim'` permits replay only when retry is safe and has budget.
- **Reconciliation:** `onLeaseExpired: 'reconcile-only'` durably switches the row to reconciliation after expiry. A replacement attempt calls only the registered `reconcile` callback, even after another restart. Expiry of a reconciliation attempt can trigger another reconciliation; explicit reconciliation failure marks the row dead without entering the general retry path. No production type uses this extension point here.
- **Blocked:** `blocked(reason)`, for example `needs-setup:route:summary`, transitions the job to `blocked`, records history, and restores the budget charged on claim. `jobs.unblock(tx, reason)` reactivates all matching rows, coalescing by key if needed. Increment a durable unblock sequence in that transaction. If it advanced since claim, a concurrent `blocked` disposition yields to pending for a fresh readiness check rather than missing the signal. A rolled-back unblock has no effect.
- **Deferred:** `defer(untilTime)` records a non-failure outcome and restores the attempt budget. Require a finite future time. With no successor set `run_after = untilTime` and preserve a hold against later triggers. With a successor, preserve its window and hold eligibility until at least `untilTime`. Defer is not permission to replay an uncertain side effect.
- **Continuation:** A current publication's guarded callback can return `continueWith(payload)`. Validate the payload and record progress and the same-key successor in that transaction; give the successor a fresh budget and yield the slot. With a newer pending trigger, keep it and make durable progress readable by the successor. A stale publication uses the refresh rule rather than a continuation based on stale inputs.

#### Destination limits and scheduling

- `jobs.defineDestination(name, { ratePerSecond, burst, maxInFlight })` registers a validated token bucket and call cap. `ctx.call(destination, fn)` waits for both a token and capacity, then calls `fn` with cancellation support. A typed provider `retryAfter` advances that destination's not-before time; it does not itself replay the call or delay unrelated destinations. Reject unknown destinations. Return the in-flight permit in `finally` after the tracked call settles.
- Release the worker slot before waiting for destination admission or I/O. Reacquire a slot before resuming handler work, publishing, or finalizing. Use one scheduling policy for new claims and runnable continuations. Bound total admitted handlers so waiting calls cannot create unlimited promises. Keep live-only admission headroom as well as live-only slots; even the one-shared-slot test configuration can admit a waiter and another handler. No transaction spans a wait for a destination or a slot.
- Priority class ranks are `live = 3`, `user-visible = 2`, `normal = 1`, and `background = 0`. Live includes ingestion, withdrawals, and reply checks; user-visible includes To do and high importance; background includes backfill, rebuilds, and embedding batches. Reserve one live-only slot by default and keep at least one shared slot in production. Non-live work never uses the reserve. An eligible live job starts on the next dispatch if a reserved slot and live admission are free, even when shared slots are busy. Reservation does not bypass a key or destination limit.
- In shared capacity, higher scores win: `classRank * bandWidth + basePriority + floor(eligibleWaitMs / agingStepMs)`. Set `bandWidth` greater than `baseRange = maxBasePriority - minBasePriority`. Break ties by earliest eligibility, then stable insertion order. Age across class bands without a cap. For pending jobs, measure wait from their effective due time; for slot continuations, measure from when they became runnable again. Only rank work that can use the capacity being assigned.
- In the fake-clock starvation fixture, put a due minimum-base-priority background job at `t0` in contention for one shared slot. Keep it eligible and continuously offer a fresh maximum-base-priority contender at each dispatch, without an older contender backlog. Each occupying unit releases the slot within `maxUnitMs`. Assert that background starts by `t0 + (classGap * bandWidth + baseRange + 1) * agingStepMs + maxUnitMs`, using `classGap = 3` for live and `1` for normal. At the first term's deadline background strictly outranks a fresh contender; the final term allows the current unit to yield. This test bound assumes shared admission and any required destination are available; it does not promise that bound for an arbitrary backlog.
- Keep slot counts, admission caps, lease and drain timings, class bands, aging intervals, and maintenance defaults in one module marked as tuning. The class order at equal wait, the live-only reserve, and durability and no-overlap rules are contracts.

### Security, privacy, and compliance

No new endpoints or roles. Preserve #2's local authorization and single-owner database rules. Domain guards check current stored access in the publication transaction; neither staleness nor priority overrides access or supersession. Change-log schemas allow identifiers and change kinds, not snippets, rendered payloads, or secrets. Job payloads should carry references rather than credentials or copied source content. Do not expose stored job or change-log data through existing service routes. Use synthetic test data.

### Observability

Emit structured local events for claim, commit outcome, retry, block, defer, dead, lease recovery, quarantine, and worker lifecycle. Include job ID, registered type, opaque key, attempt ID, and outcome where applicable. For quarantine, use the fixed code and identifiers safe to log; do not echo unregistered names or invalid payloads. Logs and attempt errors use sanitized codes, not raw provider messages, stacks, payloads, or credentials. No dashboards, external metrics, or paging are added. Update the code map and write an agent job guide that maps each ADR-009 mechanism to its implementation or explicit extension point.

### Testing plan

Use Vitest with injected time, timers, jitter, and controllable calls. Use real SQLite for migrations, ordering, rollback, retention, uniqueness, and publication atomicity. For ordering, overlap asynchronous producers using a test-only writer dispatch harness: start A first but hold it before submission, submit B's two-entry append, submit a transaction that appends then rolls back, and release A to submit. The writer executes whole synchronous transactions, not interleaved callbacks. Assert independent commit receipts `B, A`, stored entry order `B1, B2, A1` with increasing positions and consecutive B positions, and notifications in the same commit order with the heads of B and A only.

Use the emitted-service subprocess fixture for readiness and crash recovery. Gate claims in a test-only composition, wait on a post-commit barrier, kill the actual process, and restart against the same database. Assert one committed fixture effect via internal `commitIfCurrent` and one successful completion, not just one observed callback. Also interrupt a running claim to distinguish recovery from resuming a pending job. Test compatibility by starting with a migratable old payload, unexpected incompatible pending, running, and blocked rows, and healthy work: migration preserves the valid obligation, incompatibilities move to `dead` with intact evidence, no incompatible callback runs, and the service becomes ready and executes healthy work. There is no client E2E flow in this slice.

### Alternatives considered

An in-memory queue is simpler but loses accepted follow-up work on a crash. A separate broker provides mature scheduling but requires infrastructure and a durable relay to avoid separating a change from its follow-up. Using the existing SQLite writer keeps that boundary atomic without a second service process or transaction callbacks crossing IPC.

### Risks

- **Expired work still running:** a lease fences writes, not remote calls. Use the local key gate, bounded cancellation, and safe replay policies; leave external-effect reconciliation to the future ledger.
- **Writer contention:** keep claims, renewals, guards, and pruning short. Use bounded work units, never transactions that await outside calls.
- **Overpromising timeliness:** test debounce deadlines with available capacity and test lease overrun, limiter holds, and contention separately.
- **Lost work after an upgrade:** require compatible registrations or migrations for known upgrades. Quarantine unexpected incompatible rows visibly rather than replaying or deleting them.
- **Staging:** if delivery splits, land the log, keyed queue, debounce, leases, retries, internal lease-fenced `commitIfCurrent`, startup recovery and compatibility handling, and recurring retention first. Land domain guards and stale publication, blocked/deferred work, destination limits, and full scheduling guarantees second. The first slice commits maintenance and synthetic fixture effects only; do not enable domain publication or call the feature complete before the second slice.

## Task list

This is a plan for review, not authorization to implement.

- [ ] **Story: Record view changes and obligations together**
  - [ ] **Task: Add transaction-scoped change recording**
    - **Description**: Extend the writer transaction handle, add the log schema and kind registry, and expose ordered reads and post-commit head notifications.
    - **Acceptance criteria**:
      - [ ] Unregistered kinds, content outside the identifier-only schemas, and closed or foreign handles cannot append. Nested or async write transactions are rejected.
      - [ ] The overlapping-producer test asserts commit receipts `B, A`, ordered entries `B1, B2, A1`, and exactly two notifications in commit order. B's positions are consecutive and the intervening rollback is invisible.
      - [ ] Listeners run outside the transaction; a failing listener cannot roll back the commit or suppress other listeners.
    - **Dependencies**: #2 service skeleton.
  - [ ] **Task: Add job schemas and type registration**
    - **Description**: Migrate `jobs` and `job_attempts`, and register typed handlers, recovery modes, and payload validation.
    - **Acceptance criteria**:
      - [ ] Fresh and #2 databases migrate with existing identity and configuration intact; state checks, foreign keys, history, and partial unique indexes enforce the new schema.
      - [ ] Duplicate types, invalid settings, and missing reconcile callbacks fail registration. Unknown types and invalid payloads fail enqueue without durable effects.
    - **Dependencies**: #2 service skeleton.
  - [ ] **Task: Enqueue and merge keyed work**
    - **Description**: Require a live store transaction, coalesce pending triggers using their write order, and wake only after commit.
    - **Acceptance criteria**:
      - [ ] Producer rollback leaves no job, log entry, or wake. Same-key enqueues retain the newest payload and higher base priority without moving the original deadline.
      - [ ] With a five-second debounce and 60-second maximum wait, triggers at seconds 0 through 9 produce one due run at second 14. Triggers at 0–4 and 10–14 produce due runs at seconds 9 and 19.
    - **Dependencies**: Task: Add transaction-scoped change recording; Task: Add job schemas and type registration.
- [ ] **Story: Recover work and retain the change log**
  - [ ] **Task: Claim, renew, and fence attempts**
    - **Description**: Write claim and history transitions, enforce lease deadlines and the local key gate, and drive scheduling with wakes and timers.
    - **Acceptance criteria**:
      - [ ] Claim and attempt creation commit together. Renewal cannot resurrect an expired lease. Expiry fences the old attempt and cancellation precedes replacement admission.
      - [ ] With one-second triggers and free capacity, each pending window runs at its deadline if no pause comes first. With a slow handler, only one local call for the key is active; an overdue successor runs after it settles.
      - [ ] Key-blocked and capacity-blocked work does not spin on zero-delay wakeups.
    - **Dependencies**: Task: Enqueue and merge keyed work.
  - [ ] **Task: Apply retry and lease-recovery policies**
    - **Description**: Finish attempts, delay safe retries, record terminal failures, and route expired reconcile-only work to reconciliation.
    - **Acceptance criteria**:
      - [ ] Tests verify exponential backoff with deterministic jitter, correct attempt charging, dead state at exhaustion, and no replay for `never`.
      - [ ] A reconcile-only fixture never reruns its original handler after lease expiry, including after another restart. Recovering old work cannot overwrite a newer pending payload or spend its retry budget.
    - **Dependencies**: Task: Claim, renew, and fence attempts.
  - [ ] **Task: Add lease-fenced internal publication**
    - **Description**: Implement the initial `ctx.commitIfCurrent` for explicitly internal retention and fixture handlers, including atomic no-op completion.
    - **Acceptance criteria**:
      - [ ] The callback, follow-up enqueue, and attempt completion commit together, or all roll back on callback failure. A no-op callback can complete the attempt.
      - [ ] At lease expiry or after replacement, the callback is not invoked and the attempt cannot publish. Internal mode is not available to domain handlers, and handlers have no general transaction entry point.
    - **Dependencies**: Task: Apply retry and lease-recovery policies.
  - [ ] **Task: Preserve or quarantine stored jobs on upgrade**
    - **Description**: Define the compatibility and migration path, then validate stored obligations before startup recovery.
    - **Acceptance criteria**:
      - [ ] A migration fixture converts an old payload without losing the obligation or weakening its recovery policy.
      - [ ] Unknown and invalid pending, running, and blocked jobs are retained as `dead` with fixed codes and open history closed. No incompatible callback runs or payload enters logs. Healthy jobs still run and readiness succeeds.
    - **Dependencies**: Task: Apply retry and lease-recovery policies.
  - [ ] **Task: Start and stop the worker with the service**
    - **Description**: Run migrations, stored-job validation, lease recovery, and recovery hooks before readiness. Coordinate bounded drain with the existing writer thread.
    - **Acceptance criteria**:
      - [ ] Ready waits for recovery hooks. Repeating a partially completed hook does not duplicate its obligation. Shutdown stops claims and leaves unfinished claims recoverable.
      - [ ] The emitted-service test kills after the producer commit but before claim and restarts against the same database. It observes the original log entry, exactly one durable output committed via internal `commitIfCurrent`, and one successful completion.
      - [ ] A separate kill with a running lease recovers under type policy without waiting for the old deadline.
    - **Dependencies**: Task: Add lease-fenced internal publication; Task: Preserve or quarantine stored jobs on upgrade.
  - [ ] **Task: Prune retained change entries**
    - **Description**: Commit bounded deletion, retention metadata, and recurrence through the retention handler's internal `commitIfCurrent` callback.
    - **Acceptance criteria**:
      - [ ] Fake-clock tests verify the default 14-day boundary and an override. Pruning a prefix or all rows and then appending gives the expected retention boundary without resetting the head or reusing a committed position.
      - [ ] A failed prune transaction cannot delete without rescheduling. Pruning emits no append notification; startup does not duplicate a scheduled recurrence.
    - **Dependencies**: Task: Add lease-fenced internal publication; Task: Start and stop the worker with the service.
- [ ] **Story: Publish only current or permitted stale results**
  - [ ] **Task: Add domain guards and stale refresh**
    - **Description**: Extend `commitIfCurrent` with access, supersession, and input-freshness guards, after its lease check.
    - **Acceptance criteria**:
      - [ ] A fixture covers all five outcomes and verifies guard order and short-circuiting. A reclaimed attempt, mid-run revocation, and a newer committed result each prevent obsolete writes and follow-up jobs.
      - [ ] Input edits alone commit with `stale: true`. Without a successor, the new pending row has the original validated payload, same key and type, and exact fresh-window timestamps. It rereads inputs when run. An existing successor is unchanged.
      - [ ] A callback failure rolls back the result, log, follow-up jobs, and completion. An error after a successful commit cannot turn that attempt into a retry.
    - **Dependencies**: Task: Add lease-fenced internal publication.
  - [ ] **Task: Block and defer without spending retries**
    - **Description**: Add handler dispositions and transactional unblocking, including coalescing and readiness changes concurrent with a block.
    - **Acceptance criteria**:
      - [ ] Block and defer appear in history without consuming budget. Unblock affects only matching rows and rolls back with the caller.
      - [ ] Tests cover multiple matching blocked rows, a newer pending successor, an unblock concurrent with block, and a deferred job that cannot claim early even after retriggering.
    - **Dependencies**: Task: Add domain guards and stale refresh.
- [ ] **Story: Keep live and background work moving**
  - [ ] **Task: Limit calls per destination and release slots**
    - **Description**: Pace calls with token buckets and permits, reacquire slots on return, and bound admitted handlers.
    - **Acceptance criteria**:
      - [ ] Fake destinations enforce independent rates, bursts, in-flight caps, and `retryAfter`; cancellation or failure releases capacity after settlement.
      - [ ] With one shared slot, a job waiting on a slow call does not stop unrelated work from finishing. Instrumentation finds no transaction spanning a wait and no handler write entry outside `commitIfCurrent`.
    - **Dependencies**: Task: Block and defer without spending retries.
  - [ ] **Task: Reserve capacity and age eligible work**
    - **Description**: Rank the four priority classes and share scheduling between new claims and runnable continuations.
    - **Acceptance criteria**:
      - [ ] A live job starts on the next dispatch with shared slots busy on background work and the live reserve free. Non-live work cannot use that reserve, regardless of age.
      - [ ] Live and normal fake-clock workloads each assert the background start time against `(classGap * bandWidth + baseRange + 1) * agingStepMs + maxUnitMs` after fixture `t0`. Ties are deterministic and ranking cannot bypass key or destination gates.
      - [ ] One module owns tuning defaults and rejects configurations without shared capacity or live admission headroom.
    - **Dependencies**: Task: Limit calls per destination and release slots.
  - [ ] **Task: Yield between durable work units**
    - **Description**: Add guarded `continueWith` publication and preserve newer triggers when committing progress.
    - **Acceptance criteria**:
      - [ ] A 100-unit fake backfill yields between units, and a live job runs before the final unit. Each committed progress unit leaves a durable continuation or newer successor.
      - [ ] A continuation does not overwrite a newer trigger, and a failed commit cannot advance progress without recording its successor.
    - **Dependencies**: Task: Add domain guards and stale refresh; Task: Reserve capacity and age eligible work.
- [ ] **Story: Operate and extend the worker**
  - [ ] **Task: Record safe diagnostics and document job authoring**
    - **Description**: Verify structured events, update `context-agent/wiki/code-map.md`, add `context-agent/wiki/jobs.md`, and record durable technical decisions in `context-agent/decisions/` as needed.
    - **Acceptance criteria**:
      - [ ] Logs for claim, commit outcome, retry, block, defer, dead, and quarantine include the applicable safe identifiers and outcomes, without payload or raw error content.
      - [ ] The code map locates the log, schemas, worker, guards, destinations, and priority classes. The job guide covers registration, key selection, compatible upgrades, guards, `blocked`, `defer`, and `continueWith`. It maps each ADR-009 mechanism and names the send ledger as an unimplemented extension.
    - **Dependencies**: Task: Prune retained change entries; Task: Yield between durable work units.
