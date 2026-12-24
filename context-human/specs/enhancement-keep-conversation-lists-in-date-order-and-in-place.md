---
created: 2026-12-24
last_updated: 2026-12-24
status: draft
issue: 213
specced_by: autocatalyst
---
# Enhancement: Keep conversation lists in date order and in place

**Decision for human review:** Keep the existing conversation, Properties, and view projections and the REST snapshot and SSE transport. This spec extends existing tables with a deterministic migration, indexes the message contributions behind the five conversation rule values in the existing dependency table, and adds a compact edit form to `view-groups`. It adds no table, projection store, endpoint, or transport. The indexed contributions let the writer replace a deleted date or author witness without scanning the conversation. Compact edits let the live reader move one row without rereading its groups. Approve these storage and live-read changes before implementation.

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) owns membership, ordering, preview, and actions. [Grouped views, sidebar pins, and triage](feature-grouped-views-pins-and-triage.md) owns group occurrences and view settings. [The Mac live view](feature-mac-client-live-view.md) owns snapshot recovery. This enhancement changes when values are available, how group edits travel, and what the Mac preserves while data changes. It does not add settings or change group rules.

## What

All shows conversations newest first as soon as an import makes them available, even with AI off. A new message can move its conversation without changing the relative order of its neighbors. Opening a conversation, changing view settings, or receiving a reply keeps the reader in place. Continuity never keeps text or a placement that only withdrawn evidence could justify.

## Why

In the #213 synthetic QA fixture, 107 imported conversations fell back to internal ID order until grouping filled in their values. A single message then blanked values across its channel. Opening a conversation could restart a grouped list, changing settings in Catch up could mark a conversation read without the reader choosing it, and a reply could send the preview back to its first message.

## User stories

- A reader with AI off can find the most active conversations as soon as they appear after import.
- A reader can scroll any existing grouping with a preview open while messages arrive.
- A reader can change several settings without losing the panel or opening a different conversation in Catch up.
- A reader can continue from the same message after a reply or refresh without retaining withdrawn text or acting on a stale revision.

## Design changes

*(Added by design specs stage — delta on the parent feature.)*

```mermaid
flowchart TD
    A[Read a selected conversation] --> B[Save a setting or receive an update]
    B --> C{Is the displayed data still authorized?}
    C -->|Yes| D[Keep reading; apply changes around the current anchors]
    C -->|No or unproved| E[Hide affected content; keep only safe local anchors]
    E --> F{Does a fresh read admit the same item?}
    F -->|Yes| G[Restore surviving anchors]
    F -->|No| H[Clear the selection without opening a replacement]
```

- **List:** Use service order. In default All, an older message does not move its conversation ahead merely because it arrived last. Keep the first visible occurrence and its pixel offset. If it disappears, try another occurrence of that item, then the nearest surviving neighbor in the previous order, then clamp. Restore before paint. At the top of an idle list, keep the top edge so a newly first row is visible. Scroll fallback does not select or open a row.
- **Settings:** Keep the panel and focused control open across saves and snapshot replacement. Show the acknowledged definition and latest pending intent. Failures use existing feedback without closing the panel. An older receipt cannot overwrite a newer intent. Explicit dismissal, view switch, or account switch ends the panel session.
- **Selection and Catch up:** Keep the selected item and its occurrence where possible. Keep one local occurrence when opening removes that item from Catch up; exclude it from counts and remove the duplicate if the real occurrence returns. If settings remove a still-readable selected item from the list, keep its preview without inventing membership. If it becomes unreadable, clear it without opening a substitute. Explicit navigation and deliberate advances after Done or Mute keep their existing behavior.
- **Preview:** Keep the authorized document mounted during a harmless refresh. Anchor to the first visible message ID and its pixel offset. Replace in place; if the message is gone, use the nearest surviving message from the old order. During a hold, hide the document and keep only safe anchors for restoration after a fresh read of the same item. Never transfer an anchor to a different conversation or account. Reuse existing UI; no new styles or copy.

