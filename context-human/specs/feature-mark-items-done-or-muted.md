---
created: 2026-12-03
last_updated: 2026-12-03
status: approved
issue: 20
specced_by: autocatalyst
---
# Mark items done or muted

## What

A user can mark an item done or mute it, and undo either choice. Both choices suppress the item without changing its importance or the conversation's lifecycle. Routine activity does not lift suppression. A direct ask that arrives after the choice breaks through mute while the ask remains, or ends done and returns the item to normal judgment.

Choices follow the conversation as the user sees it, including when it grows, merges, or splits. A personal action record keeps what the user did and what Accomplice judged at that moment. It also tells Catch up when the user last opened or acted on the item. This release supports conversation items through the service and SDK; it adds no screen.

## Why

Users need to put work aside even when Accomplice thinks it still needs attention. They should not have to clear the same reminder repeatedly, but a separate request that arrives after they put the conversation aside should still reach them. Undo should restore the prior choice without pretending they never read or acted on the item.

## Personas

- **Priya: product manager** — Mutes noisy threads without missing a new decision her manager needs from her after she mutes them.
- **Curtis: customer support lead** — Mutes his part of an escalation and expects his choice to follow his visible conversation, even when other people see a single combined row.

## Narratives

### Priya puts a thread aside

Priya mutes a thread even though her manager's request is still unanswered. A reminder about that request leaves the thread muted. When her manager asks for a separate decision after the mute, the item returns to To do with `muted · asked you`. Priya answers in Slack. The reply is recorded, but the thread returns to mute only once Accomplice confirms the new ask was handled.

Later, a peer asks Priya to grab coffee in the same thread. The invitation makes the item watch, not input: the old manager request still does not count. Priya also marks a watch item done and undoes it. It returns to watch, but Catch up still knows she opened it by acting on it.

### Curtis acts on the row he can see

Curtis sees two rows for an escalation because the evidence joining them is private. He mutes one row and the other is unaffected. Nothing in his values or their explanations tells him a merge exists.

When Curtis gains access to the joining evidence, the combined row is not suppressed if any visible messages are uncovered. It says that parts were marked earlier. If he loses access to that evidence again, the rows separate and the original mute applies only to the row he acted on.

## User stories

**Priya puts a thread aside**

- Priya can mute an item even when an unanswered request remains.
- Priya can mark an item done without changing its lifecycle or outcome.
- Priya can tell that a new ask broke through mute and see it in To do only if it needs input.
- Priya can undo her latest choice and recover the previous choice or the current computed judgment.
- Priya can reply in the source without logging the reply herself or having it counted twice.
- Priya can deliberately open or act on an item so Catch up can distinguish it from one she passed over.

**Curtis acts on the row he can see**

- Curtis can mute one visible row without changing another row he sees separately.
- Curtis can mute an active thread even if another ordinary message arrives while he acts.
- Curtis can tell when parts of a combined row were marked earlier without the whole row being suppressed.
- Curtis can recover the original suppression after the rows separate.
- Curtis's choices and past actions never disclose evidence he cannot currently see.

## Goals

- In an SDK test, an existing manager ask stays muted, a new manager ask enters To do at input, and clearing it restores mute. A new social ask reaches watch but not To do.
- In choice tests, `watch → done → undo` returns to watch. Undoing mute over done restores suppression if there is no qualifying ask. If an ask that qualifies against the original done choice is still outstanding, the restored done choice reopens immediately. None of these transitions changes lifecycle state or outcome status.
- In merge and split tests, fully covered rows take the newest eligible choice; partial coverage never suppresses the combined row; splitting and permission changes restore the correct visible scopes.
- In an action-record test, retries and source redelivery create no duplicate actions, snapshots reflect values at recording time, and undo does not erase an open.

## Non-goals

