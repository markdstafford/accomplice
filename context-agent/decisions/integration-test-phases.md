---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Integration test phases

**Decision:** Discover integration files by suffix; keep Nx projects and Vitest files serial
inside each worker, and partition the common integration files across hosted CI workers (six since #182; see
[integration shard durations](integration-shard-durations.md)).
**Rationale:**
- Keep one discovery rule rather than a CI list that can miss a new integration suite.
- Keep both phases on the existing Nx target so they inherit each project's build prerequisites and fixture exclusions.
- Separate rendering-budget checks from socket and replay correctness so a descheduled process doesn't substitute a deadline error for the behavior under test.
**Constraints:** Keep affected selection, Mac backend coverage, and the opt-in GUI and model checks. CI integration bypasses cache to exercise the runner and log slow tests.
**Rejected:** Retrying failures or relaxing production deadlines — neither reproduces the intended behavior.

**Update (2026-12-04, #76):** The comparison job publishes one range before static/browser,
the integration matrix, and Mac native checks start. The stable Common checks status requires
all Linux jobs to succeed. Main pushes run static checks; nightly and manual runs are full.
A PR or candidate Mac only reruns native service smoke (startup and secret processes) and
compiles Rust if native/shared build inputs changed. It does not rerun the common Slack suite.

**Update (2026-12-15):** Browser fixtures run in their own Linux job. On a slow runner a full
static and browser run passed 10 minutes in one job and was canceled while still working.
