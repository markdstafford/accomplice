---
created: 2026-12-24
last_updated: 2026-12-24
status: complete
issue: 213
specced_by: autocatalyst
---
# Enhancement: Keep conversation lists in date order and in place

**Scope for review:** Patch the existing projections. Recompute values for changed conversations and bound ordinary live group rechecks to changed rows, even when the existing `view-groups` event must carry a large replacement group. Reuse committed placements only under the loss, visibility and fence checks below. Do not change shared view readiness during the startup fill. No migration, new index, projection store, placement certificate, or endpoint. The only public wire change is optional `purge: true` on the existing item-level `preview-invalidated` event. Under the principal's revised requirement, recompute reads grow with conversation length; like-for-like append and prepend writes must not. Covered edits and deletes purge only affected previews; uncovered changes keep the existing global purge. An ambiguous snapshot rejection still hides the data but preserves the reader's place. If the measured performance or authorization premise fails, stop and report it before adding machinery.

## Parent feature

[Live views, preview, and list actions](feature-live-views.md), [Grouped views, sidebar pins, and triage](feature-grouped-views-pins-and-triage.md), and [the Mac live view](feature-mac-client-live-view.md). Keep their membership, grouping and authorization rules; change when values are published, which live inputs are rechecked, and what the Mac preserves during refresh.

## What

All shows conversations newest first as soon as import makes them available, even with AI off. A new message moves its conversation when the sort calls for it, without disturbing unrelated rows or restarting an ordinary live list. Opening an item, changing settings, or receiving a reply keeps the reader in place. Withdrawn text and positions still disappear promptly.

## Why

In the #213 synthetic fixture, 107 conversations appeared in ID order until grouping filled in their values. One message then blanked values throughout its channel. Opening a grouped conversation could restart the list, changing settings in Catch up could open and mark another conversation read, and a reply or the app's own open write could reset the preview scroll.

## User stories

- A reader can find the newest conversations after import without enabling AI or changing settings.
- A reader can scroll any existing grouping with a preview open, including while new conversations enter a large group or existing conversations move between groups.
- A reader can change several settings without closing the panel or opening another conversation in Catch up.
- A reader can resume at the same message after a refresh without seeing withdrawn text or acting on a stale version.

## Design changes

*(Added by design specs stage — delta on the parent feature.)*

```mermaid
flowchart TD
    A[Read or change a setting] --> B{Does the current presentation remain admitted?}
    B -->|Yes| C[Keep content mounted and apply changes around the anchors]
    B -->|No or unknown| D[Hide affected content; keep the panel and safe anchors]
    D --> E{Does the replacement admit the same item?}
    E -->|Yes| F[Restore that item and its surviving anchors]
    E -->|No| G[Clear selection without opening a replacement]
```

- **List:** Keep the first visible occurrence and pixel offset. If it disappears, try another occurrence of that item, then the nearest surviving neighbor from the old order. At the top of an idle list, keep the top edge visible. Scroll restoration never selects or opens an item.
- **Settings and Catch up:** Preserve the panel, focused control and selection intent during saves and same-view recovery. Keep the previously selected opened Catch up row as one local occurrence, excluded from counts and not duplicated if it returns. If a setting removes a still-readable selected item, restore its preview after admission without inventing membership. Clear an unreadable selection without selecting a successor.
- **Preview:** Keep the document mounted during a soft refresh. Apply the result around the first visible message and its pixel offset, or the nearest surviving message. On a hard purge, hide the document immediately and keep only safe same-item anchors. Reuse existing UI; no new copy, styles or motion.

## Technical changes

### Affected files

- `packages/conversations/src/` (`conversations.ts`, `maintenance.ts`, `units/placement.ts`, `grouping/writer.ts`, `visibility/properties.ts`) — publish from final visible membership, diff reverse keys, and separate refresh from loss.
- `apps/service/src/{database-worker,view-writer,view-reads,attention-live}.ts`, `apps/service/src/live/`, and `packages/views/src/projection.ts` — route loss and heading changes, record affected group inputs in the existing internal change log, and bound live rechecks. Keep full REST derivation.
- `packages/store/src/preview-content-changes.ts`, `packages/contract/src/live.ts` and Mac shell/live code (`mac-shell.tsx`, `scratch-list.tsx`, `use-live-view.ts`, `reducer.ts`, `item-actions.tsx`) — distinguish hard item purges from soft refreshes and preserve interaction state.
- `context-agent/wiki/code-map.md` and `context-agent/decisions/` — document the implementation, including why incremental live proof is safe while REST continues to re-derive groups. The operator owns separate `context-human/` UX wording.

