---
created: 2026-11-28
last_updated: 2026-11-28
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 009: Durable jobs in SQLite with an in-process worker

## Status

Accepted

## Context

Much of the service's work takes time or calls outside systems: backfilling history, model calls
(grouping, generated properties, asks, outcome evidence, topic assignment), embedding, regeneration,
and sending replies. `spec.md` requires that this work:

- **never loses an obligation**: an accepted change with downstream consequences is stored with the
  work it requires, or recoverably, so a crash never leaves a value stale;
- **debounces** model regeneration until activity pauses, with a maximum wait;
- **prioritizes** what the user is looking at (To do, high importance, a reply being checked);
- **keeps freshness**: a result computed from inputs that changed while it ran never replaces a newer
  one, and can't publish after the supporting access changed;
- **never sends twice**: sends are tracked so a retry or restart can't duplicate a message;
- **respects rate limits** of sources and AI providers.

It all runs inside each user's service, on a Mac first (ADR-003), with SQLite as the store (ADR-004).

## Decision

Background work is recorded as **jobs in the service's SQLite database**, run by a **worker inside the
service process**.

- **Recorded with the change.** When the service accepts a change (a source record, a finished job's
  result, a user's choice or correction), it writes the change and the jobs it requires in the same
  transaction.
- **One job per obligation.** Jobs have a key (for example, "regenerate summary for conversation X"),
  so repeated triggers merge into one pending job instead of piling up.
- **Debounce and maximum wait.** A job has a "run after" time that later triggers push back, up to a
  maximum delay from the first trigger.
- **Priority.** Jobs carry a priority derived from the item's state: a user's reply first, then To do
  and high-importance items, then everything else; rebuilds and backfill yield to user-visible work.
- **Leases and attempts.** A worker claims a job with a time-limited lease and an attempt identity; a
  job whose lease expires (after a crash or a stalled call) can be claimed again by a new attempt. An
  expired attempt may still finish later; it can't commit (below).
- **Conditional commit.** Model calls and fetches run outside any transaction. Publishing a result is
  one short transaction that first checks, at commit time, that the attempt still owns the job, that
  the user still has access to every input it read, and that no newer result for the same value has
  been committed. If so, it commits the value, the work it triggers, and the attempt's completion
  together. If not, it commits nothing, and any newer pending work for that key stays as it is.
- **Stale but useful.** A result whose inputs changed while it ran, but whose access is intact and
  which displaces nothing newer, is committed as the latest value marked stale, and a refresh stays
  pending. A result whose supporting access was lost is never committed. So a burst of ten messages
  followed by a pause, before the maximum wait expires, produces one regeneration with a current
  result. A thread that never pauses makes its job eligible to run at each maximum wait; when an
  authorized attempt finishes, possibly later if the provider is rate-limited or busy, its result is
  committed marked stale if nothing newer has been, and the next refresh stays pending. The maximum
  wait never starts a duplicate call while one is in flight.
- **Retries only where safe.** Failed model calls and fetches retry with backoff. Sends never retry
  through the general mechanism.
- **Sends are a ledger.** Each approved send has an identity from the client's request, bound to the
  approved content, attachments, destination, and audience (ADR-005), and a recorded state (pending,
  confirmed, rejected, unknown). Only one attempt may dispatch a given send. A send becomes unknown
  whenever it may have reached the source and its outcome is inconclusive: a timeout or lost response
  during normal operation, a dispatch attempt whose lease expired, or a pending send found after a
  restart. A replacement attempt after a lease expires may only reconcile, never dispatch. An unknown send is
  reattempted only when the service can establish that the earlier attempt failed or that repeating it
  can't post twice; an inconclusive check leaves it unknown, with the draft kept and anything that
  depends on it still open. A confirmation from the source, or a matching echo, resolves the same
  ledger entry.
- **Rate limits per destination.** Each source and AI endpoint has its own pacing.
- **Scheduling guarantees.**
  - Background work (backfill, rebuilds, embedding batches) runs in bounded units and yields between
    them, so it never holds the worker for long.
  - Waiting for a rate limit or a slow call releases the worker slot and holds no database
    transaction, so a slow provider doesn't stall unrelated work.
  - Some capacity is always kept for live ingestion, access withdrawals, and checking a user's reply,
    so these stay responsive during a large import.
  - Waiting jobs gain priority as they age, so backfill and rebuilds still advance under sustained
    live load and can report progress.
  - Exact concurrency limits are tuning.

## Consequences

**Positive:**

- Durability comes from the same transaction as the data: a change and its follow-up can't be separated
  by a crash.
- No extra infrastructure on the Mac; jobs survive restarts because they are in the database.
- Conditional commits make crashes, slow calls, and revocations safe: an obsolete or unauthorized
  result never lands.
- Keys and debounce keep model costs down by collapsing bursts of changes into one call.
- Priority keeps what the user is looking at responsive during large backfills.
- Hosting changes nothing here; the job table moves with the database.

**Negative:**

- One process does both serving and background work; a heavy job can slow the API unless the worker
  limits its concurrency.
- SQLite's single writer means job bookkeeping competes with other writes; jobs must keep transactions
  short.
- The worker, leases, priorities, and freshness checks are code to build and test, not a ready-made
  product.
- A shared server serving many users would need a queue that spans processes.

## Alternatives considered

### Option 1: A Redis-backed queue

A queue library on Redis, such as BullMQ.

**Pros:**

- Mature features: priorities, delays, rate limiting, dashboards.
- Scales to many workers and processes.

**Cons:**

- Redis to install and run on every user's Mac.
- To keep a change and its follow-up together, the service would still write a dispatch record in
  SQLite with the change, then relay it to Redis, handling duplicate delivery.

**Why not chosen:** It adds a server to every Mac and a relay between two stores, for features the
service can provide within SQLite.

### Option 2: A separate worker process

Jobs in SQLite, but run by a second process alongside the API.

**Pros:**

- Isolates the API's event loop from background work.

**Cons:**

- A third process to install, start, and supervise on the Mac.
- Still shares CPU, memory, the GPU, and SQLite's single writer with the service.

**Why not chosen:** Bounded units, released slots, and reserved capacity give enough isolation with
less to run; the job design allows moving to a separate worker later if needed.
