# Conversation lifecycle

- Defaults are in `packages/lifecycle/src/tuning.ts`: a conversation is inactive after 7 days without
  qualifying activity, and the summarizing boundary is 30 days.
- View identity is `rowItemId(address)`, using the **current projected** address, never a selector
  or redirect. A move across visible cohorts bumps the durable topology generation; appends and
  ordinary ACL loss are not topology clocks. The row's visible-input and consumed permission
  clocks are independent. A reset preserves the model client's accepted sequence high-water mark.
- The Properties structured value stores the accepted verdict and witnesses with the exact recipe
  manifest. Rule support points at the actual upstream slot version and inherits its permission
  edges. The API projects rule provenance and the matching readable explanation, not the manifest.
  Status/state events contain only a row identifier; a transition to pending requires a safe
  resnapshot even when the conversation survives.
- Job keys are `lifecycle.evidence:<row>` (debounced), `lifecycle.inactivity:<row>`
  (replaceable inactivity deadline), `lifecycle.seed:installation` (bounded cursor), and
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
  A direct writer recovery fixture must supply the parsed `body` as Slack does; under the Originals
  marker, legacy `markup` alone does not clear `originalMissing`. Keep the marker to exercise the
  unchanged activity clock.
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
  `lifecycle.evidence` job that uses the normal writer gates before dispatch.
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
  `apps/service/src/sources/source-lifecycle.int.test.ts`. The broker walkthrough deliberately
  echoes the obsolete provider `reason` but expects the projected verdict and witness. Advance
  the fixture work clock through the details debounce after message changes or after access loss
  changes the visible inputs. The queued-details case observes each evidence job blocked on its row's
  details, then checks one broker send per row with the new aim after details are released.
  `exact-originals.test.ts` verifies the
  source-owned request bounds and no writes for other originals in the response.

## Current aim and unchanged requests

- Outcome evidence parks on the current conversation's generated-details work, including
  an outstanding seed, rather than starting a first-result timer. This wait survives normal
  debounce, in-flight work, AI off and the daily limit. Missing setup, a terminal details stop
  or a saved provider wait lets evidence use the last permitted aim or no aim.
- Current details publication and recipe revalidation wake the row in their writer transaction.
  A changed trimmed aim coalesces pending evidence or schedules a correction after handoff.
  The evidence recipe compares only what it reads, including the rendered aim excerpt;
  direct property and inherited support still enforce withdrawal. An equivalent answer or a
  summary-only publication with the same aim does not schedule evidence.
- Old first-evidence timer jobs are unregistered and their nullable metadata is not read.

### Historical #107 synthetic request counts (before #88)

Counts below are provider/fake generator invocations, not job claims.

| Exercise | Additional summary / short / evidence calls |
| --- | --- |
| Place rename; omitted author resolution; same-members grouping proof | 0 / 0 / 0 each, after the writer touch and guarded jobs settled |
| Resolve a selected author; edit a selected message | 1 / 1 / 1 each |
| Recorded Slack gap past 120 seconds, then access barrier opens | 0 / 0 / 0 during hold; 50 / 50 / 50 after release for 50 stable rows |
| Four rows with queued short work across the soft deadline | 4 / 4 / 4 total; evidence was zero before short release |
| First evidence at the 120-second or 30-minute deadline | One evidence call each; first late changed outcome adds one, late empty adds none |
| Released before edit/restart, with stale short properties | One initial evidence call using current messages and the readable outcome; replacing short properties later with identical text adds no evidence obligation |
| Settled legacy boot and first unchanged obligations | 0 / 0 / 0 on both 1e2ff34 (scratch archive, fake providers) and the upgraded fixture |
| Legacy changed-message refresh, then equivalent place touch | 1 / 1 / 1 for the changed inputs; 0 / 0 / 0 on the next touch. Three digests learned, with no missing-metadata-only calls |

The baseline's new row had two evidence calls (before and after short properties);
the new gate normally yields one. This is not a reproduction of #88's aggregate
import counts. For 1,500 legacy rows, absent fingerprints alone add zero calls;
necessary healthy calls could learn up to 4,500 fingerprints, and up to 1,500
late changed outcomes could cause one evidence reassessment each. No paid backfill.

The AI order in #88 ranks outcome evidence after combined details. This is scheduling,
not an aim dependency: the lifecycle outcome job still waits for the matching current
aim or its explicitly permitted fallback, even when the ordering overlay can admit it.
Neither a grouping release nor a newer conversation weakens outcome authority.
