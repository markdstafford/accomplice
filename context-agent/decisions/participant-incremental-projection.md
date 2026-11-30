---
date: 2026-11-30
status: accepted
superseded_by: null
---
# Incremental participant projection

**Decision:** Coalesce participant work in the source writer transaction, repair affected visibility immediately, and publish background projections from durable account and reply queues.

**Rationale:**
- Ordinary Slack account work does not need the identity graph. A directory page produces one refresh trigger for its changed accounts; trusted identity changes walk candidate proof groups plus prior shared and visible memberships, then write only the affected components.
- Dirty reply jobs read the affected place, preserve exact per-view delay samples for the global median, and publish bounded participant batches. Place and collection clocks cover turn adjacency and the self message or mention that made a thread eligible; the private capture keeps the supporting record IDs.
- A reply collection clock is created only once a score depends on that place, then bumped once per source transaction. Avoid material rows and reverse lookups for every imported root message.
- Access loss and retirement still withdraw support inside the owner transaction. Jobs read current data when publishing and cannot make an old view or withdrawn place visible.

**Constraints:** Preserve the history checkpoint and all assertions. History page and reconcile jobs run in the normal band; participant jobs remain background. Dirty IDs, place expiry, and pending score obligations survive restart.

**Rejected:** Recompute the workspace on each row or trigger — new pages repeatedly scanned history and rewrote large support sets even for unrelated participants. Increase test timeouts — hides writer contention.
