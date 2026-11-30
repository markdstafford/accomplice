---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Slack history publication
**Decision:** Fence each durable read page by job ID, checkpoint generation and current user-slot binding; reserve a per-source observation sequence at provider admission.

**Rationale:**
- The source revision prevents stale observations from overriding edits or tombstones.
- The exact job pointer lets recurring reconciliation close exhausted work without assuming an empty page.
- The writer can roll back all accepted records, material, changes and checkpoints together.

**Constraints:** The worker receives no credential bytes, and the initial coverage claim does not expand on reconnect.

**Rejected:** Ordering by fetch completion time — a slow older response could revert a newer snapshot.