- Building views, including a Done & muted review view; drawing choice labels; handling selection, keyboard shortcuts, preview, row-menu actions, or triage. #21 consumes the service contract.
- Corrections, their merge rules, learning, proposed policy changes, or per-user breakthrough and reopening defaults.
- A client action-record screen, goals, metrics, or automatic tracking of reads in a source app.
- Sending or recording replies sent from Accomplice. This release records replies observed from the source.

## Design spec

This section defines what #21 can consume. No components, mockups, styles, or client handlers are needed. Use the `done`, `mute`, and `undo` identifiers and `Done`, `Mute`, and `Undo` labels in `packages/contract/src/shortcuts.ts`. Return plain US English text, including `muted · asked you` and `parts marked done or muted earlier`; the client decides how to draw it. The partial marker describes the current visible row, never hidden parts or evidence.

```mermaid
flowchart TD
  A[User marks visible item done or mutes it] --> B[Record action and open; suppress item]
  B --> C{Qualifying new direct ask outstanding?}
  C -->|No| B1[Keep suppression]
  C -->|Yes, muted| D[Judge new asks and item rules; mark muted · asked you]
  D -->|Last qualifying ask clears| B1
  C -->|Yes, done| E[End done choice; judge normally]
  B -->|Undo still-current choice| F[Restore prior choice; keep last open]
  F -->|Prior choice restored| C
  F -->|No prior choice| G[Judge normally]
```

An active choice and suppression are separate: mute stays active during breakthrough but does not exclude the item from ordinary views. To do uses effective input, not the choice label. A deliberate open or a selection held long enough counts as an open; briefly passing over a row does not. Undo does not promise to put a row back in Catch up. #21 derives that from current effective attention, qualifying activity, and last open.

## Tech spec

### Introduction and overview

