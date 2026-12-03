# Attention actions

- Migration 0025 adds scoped personal history, effective projections and a durable flag to common
  receipts. Retention deletes ordinary receipts only. An Attention retry replays the original result
  rather than validating the old scope version again; original support must still be readable when
  the worker returns it and when HTTP admits it.
- Choice coverage is distinct from the action's immutable membership. A continuation copies active coverage and
  contingent predecessors, never a terminal choice; an explicit replacement records its predecessor
  link per member. Undo removes only the target's active coverage and reverses only its own
  supersession. Reopening does not reverse supersession.
- The policy matrix already evaluates ask rules per admitted semantic ask. Breakthrough recombines
  applicable occurrences using the eligible ask subset and preserves full-row importance. The
  shipped unstructured item rules run only on an empty ask set, so neither can be carried into
  a breakthrough. The ordinary fenced policy job supplies the ask occurrences.
- Reply obligations contain only an ID and binding. The writer verifies the current authorized
  placement and authorship before recording. The source occurrence time drives last open, while
  the writer time and current projection drive the recorded snapshot.
- Fresh commands prepare committed placement even during a history import. Ordinary reads keep
  the import-aware projection path, and receipt replay never prepares or revalidates a scope.
- Undo validates and snapshots surviving rows. It also ends the target's active coverage on
  authorized tombstones so restoring an inferred deletion cannot revive the undone choice.
  A missing placement without an authorized tombstone is not proof of deletion.
- Ask eligibility uses the introduction's original source time and intake position. A typo fixed
  before admission does not disqualify an ask that was originally posted after the choice;
  edits to messages already present at the boundary do not change their intake position.
- A merged winner selects the visible choice and undo target, not the sole ask boundary.
  Each active footprint checks its own admitted asks. Reopened done portions leave coverage
  before the winner is recomputed; a fully covered row filters breakthrough attention to the
  union of eligible asks across its mutes. The why names the newest contributing mute.
- Properties reads fall back to raw judgment only on upgrade rows without an effective projection.
  Between a route generation bump and the writer sweep, a still-authorized suppressed projection
  remains stale rather than returning input. Last open depends on permission, not route freshness.
