---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 009: Background jobs in SQLite, run inside the service

## Status

Accepted

## Context

Much of the service's work takes time or calls another system: importing history, asking a model, and
computing embeddings.

- **No work may be lost.** If the service stops right after saving a change, the work that change needs
  still has to happen.
- **Bursts should cost one call.** Ten quick messages shouldn't cause ten summaries.
- **What the user is looking at comes first,** even during a large import.
- **An old or unauthorized result must never replace a good one.**

It runs on a Mac (ADR-003), with SQLite as the store (ADR-004).

## Decision

Background work is saved as **jobs in the service's SQLite database**, and a **worker inside the service**
runs them.

- **A change and its jobs are saved together,** in one transaction.
- **Each piece of work has one job.** A repeated trigger joins the waiting job. The job waits for a pause
  in the changes, up to a limit.
- **Results are checked before they are saved.** The job must still own the work, the user must still have
  access to everything it read, and nothing newer may exist. Otherwise, the result is discarded. If only
  its inputs changed meanwhile, it can be saved as out of date, and the work runs again.
- **Priority follows the user.** Their replies go first, then what matters most to them. Imports and
  rebuilds run in small pieces and give way, but always make some progress.
- **Failed work is retried** when repeating it is safe. Messages to a source follow their own rule
  (ADR-027).

## Consequences

**Positive:**

- A crash can't separate a change from the work it needs.
- There is nothing else to install, and jobs move with the database when the service is hosted.
- Slow calls, crashes and lost access are safe, because every result is checked when it is saved.

**Negative:**

- A heavy job can slow the API, because both run in one process.
- Jobs compete with other writes, so their transactions have to be short.
- We have to build and test the worker ourselves.
- A shared server would need a queue that spans processes.

## Alternatives considered

- **A queue on Redis,** such as BullMQ. It has priorities, delays and rate limits already. But it adds a
  server to every Mac. A change and its job would also be in two stores, and keeping them in step needs
  another mechanism.
- **A separate worker process.** Background work couldn't slow the API as easily. But it is one more
  process to install and supervise, and it would still share the GPU and the database's single writer. We
  can move to this later.