### Changes

#### Publish values before first admission

`prepareGroups` calls `materializeViewRules`; `Conversations.#prepare` also publishes rules on direct conversation reads. Neither ensures dates at first list admission. `order.ts` puts missing values last. Both placement paths can send a whole-place key into `ConversationProperties.invalidate`, which revokes collection material. Separate ordinary placement refresh from loss before enabling eager publication. Grouping and preview opens must not be needed to seed values.

Keep the five values and [existing tombstone rules](../../context-agent/wiki/property-schema.md). `startedAt` uses the first readable structural member's original time. `lastActivityAt` uses the latest visible original or accepted edit time; a readable tombstone keeps its original time, place and structural count but contributes no participant. Keep existing row-admission, unread and qualifying-activity rules.

| Input | Publication point |
| --- | --- |
| Import, either page order | In each existing visible formation publication, including the early readable prefix, recompute once per affected conversation per page or batch. Use the admitted members so far. A row appears with a real date on either page order; the same final cohort yields the same final order. Do not publish for every raw message or change Slack import code. |
| Live append or prepend | Recompute in the transaction publishing final visible placement, before notifying views. If formation is deferred, publish in the existing formation job rather than against a provisional address. |
| Edit or ordinary deletion | Recompute from accepted state in the same writer commit, or in the commit publishing changed membership if formation is involved. Replace values directly, without publishing a pending sort key or withdrawing an otherwise readable row. A retired join witness separately takes the proof-loss path. |
| Merge, split or tuning reflow | Recompute changed destination rows before admission and retire obsolete addresses. Keep an old position during routine reflow only while its evidence still justifies it. |

Use indexed member queries for the affected conversation and batch distinct place/author lookups. Compare values and compact proof before publishing; rewrite an unchanged slot only to replace obsolete proof or recover withdrawal. Diff old and new `conversation_property_inputs` keys, inserting/deleting only the differences. Do not advance the collection's authority epoch for ordinary growth. At 160 and 1,500 messages, like-for-like appends and prepends on initialized rows must write the same number of rows, including reverse keys, evidence, clocks and property/log writes. Hold proof shape constant and test repeated and newly introduced references separately. Measure member reads and processor cost; do not claim a length-independent read bound.

#### Compact support and loss routes

Keep direct row and collection support, place access and target support, and author account/person and participant-target support. Remove repeated `conversation-message-structure:*` and `source-message:*` edges only where the corresponding reverse route is proved. Keep exact authority and lineage keys in the existing reverse table. Do not weaken generic Properties validation or drop proof needed by other projections.

| Current evidence | Replacement coverage |
| --- | --- |
| Row and collection material | Retain both. Existing retirement removes the row; actual loss revokes the collection in the accepting transaction. |
| Structural evidence per message | Resolve the structural ref to its member key or use the exact reverse material key; check final membership and affected addresses. Source and place denial use retained place support and existing source/place keys. |
| Content evidence on Last activity and Participants | Route the exact message ref to member dependencies. Replace values on ordinary edit or readable tombstone; revoke on visibility loss. A tombstone does not authorize prior text or authorship. |
| Place, account, person and target evidence | Keep direct checks and reverse routing, including identity/binding and target denial. A readable name change is not denial. |
| Join, cut and lineage proof | Keep active and potential proof refs and existing topology handling. Process both roles when a message is a member and a witness for another cohort. |

| Caller or route | Refresh or withdrawal |
| --- | --- |
| `Maintenance.place` → both `units/placement.ts` paths | Refresh affected rows and transfer destinations, not every row keyed to that place. |
| `authorsChanged`, participant/account updates | Refresh readable mapping changes; denied account, person or identity proof revokes dependent support. A rename alone updates the heading. |
| `bindingChanged`, source events | Refresh same-reader gains and ordinary metadata; revoke on authority loss, unbind or replacement of reader/source. Keep liveness and gate checks separate. |
| `#change` for messages and body changes | Append, readable edit and readable structural tombstone are ordinary. Losing visibility is withdrawal. Body edit/delete also takes the hard preview path. |
| `#change` for evidence replacement and `groupingMaterialChanged` | Fresh readable evidence refreshes; retired proof or denied target withdraws placements that depended on it. |
| `#change` for `place-access` and `account-access`; source/participant Properties loss callbacks | Denial revokes before commit; gain schedules fresh proof. Use the reverse table without recursively processing the conversation's own collection revocation. |
| Explicit merge/split and `OutcomeGrouping` topology callbacks | Refresh while transfers remain authorized; retire placements whose edge, cut or witness was withdrawn. |

