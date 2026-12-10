---
date: 2026-12-10
status: accepted
superseded_by: null
---

# Conversation prefix checkpoints

**Decision:** Refresh checkpoints exceptional prefix replay in `conversation_replay.work_progress`; only the final step changes the served projection.

**Rationale:**
- The synchronous and stepped paths share the partition, continuation, proof, and retirement rules. For a historical transition, keep the before-cohort until the scan under its new authority finishes.
- Use separate historical and serving passes. Only the serving pass depends on current material support. The binding, stored place epochs, replay base, and published position fence both passes.
- A topology-only append can wait behind the fixed target. Check appended eligibility changes and current support before publishing. The final transaction writes changed keys, saved cohorts, observers, and the normal checkpoints together.

**Constraints:** Use one Jobs attempt per durable step. Yield outside the writer. Keep the 100-operation, 20 ms suffix path, the first import prefix, existing readers, and the #98 and #99 exceptions.

**Rejected:** Rewriting the whole projection, adding a serving generation, or running the synchronous prefix callback outside a lock without checkpoints.