## Technical changes

### Affected files

- `packages/conversations/src/{conversations,maintenance}.ts`, `units/placement.ts`, `grouping/writer.ts`, `visibility/`, and the conversation schema — publish rule values with visible membership, maintain indexed message contributions, and distinguish routine changes from loss.
- `packages/properties/src/properties.ts`, `apps/service/src/{database-worker,view-writer}.ts` — register the conversation-only support path, route material callbacks, and remove grouping-triggered rule publication.
- `packages/views/src/{projection.ts,schema/views.ts}`, `apps/service/src/{attention-live,view-reads}.ts`, `apps/service/src/live/replay.ts`, and `packages/contract/src/live.ts` — certify settled placements and serve compact group edits while retaining bounded REST reads.
- `packages/store/src/preview-content-changes.ts` and the Mac shell/live modules (`mac-shell`, `scratch-list`, `use-live-view`, `reducer`, `item-actions`, `conversation-timeline`, `view-settings`) — preserve panel, selection and scroll state without weakening preview or action authority.
- `packages/store/migrations/` and metadata — forward migration. `context-agent/wiki/code-map.md` and `context-agent/decisions/` — implementation notes, including the deliberate tombstone date change. Do not edit `context-human/`; the operator owns the separate `ux.md` wording.

### Changes

#### Starting point and constraints

`view-writer.ts` calls `materializeViewRules` from `prepareGroups`; `Conversations.#prepare` also publishes rules on direct conversation reads. Neither guarantees a date on first list admission. `order.ts` puts missing values last. Both placement paths pass place-wide keys to the invalidator that calls `materialAccessLost`. The unconditional grouped `#logGroups` and `refreshNames` lead to full group value and support reads in `authorizedGroups`. The live reader also performs a browse proof sweep and can build the directory from per-row visibility checks; removing only the group value loop would not bound the read. In the Mac client, the fallback preset covers a gap in a live presentation, but selection and preview freshness still depend on generation and the preview stamp.

Keep ADR-004, ADR-005, ADR-009, ADR-010 and ADR-014, the publication permit, withdrawal-first replay, and existing read budgets, including 25 ms for live work. No retries or sleeps to hide a restart. No Slack import changes, background-read optimization for long conversations, grouping-rule changes, #129 motion, #153 names, #215 wording, or new sort/group options. If a fix needs any of those changes or a new table, endpoint or transport, stop for review.

#### Rule values and publication order

Separate refresh from withdrawal **before** enabling eager writes. Keep the five existing Properties values. `startedAt` is the earliest original source timestamp of a readable, nondeleted message. `lastActivityAt` is the latest of those messages' original and accepted edit timestamps, in the existing date units. Use neither import order nor local save time. Participants use the current readable author mapping of nondeleted messages. Places and `messageCount` keep the structural membership rules: an explicit readable tombstone may retain its place and count, but contributes no date or person. An inferred removal drops structural membership if the current formation rules remove it. Do not admit an all-deleted or inaccessible row. Attention, unread, and Catch up keep their own qualifying-activity rules.

| Input | Write and admission point |
| --- | --- |
| First import and later history batches | In the existing visible formation publication transaction, fold only newly admitted or changed contributions into the committed basis before notifying views. Include early prefix publication. A newly formed row gets the actual date of its admitted messages on first appearance; either page order ends with the same values and order for the same cohort. Publish each changed property at most once per conversation per batch. |
| Live append or prepend | Use the proved extension and final viewer/address from placement and visible membership publication. Apply the contribution in that commit, before the view observer can admit the row. Initialize a new one-message row there. If formation is deferred, apply the delta when it commits, not against a speculative address at raw receipt. |
| Edit | Coalesce by message ID and update old-to-final contribution in the accepting transaction when visible membership is unchanged. Recompute only touched values. A readable edit does not withdraw the row; an edit that retires a join proof follows the proof-loss path. Always use the preview hard purge for replaced display text. |
| Delete | Remove the affected date and author contributions and resolve their surviving witnesses in the accepting writer transaction, as specified below. Keep unaffected values. Also route deletion through the existing proof path when the message is evidence for another conversation or a join. |
| Merge, split, tuning reflow and proof changes | Use the existing visible-row delta, changed/retired addresses, and transfer witnesses. Recompute affected outputs from their final cohorts before admitting new destinations. A genuine reshape can visit moved or changed members. Keep an old placement while reflow is pending only when its evidence, row, and position remain authorized; a retired proof can require earlier withdrawal. |

