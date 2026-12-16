---
date: 2026-12-16
status: accepted
superseded_by: null
---
# Claude Team handoff and holds

**Decision:** Use the immutable subscription target and a separate Team gate in the existing
writer/broker path; keep the possible-send record independent of the destination's retry budget.

**Rationale:**
- The writer commits the possible send, pin, budget and usage before the broker can hand off.
- The broker serializes the final begin and synchronous handoff with owner configuration commits,
  not with runtime preparation or completion. Classified failures close that generation at the
  broker before the writer records the pause; concurrent checks keep their separate priority slots.
- The Jobs publication dependency is checked in the same transaction as the producer's guards.
  A revoked result parks the obligation and cannot replace the last permitted result.
- An uncertain input uses the canonical logical key and recipe basis, not the route, profile,
  binding or attempt identity. Reassigning a route does not release the hold.
- Use the stable Team window budget for a single regular split, even on different Team revisions.
  A known invalid result consumes it without blocking unrelated scopes or an explicit remote route.

**Constraints:** No runtime tool, auth or billing fallback. The official status/model control
channel is not an execution proof. The installed adapter issues no inference until the pinned
runtime proves the required isolation, account binding, input framing and completion controls.

**Rejected:** Use a fake Anthropic HTTP endpoint — it misstates authorization and usage provenance.
Recover ambiguity by probing or resetting the route — it risks resending an already consumed input.
