---
date: 2026-12-06
status: accepted
superseded_by: null
---
# Page flat Browse snapshots before socket admission

**Decision:** Read large flat Browse responses by indexed ordinal in guarded
publication turns, and admit the complete response under the permit only if
all turns read the same committed database head.

**Rationale:**
- An installed warm checkpoint may have thousands of safe placements. Its
  row properties, proof checks, and directory counts do not fit in a single
  25 ms reader turn.
- A page only admits data to the private response buffer. A commit between
  turns discards that buffer and starts a fresh attempt. The final guard,
  head check and socket admission remain synchronous under the permit.
- A confirmed generation-zero bridge can reuse persisted settled view
  indexes; a format conversion does not by itself make Browse cold.
- Bulk lifecycle recovery and attention policy sweeps wait for the
  conversion's sealed cut. Thousands of startup row publications can
  invalidate a Browse attempt even if every page stays under the CPU
  guard. Live observers, ordinary no-import startup, and exact-scope
  actions do not inherit this gate.

**Constraints:** Each page and the final assembly use the existing reader
CPU ceiling. The assembly also has a wall deadline. Current binding and
permission must pass on each page. Grouped snapshots retain the existing
whole-group proof path. There is no wire or SDK change.

**Rejected:** Raise the guard, truncate to the first rows, or hold the
publication permit across an asynchronous page loop.