Use the final committed viewer, membership and source version. Feed suffix, rebuild activation, early import and topology changes through the same rule owner. Remove `prepareGroups` as a rule writer and stop relying on preview opens to seed list values. No first admission to a pending sort position. Ordinary delayed recalculation may retain an authorized old position; it may not make an item jump to the pending tail.

#### Indexed contributions, ordinary deletes and bounded work

Use `conversation_property_inputs` for two clearly distinguished classes of private keys: exact reverse authority keys and namespaced contribution keys. On its existing `(item_id, dependency)` index, store one point-addressable member record per message and ordered keys for original date and qualifying activity, plus prefix keys for place and participant witnesses. A member record holds the contribution's source version and exact keys so removal uses point deletes, not searches across the conversation. Date keys use fixed-width order-preserving timestamp encoding with message ID as tie-breaker. A two-ended range seek with `LIMIT 1` finds an extremum; a prefix seek with `LIMIT 1` finds a surviving reference witness. An index plan must show seeks rather than scans. Store no source bodies or names. Continue using the existing five Properties values for the published aggregates.

For ordinary changes with an admitted basis, update the contribution keys, recompute the touched outputs, and write only changed Properties slots. Read final row/source evidence once for the changed input; do not repeat work for existing members, or bump a collection clock to make all values stale. Reference sets reuse the validated existing entries and validate newly added targets. Encoding a changed reference set costs bytes proportional to distinct references; unchanged sets are not rewritten. Measure a new-reference case as well as a repeated-reference case.

**Ordinary deletion with unchanged authority and cohort:** Remove only that message's witnesses. A non-extreme deletion with another witness for the same author keeps both dates and the participant. Deleting an extreme date checks the next indexed date, including ties, in the same transaction; deleting the last witness for a participant removes that participant immediately. An explicit tombstone retains its structural place and count; an actual member removal decrements count and removes a place only when no retained member witnesses it. No full row scan or deferred repair on this path, including at 1,500 messages. If the last readable nondeleted message disappears, remove the row instead of admitting a date-less occurrence. Commit updated values and the view input change together; the next admitted live batch contains the replacement placement, not an intermediate missing key. A delete in an unrelated conversation is an ordinary row edit, move, or leave, not a list restart or a fence. Purging preview text is a separate path and cannot itself request a list restart.

**If a replacement is not yet provable:** Keep values, buckets, and positions that remain justified independently of the lost input. If the lost contribution justified the old sort position or bucket and there is no authorized replacement, withdraw that placement until repair; never put a temporary pending occurrence at the bottom. If a join or cohort proof is lost, withdraw the affected placements before repairing the cohort. True authority losses fence affected views as needed. Neither an uninitialized basis nor a pending repair can stand in as proof that an old date or person is still valid.

**Append/prepend budget:** For one initialized, proved extension, count at most `128 + 16A` logical rows read and the same number written by added rule work, where `A` is the number of rows needed for the incoming author mapping. This ceiling allocates 16 rows to source, placement and basis point reads, 32 to current values and compact support, 32 to bounded contribution/reverse-key work, and 48 to slot writes, material clocks and logs, plus the author allowance. Include conflict probes and any added follow-up rule work. Count actual logical row visits and mutations, not SQL calls or rows returned by aggregations. At 160 and 1,500 messages, with the same incoming proof and reference shapes, assert identical operation counts for each end and no traversal of retained members or their supports. This is an acceptance budget, not a measured result.

