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
