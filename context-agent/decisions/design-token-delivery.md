---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Design token delivery
**Decision:** Check in generated semantic CSS so workspace exports resolve before any build, and reject drift by regenerating in memory in the UI build and tests.
**Rationale:**
- The Mac page follows the system with CSS alone, before the SDK or React starts.
- The same derivation and variable names power each lab preview without writes to the containing app.
- Font styles resolve through local assets and package CSS; both hosts copy the same OFL notice.
**Constraints:** Only tagged client apps can import the UI library; UI has no workspace dependencies. Mac CSS stays import-only, and the temporary component styles are not new tokens.
**Rejected:** Generated CSS only in `dist` — clean workspace resolution would depend on the order libraries build. Runtime-only boot styles — the default palette should be present before JavaScript.