**Import budget:** An additive batch with `k` newly admitted members loads the basis once, processes each admitted contribution and its new keys once, and writes each changed property once at the end. Derive the delta from committed visible membership writes; do not find it by comparing two full member lists in the rule publisher. Capture retained members only when a real reshape invalidates the basis, and only for affected cohorts. For additive batches, require at most `128 + 128k + 16ΣA` logical rows read and the same written per conversation per batch, using the same author-proof accounting and counting any added rule jobs. For `M` additive members over `B` batches, the resulting ceiling is `128B + 128M + 16ΣA`, not a sum of growing history lengths. Import the same synthetic cohort shape in equal-size batches at 160 and 1,500 members, oldest-first and newest-first. Assert that equal full batches touch the same number of rows regardless of prior cohort length, the total stays within the ceiling, and no additive batch revisits admitted member/support rows. Test a real history-page reshape separately and account for its changed cohort work rather than calling it an additive batch.

#### Support and invalidation

For these five conversation owner projections only, attach row visibility and a separate revocable collection material **per property**. Full publication validates the inputs and targets. Incremental publication may reuse retained targets from the current certified basis, but must prove newly added targets and record their reverse keys. Do not weaken the generic Properties target check. Keep both contributor and broader authority keys, including potential lineage proofs used by the existing publisher. Do not expose private dependency keys as public provenance.

| Current support or dependency in `visibility/properties.ts` | Equivalent coverage in the compact basis |
| --- | --- |
| Row material and collection material on all five rules | Keep row visibility support. Replace the shared collection edge with five property-specific revocation keys. Retirement withdraws the row and every relevant key. |
| Place access and `conversation-message-structure:<messageId>` on all five | Index source, place identity/material, member ID, and structural material. Place/source denial routes to every dependent row, including structural tombstones. A single structural removal removes that member's contributions and replaces the five outputs only where needed. |
| Content `messageRef(id)` on Participants and Last activity | Record the exact message ref in the authority map and the member's date and participant witness keys. A deletion, content visibility loss or superseded author contribution cannot continue to witness a date or person. An edit replaces that contribution at its accepted version. |
| `source-place:<id>` captured for Places and reference-target visibility | Index both the place identity and required target authority. Source, place and target callbacks revoke or replace Places; separate place membership proof loss also invalidates the cohort where applicable. A name change alone changes heading metadata, not membership evidence. |
| `authorKey`, `author.material`, and participant target visibility on Participants | Index the exact raw author key, the account/binding and identity materials returned by the admitted lookup, and the participant target authority. Author changes repair indexed witnesses; account or target loss routes synchronously. Keep the participant only if a valid witness remains. |
| Lineage/proof dependencies and `row.explanations` | Keep exact active and potential proof refs and existing topology routing. A message can be both a contributor to its own row and a proof for another row; process both roles. Replacement of an ordinary contribution cannot clear a proof withdrawal. |

| Caller or route | Classification and commit behavior |
| --- | --- |
| `Maintenance.place` → `units/placement.ts`, short extension and changed-groups/tuning paths | Ordinary placement work. Route affected addresses and transfers; no place-wide withdrawal. Real place loss still uses the place reverse key. |
| `authorsChanged`, including participant projector and account kind changes | Ordinary refresh when the old mapping remains justified. A replaced or denied mapping is loss of that witness; remove it and prove any survivor. Display rename is heading refresh only. |
| `bindingChanged` and source events | Same-reader gain or ordinary metadata change schedules repair; authority loss, unbind, or replacement of source/reader withdraws affected bases and fences views. Preserve existing gate/expiry checks; continuous renewal and connector liveness are not proof loss. |
| `#change` for messages and `messageBodyChanged` | Append and readable edits are ordinary. Deletion removes its contributions as above; deletion or edit of a lineage witness routes through proof retirement too. Losing message visibility is real loss, not an additive change. Body edit/delete still triggers the preview purge. |
| `#change` for evidence replacement and `groupingMaterialChanged` for evidence/target changes | New readable evidence and ordinary metadata refresh do not withdraw. Retired proof or denied target withdraws dependants not independently justified at commit, including affected cohort placements. |
| `#change` for `place-access` and `account-access`; Properties loss/deletion callbacks from source and participant owners | Denial is immediate loss through authority keys; gains schedule a fresh read. Cover participant binding loss and target removal even when they do not call the old conversation invalidator directly. Do not recursively process owner-generated revocations. |
| Explicit merge/split and `OutcomeGrouping` topology callbacks (edge publish/revise/retire, cut apply/withdraw) | Ordinary structural replacement when the transfer is still readable. Retired edge/cut evidence that invalidates authority takes the proof-loss path. Carry the affected addresses or proofs for retirement; an empty member list does not establish that nothing depended on it. |

