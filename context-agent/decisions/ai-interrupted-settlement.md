---
date: 2026-12-05
status: accepted
superseded_by: null
---
# Interrupted remote settlements

**Decision:** Write an intent alongside the usage start and reservation, and
resolve usage, runtime state, and the admitted-call wake in one writer commit.

**Rationale:**
- A cancelled waiter or a failed write doesn't prove the provider didn't bill.
  Retry the settlement transaction with the returned result, not inference.
- An unresolved intent has a durable deadline independent of the job that
  issued the request. After that horizon, retain the reservation, record
  indeterminate usage, and let a current binding's probe take over.
- Headroom depends on an admitted call leaving the in-flight set, not on a
  provider going from paused to ready. An exact final wake handles the
  wake-before-park race.

**Constraints:** The intent stores identifiers, binding, generation and a
deadline, not requests, responses or credentials. Obsolete bindings cannot
modify current readiness. Only typed pre-send evidence or existing known-free
HTTP statuses release a reservation. One usable matching probe can arm at most
one extra ambiguous attempt on a basis.

**Rejected:** Waking every endpoint waiter on any settlement — unrelated
operations would churn and paused work could run before its probe.