Build on [viewer identity and history](../concepts/conversations.md#identity-and-history) (#13), [conversation asks](feature-conversation-asks.md) (private #18), [attention policy and To do](feature-attention-policy-and-to-do.md) (private #19), and [lifecycle](feature-conversation-lifecycle.md) (#16). Follow [ADR-004](../adrs/adr-004-persistence.md) for personal storage, [ADR-005](../adrs/adr-005-api-and-live-updates.md) for the authenticated contract, receipts and publication, and [ADR-009](../adrs/adr-009-background-work.md) for transactional work and freshness. [Attention](../concepts/attention.md) owns suppression and the action record; [views](../concepts/views.md) owns their presentation.

A **scope** is the viewer-row address and immutable set of readable message IDs at action time. **Coverage** is where a choice applies now, including ordinary growth beyond that scope. A **breakthrough** suspends mute's suppression without ending the choice. **Reopening** ends done on the affected coverage; it is not lifecycle reopening or a user action.

### System design and architecture

```mermaid
flowchart LR
  SDK[Typed SDK and contract] --> HTTP[Fastify and publication permit]
  HTTP --> W[Existing database worker]
  C[Conversations scope, placement and access] --> W
  S[Source intake and admitted asks] --> W
  W --> A[Attention choices, policy and action record]
  A --> DB[(SQLite: personal records, effective values and change log)]
  DB --> L[Existing live invalidations and #21 consumers]
```

`packages/attention` owns storage, coverage, undo, new-ask detection, effective projection, and last open. `apps/service` composes the existing Conversations, CommonRecords, Asks, Properties, worker and publication ports. Resolve choices without calling a model and keep provider work outside transactions. Attention detail, Properties, and the #19 To do read consume the same effective projection; do not filter To do on the raw computed field alone.

```mermaid
sequenceDiagram
  participant Client as SDK
  participant HTTP as Service HTTP
  participant Writer as SQLite writer
  participant Attention
  Client->>HTTP: POST mute with action key and scope version
  HTTP->>Writer: Validated request and canonical identity
  Writer->>Attention: Validate viewer scope version; capture current membership
  Attention->>Attention: Apply choice; recompute; capture action and open
  Attention-->>Writer: Validated result, change entries and follow-up work
  Writer-->>HTTP: Commit receipt, records and changes together
  HTTP-->>Client: Publish recorded result after access recheck
```

### Detailed design

#### Personal storage and migration

Use the Attention Drizzle discovery entry and a new forward migration. Start existing rows with no choice and no last open; do not backfill synthetic actions from judgments. Keep history independent of transient row projections and receipt pruning. In this logical SQLite schema, IDs and enums are text, times are integer epoch milliseconds, sequences are integers, and structured fields are validated JSON.

| Record | Fields and constraints |
| --- | --- |
| `attention_actions` | PK `(viewerId, actionId)`. Store source binding, viewer item ID, kind, method, `occurredAt`, `recordedAt`, writer sequence, scope membership, effective attention and importance (nullable when unavailable), why and evidence manifest (nullable), and optional target action ID, dwell duration, or source message identity. Validate kind/method combinations. Reserve `correct` but reject producing it. Require a target for `undo` and a source message for `reply`. For multi-part undo, retain each part's scope and snapshot keyed by its item ID. Unique `(viewerId, sourceBinding, sourceMessageId)` for replies. Index by viewer and item/time. |
| `attention_choices` | PK `(viewerId, actionId)` and FK to originating action. Store source binding, original viewer item ID and scope, kind (`done` or `mute`), action time, writer sequence, history position, and checked status (`active`, `undone`, `reopened`, `superseded`). Keep all records. Index viewer/status/sequence; do not cascade on row retirement. |
| Choice scope transitions | Key by viewer, choice action ID and transition sequence. Store affected scope and history position, transition kind, and causing action ID where applicable. Record scoped supersession, undo, and reopening. Keep predecessor links so undo reverses only the target's supersession. A choice with surviving coverage remains active overall; transitions retain the status of ended portions. |
| Scope membership and effective projection | Index recorded message membership by viewer/source/message and action or choice ID. Key current effective state by viewer and current item ID; store choice reference, suppression, breakthrough and partial flags, effective judgment/readiness, eligible ask summary, last-open time and support/revision. Index effective attention for To do. Use a durable viewer-row scope generation for command validation, separate from judgment revisions. |

Keep one durable replay binding for each accepted user action identity, including its recorded result or a reference to it. Use the existing installation-scoped receipt path and canonical digest over route, params and validated body. Keep accepted Attention receipts or equivalent durable replay markers in that common key space after ordinary receipts are pruned. Use distinct internal identities for implicit opens and source replies; neither consumes a new client action key.

#### Cover the visible conversation

1. For a fresh `done`, `mute`, or `open`, resolve the exact viewer row and check current permissions and `scopeVersion` in the writer transaction. Advance its generation for a visible merge, split, membership reassignment or removal, or an access change that alters visible membership or grouping. Do not advance it for ordinary additions in the same lineage, content edits that leave membership unchanged, policy work, or hidden topology changes. Do not reuse a generation if an intervening visible change is later reversed.
2. If the exact row is still readable but its generation differs, return `409` and ask the client to refresh. Do not record the action. If the row is no longer addressable or readable, return uniform `404`. Never redirect a write to a retired address's successor. If only ordinary growth occurred, accept the existing token and capture the current readable membership, including ordinary additions already committed, and the current history position.
3. In `choices/coverage.ts`, seed coverage with the captured IDs. Replay authorized membership changes: ordinary growth extends the choice within its visible lineage; merge-in or access gain alone does not. Preserve which lineage contributed each portion. A merge's surviving address does not turn the other portion into growth. A choice explicitly made on a visible combined row covers all its visible messages at action time.
4. In `choices/merge.ts`, intersect active coverage with current readable membership. If no message is covered, return neither a choice nor the partial marker. If some but not all are covered, return no effective choice and set the partial marker. If all are covered, the newest contributing choice wins by action writer sequence, not wall-clock time. Losing the comparison does not supersede a choice. An explicit replacement supersedes older coverage on the scope the user acted on.
5. On a split or access-driven separation, recompute each visible part from its intersecting coverage. A choice made on a combined row follows every part with covered messages. A choice made on one of two separately visible rows cannot travel into the other merely because the viewer can now see the join. Reopening or replacement on one part does not end coverage on an unaffected part. Use viewer-authorized history and support, not shared redirects or hidden proof.

#### Decide what breaks through or reopens

**Boundary decision: use the accepted choice, not the client's last read.** A direct ask received in ordinary growth between the client's read and the accepted choice is already present for this purpose, even if the client did not display it. It stays suppressed under that choice and later detection does not make it new. This is a deliberate trade-off, not an assumption that the user saw the ask: the [attention concept](../concepts/attention.md#what-brings-an-item-back) puts the boundary at the choice. Using the last read instead would allow an ask that arrived before the choice to immediately defeat it, with results depending on which client snapshot was used. `scopeVersion` guards against changes in visible grouping; it is not a read timestamp or proof of what the user read.

In `choices/new-asks.ts`, use #18's currently admitted outstanding asks, stable identities, original arrival and introduction, restoration state, and merge lineage. A candidate must be directed to this user, introduced strictly after the accepted choice, and introduced in its covered lineage rather than brought in through a merge. Compare the original introduction with the recorded choice boundary, not when a model recognized it or when a moved ask was projected. Edits, repetitions, reminders, restored asks, and asks already present at that boundary do not qualify. Use stable intake/history order to disambiguate equal timestamps when it proves the introduction came later; otherwise do not treat the ask as new. Resolve lineage relative to the choice and current viewer row; the shared winner's merge flag alone cannot establish that relation. Merge-in asks still count in normal computation when no choice suppresses the row.

In `effective.ts`, keep computed values separate from the correction pass-through and choice overlay. No choice or partial coverage uses normal judgment. Done or mute without a qualifying ask sets effective attention to `none` and leaves importance alone. Record the choice in the why. Suppression applies even when the base judgment is pending; do not invent importance or a policy explanation for a pending item.

- **Mute:** Keep mute active. While an eligible ask is outstanding, recombine attention using only eligible ask occurrences and applicable item rules. Use the reduced ask set for the breakthrough headline, top ask, and oldest ask used by To do. Keep the full-row importance judgment; distinguish its basis from the filtered attention basis in the why. Reuse model occurrences only when their admitted semantic basis still applies. Do not reuse an ask-set-dependent item decision for a changed set. Use permitted formal fallback and queue fenced reevaluation as needed. When the last qualifying ask clears, reapply mute even if old asks remain.
- **Done:** End the winning done choice on its coverage in the affected row and record `reopened`. Do not restore a superseded predecessor or create a user action. Use the full normal judgment, including older outstanding asks. Clearing the new ask does not restore done.
- **Reply checking:** Preserve #19's last permitted computed judgment while #18 checks a reply. Apply current choices and access withdrawals on top of that hold. Never carry the full-row input rating into a filtered breakthrough. Transition on accepted ask evidence, not an uncommitted model result, missing data, or a setup failure.

#### Undo and action snapshots

Undo targets the original `done` or `mute` action. It is valid only while the choice is still the latest applicable explicit choice on the affected scope and has not been undone or ended by reopening there. A merge winner does not supersede the losing records, but undo cannot bypass a later effective choice on an affected row. Resolve the affected current parts together. If they are authorized and the target is still valid on all of them, undo atomically and return those parts. Reject an ambiguous or stale scope rather than partially undoing it. A successful undo retried with the same key replays the original success subject to current access.

Reverse only the target's suppression and supersession, preserving independent later transitions. Restore the previous eligible choice or the current corrected judgment, which is computed in this release. Do not restore a choice that already ended by reopening or copy old values from a receipt. Reevaluate a restored choice against currently admitted asks using its **original** choice boundary. If Priya marks done, mutes, and then receives a direct ask that breaks through mute and remains outstanding, undoing mute restores done and immediately ends it as `reopened`. In one transaction, mark mute undone, record the done reopening, publish both transitions, and return and snapshot the final normal judgment. No intermediate done suppression is visible. If no ask qualifies against the original done boundary, done stays restored and suppresses the item. Undo is a user action; reopening is not. Neither counts as an open. No choice, undo, breakthrough, or reopening changes lifecycle or outcome.

Capture action-time values in the same transaction. For `done`, `mute`, and `undo`, snapshot the final effective values. For done and mute, append a companion `open` with the same scope, time and snapshot. Store `opened` or `dwell` for explicit opens, `keyboard`, `preview`, or `row_menu` when supplied for choice/undo (otherwise `direct`), and `source` for replies. Keep the companion open when the choice is undone.

Use accepted CommonRecords intake to record replies after authorized placement and viewer authorship resolution. Record once per authored source message, not for edits, reactions, or redelivery. Use source occurrence time for when the user replied and the effective snapshot at first authorized recording; delayed arrivals cannot be assigned a judgment the service never observed. If permitted placement is deferred, persist an identifier-only obligation in the intake transaction and recheck authorship and access when recording. Recording a reply does not mark an ask handled.

`actions/last-opened.ts` takes the maximum occurrence time of `open`, `reply`, `done`, and `mute` whose action-time scope intersects the current authorized row. The open footprint does not expand to messages that arrive after the action. On a merge take the latest eligible timestamp; on a split carry it only to parts with visible overlap. If no eligible action remains, return null. An older, delayed reply cannot move the maximum backwards. Undo does not participate. Changes due to overlap or access invalidate Catch up just like newly recorded opens.

#### API contract

Use Zod routes, generated OpenAPI and typed SDK operations. All item IDs are existing viewer-row IDs. POST requires one `Idempotency-Key` header. The undo path parameter identifies the original choice action; the header identifies the undo. The extended attention read returns `scopeVersion`, an opaque token bound to viewer, row and durable scope generation. Ordinary additions in the same lineage leave it valid. The generation rules apply equally to done, mute and both open reasons.

| Method and path | Validated input | `200` response |
| --- | --- | --- |
| `POST /v1/items/:id/done`, `POST /v1/items/:id/mute` | `{ scopeVersion, via? }`; `via` is `keyboard`, `preview`, or `row_menu` if provided | `{ actionId, items: [extended attention] }` with one item. |
| `POST /v1/actions/:actionId/undo` | `{ via? }` with the same enum | `{ actionId, items: [...] }` with affected current parts ordered by item ID. |
| `POST /v1/items/:id/open` | `{ scopeVersion, reason: 'opened' }` or `{ scopeVersion, reason: 'dwell', dwellMs }`; require a nonnegative safe integer `dwellMs` only for `dwell`. Reject values below the service threshold. | `{ actionId, items: [extended attention] }` with current last-open state. |
| `GET /v1/settings` | No body or query | `{ openDwellThresholdMs }`; authenticated service setting with a shipped default of 500 ms. The writer validates against the same setting; 500 ms qualifies by default. No settings UI or write route. |
| `GET /v1/items/:id/attention?includeChoiceState=true` | Existing item ID and optional exact query flag | Existing judgment fields plus `scopeVersion`, `activeChoice: null or { kind, actionId }`, `suppressed`, `breakthrough: null or 'muted · asked you'`, `partsMarkedEarlier: null or 'parts marked done or muted earlier'`, and `lastOpenedAt`. Extended why names the choice and whether it suppressed or broke through. For a pending suppressed item, expose effective `none` but no importance. |

Keep the unflagged GET shape, including legacy why and pending variants, compatible with existing strict decoders. Set/stale values still reflect effective judgment. Keep To do's existing response shape and select on effective input. The SDK can request extended detail without changing the legacy operation's default. There is no public action-history read endpoint.

Return `400 invalid_request` for malformed IDs, headers, unsupported fields or short dwell; existing `401`/`403` for local auth and request guards; uniform `404 not_found` for unknown or inaccessible rows/actions; and `409` for same-key/different-input, in-flight identity, changed scope on a still-readable row, or undo that cannot apply. Give an actionable undo conflict such as `This choice is no longer current; refresh the item` without disclosing hidden rows or evidence. Keep standard `413`, `503`, and `500` handling. Missing model output is a judgment state, not an HTTP failure. For an identical committed request, use the recorded result rather than rerunning scope, dwell, or choice eligibility checks; current publication permission still applies.

#### Publication and live changes

In one writer transaction, persist the accepted choice or action, its validated receipt, effective recomputation, Properties value-change events, identifier-only change-log entries, and required durable work. Resolve affected scopes when ask, topology, or access changes are accepted and commit resulting breakthrough start/end, reopening, suppression, why, last-open, and membership changes together. A successful choice or undo emits an invalidation even if attention was already `none`; retries and duplicate source deliveries do not. If deferred policy work is needed, commit the safe current projection and its obligation together. Fence late results against current authorized scope, ask basis, choice and policy revisions.

Keep the existing snapshot marker and withdrawal priority. Recheck committed evidence and source binding under the publication permit before sending action responses or attention reads. If replay cannot safely return the original result under current access, return uniform not-found without re-executing or substituting current judgment. Use `no-store`. #21 consumes invalidations; no new live view or subscription ships here.

### Security, privacy, and compliance

Bind commands and reads to the authenticated installation's current viewer and source. Accept no caller-supplied viewer, message set, why, or source authorship. Treat receipts and action snapshots as personal derived data. The internal history repository reads under a current authorized snapshot, filters action scope against current visibility, and withholds the entire stored why and any judgment values whose support is no longer readable. Do not return hidden excerpts, names, or identifiers. Last open uses authorized scope overlap and timestamps, never historical why. Recheck permissions on replay even when action identity and receipt match. Keep source text, why, action IDs and hidden topology out of diagnostics.

### Observability

Use existing worker and service logs. Count choice, scope conflict, undo conflict, reopening, breakthrough start/end, reply deduplication, and invalidation outcomes without identifiers. Measure writer recompute latency and projection backlog age. Use existing worker-health and stalled-work reporting for persistent failures; do not add user-facing telemetry or action-record analytics.

### Testing plan

Use pure reducer tests for coverage, order, undo, new asks and last open. Use SQLite writer tests for migration, rollback, commit ordering, receipt durability, source deduplication, topology and filtered history reads. Use emitted-service SDK fixtures with invented messages, controlled time and accepted model results. Observe commits and stream invalidations rather than sleep.

Exercise both #20 walkthroughs, stale and pending judgments, a reply that does not handle the ask, and multiple outstanding new asks. Pin both sides of the choice boundary with separately ordered commits: `read → ask intake → choice → ask detection` stays suppressed, while `read → choice → ask intake → ask detection` breaks through mute or reopens done. Ordinary growth between read and write must allow the write and appear in its action-time scope; a visible merge or split between them must reject a stale write without side effects. Exercise undo over breakthrough with one final state and both transitions recorded. Inject a transaction failure to prove no choice, action, receipt, projection or event commits alone. Verify an access withdrawal between commit and response or replay cannot publish the old why. Check compatibility with unflagged #19 decoders.

### Alternatives considered

- **Store a boolean on the current row.** Simple for a single thread but loses history and cannot reconstruct scopes after a split or access change. Keep scoped personal records and derive current state.
- **Require an exact membership match to the read.** Prevents widening but rejects ordinary growth in busy threads. Validate visible topology and capture current membership at commit instead.
- **Use the last loaded snapshot as the ask cutoff.** Protects asks the client has not loaded. It also lets an ask that was already present before the choice defeat that choice. Keep the concept's action boundary and accept that an unread ask already present when the choice is accepted will be suppressed.
- **Wait for a model rerun or hide the row only in the client.** Either delays the user's choice or leaves other readers with false attention. Apply the choice in the writer using admitted policy evidence.

### Risks

- **A direct ask can arrive after the client read but before the choice is accepted.** This release deliberately suppresses it; do not infer that the user saw it. Test this ordering separately from true post-choice asks and delayed model detection.
- **Topology or access changes can widen an action or leak a hidden join.** Bind writes to visible scope generation. Keep immutable action-time membership and gate resolution, history and replay on current access.
- **The two delivery slices could expose incomplete topology behavior.** Land the core first without treating unproven lineage as ordinary growth. Do not hand off the complete behavior to #21 until topology, scope undo and access walkthroughs pass.

## Task list

Planning only. Land the core choice and action-record stories first, then the topology story and its walkthroughs. This list does not authorize implementation.

- [ ] **Story: Choose what surfaces**
  - [ ] **Task: Add personal Attention storage**
    - **Description**: Add the forward migration, schema exports, scoped choice history, action records and durable replay binding.
    - **Acceptance criteria**:
      - [ ] Fresh and upgrade fixtures preserve existing judgments and start with no choices or fabricated opens.
      - [ ] Constraints reject duplicate reply identities and invalid action combinations. Row retirement and ordinary receipt pruning neither delete action history nor allow an accepted key to execute twice.
    - **Dependencies**: #4 receipt infrastructure and #19 Attention storage.
  - [ ] **Task: Apply suppression and restore choices on undo**
    - **Description**: Resolve the authorized single-row choice and put the overlay after the correction seam in `effective.ts`.
    - **Acceptance criteria**:
      - [ ] Done and mute set none without changing importance, lifecycle state or outcome; a pending item can still be suppressed.
      - [ ] Watch returns after done/undo; done returns after done/mute/undo with no qualifying ask. A superseded, already undone or reopened choice cannot be undone by a new request.
    - **Dependencies**: Task: Add personal Attention storage.
  - [ ] **Task: Judge new asks and breakthrough**
    - **Description**: Add `choices/new-asks.ts`, wire accepted ask transitions, and update To do to test effective input. Apply the same rule when undo restores an older choice.
    - **Acceptance criteria**:
      - [ ] Old, restored, edited, repeated, reminded and late-recognized pre-choice asks do not qualify; a routine update leaves done intact.
      - [ ] A new manager ask breaks through at input; a peer coffee invitation reaches watch without borrowing the old manager ask's input. Clearing only one of several qualifying asks keeps breakthrough; clearing the last ends it.
      - [ ] A new direct ask ends done without a user undo; a later clear does not restore done. Reply checking, missing model results and stale completions cannot falsely clear or revive the choice.
      - [ ] In `done → mute → new direct ask → undo mute`, undo immediately reopens the restored done against its original boundary. Mute is marked undone and done is marked reopened in the same commit; the undo snapshot and result show normal judgment without intermediate suppression or a new open.
    - **Dependencies**: Task: Apply suppression and restore choices on undo; #18 ask identity and provenance.
  - [ ] **Task: Commit and publish effective transitions**
    - **Description**: Wire writer-side recomputation, Properties events, effective invalidations and permission-safe response publication.
    - **Acceptance criteria**:
      - [ ] Choices, undo, reopening, breakthrough start/end and last-open transitions invalidate consumers at the committed marker, even without an attention change. Undo with immediate reopening records both transitions in one commit.
      - [ ] A fault rolls back effect, receipt and events together. Late work cannot override current choices or publish revoked evidence.
    - **Dependencies**: Task: Judge new asks and breakthrough.
- [ ] **Story: Record deliberate actions and expose the SDK**
  - [ ] **Task: Capture user actions and their snapshots**
    - **Description**: Record explicit opens, choices, companion opens and undo in the writer. Add the permission-filtered history repository.
    - **Acceptance criteria**:
      - [ ] The record retains action scope, time, method and action-time attention, importance and why. Later computation does not rewrite it.
      - [ ] Done and mute each add an open; undo retains it and adds no new one. Reads with revoked support withhold historical why and unsafe values.
    - **Dependencies**: Task: Apply suppression and restore choices on undo.
  - [ ] **Task: Record source replies and compute last open**
    - **Description**: Hook accepted authorized source messages and implement `actions/last-opened.ts` with writer-side invalidation.
    - **Acceptance criteria**:
      - [ ] One own source message produces one reply despite redelivery, edits and restart. Other authors and reactions do not record replies.
      - [ ] Open, reply, done and mute can advance last open; undo and an older delayed reply cannot. Each last-open change emits a value-change event in the same commit.
    - **Dependencies**: Task: Capture user actions and their snapshots; Task: Commit and publish effective transitions.
  - [ ] **Task: Serve the choice, open and settings contracts**
    - **Description**: Wire typed routes, worker and SDK operations, scope-generation checks, dwell validation, durable receipt replay and extended reads.
    - **Acceptance criteria**:
      - [ ] SDK tests cover manager input breakthrough, return to mute, peer watch outside To do, undo values and corresponding action snapshots.
      - [ ] At the default, 499 ms fails and 500 ms records an open. Same-key replay returns the committed result without new actions or events. Changed content with the same key and stale or inaccessible requests do not mutate state.
      - [ ] With a token read before an ordinary message arrives, done, mute and open still succeed and record current readable membership.
      - [ ] An ordinary direct ask received after the SDK read but before the accepted choice stays suppressed regardless of when the model admits it. A separate direct ask received after the choice breaks through mute or reopens done. Tests assert both orderings, including delayed detection of the earlier ask.
      - [ ] Legacy #19 decoders still work, extended values use the shortcut names and exact plain-text markers, and a raced access withdrawal blocks unsafe publication and replay.
    - **Dependencies**: Task: Record source replies and compute last open; Task: Commit and publish effective transitions.
- [ ] **Story: Follow visible topology**
  - [ ] **Task: Replay viewer-scoped coverage**
    - **Description**: Implement `choices/coverage.ts` and `choices/merge.ts` using authorized Conversations history. Wire topology into scope-generation validation, undo and last open.
    - **Acceptance criteria**:
      - [ ] Ordinary growth stays covered; merge-in needs independent coverage. Full coverage selects the newest choice by writer sequence; partial coverage sets the marker without suppression.
      - [ ] A choice made on a combined row follows all covered descendants. Undo validates affected parts atomically; a later choice or reopening on one part does not change unrelated scopes.
      - [ ] A stale token after a visible merge or split on a retained address returns `409` without a choice, open or value-change event. A retired address fails without redirect; a hidden merge does not invalidate a visible row's token.
      - [ ] A merged-in ask never triggers breakthrough or reopening by its move alone. A topology change can move last open in either direction and writes the corresponding invalidation.
    - **Dependencies**: Task: Serve the choice, open and settings contracts; #13 viewer history and action scopes.
  - [ ] **Task: Verify topology walkthroughs and document the code map**
    - **Description**: Drive merge, split and access transitions through writer and SDK fixtures. Document the new Attention modules in agent-owned context.
    - **Acceptance criteria**:
      - [ ] Priya marks A done and mutes B; an ordinary update leaves A done; A+B takes mute; adding unmarked C gives only the partial marker; separating C restores mute to A+B.
      - [ ] Curtis mutes one separately visible row; gaining access applies merge rules, and losing it restores only the original mute. No hidden join appears in values, markers, why, receipt replay or last open.
      - [ ] `context-agent/wiki/code-map.md` names choices, coverage, new-ask detection, merge resolution, the action record and service wiring. Record durable storage, API and permissions details in the relevant agent wiki, and any new technical decisions in the repository decision format.
    - **Dependencies**: Task: Replay viewer-scoped coverage.