For each loss, remove its contribution or mark the affected proof unusable in the accepting transaction. Revoke the affected property key if a supported replacement cannot commit in that transaction; retain unrelated keys. For broad or unmapped losses, fail closed on the smallest proved-safe scope, up to fencing affected views. Do not assume old support is authorized because it is present. An ordinary refresh or gain cannot clear a withdrawal until a new authorized basis commits. Wire and test every route above before activating compact support; recheck authority at submission so a loss between capture and send wins.

#### Existing rows and migration

Extend only existing tables: add nullable `basis_format INTEGER` to `conversation_property_rows` and `contribution_json TEXT` to `conversation_property_inputs` for the typed member record; depend on the existing composite and reverse indexes. Add nullable `bucket_json TEXT` and `label_digest TEXT` to `view_groups`, and `live_basis_json TEXT` to `view_projection_state`. The latter stores the settled binding, input revision, applicable day/zone, and authorized total/unread counts. Validate private records before use. A missing new-format basis is not an authority certificate. Use the next free migration after 0046, currently 0047, with checked-in metadata; add nullable columns without using a clock, randomness, historical log synthesis, or rewriting user definitions. No compatibility layer.

Start a durable background obligation for the current binding after startup. Walk visible addresses by key in pages of at most 32 and cap a writer turn to at most 128 member facts for a large row. Checkpoint the cursor and partial accumulation privately; finish only against the checked cohort and evidence revisions. Keep partial inputs out of live authority. A superseding mutation invalidates the partial basis or adds a coalesced repair for that address. Commit complete rows and yield between bounded turns. A live save never waits for the sweep. A save touching an uninitialized row schedules keyed work ahead of the sweep, folding subsequent inputs into that publication instead of doing a full scan on each save. Previously displayed rows keep their last independently authorized placement until repaired; new rows follow the first-admission rule. Allow one initial projection snapshot after activation, not a fence or restart per repair batch. Discard the old cursor and unpublished work on binding replacement.

#### Group edits and live admission

