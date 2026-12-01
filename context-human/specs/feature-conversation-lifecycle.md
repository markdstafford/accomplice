---
created: 2026-12-01
last_updated: 2026-12-01
status: approved
issue: 16
specced_by: autocatalyst
---
# Conversation lifecycle

## What

Accomplice tells each viewer whether a conversation reached its outcome, when something last happened that could move it forward, whether it is active, inactive, or complete, and whether any known originals are missing. These judgments use only the viewer's authorized material. When evidence changes, Accomplice distinguishes a previous answer that is still safe to show from an answer it no longer knows.

## Why

An unanswered question can go quiet without being resolved. A finished rollout can reopen when someone corrects the confirmation, while a later bug report may be a separate conversation. Keeping outcome, activity, and fidelity separate lets people distinguish these cases without reading every message or mistaking missing history for a settled outcome.

## Personas

- **Priya: product manager** — Tracks whether a rollout is live and notices when new evidence reverses that conclusion.
- **Enzo: engineering manager** — Notices when discussion resumes because the work item it concerns changes, even without a new chat message.
- **Curtis: customer support lead** — Checks the public outcome without receiving hints about conversations or messages he cannot read.

## Narratives

### Priya follows a rollout

Priya's team is deciding whether to turn on a feature by default. After a week of silence, Accomplice still calls the outcome unachieved, but the conversation is inactive. Her manager asks whether they're shipping, which makes it active again. An engineer says the default is on; the outcome becomes achieved and the conversation complete.

A confirmation or an acknowledgment reaction leaves it complete and updates the activity date. A related bug report about a different outcome does not reopen the rollout. If someone instead says the default never took, Priya sees the previous achieved status marked stale until new evidence reopens the conversation. Editing the old confirmation can do the same.

### Enzo and Curtis follow the evidence they can see

Enzo's discussion about a blocked issue goes quiet. The issue changes to unblocked, and the discussion becomes active again even though nobody posts. The discussion's outcome remains unachieved because the change did not settle the question the participants were working on.

In a different conversation, Curtis sees an old public question with no confirmed answer. Priya can also see the private channel where the outcome was confirmed. He sees unachieved and inactive; she sees achieved and complete. If Priya loses the private evidence, her previous outcome and explanation disappear. The outcome is not yet known until fresh evidence from the public discussion arrives.

## User stories

**Priya follows a rollout**

- Priya can tell an open but quiet conversation from a completed one.
- Priya can see which readable evidence supports completion or abandonment.
- Priya can tell a stale judgment from one that is not yet known.
- Priya can see confirmation update activity without reopening the conversation.
- Priya can distinguish a reversal of the same outcome from a related conversation with a different outcome.

**Enzo and Curtis follow the evidence they can see**

- Enzo can see a conversation become active when its work item changes, without requiring a new message.
- Enzo can read a conversation or request its originals without resetting the inactivity clock.
- Curtis can see the status and activity supported by what he can read.
- Curtis can tell when a readable part of the conversation identifies an original he cannot recover, without learning about any other private originals.
- A viewer can see each part of a split assessed independently, without inheriting a conclusion from the other part.

## Goals

- Demonstrate Priya's active → inactive → active → complete → reaffirmed → reopened sequence and Enzo's unblocking through the authorized conversation detail API, using a scripted model and controlled clock.
- At the default seven-day inactivity boundary, an unachieved row with no newer activity becomes inactive without a read, model call, or explicit user action. A restart does not lose the transition.
- Show achieved and complete to Priya and unachieved and inactive to Curtis for the same conversation, with no private evidence, activity date, or unanchored missing-original hint in Curtis's response.
- Reassess every row affected by a merge or split on its own membership. Track and independently recover known missing originals without ever retrying a confirmed deletion.

## Non-goals

