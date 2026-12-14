---
date: 2026-12-13
status: accepted
superseded_by: null
---
# Conversation recipe reuse and first evidence

**Decision:** Reuse authorized conversation model slots by the bounded recipe's private SHA-256 fingerprint, and keep a separate durable first-evidence gate on the lifecycle row.

**Rationale:**
- A writer touch can change permission proof or freshness without changing the request. The slot owner can refresh checked support without replacing accepted content, the dispatched manifest, or its compute time.
- Evidence first compares with the witness selector used for the accepted request. Only a changed rendering consults the latest authorized witnesses. Outcome publication compares trimmed text, not the short batch's write version or support lineage.
- A scoped deadline wakes the existing evidence obligation. A current short batch releases the gate for the row lifetime; a timeout stays tied to its Slack coverage/access generations until evidence is accepted.

**Constraints:** Keep the writer lease, row, sequence, route, and access guards. A digest never restores revoked evidence. Start the wait only on an eligible, source-open evidence turn; allow 120 seconds, or 30 minutes total when the short key or a not-yet-past configured seed still has work. Do not export fingerprints/selectors or sweep legacy slots on upgrade.

**Rejected:** Reuse by row clock, outcome write version, or accepted witness output — none identify the dispatched recipe. Use a queue-wide backlog or timer from intake — it can make an ordinary Slack hold or unrelated work consume the dependency window.
