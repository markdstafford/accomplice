---
date: 2026-12-13
status: accepted
superseded_by: null
---
# Browse routing activation

**Decision:** Verify the format, coverage, database identity, operation
boundary and publication under existing service locks before an installed
helper can bind HTTP.

**Rationale:**
- An empty route query cannot prove that an upgraded ledger lacks an input.
- The native status file is a negative latch, not a copy of the certificate
  or an activation mechanism.
- Components and response bytes are read-side work; the writer appends
  routes in the operation transaction and continues to publish its normal
  projection independently.

**Constraints:** Maintenance retains the native hold. Reuse the signed
candidate's private runtime without starting jobs, providers or intake.
Leave the existing launchd policy and readiness deadline unchanged.
Installed release evidence is separate from fixture evidence.

**Rejected:** Build missing routing during service startup, or interpret a
missing blocker as proof that a store is covered.