1. **Writer:** Compare affected membership keys and headings. If neither bucket membership nor heading/order changed, log no group edit. A distinct reorder determines order inside an existing bucket; a distinct leave removes occurrences and drops any empty bucket the current rules would omit. Opening in All, or opening out of Catch up with no other bucket change, emits no group frame. Keep opened/leave, unread and count edits. Use existing full writer passes for settings, calendar rollover and structural recovery without emitting a full set of live row updates.
2. **Names:** Route place and participant renames by target ID and preserve the existing topic reference path. Compare the authorized label digest and ordering for the matching bucket. Update the heading and order only if changed, keeping its ID. Do not reread member rows to rename a heading. Target/label loss invalidates the heading rather than reusing old text. Calendar basis changes use existing boundary and timezone invalidation; do not serve yesterday's bucket assertion as current under a stale basis.
3. **Wire:** Add a compact `view-groups` variant containing final presence for affected `(group ID, item ref)` pairs, removals, authorized metadata for new or renamed groups, and final group order only when it changes. Include metadata needed to retain finite empty buckets under the current rules in both snapshots and edits. Coalesce keys across the replay range, resolve final presence and names at the admitted head, and send no historical names. Apply distinct and group changes together; derive group row order from distinct order, validate coverage, then acknowledge `caught-up`. Final-presence edits are idempotent. An inconsistent base requests a snapshot rather than displaying a partial projection.
4. **Proof:** Use the writer's settled binding and input revision only after it commits counts, membership and bucket edits from authorized inputs. Check binding, input/applied equality, pending authority work, calendar basis and existing gates. Any change that can invalidate membership, cohort proof or a heading dirties or fences the certificate in the same transaction, including a change with no corresponding visible row or new log head. Check loss before ordinary replay, and check head/read fence and authority again under the final submission permit. Reject prepared bytes if either changed. Retain the existing REST proof path and `assertBrowsePlacements` for uncertified reads and topology witness cases; never treat the existence of a stored placement as proof on its own.
5. **Read bound:** Ordinary replay reads affected rows, anchors, occurrence keys and changed headings plus fixed view/binding state. Use settled counts, not a directory member scan. Reuse #208 `Properties.readValues` and `readMaterials` for changed keys where applicable. At both 100 and 1,000 rows, a flat reorder inside the same bucket needs zero group membership/value proof reads. A move between two buckets needs two occurrence and two bucket lookups per affected view, at most two heading resolutions, the changed row and any distinct predecessor, and fixed state checks. Multi-reference work scales with the changed row's actual bucket fan-out. A changed group order may read ordered opaque group IDs; count these separately and never read the members' values for that order. Test one large bucket and many distinct buckets, with unchanged and changed order. Validate host encoding and publication within 25 ms without raising limits; tests force guard behavior with an injected clock.

#### Settings, restarts and action authority

Keep `PATCH /v1/views/:viewId` validation, ownership and receipts. Effective no-ops and changes not requiring row/occurrence replacement do not restart the list. A changed sort, grouping, hide-empty setting or row-field layout that needs a bulk replacement can request one intentional snapshot of that view once settled. Use the existing targeted snapshot mechanism instead of resending every row. Preview-pin changes refresh the preview only. Key panel drafts and receipts by account/session and view ID, not stream generation. Serialize saves and reconcile acknowledgments in intent order.

| Restart or hold | Client behavior |
| --- | --- |
| Same-account reconnect, replay gap, unsafe projection or budget fallback | Preserve panel, selected item intent and both anchors. Hide held or unproved content; restore only after a fresh authorized read. If the selected item is no longer admitted, clear it without selecting or opening a replacement. |
| Intentional settings snapshot | Keep the same panel, intent and anchors. Reestablish the selected Catch up exception independently of transient `opened`, for the same already selected item only, under a fresh admitted read. Do not replay an open merely because generation changed. |
| Genuine withdrawal | Remove affected data and interaction state immediately. Keep the panel and unaffected selection/anchors. Never restore a withdrawn occurrence from local state or open its successor. |
| Account, database or deliberate view switch | Account/database replacement discards old content, anchors, drafts and actions. An explicit view switch uses existing navigation behavior, not same-view recovery. |

In `item-actions.tsx`, separate document identity (account/session and stable item), refresh identity (accepted preset, invalidations and request), and action/authority identity (current generation, marker, barriers and action scope). Soft last-opened, additive reply, and preview-pin refreshes keep the authorized document mounted; replace only with the current same-item response admitted against the latest marker/barriers. Do not use a soft refresh as an action-authority grant.

**Clear immediately** on selected-item withdrawal or retirement, global `preview-content-invalidated` or `previewHeld`, session/binding/database change, a hard authority hold, current not-found/denial, or deliberate item switch. Source body edit/delete and uncertain coverage are hard, not harmless `preview-invalidated`. Preserve the existing early purge path, including while a view is unsettled. An insert is soft only when committed coverage proves it cannot replace rendered content. Hard purge wins over continuity and late responses; withdrawn text cannot stay visible longer than it does now. If an existing coarse content notice holds an unrelated preview, retain its safe anchor for the next authorized read; do not restart its list because of the notice.

