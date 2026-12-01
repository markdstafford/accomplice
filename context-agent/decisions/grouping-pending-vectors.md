---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Similarity discovery cost

**Decision:** A unit without a serving vector keeps one `pending_vectors` similarity row and prepares only reference and link candidates; it creates no pair row or judge job for a neighbor whose similarity is merely pending. With a vector, it screens window neighbors by stored score before preparing any pair.

**Rationale:**
- A pair that is only pending has nothing to judge. Its row and job can only record that state.
- Publication calls `vectorChanged` for the unit. That changes its scan revision and runs the 72-hour window scan, so the later-published side of every pair finds it.
- Preparing a pair costs about 4 ms on the single writer. Doing it for every neighbor of every imported unit starved `slack.history-page`, which shares the `normal` class at a lower base priority.

- With vectors ready the same walk prepared every neighbor again. A screen on stored vectors alone (`GroupingVectors.near`) is two indexed reads per neighbor; `compare` and the pair input still decide.

**Constraints:** The spec asks for a similarity obligation per eligible unit that resumes on publication, a serving-space change or startup. Existing pair rows still wake through reverse support.

**Rejected:**
- One `pending_vectors` pair row per neighbor — units squared rows and jobs during a history import with no model (PR 59 CI: 632 pair jobs for 49 units).
- Moving grouping to the `background` class — hides the cost without removing it, and delays real explicit-signal judgments.
- Doing unit refresh and discovery in the source transaction, or in a job that runs beside import — about 8 ms of writer time per imported message, 2.5 times main's import. It waits for quiet intake in `conversations.grouping.refresh` instead.
