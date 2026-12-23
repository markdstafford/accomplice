---
date: 2026-12-23
status: accepted
superseded_by: null
---
# Attention, Topics, and Profile reply admission

**Decision:** Settle preparation and any action on the sole SQLite writer, then seal the current committed reply and hold the writer until HTTP claims or abandons its reservation.

**Rationale:**
- A writer commit precedes sealing or follows socket submission or abandonment, even when a direct access edit bypasses the change log. The writer never waits for HTTP inside a SQLite transaction or while owning the publication permit.
- #208 has its own single in-flight writer slot. The HTTP queue advances only on writer release acknowledgment. A save already in the mailbox precedes the next queued #208 turn, including retries. The independent #201 slot is unchanged; a save can wait behind both turns if both are already ahead.
- Worker dispatch means taking the mailbox turn. Log posting-to-dispatch time separately from work that could block the next save. Include mutable preparation, hooks, committed sealing, encoding, handoff, FIFO, socket submission and release. A first offer allows 100 ms; the final offer allows `max(100 ms, 250 ms - preOfferMs)`. Even slow, valid replies are offered. The 250 ms fixture requirement and `hold_over_250_ms` diagnostic are not refusal deadlines.
- HTTP signs only a sealed page's unsigned anchor and never re-reads SQLite for admission. An account identity offer carries the Slack gate fields so its time predicate can run under the permit before claim. Other routes retain their existing access semantics.
- On loss of the first offer, the worker reports the already-executed action's outcome at release; the next turn re-seals it instead of running the effect or reopening the key. A new request with the same key still uses the existing durable receipt. A closed caller or failed send cannot roll back a save.

**Constraints:** Only the service worker can write the live SQLite database. Use bounded read-local sets, not shared caches; cursors are seek positions over current authorized results. Do not change the publication permit's ownership/waiting rules, the REST contract, or background projection budgets. Only a test-enabled writer may use the raw fixture write seam. See [verification and timings](../wiki/covered-reply-admission.md) for evidence and rollout limits.

**Rejected:** Log-head or view-revision comparisons (false failures and missed private edits); checking returned IDs alone (misses scope, absences, lookahead and off-row support); holding a write lock across IPC; re-running an action when its first reply is lost; a preparation work deadline that would turn a slow, valid result into a refusal.