Only explicit selection or navigation can arm an open or dwell. Dwell requires foreground, continuous selection, current admitted preview and current scope; cancel on hold. Preserve successful open deduplication across a same-item restart and keep existing own-reply and Done/Mute recording. At dispatch and receipt application, check current session, generation, item, selection revision for selection-bound controls, withdrawal/content barriers, `scopeVersion`, and active-choice identity. Read the current controller synchronously, not a stale callback. Row actions use current row authority rather than retained preview data. Undo checks its entry's target and action ID against current eligibility, not the selected row; retire or refresh on conflict without automatically resubmitting. Keep server access, scope, idempotency and conflict checks.

#### Verification, observability and risk

- Use invented data, AI off, no live Slack/model calls. Force page order, commit/capture/send boundaries, time boundaries, backfill pauses and stale responses with fixtures and injected clocks. Assert authorization and order, not elapsed time. Compare replay with an authorized snapshot at the same marker, including counts, ties and occurrences.
- Cover the 107-row import without settings, the 160/1,500 append and multi-batch import counters, and the 100/1,000 group counters. Force grouped opening for every catalog property with preview open; assert no unnecessary group frame or snapshot-required. For one message in a channel with unrelated rows, assert only its values change, no withdrawal/fence/restart, and only its position moves when the sort calls for it.
- Delete a middle message with shared date/author witnesses, one of two tied extrema, the sole earliest/latest witness, the sole participant witness, and the last live message. Include a 1,500-message cohort and a deletion in an unrelated conversation while the reader scrolls. Assert unchanged values remain, replacement reads are seeks in the accepting commit, count/place follow tombstone policy, and no intermediate pending-tail placement, fence or list restart occurs on the ordinary path. Delete a join witness and force each real loss, including between capture and send, to verify immediate withdrawal rather than the ordinary delete path.
- Browser cases: successive settings in All and Catch up; reconnect and real denial during a save; scroll immediately on open; reply while scrolled; message during reading in a sorted/grouped view; edit/delete while a soft fetch is pending; stale Done, Mute and Undo callbacks. Assert anchors, selected IDs, open/action requests and purge precedence.
- Prefer unit and focused in-process tests and the existing browser harness. Add nothing slow to integration shard 1 (operator observed 556 s of 600 s); move no shards, raise no budgets. Run `pnpm verify` before claiming implementation complete. The authoring attempt did not run any groups because the pinned pnpm executable could not launch (`ENOEXEC`).
- Count added rule row visits/mutations, group reads, frames, withdrawals, fences and snapshot reasons. Record counts/reasons, not messages, labels or tokens. Operator repeats before/after measurements of import processor time, full service save cost including background jobs, and view-open time on matched synthetic fixtures. On `ea8b021`: mixed 111-conversation saves were 181 ms without values and 1,096 ms grouped by Places with values (805 log rows versus 15); adding to a 1,500-message conversation was 4.4 s, saving elsewhere in its channel was 1.9 s; opening All was 53 ms versus 157 ms grouped with occasional 409/503; import was 33 s elapsed and 106 s processor time. Include approximately 1,000 conversations. A repeatable slowdown beyond normal baseline variation is a defect; unrelated saves in grouped channels should approach the ungrouped cost. Do not hide new work in background jobs or change existing long-conversation work to make the numbers pass.
- Rejected: republish every member's support on each write; blank all rule values on an ordinary deletion; trust bare group placements; raise time limits or have the client make service grouping decisions. Risks are incomplete reverse routes, wide reference arrays and races with settings. Prove the coverage and row ceilings before activation. If the proposed path cannot meet scope, admission rules, or budget, stop for review.

## Task list

