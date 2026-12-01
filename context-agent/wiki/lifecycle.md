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
  `lifecycle.original:<opaque original key>` (retry schedule). Jobs' timestamps and AI usage
  distinguish late wakes, stale/superseded publication, and rejected output; Originals emits
  closed disposition codes and durations without identities or content.
- Clock time for inactivity comes from the Jobs clock. The time displayed comes from CommonRecords:
  message occurrence, qualifying edits, accepted reaction-order revisions (indexed by original
  identity), and permitted work-item activities. A connector snapshot has no synthetic reaction time.
  Successful Originals reads use the CommonRecords Originals marker: recovered edits do not advance
  qualifying edit time. New records first observed by recovery supply content, but not an activity
  event or a terminal-outcome reconsideration signal.
- Work-item activity needs a current viewer-scoped `conversation-about-work-item` evidence assertion
  on a readable anchor plus explicitly scoped work-item and activity records. Unresolved source
  references do not qualify.
- The recovery ledger is not a read ACL. An admitted member missing its body, a readable reply's exact
  Slack parent, or a readable `expected-original` structural assertion can admit one missing identity.
  A connector can request it only under the target place's current ACL and the admitting evidence's
  captured epochs. Unknown attempts back off; only a relevant ACL change wakes a denied original;
  tombstones are terminal. Successful recovery uses normal CommonRecords precedence.
- Run `pnpm nx run @accomplice/lifecycle:test` and
  `pnpm nx run @accomplice/lifecycle:test:integration`. The emitted writer + HTTP permit walkthrough is
  the `emitted detail uses broker evidence` and `emitted detail selector withdraws` cases in
  `apps/service/src/sources/sources.int.test.ts`. `exact-originals.test.ts` verifies the
  source-owned request bounds and no writes for other originals in the response.
