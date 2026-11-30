---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Optional embedding startup

**Decision:** Keep embedding job registration in core startup, and let the HTTP process release optional vector setup only after the committed reader and writer are available.

**Rationale:**
- Core recovery needs to recognize durable embedding jobs without loading native code or inspecting model bytes.
- Pre-start embedding claims park until the first embedding reconciliation turn. Core jobs and committed snapshots do not wait for a model.
- Plan wakeup work in a read scope before taking the writer permit. An unrelated commit cannot advance coverage in an empty, unavailable build; replay it at the readiness wake under the same promotion fence.

**Constraints:** Core migrations, including the pinned default revision, and job compatibility and lease recovery still precede readiness. Load sqlite-vec on its owning connection. Preserve the elapsed snapshot budget and fail closed on publication faults.

**Rejected:** Reconcile all embedding work inside startup recovery — native vector availability and rebuild work would couple unrelated reads to embeddings setup.
