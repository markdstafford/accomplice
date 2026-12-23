---
date: 2026-12-23
status: accepted
superseded_by: null
---
# Conversation member history

**Decision:** Record one member-history row at first placement and at each shared
conversation move; use the operation delta, not member-history snapshots, for replay.

**Rationale:**
- The three production member-history readers use first-placement rows: detail
  commit telemetry, visible growth, and the introduction boundary for new asks.
  A move keeps actual before/after units and identities for audit, not growth.
- Ordered deltas already carry facts, tuning, cuts and anchored edges. Saved
  addresses replay their retirement cohorts; neither address resolution nor
  permission checks depend on member history.
- A unit's UUID is storage identity, not its earliest-message key. Rekey a
  proven one-to-one extension without rewriting existing memberships.

**Constraints:** Current membership, affected identity selection and derived
invalidation are independent of the history predicate. Preserve old ledger rows.
Migration 0044 adds only two covering indexes. The simple extension requires
current tuning and revision, exact gap and endpoint checks, an uncut unit, one
active owner and no other unit in that owner. Proof failure runs normal placement
before any optimized write. The grouping part still uses the real anchor.

**Rejected:** Full affected-member snapshots (quadratic and unused by replay);
using rounded milliseconds to decide placement; substituting a previous part
ID for a new anchor; rewriting earlier history.

## Reply action history (#204 Part C)

**Decision:** Store reply coverage, exact permission evidence, matches and citations
as intervals over reply batch sequences. Record distinct actions and times for
each own source message; project once for the batch.

**Rationale:**
- One scope covers all replies recorded in a writer batch. A later batch closes
  removed entries and starts added ones. Growth at either end does not make
  earlier replies cover new messages. A split keeps earlier coverage on both
  parts, and a merge does not widen earlier coverage into its other inputs.
- `lastOpenedAt` uses the maximum occurrence time, not the highest action or
  batch sequence. History reads rebuild each exact scope, then check current
  membership and the original material access epochs. Compact storage drops
  no matched rules, effects, outcomes, or evidence IDs.
- The source acceptance hook persists a pending obligation. Reconciliation
  consumes it when it has a scope; the same-transaction fallback coalesces
  accepted messages by current address if reconciliation did not consume them.

**Constraints:** Migration 0045 only adds a nullable batch pointer, the span
table and indexes. Do not backfill or remove full replies. Only replies use
spans. Open, Done, Mute, Undo and choice coverage keep their original format.

**Rejected:** Latest membership as historical coverage (wrong after growth);
copying full scopes at every reply (quadratic); using fewer permission witnesses
(unsafe history).
