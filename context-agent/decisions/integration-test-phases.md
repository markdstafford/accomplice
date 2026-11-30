---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Integration test phases

**Decision:** Classify integration files by their suffix and run them after units with one Nx task and one Vitest integration file running at a time.
**Rationale:**
- Keep one discovery rule rather than a CI list that can miss a new integration suite.
- Keep both phases on the existing Nx target so they inherit each project's build prerequisites and fixture exclusions.
- Separate rendering-budget checks from socket and replay correctness so a descheduled process doesn't substitute a deadline error for the behavior under test.
**Constraints:** Keep affected selection, Mac backend coverage, and the opt-in GUI and model checks. CI integration bypasses cache to exercise the runner and log slow tests.
**Rejected:** Retrying failures or relaxing production deadlines — neither reproduces the intended behavior.