Classify material loss against final accepted source state in the transaction, not by callback name alone. If a loss cannot be mapped synchronously, retain its direct evidence and use the existing conservative fence when its effects cannot be scoped. Do not leave a row in a position only withdrawn evidence justified or move it to the pending tail. Activate compact support and incremental replay only after the loss fixtures pass, including loss between capture and send.

#### Backfill in small turns without a view-readiness hold

Reuse the durable `conversations.refresh` job and recovery hooks for a background sweep keyed to the current binding. Carry the address cursor in the continuation; use missing values, the dirty flag and rule provenance version to identify work. Refresh at most four complete conversations per turn and yield to saves between turns. Commit the cursor with completed writes, skip already-current rows, and discard the old cursor on binding replacement. Keep old slots subject to their existing evidence checks until refreshed. No partial accumulators or workspace-wide withdrawal at startup.

**Do not defer group activation or mark a view unready for the duration of the sweep.** `viewSettled` covers all built-in views; live, REST and the directory use it, and single-item reconcile can skip work when any view is unready. Keep that contract unchanged. A saved or newly selected grouping uses the currently admitted values and existing pending bucket. Row admission for *new* conversations still requires eager values; only previously stored rows awaiting fill use their existing authorized state. Each fill turn causes a normal reconcile of its changed rows, with no extra rebuild, fence, or snapshot flag. The bounded group path below handles moves out of a large pending bucket by rechecking those changed rows, not the entire replacement group. Settings may still require their normal one-time snapshot; sweep progress does not request another. All, Catch up, other views, and directory counts stay live between turns; an actual denial still purges immediately.

The old fill cost 17.5 seconds for 1,051 mostly three-message conversations, about 17 ms each including view rebuild. Four rows at that old rate would cost roughly 68 ms before fixed turn overhead; this is a sizing reference, not a new timing allowance. Measure writer hold and total fill cost, including reconcile and replay. Pause the sweep partway through about 1,000 legacy rows, with an affected grouping saved or selected mid-fill. While paused, accept a live message and require a live update and an admitted REST snapshot in an unrelated flat view, plus a current directory count. Resume and require both subscriptions to advance across the next turns, without sweep-driven snapshots or a global catching-up hold. Repeat across a lease interruption.

#### Live groups: recheck changed inputs and keep the existing event

The current grouped refresh can call `authorizedGroups` on every row even for an open. Compare bucket membership, group ID order and headings on the writer. An unchanged open in All emits no group frame for any grouping; an actual Catch up departure still updates opened/leave and counts and replaces any affected group as needed. Compare actual authorized before/after names at the place/person owner write and enqueue the stable target group ID only on change. Do not log historical names. Preserve existing target loss, topic names, calendar boundary and timezone behavior.

**Same-bucket reorder:** Group row order is distinct view order restricted to the group's refs. If bucket membership, headings and group ID order are unchanged, emit distinct move/row updates only. At `caught-up`, order admitted group refs by final distinct order, then validate before rendering. The client does not infer bucket membership; this works for multi-valued occurrences without adding or removing any.

**Ordinary membership change:** Keep `view-groups` with ordered IDs and complete replacement records. Record the affected group IDs and the exact refs needing bucket re-derivation in the existing private `views.groups-changed` log data. These refs come from all relevant dirty input/placement changes in the reconcile, not just the row that triggered the job or the rows still present in the group. Include both sides of a transfer and remove obsolete groups in `order`. When replay coalesces changes, union affected refs and IDs across the range and include later relevant row changes; prove their final state at the admitted head. Do not count an ordinal-only neighbor as a changed group input. This is internal replay metadata, not a change to the client event or marker.

Before constructing a replacement:

