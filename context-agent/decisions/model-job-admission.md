---
date: 2026-12-04
status: accepted
superseded_by: null
---
# Model job admission

**Decision:** Do not queue outcome, generated property, ask generation, or attention judgment
model jobs for unconfigured routes. Continue rule projections and run a paged seed on first
setup or recovery of missing setup.

**Rationale:**
- A placeholder model or missing credential will park every new request before inference.
- Existing rows re-enter work from the current permitted projection, not saved prompts.
- The attention route sweep still fences previously admitted decisions; live reply checks and
  transient provider holds retain their own obligations.

**Constraints:** Transactional setup and catch-up admission; no new storage schema; existing
dispatch and publication fences still own correctness. The worker caches only the last committed
set of configured task keys for detecting setup transitions, not for dispatch decisions.

**Rejected:** Drop blocked work for configured routes — that loses liveness during temporary
provider or source unavailability.