- [ ] **Story: Show supported conversation values from first admission**
  - [ ] **Task: Separate refresh from authority loss**
    - **Description**: Route the caller and support matrices through the writer and add property-specific revocation before enabling eager publication.
    - **Acceptance criteria**:
      - [ ] Both ordinary placement paths leave readable channel peers untouched.
      - [ ] Each old support category has a tested replacement route, including external join witnesses and loss between capture and send.
    - **Dependencies**: None
  - [ ] **Task: Index contributions and publish bounded updates**
    - **Description**: Add the deterministic migration and compact basis. Wire live, import and topology commits to it; implement same-commit deletion replacement.
    - **Acceptance criteria**:
      - [ ] AI-off import is correctly ordered at first admission in either page order. Append, prepend and additive batch counts meet the stated ceilings at 160 and 1,500 messages.
      - [ ] Ordinary deletion uses bounded witness seeks, keeps independently supported values and never sends a pending-tail edit or unrelated restart.
      - [ ] Edits, merge, split, tuning, last-message deletion and withdrawn proof cases publish only authorized values and placements.
    - **Dependencies**: Task: Separate refresh from authority loss
  - [ ] **Task: Seed existing rows in durable slices**
    - **Description**: Add the resumable, binding-keyed sweep and prioritize live repairs without reviving unproved values.
    - **Acceptance criteria**:
      - [ ] Interrupted backfill resumes without duplicate publication, lost settings or stale resurrection.
      - [ ] Saves remain available during the sweep; ordinary batches do not fence or restart lists.
    - **Dependencies**: Task: Index contributions and publish bounded updates
- [ ] **Story: Keep grouped lists steady**
  - [ ] **Task: Record only real bucket and heading changes**
    - **Description**: Compare affected occurrence keys and authorized heading metadata, and commit settled counts and certificates in the existing writer.
    - **Acceptance criteria**:
      - [ ] Opening across groupable properties emits no unnecessary group frame or snapshot-required; Catch up counts and departure reason stay correct.
      - [ ] Rename keeps the bucket ID and updates its heading/order; an unchanged name is quiet and denial removes the old heading.
    - **Dependencies**: Task: Index contributions and publish bounded updates
  - [ ] **Task: Admit and apply compact group edits**
    - **Description**: Revalidate certified replay under the permit and commit distinct and grouped edits together in the client.
    - **Acceptance criteria**:
      - [ ] Reads at 100 and 1,000 rows meet the stated bounds with no unrelated value or support loop.
      - [ ] Replay matches snapshots after moves, renames and departure; stale, missing or revoked certificates fail closed.
    - **Dependencies**: Task: Record only real bucket and heading changes
- [ ] **Story: Preserve the reading session without stale actions**
  - [ ] **Task: Keep settings and selection across snapshot replacement**
    - **Description**: Key panel and anchor state independently of live generation and separate explicit open intent from recovery.
    - **Acceptance criteria**:
      - [ ] Consecutive saves, reconnect and denial preserve safe panel, selection and scroll state; account change clears it.
      - [ ] Catch up never opens an unchosen successor; its selected local exception neither counts nor duplicates.
    - **Dependencies**: Task: Admit and apply compact group edits
  - [ ] **Task: Refresh the preview in place and fence actions**
    - **Description**: Preserve authorized document identity and reading anchor on soft refresh while enforcing hard purges and current action scope.
    - **Acceptance criteria**:
      - [ ] Scroll immediately after open and through replies or grouped moves without losing the anchored message.
      - [ ] Hard purges beat late reads; Done, Mute, Undo and links reject obsolete identity or authority.
    - **Dependencies**: Task: Keep settings and selection across snapshot replacement; Task: Separate refresh from authority loss
  - [ ] **Task: Verify the slice and record the decisions**
    - **Description**: Run the focused regressions and operator comparisons; update the agent code map and decision notes.
    - **Acceptance criteria**:
      - [ ] Browser and in-process cases pass with invented data; record `pnpm verify` results and any unavailable groups without shard or budget changes.
      - [ ] Host comparisons show no repeatable regression. The decision note explicitly records that deleted messages intentionally stop contributing dates or people, while readable tombstones may keep structural count/place; the existing tombstone date test is updated deliberately.
    - **Dependencies**: Task: Seed existing rows in durable slices; Task: Admit and apply compact group edits; Task: Refresh the preview in place and fence actions