1. Require a contiguous replay range with complete affected-input records and a settled projection for the current binding. Process withdrawals, invalid topology and view fences first. Broad or unscoped evidence changes, grouping-definition changes and boundary/timezone changes not covered by an ordinary reconcile use the existing full proof or fenced REST path. For date buckets, check that the grouping's writer day/zone still matches the reader's current bucket calculation; do not assume the rollover job has already run. Missing or inconsistent metadata is not an empty change set.
2. Use the existing occurrence index to load the complete replacement groups in committed order. Check returned refs through existing membership and visibility checks, deduplicated across replacements, and retain `assertBrowsePlacements` and directory proof. Batch `Properties.readValues` and `readMaterials` for the affected refs only. Re-derive their expected bucket IDs with current rules and verify them against committed occurrences, including absence from old buckets and actual leaves. Resolve every transmitted heading from current authorized data: finite labels from the rule, reference headings from the current target identified by the change or a surviving occurrence's re-derived reference. If needed, read at most one such witness per reference replacement; never reuse a cached label when target proof fails.
3. Retained occurrences are usable only because every write that can invalidate their grouping evidence is covered: the transaction either marks the dependent refs dirty for reconcile or records withdrawal/fence before an ordinary batch can be sent. This includes account/target denial without a row-body change, place or source loss, retired join proof and unsupported property evidence. A change that cannot name the affected refs fences the view rather than assuming no effect. Check current access and source gates, and keep capture and send under the existing live publication permit with existing fence checks. No replacement built from a different or superseded read basis is sent. REST snapshots still re-derive every group under the paced read fence; no shortcut for a fresh snapshot or an unproved replay base.

**Work and acceptance:** Reading and encoding opaque refs can scale with the replacement's size; expensive group value/support reads scale with changed inputs plus bounded heading witnesses, not the group's size. At 100 and about 1,000 rows, count value/support checks separately from placement/visibility rows and encoded bytes. For a one-row birth or bucket transfer between finite groups, re-derive the changed row at either size, not its neighbors. For four legacy fills in a turn, re-derive the changed refs, not the rest of the pending bucket. The operator measured about 4.5 ms for directory/placement proof, 3 ms for visibility and 0.1 ms for stored placements at 1,051 rows; the removed full group recheck was 250–307 ms, or 25–30 ms even after reducing evidence and batching. Measure the complete new under-permit path, including encoding, against 25 ms without changing the guard.

At about 1,000 rows, force all three cases with the preview open: a burst reordering one dense bucket, a new conversation joining a large Message count **Fewer than 10** group, and a new message moving a row out of a large Last activity **Older** group. Assert no ordinary snapshot, panel/preview/scroll continuity, and final group equality with a fenced snapshot. In the last two cases, force an independent loss affecting an otherwise unchanged retained member, both before replay and at the capture/send boundary; verify the old ref or heading cannot leak through the replacement. Keep paced REST fallback for genuinely bulk, unproved or budget-rejected work, not for either ordinary membership case. If either case still restarts at the target size, do not accept the implementation as complete.

#### What stays visible during settings and recovery

Keep settings validation and receipts. Bulk sort, grouping or row-field changes may need one existing snapshot rather than sending all rows; pin-only changes do not need a list restart. Key panel, pending settings intent, selected item and anchors to account and view, not live generation, and apply receipts in intent order. Keep the opened Catch up exception independently of the transient `opened` set and restore it only for the same selected, still-readable item.

| Transition | Presentation and authority |
| --- | --- |
| Settings save while the admitted stream remains live | Keep the admitted list and preview mounted until the settled replacement. Do not paint the new definition against old grouping. A receipt does not prove a later hold is harmless. |
| `snapshot-required`, including an oversized edit or settings fence | `not-replayable` does not distinguish budget from authority. On hold, hide the old rows and preview; keep panel, selection intent and safe anchors. Coalesce work covered by one fenced replacement and restore around the anchors without advancing selection. Quiet recovery preserves context, not uninterrupted display. |
| Reconnect/replay gap or unknown authority | Hide held data. Preserve local intent and anchors, and restore only from a freshly admitted read. |
| Genuine withdrawal, hard authority hold, account or database replacement | Purge affected content and action state immediately. Withdrawal keeps panel and unaffected anchors; account/database change discards old intent and anchors too. Never restore a withdrawn occurrence from cache or open its successor. |

#### Existing preview signals and action authority

Keep the same-commit former/current item coverage rule in `preview-content-changes.ts`, as pinned by `live/replay.test.ts` and [the reference-resolution decision](../../context-agent/decisions/viewer-scoped-reference-resolution.md). Covered body changes send no global `preview-content-invalidated` notice. Uncovered body changes and existing unscoped reference or access inputs keep the early, ID-free global notice. Withdrawal, retirement and fences still take precedence.

