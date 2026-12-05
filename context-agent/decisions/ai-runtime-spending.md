---
date: 2026-12-05
status: accepted
superseded_by: null
---
# Runtime health and input spending

**Decision:** Keep runtime inference readiness in the writer, separate from route
configuration, and reserve model spend by the exact recipe basis before transmission.

**Rationale:**
- A setup check does not prove inference works, and a rejected input does not prove
  other inputs cannot run.
- Endpoint-scoped pauses amortize recovery over the backlog. A result admitted
  before a pause may settle its own usage but cannot declare recovery.
- The same budget survives queue recreation, lane changes and restart. Unknown
  charges are reservations, not proof that a retry is free.

**Constraints:** Keep the provider call and key in the broker. Hold no writer
transaction over the network. Persist only closed outcome metadata and sanitized
codes, never prompts or provider error text. Publication still needs the producer's
permission, proof and freshness guards.

**Rejected:** Per-job outage retries — they multiply cost by backlog size. Clearing
a pause on discovery — model listing tests a different operation.
