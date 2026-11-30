---
date: 2026-11-29
status: accepted
superseded_by: null
---
# AI edit fencing

**Decision:** Keep background local-model readiness out of the edit stamp and include the active space registry only for edits that select an embedding space.

**Rationale:**
- The first asynchronous poll can repeat the pending check written during recovery. Only a changed validator version, status, or reason updates the stored local check and timestamp.
- Local checks already committed at edit time are safe to use; no remote probe depends on them. Promotion does not change a remote probe's target either.

**Constraints:** Preserve the configuration version, remote evidence, and embedding confirmation fences. A space-selecting edit still validates against the active registry.

**Rejected:** Retry 409s or wait for startup to settle — neither prevents a later background change from rejecting an unrelated edit.