| Source change | Signal and client behavior |
| --- | --- |
| Covered accepted edit, delete/tombstone or content change not proved additive | Set optional literal `purge: true` on the affected item's `preview-invalidated`, following `retired: true`. On receipt, clear that item's document immediately and refetch through the existing authorized read after admission. Do not touch any other preview. |
| Proved additive append | Use item-level `preview-invalidated` without `purge` for an in-place refetch when covered. A repair insert is not necessarily additive. |
| Pure `lastOpenedAt` update | Item-level `preview-invalidated` without `purge` is soft. Keep recording the open and updating unread state. |

Classify hard body changes in the existing transaction-local tracker and carry an item-scoped hard bit in the existing private change log in the same commit as the covering invalidation. Determine coverage from the existing entries before recording the bit; the bit is not coverage by itself and must not dirty views. Use the former and current affected refs already checked by the finalizer. Coalescing takes the union of hard refs: a later append or open cannot downgrade a purge. Do not log message text or add a preview job.

While the list settles, keep sending the existing early global notice for uncovered changes without advancing the checkpoint. For a covered change, attach the flag in the first admitted replay batch that would carry the existing item invalidation, under the same visibility, fence and budget checks. Do not wait for a later commit, a refetch or a `caught-up` acknowledgment to send it. The client applies the matching item's purge barrier on event receipt, before it publishes the reconciled list at `caught-up`; only the refetch waits for admission. If the replay is rejected instead, the existing hard snapshot hold clears content. This makes covered purges effective no later than the current item invalidation without sending item refs from an unsettled projection.

Keep the current document mounted during soft refresh until a current same-item response is admitted. Clear immediately on a matching item purge, global notice/`previewHeld`, selected-item withdrawal or retirement, authority hold, account/session/binding replacement, current not-found/denial, or explicit item switch. A purge wins over soft invalidation, late responses and scroll continuity. Preserve safe same-item anchors for authorized replacement; do not restart the list because of a content notice.

Retained display content is not action authority. Keep the existing target, selection intent, generation, withdrawal/content barriers and `scopeVersion` checks for Done/Mute and the current target/action-ID check for Undo. Keep the link, stale-response, server access and conflict checks. Only deliberate selection or navigation arms an open or dwell; save, refresh, recovery and scroll fallback cannot mark a different conversation read.

#### Verification and limits

- Use invented data, AI off, no Slack/model calls. Force commit, loss, capture/send, budget, interruption and response order with fixtures and injected clocks, not elapsed assertions. Cover the 107-row import without grouping, both page orders, edit/delete and tombstones, merge/split/tuning, all loss routes and 160/1,500 write counts.
- Exercise every groupable property with preview open, the mid-fill flat-view and directory fixture, the dense reorder burst, and both dense membership cases above. Test renamed headings, denied retained refs/targets, calendar rollover and mismatched replay metadata. Check live results against an admitted snapshot. Use forced budget rejection for the fallback case; do not make it the expected result of an ordinary arrival.
- Force covered edit and delete/tombstone separately with the item coverage in **the same commit**. Hold reconciliation, then require `purge: true` in the first admitted item batch, no global notice, and document removal on receipt even with `caught-up` and the refetch held. Coalesce with a soft change and complete an older refetch after the purge; neither may restore old text. Test uncovered edit/delete with the existing early global notice while settling. With A's preview open, edit listed conversation B and assert A's document stays mounted with no A refetch. Test soft append/open. In the browser, test successive settings including Catch up, scrolling immediately after open, a reply mid-scroll, and arrival while reading a sorted/grouped view. Force the same `not-replayable` reason for budget and authority; neither displays old data while held, and neither opens an unchosen item.
- Prefer unit and focused in-process cases and the existing browser harness. Add nothing slow to integration shard 1 (556 of 600 seconds in the operator run); move no shards, raise no limits, and add no retries or sleeps to disguise restarts. Run `pnpm verify` before claiming implementation done. The authoring attempts ran no groups because the pinned pnpm executable failed to launch (`ENOEXEC`).
- Repeat host measurements on matched mixed, 1,500-message and about 1,000-conversation fixtures. On `ea8b021`, import used 33 s of processor time for the mixed store and 106 s for the long-message store. Mixed saves were 181 ms without values vs. 1,096 ms grouped by Places with values; the long-conversation save was 4.4 s, and a save elsewhere in its channel was 1.9 s. Opening All was 53 ms vs. 157 ms grouped. Two indexed queries recomputed values over 1,495 messages in 2.1 ms. Count snapshots and writer/replay work as well as processor and open times. A repeatable slowdown or failed premise is a reason to stop and report.
- Out of scope: #129 motion, #153 readable names, #215 wording, new sort/group options, grouping-rule changes, Slack import changes, and reducing existing long-conversation background rereads.

