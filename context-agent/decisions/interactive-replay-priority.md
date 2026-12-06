---
date: 2026-12-06
status: accepted
superseded_by: null
---
# Interactive replay admission

**Decision:** Let warm action waiters temporarily prioritize the exact
refresh and normalization keys on the existing live job lane.

**Rationale:**
- One leased continuation still owns the durable cut, including normalization
  waits, serving promotion and structural acknowledgements.
- Base priority inside the background band cannot reach reserved live admission
  when shared admission is full. A temporary loan can, without changing the
  persisted job class for ordinary imports.
- The caller waits outside its original action transaction and releases the
  priority loan on completion, timeout or cancellation. Concurrent callers
  own independent loans.

**Constraints:** Due times, matching dependency wakes, lease fences and worker
concurrency still apply. This scheduling change does not reserve replay credit
at history acceptance or prove the 125 ms ceiling on the shared load fixture.

**Rejected:** Give every refresh job permanent live priority — ordinary
background imports would consume admission intended for interactive work.
