---
date: 2026-12-22
status: accepted
superseded_by: null
---
# Conversation read admission

**Decision:** Keep each installation detail attempt on the sole writer from mutable projection through committed sealing and a bounded, request-local handoff; submit only under the existing publication FIFO.

**Rationale:**
- A committed change either precedes the turn or follows submission or abandonment. This includes off-row support, the appearance of a previously absent destination, and private permission changes without a public log event.
- Returning from the writer transaction first settles the before-commit hooks, finalizers, and synchronous notifications. The writer then assembles the body in a separate read-only scope on the same stack. A serving generation that cannot seal needs a fresh turn, not a mixed result.
- No database handle or async work crosses into the final publication callback. The writer wakes on claim, but needs the same permit before it can write. No transport acknowledgment or socket drain is awaited.

**Constraints:** The first offer allows 100 ms. The last allows `max(100 ms, 250 ms - preOfferMs)`, measured from its own writer dispatch through validation and UTF-8 encoding. Neither a queued request nor a waiting offer sets the writer wait bit. No permit is stolen. Only the long-standing assumption of short, synchronous socket enqueue bounds a claimed submission. Disconnect and shutdown revoke unclaimed offers and remove queued work. Persisted withdrawals apply to every form; heartbeat lapse alone preserves last-known permission. This does not change admission for attention, profiles, topics, views, previews, or streams. See [timings and verification](../wiki/conversations.md#detail-admission-201) before rollout.

**Rejected:** Comparing the log head (unrelated writes refuse a valid read, while same-head withdrawals can be missed), reusing the view fence (still global), or comparing returned IDs or a dependency list (would need evidence for absences, alternate choices, and off-row proofs).