- Compaction, writing summarized fidelity, restoring summarized rows, revival, and gradual loss of detail. Summarizing eligibility is a tested function only.
- Done and mute (#20), lifecycle filters or grouping (#21/#22), and lifecycle for other item types.
- New connectors, general work-item association inference, new grouping behavior, and new client UI.

## Design spec

This feature changes what an existing detail read can return, not the Mac interface. No new navigation, controls, visual states, or design-system components are needed.

```mermaid
flowchart TD
    A[Read conversation by address] --> B{Authorized address resolution}
    B -->|No readable row| C[Existing not-found response]
    B -->|Several readable rows| D[Existing choices response]
    B -->|One readable row| E{Permitted value available}
    E -->|Not yet known| F[Pending; no old explanation]
    E -->|Yes| G[Current value or last permitted value marked stale]
    G --> H[Show only currently supported evidence and missing-original details]
```

Pending means “not yet known,” not unachieved, inactive, or full. A stale complete row can still show complete while new evidence runs, provided its old basis remains readable. Confirmed absence of qualifying activity is different from a pending activity date. Partial fidelity means at least one exact expected original is missing on the viewer's current authorized basis. Full makes no claim about hidden material or gaps whose messages are not individually known.

## Tech spec

### Introduction and overview

The behavioral authorities are [lifecycle](../concepts/lifecycle.md), [properties](../concepts/properties.md), [conversations](../concepts/conversations.md), and [sources](../concepts/sources.md). Follow [ADR-002](../adrs/adr-002-monorepo-tooling.md) for module dependencies, [ADR-004](../adrs/adr-004-persistence.md) for storage and support, [ADR-005](../adrs/adr-005-api-and-live-updates.md) for the wire contract, [ADR-006](../adrs/adr-006-ai-provider-configuration.md) for routing, and [ADR-009](../adrs/adr-009-background-work.md) for durable work. The service remains per installation. The two-viewer test uses separately authorized projections of the same synthetic source history, not a new viewer parameter or hosted auth.

Prerequisites: [Properties #6](feature-properties-core.md), [Jobs #3](feature-change-log-durable-jobs-worker.md), [AI #7](feature-ai-provider-configuration.md), and [Conversations #13](feature-slack-conversation-formation.md). Use [generated outcome text #15](feature-generated-conversation-properties.md) when permitted and set; inference does not wait for it. The [#14 grouping hook](feature-conversation-grouping-by-outcome.md) already exists on this baseline. If landing against a baseline without it, whichever issue lands second adds the service wiring and integration test. Fidelity uses #9's Originals connector contract. This feature blocks #19.

Land in two slices. Slice 1 delivers outcome evidence, status, activity, state, viewer isolation, the timer, and the core API walkthroughs. Slice 2 adds fidelity, recovery, the eligibility function, and explicit merge/split reassessment. Neither slice carries a value across an unverified row-identity change.

### System design and architecture

```mermaid
flowchart LR
    S[Sources and CommonRecords] --> C[Conversations: authorized membership]
    S --> L[Lifecycle: rules and work obligations]
    C --> L
    L --> P[Properties and SQLite]
    L --> J[Durable jobs]
    J --> A[AI routing and structured output]
    J --> O[Sources Originals connector]
    P --> H[Service detail read and change pipeline]
    H --> K[Contract and SDK]
    L --> E[Committed outcome-status event]
    E --> W[Service composition]
    W --> C
```

`packages/lifecycle` owns input assembly, `status.ts`, `state.ts`, `tuning.ts`, job handlers, `fidelity/`, and `eligibility.ts`. Reuse #13's stable, non-reused viewer-row property key, not the detail address or shared conversation ID. Compose lifecycle in `apps/service` before registry sealing and worker recovery. Conversations supplies membership and accepts service-delivered outcome signals; it does not import lifecycle. Properties owns slots, support, withdrawal, and read validation. Jobs owns scheduling, leases, and retries. Sources owns authorization, normalized source records, and Originals I/O.

```mermaid
sequenceDiagram
    participant S as Source and projection writer
    participant L as Lifecycle
    participant J as Jobs
    participant A as AI route
    participant P as Properties and change log
    S->>L: Accepted change and affected viewer rows
    L->>P: Update activity, freshness, and permissions
    L->>J: Save refresh and deadline with the change
    J->>L: Claim refresh and capture permitted versioned inputs
    L->>A: Request structured evidence outside transaction
    A-->>L: Return verdict, witness IDs, and reason
    L->>P: Validate and conditionally commit evidence and rules
    Note over L,P: Check access, row generation, and attempt before publication
```

### Detailed design

#### Storage and property definitions

All five definitions are shared in the Properties sense (same inputs give the same judgment), non-correctable, and stored separately for each viewer row. Register `outcomeEvidence` (model, internal structured evidence), `outcomeStatus` (rule choice), `lastQualifyingActivityAt` (rule date), `lifecycleState` (rule choice), and `fidelity` (rule choice). Do not replace #13's `lastActivityAt` or #15's descriptive `state`. Register a narrow schema-validated structured slot in Properties for outcome evidence, with no search indexing or view operations. Do not store the reason as separately indexed text.

Use existing Properties tables for values, versions, and reverse support and existing Jobs tables for due times and claims. Keep exactly one readable evidence slot per viewer row, with no retained model snapshot history or cross-viewer fallback. Keep a durable nonnegative topology generation keyed by viewer row; reuse a field only if it changes on every visible merge/split and not on ordinary appends. Keep the input freshness clock, reset generation, and permission epochs separate. Record the accepted sequence with evidence and preserve its high-water mark on reset. Rule support records the rule/version, compute time, and exact input versions. Status depends on the consumed evidence snapshot. State depends on status, activity where used, and the timing rule. Extend the Properties owner projection only as needed to carry exact upstream support, propagate stale flags, and reset slots; lifecycle side tables are not authoritative for property values.

Persist source-side event timing where needed. Read accepted reaction ordering revisions by message identity, with an indexed lookup or a qualifying revision maintained by CommonRecords if needed. A snapshot that only refreshes reaction aggregates does not create an event timestamp. Normalize work-item status changes as typed CommonRecords activities if the current result union cannot represent them. Match a current, explicit, readable relation to the exact source-qualified work item and require readable activity and work-item support. Unresolved text, an unrelated item, or source binding alone is not authorization.

In slice 2 add a lifecycle missing-original ledger keyed by `(viewer-scope, source-id, native-message-identity)`. Store the source-qualified place/lookup target, reason (`deleted`, `not_visible`, or `unknown`), nonnegative attempt count, and nullable next retry time (UTC milliseconds). Index by source/place and retry time. Join the ledger to current authorized membership or a currently supported expected-original relation; a ledger entry is a fetch disposition, not permission to disclose it. Capture the current version and access support of the membership or reference in Properties provenance. Do not copy fidelity or recovery history between row IDs. An authoritative source tombstone is terminal for the original identity across row changes, but grants no disclosure rights. No side table stores source bodies or model reasons.

Apply additive migrations through the existing store path. Seed in bounded pages over current projected rows after formation is ready. Rebuild rules from accepted source facts, queue absent model work without replacing existing job windows, and arm or apply inactivity deadlines. Reuse initial-history reconciliation: keep direct invalidation and withdrawal transactional and reconcile imported row work in durable batches, not a model job per imported record. Do not seed saved addresses, fabricate historical reaction times, or default an unevaluated row to achieved or full.

#### Outcome evidence and freshness

1. Bind the issue's `outcome_evidence` operation to the existing `@accomplice/ai` task ID `outcome-evidence`, whose default profile is `fast`. Respect configured overrides, route setup, rate limits, and the broker. Do not add an underscore alias, change stored task IDs, or hard-code a model.
2. Capture the row's authorized outcome text if set and its visible messages and work-item activities. Supply readable author or actor, source time, current text or result, edits, and reactions. Treat source text as data. Bound excerpts and total input in `tuning.ts`, favor recent changes and still-readable prior witnesses when they fit, then send selected entries in source-time order with a stable tie-breaker. Record the exact ordered input IDs, versions, field or excerpt selection, outcome-text revision if used, recipe version, compute time, and task/provider/model/profile/revision. Record all consumed supporting material, including permission dependencies not included as prompt entries. The whole visible-input clock detects changes to omitted inputs without calling them reads.
3. Validate strict Zod output: `verdict` is `achieved | abandoned | unachieved_again | unsettled`; `witnesses` is a bounded list of distinct `{ kind: 'message' | 'activity', id }`; `reason` is nonblank plain text, up to 500 characters. Require a witness for the first three verdicts; allow none for `unsettled`. Validate each typed ID against the exact dispatched input set, not merely current membership. Ask for the latest evidence about this outcome, not another outcome. A lone possible answer with no confirmation is not settlement; silence or missing context is not evidence of success or abandonment. Invalid output, timeout, or missing setup is not `unsettled`.
4. New, edited or deleted messages, accepted reaction changes, relevant activities, and a changed authorized outcome input advance freshness and enqueue a per-row evidence refresh. Start with a two-second quiet period and a 30-second maximum wait, both tunable. Changes in one quiet window coalesce; continuous changes reach the cap and can leave one successor while a job runs. Use existing priority signals where available. Rule reevaluation and the timer do not request model generation.
5. At admission and commit, validate viewer-row identity, support and binding; use the source gate for provider admission. Commit also requires a valid lease, matched topology generation, unchanged captured permission epochs, and a sequence newer than any accepted result. For ordinary input drift with intact access, publish stale under ADR-009 only if it displaces no newer result and leaves a successor queued. Reject work whose support lost access, even after regain, and work for retired rows or prior topology generations. A transient access-check hold can park calls without revoking last-known reads. Retry safe failures through Jobs without publishing invalid result text.

#### Activity, status, and timer

`status.ts` maps `achieved` to achieved, `abandoned` to abandoned, and `unachieved_again` or `unsettled` to unachieved. No accepted permitted evidence means pending. Carry the consumed evidence version, readable witness explanation, and stale flag. A deletion invalidates evidence; if a consumed original ceases to be readable, withdraw its result rather than showing it stale.

Last qualifying activity is the maximum source event time among readable new messages, accepted edits and reaction adds/removals on row messages, and readable activity on work items the row is about. Use original message time, actual edit time, reaction event time, or work-item activity occurrence time, not arrival time. A deletion is not qualifying. Reading, requesting originals, successful recovery, provider completion, and timer jobs do not advance the clock. Duplicates and old revisions do not change an accepted event. Recompute from still-permitted events when a basis becomes unreadable. Empty means the evaluated row has no qualifying event; pending means the basis is not yet evaluated.

| Inputs at evaluation | `lifecycleState` |
| --- | --- |
| Outcome status pending | Pending |
| Achieved or abandoned | Complete, stale if status is stale |
| Unachieved and activity basis pending | Pending |
| Unachieved and last activity is less than the inactivity period old | Active, stale if a consumed input is stale |
| Unachieved and last activity reaches the inactivity period, or there is confirmed no qualifying event | Inactive, stale if a consumed input is stale |

`state.ts` uses the same injected clock as Jobs. Schedule one durable inactivity obligation per viewer row at `lastQualifyingActivityAt + inactivityPeriod` (seven days by default). Replace the due time when the basis changes; use Jobs' scheduling for a movable deadline, not evidence debounce. On a wake, reread permissions, row identity, activity and status, then evaluate, re-arm, or no-op. Apply past-due transitions during reconciliation, on tuning changes, and after restart. New activity can make an unachieved row active while evidence is stale. Reaffirmation updates activity and leaves the row complete. A same-outcome reversal with recent qualifying activity reopens it when evidence changes. Use the event date, not model completion time, if evidence arrives late.

Publish changed property states and flags through property invalidations. Append identifier-only `conversation.outcome-status.changed` and `conversation.lifecycle-state.changed` entries for semantic transitions, including to pending. Commit property writes, log positions and downstream obligations together. Repeated evaluation with no transition emits no duplicate semantic event. Use withdrawal-aware replay or a safe resnapshot to clear old values and reasons before replacements. Do not include verdict text, reason, source identities, or hidden viewer rows in client events.

In `apps/service`, consume authorized transitions to achieved or abandoned to arm #14 reconsideration for later accepted messages. Use the last permitted terminal value at admission of the new message, before freshness invalidation. Invoke or enqueue the existing `reconsiderAfterOutcome` writer hook with current conversation ID and accepted new message IDs. Check membership and the terminal basis again before deferred delivery. Use the hook's idempotent per-message bookkeeping. Do not feed edits, deletions, backfill-only originals, work-item activities, or another viewer's hidden status to the hook. #14 places a different outcome in a related row; related activity does not reopen the original. A real topology change follows the reset rule below, even if the surviving row ultimately returns to complete.

#### Fidelity, recovery, and eligibility

**Which originals count.** Evaluate fidelity over exact originals on the viewer's current authorized row inventory. Include an exact identity if either (1) current source authorization admits it as a member of that row, including a still-readable structural record with no original body, or (2) a currently readable member of that row carries a source-supported structural reference that identifies the exact original and establishes that it belongs in that row. A verified reply-to-root relation is an example of the second case. A reply count, unresolved link, time-range gap, hidden grouping evidence, or remembered membership from before revocation is not an admission basis. The anchor authorizes disclosing the exact original it identifies, not retrieving its content, revealing other messages in its place, or surfacing additional target metadata.

**What the viewer sees.** Any admitted missing original counts toward `partial`, including `not_visible`; none means `full` once the inventory is evaluated. For example, if a readable thread reply still identifies its exact root and the connector confirms the viewer cannot read that root, the row shows `partial` with one `not_visible` entry for the referenced root. An original that the viewer formerly read but can no longer access drops out unless an independent currently readable structural reference still admits it. An exact root identity known only from a hidden channel or internal ledger does not count. If the last admitting reference is removed, withdraw that entry and recompute fidelity from the remaining inventory in the writer transaction. A ledger entry without an admitting basis affects neither the fidelity value nor any identifier, reason, count, explanation, or visible invalidation for that row. Reserve `summarized` in the choice definition but never write it.

Use #9's fetch-originals path within source limits. The current `unavailable` result is ambiguous: map authoritative deletion to `deleted`, access denial confirmed by the connector or current ACL to `not_visible`, and inconclusive absence, ambiguous `unavailable`, or retryable failure to `unknown`. A transient gate hold is not ACL loss. If the UUID-only lookup cannot fetch an admitted expected original with only a native identity, add a narrow, source-owned, place-authorized exact-identity lookup. Do not synthesize a stored original, infer deletion from an empty range, or broaden a request to unrelated history.

Key recovery by source identity and viewer scope; batch only targets with compatible authorization. Disclosure support and fetch permission are separate: a readable reference may make a denied original count, but does not permit fetching it. `deleted` is terminal. `not_visible` waits for a relevant access change that permits a request. `unknown` retries with capped backoff (initial 30 seconds, cap one hour, honoring a later connector `retryAt`). Recheck current need, access epochs and attempt before applying results. Use CommonRecords and normal version precedence; a late fetch cannot replace a newer edit or tombstone. Cancel or no-op work with no current authorized owner. One deletion does not stop attempts for other originals. Recovery can refresh evidence but does not reset the activity clock.

Export `isEligibleForSummarizing(row, now)` in `eligibility.ts`. It returns true only for a permitted complete or inactive row whose known last qualifying activity is at least the tunable boundary (30 days initially) in the past. Active rows or rows with pending or stale inputs or an unknown date return false. No production caller, job, deletion, or transition uses this function.

#### Access and changes in membership

Process access loss in the authorizing writer transaction. Withdraw values that drew on revoked direct or inherited support, including metadata used outside the prompt excerpts. Recompute activity and fidelity immediately when a safe basis remains; otherwise mark the affected slot pending until reevaluated. A row with no readable members follows the existing inaccessible-address behavior.

There is no model snapshot fallback. If any support for the current evidence slot is revoked, withdraw that slot and set outcome status and lifecycle state to pending in the same transaction. Keep them pending until evidence from a newly authorized attempt commits; do not reuse an older result, another viewer's result, or the withdrawn result after access is restored. If the existing slot did **not** consume any revoked material, and its row identity and topology generation still hold, it can remain visible under ordinary freshness rules. If the visible input set changed, keep the permitted result marked stale and queue work. A visibility change unrelated to the row or its inputs does not reset it. Never show provenance for a withdrawn slot.

On a committed merge or split, reconcile resulting **visible** row deltas from #13 or #14, not just the shared operation. Bump topology generation even for a surviving viewer-row key whose membership was reshaped. In the same transaction clear evidence, status, and lifecycle state for each affected result, and invalidate attempts for retired keys. Recompute activity and fidelity from each result's own messages, expected originals and associated work items. Replace its timer and enqueue evidence against the new generation. A hidden operation that does not change a viewer's authorized row does not reset it. Never transfer a verdict along a saved address or let former work populate a resulting row.

#### API contract

Extend `packages/contract/src/conversations.ts` and `GET /v1/conversations/:address`. The base and `?properties=generated` responses have strict published decoders; preserve both shapes. Add `?properties=lifecycle` for the base row plus lifecycle fields and `?properties=generated,lifecycle` for both sets. Use the same selector and matching response schema in the SDK, OpenAPI and service validation. `200 kind: row` places the fields in `row.properties`. Slice 1 exposes `outcomeStatus`, `lastQualifyingActivityAt`, and `lifecycleState`; slice 2 adds `fidelity`. The updated decoder accepts fidelity absent against slice 1; the slice-2 service always returns it on selected rows.

Each slot carries `state` and `stale`. Pending is `{ state: 'pending', stale: false }` with no value or provenance. Set has `value` and safe rule provenance; the activity date also permits `empty` with provenance when absence is confirmed. Scalar dates are UTC milliseconds. Outcome status explains the exact consumed evidence and readable witnesses, not a live lookup of the latest model output. Partial fidelity includes one missing-original entry per admitted identity with its `deleted`, `not_visible`, or `unknown` reason. An entry uses only an API-safe identity permitted by its admitting basis. It carries no target details beyond that basis. Never serialize hidden entries or a count that includes them. The model slot, raw prompts, and internal support clocks are not wire fields.

Keep existing bearer auth, `no-store`, the response-head and current-permissions publication check, `200 kind: choices`, and identical `404 kind: not_found` for missing and inaccessible addresses. Choices never include lifecycle payloads. Malformed address or selector, invalid auth, and service or storage outages use existing error envelopes. Provider or recovery outages affect freshness, not detail HTTP status. Reads neither dispatch calls nor advance activity.

### Security, privacy, and compliance

Authorize the whole input set before model dispatch and recheck authorization and captured epochs before publishing. Keep the detail read under the writer publication permit. An identifier, same place name, association, or saved address is not a permission grant. Return bounded reasons as plain text tied to authorized support. Private content and model text stay in authorized storage and configured provider transport, not job payloads, telemetry, client invalidations, or real-data fixtures. Withdraw live values, search material and explanations through Properties; this is not forensic deletion from backups or SQLite WAL.

### Observability

Use existing Jobs and AI usage diagnostics. Record counts and durations by task and closed outcome code: queued age, timer lag, validation rejection, stale publication, supersession, withdrawal, and recovery disposition. Do not log prompts, reasons, native IDs, or provider bodies. Flag sustained due-job lag, repeated invalid model outputs, and inconclusive recovery in existing worker diagnostics. Treat missing route setup as configuration. No new alerting system is in scope.

### Testing plan

- **Unit:** Test verdict mapping, strict output and witness admission, input order and budget, exact provenance, activity maxima and no-ops, inactivity and eligibility boundaries, and the recovery reason/retry matrix. Test missing-original admission with current readable membership, an exact readable structural reference, only previous access, only hidden support, and an ambiguous reply count.
- **Writer/Jobs integration:** Test debounce and maximum wait, ordinary stale-on-arrival publication, loss and gain during dispatch, supersession, retired rows, and old timer wakes. Restart with a persisted timer and an unknown recovery job. Test rollback of property, job, and event writes and verify duplicate transitions emit no event. With topology unchanged, revoke a consumed support and assert immediate pending; in a separate case revoke unrelated material and assert the intact slot does not reset.
- **Emitted-service walkthrough:** Feed synthetic source events through development-only fixtures, run the scripted model through the existing broker, and control the lifecycle/Jobs clock without changing the source access clock. Use barriers to observe pending and stale states through the real detail endpoint. Assert Priya's full rollout path, a reaffirming message and `:ack:` reaction, a related bug that does not reopen the rollout, reply and edit reversal branches, abandonment, and an unanswered possible answer through and beyond seven days. Assert Enzo becomes active after unblocking while his outcome stays unachieved. Read Curtis's unachieved/inactive row and Priya's achieved/complete row. Hold the next model attempt, revoke Priya's consumed private evidence, and immediately assert pending evidence-dependent slots with no old explanation, plus activity from the latest readable event. Release the old result and prove it cannot publish; release a fresh public-only result and verify unachieved/inactive. The scripted model verifies orchestration and routing, not model accuracy.
- **Fidelity integration:** Read a row with a readable reply that exactly identifies a root for which access is denied. Assert `partial` and one `not_visible` entry, no target body, and no retry until relevant access changes. In a separate branch, remove the last readable reference and assert the row becomes full if no other originals are missing, even if the viewer formerly read that root. In the Curtis fixture, a missing private original with no readable anchor changes neither fidelity nor the entry list and produces no count or hint. Verify an ambiguous failure is unknown, and granting access and recovering every admitted original restores full without changing activity.
- **Topology and contract integration:** Merge complete with active (pending, then unachieved/active); split settlement evidence into only one part; prove an old attempt cannot publish into either result. Merge a deleted partial row with a full row and assert partial and no deleted-original fetch. Test that a confirmed deletion does not block recovery of a different admitted original. Verify compatibility with the strict base/generated decoders and safe delivery of authorized changes and withdrawals through the change pipeline.

### Alternatives considered

- **Ask the model directly for lifecycle state.** This mixes evidence and time and makes silence, restart, and withdrawal harder to verify. Use the model only for evidence.
- **Store one verdict on the shared conversation or keep older fallback snapshots.** Shared verdicts cannot represent distinct readable evidence. Retaining model history adds withdrawal paths without guaranteeing a safe fallback. Use one current slot per viewer row and recompute after withdrawal.
- **Count any missing identity the viewer has ever seen.** Historical access does not authorize ongoing disclosure. Require current, row-local support for existence; a readable exact reference lets fidelity report a denied original without revealing other hidden material.
- **Add lifecycle keys to the default detail response.** Already-published strict decoders would reject them. The explicit detail selector is additive without a new endpoint.

### Risks

- Budgeted inputs can omit important early context. Prefer still-readable witness excerpts where they fit, version the recipe, and test representative synthetic exchanges separately from orchestration.
- Recovery and bulk import can compete with live intake. Reuse paced I/O and bounded durable reconciliation; withdraw permissions synchronously without full scans on each event.
- ACL changes, viewer projection, and job completion can race. Fence access separately from freshness, scope resets to visible topology, and test loss, regain, late completion, and retirement with barriers. Treat ambiguity in Originals results as unknown, not permanent deletion.

## Task list

This list sequences planned work only. It does not authorize implementation.

- [ ] **Story: Slice 1 — Capture viewer-specific evidence and activity**
  - [ ] **Task: Register lifecycle properties and support**
    - **Description**: Create lifecycle definitions, tuning, and owner projection interfaces using the existing viewer-row key and Properties support.
    - **Acceptance criteria**:
      - [ ] Slice-1 definitions register before worker startup; the internal structured slot validates data and does not enter search or view operations.
      - [ ] Tests cover exact upstream snapshots, stale propagation, pending, and loss of direct or inherited support. No older readable evidence history is kept.
    - **Dependencies**: Properties #6 and Conversations #13.
  - [ ] **Task: Project qualifying source events**
    - **Description**: Capture accepted occurrence times and authorized work-item associations; compute the maximum for each readable row.
    - **Acceptance criteria**:
      - [ ] Message, edit, reaction add/removal and relevant work-item activity count; reads, recovery, deletion itself, duplicates and unrelated or hidden events do not advance the clock.
      - [ ] Loss of the latest event falls back to the latest permitted basis or pending; evaluated absence is empty.
    - **Dependencies**: Task: Register lifecycle properties and support.
  - [ ] **Task: Build and validate the outcome evidence recipe**
    - **Description**: Prepare and version a bounded chronological recipe and validate the structured response on the existing route.
    - **Acceptance criteria**:
      - [ ] The default is `fast`, an override is honored, and unset outcome text does not block inference.
      - [ ] Tests cover budget, ordering, exact provenance, and rejection of malformed, duplicate, hidden, omitted or foreign witnesses.
    - **Dependencies**: Task: Register lifecycle properties and support; AI #7.
  - [ ] **Task: Schedule and fence evidence regeneration**
    - **Description**: Wire changes to durable per-row jobs and conditionally publish model snapshots.
    - **Acceptance criteria**:
      - [ ] Quiet bursts coalesce; continuous input reaches maximum wait with a successor; failures preserve pending or permitted stale state.
      - [ ] Work cannot publish after loss and regain, retirement, or supersession; permitted stale-on-arrival publications retain refresh work.
      - [ ] Existing rows seed in bounded, resumable work without duplicating jobs or replaying saved addresses.
    - **Dependencies**: Task: Project qualifying source events; Task: Build and validate the outcome evidence recipe; Jobs #3.
- [ ] **Story: Slice 1 — Publish lifecycle transitions and prove the walkthrough**
  - [ ] **Task: Project outcome status and lifecycle state**
    - **Description**: Implement the rules and commit property changes and semantic events in the writer.
    - **Acceptance criteria**:
      - [ ] Verdicts map as specified; status points to the exact consumed evidence. If its support is revoked, evidence, outcome and state become pending atomically until a new authorized publication. Unrelated ACL loss does not reset an intact slot.
      - [ ] Semantic transitions are logged and emitted once. Rollback leaves no partial publication; withdrawal forces safe client reconciliation.
    - **Dependencies**: Task: Schedule and fence evidence regeneration.
  - [ ] **Task: Persist and recheck inactivity deadlines**
    - **Description**: Add the keyed timer and reschedule it on activity, tuning changes, or startup reconciliation.
    - **Acceptance criteria**:
      - [ ] Tests cover just before and exactly at seven days, restart past due, and an old wake superseded by new activity.
      - [ ] A quiet unanswered question becomes inactive without model work or a read and never becomes complete due to time.
    - **Dependencies**: Task: Project outcome status and lifecycle state.
  - [ ] **Task: Wire terminal outcome events to reconsideration**
    - **Description**: Deliver the production signal in service composition and feed eligible new messages to the #14 writer hook.
    - **Acceptance criteria**:
      - [ ] Achieved and abandoned rows reconsider subsequent messages; stale-only flips, retries and withdrawn bases do not inject duplicate or unauthorized work.
      - [ ] Conversations does not import lifecycle; the distinct bug fixture resolves to a related conversation.
    - **Dependencies**: Task: Project outcome status and lifecycle state; #14 hook.
  - [ ] **Task: Expose lifecycle fields on authorized detail reads**
    - **Description**: Implement lifecycle and combined selectors in contract, SDK and service, with pending, empty, stale, and set forms where defined.
    - **Acceptance criteria**:
      - [ ] The three slice-1 slots are readable with safe explanations; legacy strict decoders, choices, auth errors, no-store and not-found behavior are unchanged.
      - [ ] A revocation that wins the publication check prevents serialization of the old value and explanation.
    - **Dependencies**: Task: Project outcome status and lifecycle state.
  - [ ] **Task: Prove rollout and work-item walkthroughs**
    - **Description**: Add emitted-service tests with synthetic fixtures, a scripted model, a controlled clock, and barriers at pending and stale states.
    - **Acceptance criteria**:
      - [ ] Detail reads verify Priya's sequence, message and reaction reaffirmation, explicit abandonment, reopening by reply and edit, and a different bug outcome that does not reopen the rollout.
      - [ ] Enzo becomes active after unblocking while unachieved. Priya and Curtis see different results. On loss of Priya's consumed private support, the endpoint shows pending status and state with no explanation until fresh evidence commits, while activity falls back immediately if an authorized event remains. The held result cannot restore withdrawn values.
    - **Dependencies**: Task: Persist and recheck inactivity deadlines; Task: Wire terminal outcome events to reconsideration; Task: Expose lifecycle fields on authorized detail reads.
- [ ] **Story: Slice 2 — Track fidelity and reassess changed membership**
  - [ ] **Task: Project authorized missing originals and fidelity**
    - **Description**: Add the ledger, reserved summarized choice, and fidelity slot; implement current authorized inventory admission for each original.
    - **Acceptance criteria**:
      - [ ] An exact readable reply-to-root reference admits a denied root and yields `partial` with one `not_visible` entry. Current readable membership can support an entry; historical membership alone cannot. Removing the last admitting reference withdraws the entry and its effect on fidelity.
      - [ ] Curtis's hidden unanchored original does not change fidelity or expose an ID, count, or hint. No production path writes summarized.
      - [ ] Recovered and deleted cases retain the right provenance without modifying qualifying activity.
    - **Dependencies**: Task: Prove rollout and work-item walkthroughs; Originals #9.
  - [ ] **Task: Recover originals through durable jobs**
    - **Description**: Adapt Originals dispositions, add authorized exact identity lookup for unheld expected messages, and queue guarded attempts with backoff.
    - **Acceptance criteria**:
      - [ ] Deletion is terminal; a readable reference alone cannot authorize a denied fetch; `not_visible` waits for relevant access. `unknown` retries across restart, respects retry-after, and does not imply deletion.
      - [ ] Late or unauthorized results cannot restore newer tombstones or leak details. Recoverable originals are fetched independently of a confirmed deletion; recovering all admitted originals restores full.
    - **Dependencies**: Task: Project authorized missing originals and fidelity.
  - [ ] **Task: Reset lifecycle on visible merges and splits**
    - **Description**: Consume viewer topology deltas and reset evidence, outcome and state in the operation transaction; recompute activity and fidelity and re-arm work.
    - **Acceptance criteria**:
      - [ ] A complete-plus-active merge reads pending, then unachieved and active. Each split part uses its own witnesses, activity dates and admitted missing originals.
      - [ ] Retired and prior-generation attempts cannot publish into results; hidden topology does not reset another viewer; deleted originals remain terminal after merge.
    - **Dependencies**: Task: Recover originals through durable jobs; Task: Persist and recheck inactivity deadlines.
  - [ ] **Task: Export summarizing eligibility without a caller**
    - **Description**: Implement the per-viewer time-bound rule with no side effects or production wiring.
    - **Acceptance criteria**:
      - [ ] Tests cover the exact 30-day boundary, complete and inactive rows, reset by reaffirmation, differently visible activity, and active, pending, stale and unknown-date exclusions.
      - [ ] No production caller, worker, compaction or revival path uses it.
    - **Dependencies**: Task: Prove rollout and work-item walkthroughs.
  - [ ] **Task: Record lifecycle contracts and module ownership**
    - **Description**: Update `context-agent/wiki/property-schema.md` and `context-agent/wiki/code-map.md` alongside each slice; document storage and API details in the relevant agent wiki.
    - **Acceptance criteria**:
      - [ ] The registry lists four rule properties and outcome evidence and distinguishes activity and lifecycle state from earlier conversation fields.
      - [ ] The code map identifies lifecycle modules, service and event wiring, job keys, recovery ownership, selectors and tests. Notes explain the freshness, access and topology fences and the missing-original admission rule.
    - **Dependencies**: Task: Expose lifecycle fields on authorized detail reads; Task: Reset lifecycle on visible merges and splits; Task: Export summarizing eligibility without a caller.
