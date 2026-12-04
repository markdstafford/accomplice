---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Optional embedding startup

**Decision:** Keep embedding job registration in core startup, and let the HTTP process release optional vector setup only after the committed reader and writer are available.

**Rationale:**
- Core recovery needs to recognize durable embedding jobs without loading native code or inspecting model bytes.
- Recovered pre-start claims park until the first embedding reconciliation turn. Do not
  create new per-input jobs for unavailable building spaces; the input log and snapshot
  drive their catch-up. A serving space keeps durable work when its model is temporarily
  unavailable, because it no longer has a rebuild cursor.
- Plan wakeup work in a read scope before taking the writer permit. An unrelated commit cannot advance coverage in an empty, unavailable build; replay it at the readiness wake under the same promotion fence.

**Constraints:** Core migrations, including the pinned default revision, and job compatibility and lease recovery still precede readiness. Load sqlite-vec on its owning connection. Preserve the elapsed snapshot budget and fail closed on publication faults.

**Rejected:** Reconcile all embedding work inside startup recovery — native vector availability and rebuild work would couple unrelated reads to embeddings setup.
