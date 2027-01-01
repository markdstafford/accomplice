---
date: 2026-12-31
status: accepted
superseded_by: null
---

# REST view reconciliation wait

**Decision:** Let built-in REST reads wait without the publication permit when
all built-in views are built but behind, or on the first park for a valid
pending prefix handoff outside history import.

**Rationale:**

- A saved judgment leaves built views behind without creating a prefix proof.
  If a save or import invalidates the prefix proof, ordinary eligibility can
  still hold. The request never follows a replacement proof or crosses
  databases while waiting.
- One committed metadata probe serves all parked reads per coalesced wake.
  No reader queues for the permit until settlement. Only fresh preparation
  and a final fenced turn can authorize success.
- Ordinary expiry samples lag once per provider batch after the refusal no
  longer depends on storage. The observed head and lag are evidence from
  at or after expiry, not proof of what caused the delay.

**Constraints:** Directory, snapshot, preview and read-only preview emoji
share 16 preparation slots. The absolute wait cutoff is the lesser of first
park plus 1,300 ms and request start plus 2,000 ms. It does not reset on a
mode switch or a preparation restart. A settled attempt can finish within
the original request deadline. Keep the two restarts, 25 ms CPU limit,
access and serving fences, and immediate unready All import response. SSE
uses the same built-state predicate but keeps its own wait.

**Rejected:** Wait for rebuilding views without a prefix proof, hold the
permit while parked, run reconciliation in the import transaction, or
return an older authorized result.
