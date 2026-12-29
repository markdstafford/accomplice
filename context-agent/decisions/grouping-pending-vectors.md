---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Similarity discovery cost

**Decision:** Keep one `pending_vectors` similarity row for a part whose vector is not ready. Wake these rows and existing waiting or marked pairs on a usable serving observation; do not seed or create speculative pairs.

**Rationale:**
- A pair that is only pending has nothing to judge. Its row and job can only record that state.
- Publication calls `vectorChanged` for the unit. That changes its scan revision and runs the 72-hour window scan, so the later-published side of every pair finds it.
- Existing vectors may become usable without a publication. Readiness queues one `conversations.grouping.scope` drain using the state/kind and reverse-support indexes. It resets the vector clock only if there are genuine waits. The drain reads newest-first pages and enqueues their normal handlers in commits of at most 32 keys and a 10 ms soft work budget.
- An already answered pair retains its judgment and existing proof while similarity is unresolved. Its `grouping:similarity-readiness-recheck` input marker is a scheduling key, not proof and not a vector hold.
- Preparing a pair costs about 4 ms on the single writer. Doing it for every neighbor of every imported unit starved `slack.history-page`, which shares the `normal` class at a lower base priority.

- With vectors ready the same walk prepared every neighbor again. A screen on stored vectors alone (`GroupingVectors.near`) is two indexed reads per neighbor; `compare` and the pair input still decide.

**Constraints:** Keep the 256-neighbor cheap screen and 32-input discovery cap. Routine publication and serving-space promotion still notify their original consumers. A part still pending after one pass waits for publication or another readiness edge, not a poll.

**Rejected:**
- One `pending_vectors` pair row per neighbor — units squared rows and jobs during a history import with no model (PR 59 CI: 632 pair jobs for 49 units).
- Moving grouping to the `background` class — hides the cost without removing it, and delays real explicit-signal judgments.
- Doing unit refresh and discovery in the source transaction, or in a job that runs beside import — about 8 ms of writer time per imported message, 2.5 times main's import. It waits for quiet intake in `conversations.grouping.refresh` instead.
