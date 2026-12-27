---
date: 2026-12-02
status: accepted
superseded_by: null
---
# Personal topic proof admission

**Decision:** Keep ordered choices and independent basis records, and recompute the visible
winner at read time instead of using the publication deduplication marker as membership.

**Rationale:**
- Per-basis evidence lets a private explanation withdraw without clearing a public mapping
  or a user choice; the historical scope of a choice survives both merge and split.
- Logical receipt result IDs can be reprojected after a permission change without duplicating
  the write or disclosing a previously returned reason.
- Exact visible-row vectors share the unit recipe but use a reserved input ID prefix so a
  grouping vector cannot accidentally stand in for a visible row.

**Constraints:** Model admission is parked only by a recorded Slack gap until its access barrier finishes. Heartbeat freshness does not change model admission or results; reads check stored permissions. Stream delivery carries only invalidations, and HTTP response admission shares
the writer's publication permit. Replay for a Topics-only subscription advances over Slack health
records without treating their gate-sensitive reset marker as a withdrawal. Stored permission
changes publish topic-specific invalidations in the writer transaction; other replay fences still
apply, including health reset markers for subscriptions that also request another view.

**Rejected:** A single material dependency union for the topic reference — withdrawing one
branch would suppress independent visible branches.

## Reconsideration cost fence

**Decision:** Match ordinary source records to affected rows, and gate discovery and dispatch
on the same persisted evaluation identity.

**Rationale:**
- Follow historical proof support and both endpoints of typed source facts, not generic links.
  Real authority loss still rechecks permissions before the writer commits.
- Compare binding, row birth, topology, rendered coverage and semantic support, and the ordered
  candidates. Matching hashes still require fresh, permitted model bases. A roster change that
  leaves the question alone is saved without asking: a topic can be outside the question because
  the owner placed it, its vector ranks too low, or the candidate cap is full.
  Store no prompt text in the ledger.
- Defer imported work through a separate cursor that visits only unevaluated rows. It must not
  overwrite the pending cursor for a topic-wide change.

**Constraints:** Channel labels are mapping display metadata, not topic judge or vector inputs.
They can refresh a mapping label without invalidating a judgment. Conversation observers receive
place-only changes separately from actual row content or topology changes.

**Rejected:** Rejudging every row after a source sync — unchanged questions are not new work.

## Action scope versus catch-up

**Decision:** A scoped topic action uses the current projection's keyed membership or returns
the existing retryable `topic_conflict` without a write or receipt.

**Rationale:** Replaying a backlog inside the action's writer transaction holds up unrelated
work. Reading the previous generation without a fence can accept a choice against the wrong
owner, even when every member is still permitted.

**Constraints:** Check the ledger position and bound viewer first; resolve at most one current
destination through the latest retirement cohort and current permissions. Stored choice replay
still uses its durable evidence, not the supplied address.

**Rejected:** Replaying the ledger synchronously to discover the owner on demand.
