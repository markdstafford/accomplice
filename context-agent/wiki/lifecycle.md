# Conversation lifecycle

- View identity is `rowItemId(address)`, using the **current projected** address, never a selector
  or redirect. A move across visible cohorts bumps the durable topology generation; appends and
  ordinary ACL loss are not topology clocks. The row's visible-input and consumed permission
  clocks are independent. A reset preserves the model client's accepted sequence high-water mark.
- The Properties structured value stores the accepted reason and witnesses with the exact recipe
  manifest. Rule support points at the actual upstream slot version and inherits its permission
  edges. The API projects rule provenance and the matching readable explanation, not the manifest.
  Status/state events contain only a row identifier; a transition to pending requires a safe
  resnapshot even when the conversation survives.
- Job keys are `lifecycle.evidence:<row>` (debounced), `lifecycle.inactivity:<row>`
  (replaceable deadline), `lifecycle.seed:installation` (bounded cursor), and
  `lifecycle.original:<opaque original key>` (retry schedule). Both seed and live evidence
  refreshes share one background job key per row, so imports cannot jump the directory or
  embeddings queue, and live changes still coalesce with seed work. Jobs' timestamps and AI usage
  distinguish late wakes, stale/superseded publication, and rejected output; Originals emits
  closed disposition codes and durations without identities or content.
- Clock time for inactivity comes from the Jobs clock. The time displayed comes from CommonRecords:
  message occurrence, qualifying edits, accepted reaction-order revisions (indexed by original
  identity), and permitted work-item activities. A connector snapshot has no synthetic reaction time.
  If a newly accepted event changes only ordering, CommonRecords sends `reaction-clock` to update
  activity and its deadline without publishing a message version or refreshing content models.
  Duplicate events and identical aggregate snapshots do not schedule work.
  Successful Originals reads use the CommonRecords Originals marker: recovered edits do not advance
  qualifying edit time. New records first observed by recovery supply content, but not an activity
  event or a terminal-outcome reconsideration signal.
- Work-item activity needs a current viewer-scoped `conversation-about-work-item` evidence assertion
  on a readable anchor plus explicitly scoped work-item and activity records. Unresolved source
  references do not qualify.
- The recovery ledger is not a read ACL. An admitted member missing its body, a readable reply's exact
  Slack parent, or a readable `expected-original` structural assertion can admit one missing identity.
  A connector can request it only under the target place's current ACL and the admitting evidence's
  captured epochs. Absent ACL evidence is unknown: rechecks are durable, but they do not request
  content or spend the fetch attempt count. A known denial waits for relevant access to change.
  The exact connector reports transient holds separately, including a gate generation change
  during dispatch. Lifecycle parks that job without modifying the ledger; reopening wakes only
  parked jobs. Tombstones are terminal, and successful recovery uses CommonRecords precedence.
- Post-import catch-up is visible to every other background job. The seed pass costs about
  7 ms of writer time per row in 64-row transactions, and each row then gets one
  `lifecycle.evidence` job that captures its inputs before it parks on a missing AI route.
  Background jobs with the same base priority run in due-time order, so a multi-step job
  re-queues behind that burst at every step. `slack.participant-directory` now takes the top
  background base priority for that reason (see [jobs](jobs.md)); the figures below predate it.
  Before that it re-queued behind the burst at every step. Nothing is
  starved, but a wait on a full directory cycle right after an import takes several seconds on a
  contended runner (5.5 to 8 s with 20 CPU hogs on 10 cores; 1.6 to 5.2 s on main before this
  package). Smaller seed pages do not shorten it; the total writer work is what counts.
- Run `pnpm nx run @accomplice/lifecycle:test` and
  `pnpm nx run @accomplice/lifecycle:test:integration`. The emitted writer + HTTP permit walkthrough is
  the `emitted detail uses broker evidence` and `emitted detail selector withdraws` cases in
  `apps/service/src/sources/source-lifecycle.int.test.ts`. `exact-originals.test.ts` verifies the
  source-owned request bounds and no writes for other originals in the response.
