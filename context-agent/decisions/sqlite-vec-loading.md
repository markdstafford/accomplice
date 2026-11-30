---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Loading sqlite-vec
**Decision:** Resolve the vec0 loadable from the installed package in the store, and fail closed on missing or wrong versions.

**Rationale:**
- The database and its extension share one connection.
- Workspace dependency resolution selects the platform artifact. Tests use that same resolver when installed.
- Service data does not contain executable extension inputs.

**Constraints:** Keep sqlite-vec 0.1.6 and its platform artifacts in the frozen lockfile. Model and SQLite extension readiness are independent.

**Rejected:** Load a native sidecar from the service data directory — not provisioned by the dependency install and would make mutable data an executable search path.