## Task list

- [ ] **Story: Publish dates with current authority**
  - [ ] **Task: Separate ordinary refresh from withdrawal**
    - **Description**: Wire the support and caller tables before removing duplicate evidence.
    - **Acceptance criteria**:
      - [ ] Ordinary placement leaves channel peers alone; each real loss, including a retired witness and a capture-to-send race, still withdraws.
      - [ ] Keep direct evidence for any loss without a proved synchronous reverse route.
    - **Dependencies**: None
  - [ ] **Task: Recompute once per affected publication**
    - **Description**: Publish from final visible membership and diff existing reverse keys without changing tombstone rules.
    - **Acceptance criteria**:
      - [ ] Both import orders show real dates at first admission with no settings touch; each publication recomputes each affected conversation once.
      - [ ] Append and prepend writes match at 160 and 1,500 messages. Ordinary deletion refreshes an otherwise readable row without withdrawing it.
    - **Dependencies**: Task: Separate ordinary refresh from withdrawal
- [ ] **Story: Keep grouped and unrelated views live**
  - [ ] **Task: Bound ordinary group replacement proof**
    - **Description**: Use distinct order for unchanged membership; recheck affected refs and current headings under existing visibility, projection and publication checks for actual replacements.
    - **Acceptance criteria**:
      - [ ] At 1,000 rows, dense reorders, entry into Fewer than 10, and departure from Older stay live and match the fenced snapshot. Group value reads scale with affected refs at both test sizes.
      - [ ] Loss on an otherwise unchanged member or heading blocks its shipment, including across capture and send. Bulk or unproved work fails closed without changing budgets.
    - **Dependencies**: Task: Recompute once per affected publication; Task: Separate ordinary refresh from withdrawal
  - [ ] **Task: Fill legacy values without holding shared readiness**
    - **Description**: Reuse refresh jobs for resumable batches and publish each turn through normal reconcile, including movement out of the pending group.
    - **Acceptance criteria**:
      - [ ] Saved and mid-fill groupings stay live without per-turn snapshots; progress resumes after interruption.
      - [ ] A mid-fill message reaches an unrelated flat stream, REST snapshot and directory without waiting for the sweep.
    - **Dependencies**: Task: Bound ordinary group replacement proof
- [ ] **Story: Preserve the reading session safely**
  - [ ] **Task: Preserve panel selection and anchors through replacement**
    - **Description**: Keep interaction state independent of the live generation and do not treat recovery as selection intent.
    - **Acceptance criteria**:
      - [ ] Settings retain the admitted display while live. Ambiguous holds clear old data but keep the panel and safe anchors for the next admission.
      - [ ] Catch up never opens or marks read an unchosen successor.
    - **Dependencies**: Task: Bound ordinary group replacement proof
  - [ ] **Task: Send hard purges and retain only soft previews**
    - **Description**: Flag covered hard changes on the existing item event, preserve the early global fallback for uncovered changes, and keep proved appends and ordinary opens soft.
    - **Acceptance criteria**:
      - [ ] A covered edit or delete/tombstone sends `purge: true` in the first admitted item batch and no global notice. The matching document clears on receipt before refetch; a coalesced soft change or late response cannot undo the purge.
      - [ ] An edit in listed conversation B leaves open conversation A's document mounted without refetching A or restarting the list. An uncovered change still triggers the early global purge while the list settles.
      - [ ] Append/open keeps the document mounted, and stale Done, Mute, Undo and link callbacks cannot use retained display content as authority.
    - **Dependencies**: Task: Preserve panel selection and anchors through replacement; Task: Separate ordinary refresh from withdrawal
  - [ ] **Task: Verify and record the patch**
    - **Description**: Run focused regressions and host comparisons; update the agent code map and decisions.
    - **Acceptance criteria**:
      - [ ] Record counts, host costs and `pnpm verify` results, including unavailable groups. Report acceptance failures before proposing further changes.
    - **Dependencies**: Task: Fill legacy values without holding shared readiness; Task: Send hard purges and retain only soft previews
