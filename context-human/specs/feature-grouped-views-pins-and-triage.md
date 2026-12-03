---
created: 2026-12-03
last_updated: 2026-12-03
status: approved
issue: 22
specced_by: autocatalyst
---
# Grouped views, sidebar pins, and triage

## What

Users can group a view by one property, pin their most-used views to the sidebar, and work through any view one item at a time in triage. A conversation can appear under several headings without becoming several items. To do is always in the sidebar, and pinned views show their live counts.

Triage takes the view’s distinct items in order when the session starts. The queue stays fixed while the view itself stays live. Users can decide, move without deciding, or go back and replace a decision. The session ends with a tally and one way back to the view.

## Why

Priya needs to see conversations in the context of each project they affect without counting or clearing the same work twice. Enzo needs to finish a pass through a stable list while new work continues to reach To do. Pinning keeps frequently used views close without creating another list of conversations to maintain.

## Personas

- **Priya: product manager** — Uses topic groups to review conversations spanning several projects and pins Catch up for daily reading.
- **Enzo: engineering manager** — Works through To do in short sessions while new requests for his input keep arriving.

## Narratives

### Priya reviews launch and docs

Priya opens All and selects Topics in View settings → Group. A rollout conversation appears under both Launch and Docs. Each heading counts the conversation once, and the All count includes it only once.

Priya marks it done from Launch. Both occurrences leave, and selection moves to the next distinct conversation rather than jumping to the duplicate under Docs. Later she pins Catch up. It appears with its count below To do, and she can still find it among the view chips.

### Enzo works through To do

Enzo starts triage in To do. Halfway through, a new input item arrives that would sort ahead of the item he is reading. Neither current nor the rail changes. When he marks the current item done, triage shows the next item from the original queue.

Enzo presses J to leave a request undecided. It still counts in To do, and he can return to it with K before completion. At the end he sees “1 left undecided” and the decision tally. He presses Return on Back to To do and finds the new input item in the live list.

## User stories

**Priya reviews launch and docs**

- Priya can set or clear one grouping property and hide headings with no rows.
- Priya can distinguish confirmed-empty values from values that are not yet known.
- Priya can act once on a conversation from any occurrence and continue at the next distinct row.
- Priya can pin or unpin a view without losing access to it through the view chips.

**Enzo works through To do**

- Enzo can enter, navigate, act, and exit triage from the keyboard.
- Enzo can finish his original queue without new matches interrupting it, then find those matches in the view.
- Enzo can move without deciding or go back and replace a decision without Undo, even when the item no longer matches the view.
- Enzo can see one outcome per queue item in the tally and return to the same view.

## Goals

- Service and client tests reproduce the Launch/Docs duplicate, a single Done action, and selection of the next distinct item.
- Pinning Catch up updates the sidebar from the live directory. To do appears once, and all view chips remain available regardless of pins.
- Tests show that new matches appear in the live view but not in the in-progress triage queue; ordinary filter exits leave the queue unchanged, and losing access removes the item from the queue, rail, and tally.
- Tests cover quick and post-dwell Catch up navigation, revisiting and replacing a decision, both completion states, and selection and Undo on return.
- Browser checks cover both themes, both densities, and widths of 1280, 900, 680, and 360px, with WCAG AA contrast and an automated accessibility check.

## Non-goals

- Expanding pins into a second list of items.
- Creating, editing, or deleting user-built views as a feature. Group and Pin use the saved-view model, not a hard-coded list of view names.
- Views over new item kinds, conditional coloring, new density or preview-placement settings, or changes to what Done and Mute mean.
- Shared or persisted triage sessions, Undo for triage decisions, a second pass, or suggestions for another view from the completion screen.
- Compatibility shims for deployed clients; there are no deployed clients or users. Keep existing authorization, replay, and data-migration guarantees.

## Design spec

Use [UX](../concepts/ux.md), the [design system](../../context-agent/wiki/design-system.md) (The shell, View settings menu, Triage, Keyboard), and the [UI standard](../../context-agent/standards/ui.md). The December 2, 2026 design criteria govern no Undo, the single tally screen instead of “All caught up,” the nine-circle rail, and pins that do not expand. Do not edit the views concept for this spec.

### Issue #22 acceptance reconciliation

**Governing decision:** On December 3, 2026 at 16:07:35 UTC, **Development Principal** directed this spec to keep the fixed triage queue and explicitly rejected a live queue for [issue #22](https://github.com/markdstafford/accomplice/issues/22). The human change request is “Keep the fixed triage queue from the views concept; the live queue is not approved” (Autocatalyst feedback `fb_328a6db4-a56f-40a8-a640-a3336dbca889`, comment `924c6f0a-d56c-4e92-9000-648ccc24f8b8`). It confirms the owner’s November 30, 2026 decision in [Views → Triage mode](../concepts/views.md#triage-mode) as governing over the conflicting issue text. The December 3 direction, not an inference about when the issue was written, resolves the conflict.

| Issue #22 text intentionally not implemented as written | Acceptance for this feature |
| --- | --- |
| Outcome and Triage criterion: new items join the session queue at their sorted place among items not yet presented. | Only the live view admits new matches. The captured queue never inserts or reorders items. |
| Outcome and Triage criterion: items that stop matching leave the queue at once, and the remaining count follows the filter. The Catch up context also says the triage queue follows the filter at once. | The view’s membership and counts follow the filter at once. The queue, rail, and progress retain ordinary nonmatches, including after Done, Mute, or a Catch up open. Only access withdrawal removes a queue item. |
| Demonstrable Enzo end state and its service/client test: a new input item sorting ahead of current is “offered right after his current item.” | Service tests assert that the new input enters the live To do projection in order. Client tests assert unchanged current, queue length, and next item; the arrival is in To do on exit if it still matches. Do not require a test that offers it mid-session. |

**Issue follow-up — pending:** After spec approval, the issue owner should update #22’s Outcome, Catch up context, affected Triage criteria, and Enzo example/test, or post a correction on #22 that links to this section and identifies these replacements. Before implementation review, record the issue edit or correction link so reviewers use the same acceptance criteria. This spec records the follow-up; it does not claim the issue was edited during authoring.

### User flow

```mermaid
flowchart TD
    A[Open a view] --> B[View settings]
    B --> C[Set one Group property or None]
    B --> D[Toggle Pin to sidebar]
    C --> E[Work in the live list]
    D --> E
    A --> F[Start triage with the current distinct items in view order]
    F --> G{Queue cursor points to an item?}
    G -- Yes --> H[Read one item]
    H -- Done or Mute saves --> N[Move to next queue item]
    H -- J moves without deciding --> N
    N --> G
    H -- K goes back --> H
    H -- Escape or toggle off --> E
    G -- No --> I[Show tally and Back to view]
    I -- Back, Return, or Escape --> E
```

### Settings, groups, and left column

- Extend the #21 View settings menu. Group opens a panel with one eligible property or None and a **Hide empty groups** switch. The switch hides zero-row headings, not the confirmed-empty bucket when it contains rows. Disable it while grouping is off. Pin to sidebar is a switch, distinct from pinned preview properties. To do can store either pin value; explain that it is always shown. Built-in Delete remains disabled and says “Built in.” Show confirmed settings with the existing saving and error treatment; failed saves leave the prior setting active.
- Put a group heading and its distinct count at the 16px text edge. Separate groups by space and tone, not a rule. Reuse #21 rows, the selection ring, and the separate focus outline. Changing the grouping setting installs the new layout without live-motion effects; live moves use the shared #50 row effects and motion preference.
- In the left column, show To do, then Pinned if there are pins other than To do, then Browse all conversations. Pin entries follow directory order and open their views. Pinning All adds an All shortcut; Browse all conversations remains the collection entry with the chips. Highlight only the active navigation entry with tint and 600-weight text, no selection ring or check mark; retain the keyboard focus indicator. Entries fill at the 8px edge and start text at 16px. Right-align distinct total counts, including zero, on To do and pin entries. Hide unknown or stale counts while #21 reconciles. Keep the current collection chip set, chip counts, and overflow behavior.
- Preserve #49: drag from 200 to 420px, reset by double-click, toggle with the registered `[` binding, and reveal the hidden column as an overlay from the left edge without resizing the list or preview. Do not expose that overlay in triage.

### Triage layout and keyboard

- A pressed-state toolbar toggle starts triage on any ready view. Show “Triage” with the view name as a tag, hide the left column, and remove the app settings button. From an active item, Escape or the toggle returns to the source view. Every exit restores focus to the toolbar trigger when available and restores the source list’s reconciled selection, not the last triage item.
- Place the item in a centered column up to 720px on a sunken panel. Show progress at the top right, such as “3 of 7,” from the current position and total in the fixed queue. Place the rail 8px to the left of the item: 16px circles, with a check for done, gray mark for muted, empty ring for undecided, and an outer ring for current. The rail represents the entire session queue, including items that stopped matching the view. Do not show row titles in the rail; use app tooltips for authorized titles. Provide accessible position and status text independent of glyphs and color.
- Show at most nine full-size circles. Center the current circle when there are at least four entries on each side; clamp the window at the ends. Clip cleanly without a fade. Reserve space above and below for muted `+N` labels, shown only where entries are hidden. A one-item move that shifts the window slides the rail one step using shared motion tokens; Reduce Motion changes it without animation. At narrow widths keep the rail and progress readable and let buttons wrap without horizontal scrolling.
- Under the item show **Done**, **Mute**, and **Open in source** with key caps. Use registered defaults E, M, V and J/K for next/previous. Activate Triage in the registry with default T and remove “Coming later.” Dispatch and hints use confirmed bindings; Escape and Return use the registry’s fixed-key conventions. There is no Skip or Undo control and no list Undo dispatch inside triage. Open in source does not advance the queue by itself. Item transitions use the user’s motion style and speed and honor Reduce Motion.
- Save a decision at once and advance after confirmation. On failure, keep the decision and position unchanged, show the existing action error treatment, and allow retry. Show completion centered on the same sunken panel. Use a green mark with “<view> is clear” when no queue item is undecided, including an empty queue. Otherwise show “N left undecided” without the mark. The tally reads “D done · M muted” and adds “· N not decided” when N is nonzero. These totals account for every item in the queue, regardless of the live view count. The only exit offered on this panel is **Back to <view>**; Return and Escape activate it.

### Visual references

Use the shell and triage layouts linked above, with the nine-circle and completion rules in this spec taking precedence. In the design lab, show a two-topic list with selection and pending/empty headings, the left column with and without pins, and triage with a long rail, both completion states, and a narrow action row. Use synthetic data and the same library components as the app. Add missing patterns to `@accomplice/ui`, the lab, and `design-system.md` together. No one-off client styles or new ADR-014 exceptions.

## Tech spec

### Introduction and overview

Build on [#21 live views](feature-live-views.md) and [#20 attention actions](feature-mark-items-done-or-muted.md), using [Properties](feature-properties-core.md) and [Topics](feature-personal-topics.md). Reuse #49 shell behavior, #5/#50 motion, and #52 shortcuts. SQLite and the writer own saved views and projections ([ADR-004](../adrs/adr-004-persistence.md)); REST and SSE retain snapshot, marker, and authorization guarantees ([ADR-005](../adrs/adr-005-api-and-live-updates.md)). Use durable jobs ([ADR-009](../adrs/adr-009-background-work.md)) and local interaction state ([ADR-010](../adrs/adr-010-client-stack.md), [technical overview](../spec.md)).

An **item** is a stable kind and ID. An **occurrence** is its placement in a specific group or in the flat list. The **triage queue** is the ordered set of distinct item refs captured at session start, minus access withdrawals. Its **outcome** for each item is undecided or the latest confirmed session decision. At a settled marker, applying live view edits and reading a fresh snapshot must yield the same unique item order, group order, occurrences, and view counts. The live view and the local queue are separate state.

### System design and architecture

```mermaid
flowchart LR
    P[Properties and Attention read ports] --> W[Service SQLite writer and view jobs]
    W --> D[(Definitions, placements, and change log)]
    D --> H[Fastify authorized reads and SSE]
    H --> S[Contract and SDK]
    S --> M[Mac live view cache]
    M -->|Capture order once at entry| T[Mac triage session]
    S -->|Access withdrawals| T
    M -->|Settings and list actions| H
    T -->|Triage actions| H
    H --> W
```

Extend `packages/views` for grouping, `apps/service/src/view-writer.ts` and `view-reads.ts` for owner-side inputs, and `attention-live.ts` and the existing live provider for authorized publication. Extend `packages/contract` and `packages/sdk` together. In `apps/mac`, extend the live reducer, list selection controller, view settings and shell. Isolate triage state and reuse preview, dwell, and write primitives without sharing list Undo registration. `packages/ui` renders presentation only and does not fetch data.

```mermaid
sequenceDiagram
    participant Mac
    participant HTTP as Service API and SSE
    participant Writer as SQLite writer
    Mac->>HTTP: PATCH view group to topics
    HTTP->>Writer: Validate and save settings with receipt
    Writer-->>HTTP: Saved definition
    Writer->>Writer: Settle distinct and grouped placements together
    HTTP-->>Mac: Directory and grouped edit at committed position
    Mac->>HTTP: Done for one item ref and scope version
    HTTP->>Writer: Record one Attention decision
    HTTP-->>Mac: Receipt and live removal of all occurrences
    Mac->>Mac: Select next surviving distinct row
```

### Detailed design

#### Grouping and calendar rules

Implement `packages/views/src/grouping.ts` as a pure step over #21’s matching, uniquely ordered items. Take the catalog, item kind, authorized value and reference-name readers, and a single clock instant and zone. Reuse Properties’ `usableFor` and `groupMemberships`; do not treat pending as an empty collection. Keep the original view order within each group and deduplicate target identities within each row. Group IDs include the property and bucket identity, not label or order; occurrence IDs include group and item identity. Use collision-resistant opaque IDs within the contract identifier limit.

| Property kind | Buckets and order |
| --- | --- |
| Choice and labels | Definition order, such as input, watch, none for attention. One occurrence per matching label. |
| Reference | One group per visible target kind and ID. Sort by name using a fixed service collation, then by stable target identity for equal names. Renames update labels and order without changing IDs. |
| Date | Today, Yesterday, Earlier this week, Last week, Earlier this month, Older. Use local calendar boundaries in the saved IANA zone, with Monday as week start. Check buckets in order so yesterday takes precedence across week or month boundaries. For shipped historical timestamps, clock-skewed future values stay in the newest bucket until the clock catches up. |
| Number | Ordered, named ranges declared by the property owner, with inclusive lower and exclusive upper bounds. Validate that ranges cover the value domain without gaps or overlaps. For message count use fewer than 10, 10–49, and 50 or more. A number without range metadata is not offered for grouping. |
| Flag | True, then false. |
| Text or structured | Unsupported; reject on the service and exclude from the picker. |

After value groups, add **Empty** for confirmed-empty values and **Not yet known** last for pending or stale-unusable values. Use stale values only while usable and authorized. Reference groups require a readable target and label. If a permitted property read cannot resolve all targets, retain only proven memberships and give the item one Not yet known occurrence for the unresolved portion; never reuse an old target or name. Show the two special buckets only when occupied. With Hide empty groups off, include zero-row buckets from finite definition sets (choice, labels, date, number, flag); never enumerate unused reference targets.

Store the user’s IANA zone at `ui.timeZone` through the existing config API. Validate and normalize it on the service; use UTC until reported. The Mac supplies its OS zone if the setting is absent and reports OS-zone changes it observes; opening another client does not continually overwrite the setting. A zone commit invalidates date-grouped views and replaces the scheduled boundary. Schedule one durable keyed job per owner with date-grouped views for the next local day boundary, which also covers week and month changes. Recompute using the actual local date on execution or startup; do not replay missed midnights. Re-read zone, date-view set, and revisions before commit. Enqueue the next boundary in the same transaction; do not reschedule when no date grouping remains. Use calendar arithmetic across daylight-saving changes and the existing bounded projection drain, not a 24-hour timer or scans of unrelated views on the write path.

#### Storage and live publication

- Keep `views.definition_json` and `view_membership` from #21. Add optional `hideEmptyGroups` with effective default `true`; reuse `group` and `pinned`. Distinct row ordinals and unread bits in `view_membership` remain the source of view totals. Use existing config rows for the time zone.
- Add derived `view_groups(view_id, group_id, ordinal)` with primary key `(view_id, group_id)`, unique `(view_id, ordinal)`, nonnegative ordinal, and cascading view foreign key. Add `view_group_membership(view_id, group_id, item_kind, item_id)` with all columns in the primary key and cascading composite foreign keys to `view_groups` and `view_membership`. Index `(view_id, item_kind, item_id)` for reverse lookup. Persist opaque identities and placements, not rendered labels. Resolve labels under current publication permission. Use a forward Drizzle migration, mark projections dirty, and rebuild from saved definitions; preserve existing sort, filter, and pin values. No triage schema.
- Commit distinct order, group placements, and identifier-only change-log obligations under the same settled projection fence. Property updates, topic/participant/place renames or visibility changes, settings, and date rollover invalidate affected placements even when distinct membership does not change. Use owner ports for invalidation and a bounded fallback rebuild if a precise affected set is unavailable.
- A built-in snapshot retains unique `items` in view order and adds `groups`: ordered `{ id, label, count, items: ItemRef[] }` records with row references into `items`. Omit `groups` when ungrouped; `[]` is an empty grouped projection. A typed `view-groups` SSE edit has `position`, `viewId`, final group order (`null` means grouping off), and replacement records for new or changed groups. Omission from the order removes a group. Replacement row refs express occurrences entering, leaving or moving, including several group changes for one item. Distinct edits retain #21’s frames. Apply group and distinct edits for a projection change together before updating visible rows, counts, or list selection. Deduplicate by stable position/frame identity and advance the marker only after applying the complete change. Use safe snapshot fallback for edits over the publication budget, not partial groups or reconstructed historical labels.
- Follow the [live stream rules](../../context-agent/wiki/live-stream.md) and publication permit. On withdrawal, remove affected content and placements before ordinary replay. If a grouping label or ref cannot be proven readable, invalidate affected cached groups and re-read before painting. On resume, an unverifiable or inconsistent edit requests a fresh snapshot. Preserve the dev scratch stream’s separate behavior; do not add legacy-client negotiation.

#### API contract changes

| Route | Contract and validation |
| --- | --- |
| `PATCH /v1/views/:viewId` | Add optional `group` (property name or `null`), `hideEmptyGroups` (boolean), and `pinned` (boolean) to current fields. Omitted fields stay unchanged; `group: null` clears grouping but preserves the hide preference. Require a nonempty strict patch and validate group against the saved view’s catalog. Return `200 ViewDefinition`, `400 invalid_request` for invalid patches, `404 not_found` for missing or non-owned views, and existing authorization, key-conflict, and storage errors. Reuse installation-scoped receipts. Do not change To do’s filter. |
| `GET /v1/views`, `GET /v1/views/:viewId/snapshot`, `GET /v1/stream` | Add `groupable` per catalog capability and return extended definitions through the directory. Add group payloads above to snapshots and built-in SSE, retaining authorization and failures. Pin-only writes publish the directory without recomputing placements. Use the directory for live counts even when the pinned view is not active. |
| `PUT /v1/config/ui/timeZone` | Use the existing `{ value }` config request with an IANA zone string and return the config record on success. Invalid values return `400 invalid_config` without a write or job. Keep existing authorization, receipt, and storage errors. Read the saved value through the normal config read. |

The current preview endpoint checks view ownership and item visibility, not membership in the view. Reuse it for queue items that no longer match and obtain a fresh scope version for replacement actions. No new attention action endpoint or view-creation API is needed.

#### Occurrence selection and return from triage

Flatten visible groups and rows in display order, excluding headings. Keep selected occurrence ID and item ref. For live edits, keep the occurrence if it survives. If it disappears and the item still matches, follow its first visible occurrence in the new order. If the item leaves, or a successful list action advances selection even though the item still matches, walk the old flattened order forward from the selected occurrence and then backward. Use the first surviving candidate, skipping every occurrence of the acted-on or leaving item. Find a candidate by item ref if its exact occurrence moved to another group. If none survives, clear selection and preview. Keep #21’s ordinary list dwell exception while its selected Catch up preview is visible, but never retain an occurrence after access loss. A list action’s receipt and live removal advance selection only once. Actions target item refs, not occurrence IDs.

When entering triage, keep the source list’s selection separate from the triage cursor. Reconcile that selection through admitted changes using the same occurrence rules while the list is hidden; hidden selection does not run list preview dwell or retain opened-only rows. A triage decision affects hidden selection only through live membership changes, not an explicit list advance. All exits restore the resulting selection in the current live list. If the selected occurrence survives, it is still selected; if its item left, restore the next or previous surviving distinct row, or no selection. If no selection existed on entry, do not create one from triage. Toolbar focus on exit is independent of row selection.

Triage writes record normal #20 attention actions, but no triage receipt, including a late receipt after exit, enters the list’s Undo stack or renders an Undo marker there. After exit, Undo can address only an earlier, still-valid list action, never a triage action. Do not carry a superseded list Undo target forward as a way to revert the triage decision.

#### Fixed triage session

1. On entry capture the current ready view’s distinct item refs in service order, ignoring groups and list selection. Start at the first item, or at completion if empty. Keep the ordered refs, current ref, and per-item decisions in Mac memory, bound to the source view and service/account identity. Do not store preview content in the queue. Exiting, reloading, or switching service/account discards the session; reconnecting to the same service/account does not recapture it.
2. Only access loss removes a queue ref. Ordinary view enters, moves, leaves, and replacement snapshots update the live list and its counts but never add, reorder, or remove queue items or change current. A new match is available in the current view on return if it still matches. Done, Mute, dwell, and other filter changes do not affect reachability. J goes to the next ref; K goes to the previous ref and does nothing at the first. Advancing past the last ref completes the session. No second pass or navigation back from completion.
3. Reuse visible-preview dwell, Open in source, and receipt-based Attention operations. Moving before dwell does not record an open. A confirmed dwell can remove an item from Catch up while its circle stays undecided and K can bring it back. An undecided To do item still needing input remains in the view and counts. Record a Done or Mute outcome only after confirmation, then advance if the same session and item are still current. Bind an intent to its session, item, and scope version; suppress repeat submissions and reuse the original key for retries. Use a fresh scope and new action identity to replace a decision. J/K alone never changes a decision. A failed or stale-scope write does not change the outcome; refresh or apply withdrawal rules as appropriate. A late receipt never advances a different current item, revives a withdrawn item, or touches list Undo.
4. Process confirmed access withdrawal even for refs outside the current view. Remove the ref, content, circle, and outcome immediately. If it was current, advance to the next surviving ref in the original order, or complete if there is no successor. If another ref is withdrawn, keep current and recalculate its index. This is not an ordinary `view-left` for filtering, opening, or suppression. Do not substitute a newly projected ref after a topology change or add a withdrawn ref back if access returns; a new session can capture it.
5. Derive rail, progress, and tally from the same queue. Progress is the one-based index and full queue length before windowing. The tally counts each surviving ref once as done, muted, or not decided, based only on its session decision. Replacing a decision moves one tally entry rather than creating another. On completion, retain the tally and one Back action; a later withdrawal removes its contribution without reopening the session. Do not infer completion from loading, disconnect, or an unreconciled snapshot.

### Security, privacy, and compliance

Keep installation authorization and owner checks on every read and write. Do not publish reference labels or counts derived from inaccessible items. Withdrawals must reach the session even off-view. On reconnect, withhold unreconciled queue content and derived counts, apply withdrawals, and revalidate any queue refs whose visibility is not established by replay or the fresh view. Use authorized preview reads for off-view refs; a confirmed unavailable ref is removed, but a transient error is not proof of loss. Do not show cached titles or enable actions for unverified refs. Render names as text and reuse vetted source-link handling. Do not log messages, names, topic labels, tokens, or session state. Use invented records for tests and lab specimens.

### Observability

Use existing job and live diagnostics for boundary scheduling lag, projection duration, numbers of groups and occurrences processed, and resnapshot reason. Record failures in worker attempt logs with safe identifiers and error codes. Surface overdue or dead boundary work through existing background service health. No triage analytics or new monitoring stack.

### Testing plan

Use the replacement Enzo expectations in [Issue #22 acceptance reconciliation](#issue-22-acceptance-reconciliation) for both service and client review.

- **Unit and contract:** Cover all grouping kinds, equal-name refs, stale/pending/empty values including pending topics, range edges, group and row orders, and distinct counts. Freeze the clock for midnight, week/month overlap, daylight-saving transitions, zone edits, and restart after a missed boundary. Exercise edit deduplication and occurrence selection. For triage, verify unique capture in view order, no additions or reordering on view edits, reachability after ordinary filter exits, and immediate deletion on withdrawal. Assert first/last cursor behavior, one outcome per ref, confirmed replacement, late receipts, reconnect, and empty/clear/undecided completion. Withdraw a previously decided off-view item and assert both its circle and tally contribution disappear; also withdraw current and assert advance to the original successor.
- **Service integration:** Extend `apps/service/src/views.int.test.ts` and contract/SDK fixtures. Verify Group set/clear and validation, Pin on each shipped view, distinct counts, rename and rollover, removal of both occurrences by one action, and equivalence to a permitted fresh snapshot after resume. Verify the live directory and view order reflect new inputs and dwell/action exits independently of triage. Verify preview authorization and replacement scope for an item that no longer matches, and withdrawal of access to off-view items and grouping evidence. Run `cd apps/service && pnpm exec vitest run --config ../../vitest.config.ts --project=integration` before implementation handback if possible. Follow the built-service and loopback instructions in [commands](../../context-agent/wiki/commands.md) when needed; injected tests are not a substitute.
- **Client and lab browser:** Use the production Mac fixture and lab browser suite. Reproduce Priya’s two occurrences and pin. Insert a new To do match ahead of Enzo’s current item; assert unchanged queue length and next item, then find the arrival in To do on exit. In Catch up with A and B, let A dwell and press J: B reads “2 of 2,” A remains an undecided circle, and K revisits A even though it is absent from Catch up. Cover quick skips, revisiting a decided item outside the filter, decision replacement, and access withdrawal reducing the rail and tally together. Verify both completion states and their sole exit; Escape and the toolbar toggle restore focus and the reconciled list selection, including fallback when it departed. Verify Return and Escape from completion and that `⌘Z` after exit cannot undo triage decisions; eligible list Undo still works. Check settings failures, sidebar geometry, rebinding, nine-circle window and overflow counts, reduced motion, both themes and densities at all required widths, WCAG AA contrast, style lint, and automated accessibility. Use role/name or scoped locators checked against the real DOM, including Radix overlays. Report suites not run and why; use a capable runner for missing integration or browser evidence. No tests were run in this spec-only step.

### Alternatives considered

- **Group on the client:** Avoids a derived projection but duplicates visibility and ordering rules and invites count or replay drift. Use the service’s settled projection.
- **Use the view’s latest membership as the triage rail:** Avoids retaining separate queue refs but removes already opened or decided items before the user can go back. Keep one captured queue for navigation, progress, and the tally, and keep the live view independent.

### Risks

- One ref can have many occurrences. Keep item totals separate, bound edits through publication budgets, and verify streaming convergence against a fresh snapshot.
- A list departure is not a visibility decision. Test both filter exits and authorization withdrawals, including after an item drops out of the subscribed view.
- Dwell, receipts, and live changes can arrive out of order. Test both receipt/frame orderings and fence side effects to the active session, item, and scope.
- Sleep and zone changes can leave date labels stale. Recover from the current clock and committed zone, not the last timer tick.

## Task list

Land grouping end to end before pins and triage. These tasks describe work after approval; they do not authorize implementation.

- [ ] **Story: Group views without duplicating items**
  - [ ] **Task: Compute groups from property definitions**
    - **Description**: Add range metadata, catalog capabilities, and pure grouping in `packages/views/src/grouping.ts`.
    - **Acceptance criteria**:
      - [ ] Unit tests cover supported kinds, range boundaries, rejected kinds, equal-name ordering, and multiple occurrences that keep view order within each group.
      - [ ] Confirmed-empty values, pending topics, stale unusable values, and zero-row headings follow the grouping rules.
    - **Dependencies**: #21 live views; #6 Properties; #17 Topics.
  - [ ] **Task: Persist and reconcile grouped placements**
    - **Description**: Migrate derived placement tables, implement Group PATCH, and reconcile group changes through writer and owner ports.
    - **Acceptance criteria**:
      - [ ] Group can be set and cleared and the hide preference saved; invalid properties do not change saved state.
      - [ ] Renames and property changes settle groups without changing distinct membership or totals unless the filter changes.
    - **Dependencies**: Task: Compute groups from property definitions.
  - [ ] **Task: Schedule local date rollover**
    - **Description**: Register the zone setting and Mac report path, and add the fenced boundary job and recovery path.
    - **Acceptance criteria**:
      - [ ] A valid zone edit and local-midnight tick move rows without item writes; an invalid zone does neither.
      - [ ] Fake-clock tests cover week/month boundaries, daylight saving, zone changes, and wake/restart after missed ticks.
    - **Dependencies**: Task: Persist and reconcile grouped placements.
  - [ ] **Task: Publish authorized group edits and snapshots**
    - **Description**: Extend typed live payloads, SDK, and Mac reducer to apply coherent group and item edits.
    - **Acceptance criteria**:
      - [ ] Snapshot and streamed enter, move, leave, group appearance and disappearance converge, including rollover and resume.
      - [ ] Withdrawals and unsafe replay never expose removed labels, counts, or rows; a multi-group item retains one distinct count.
    - **Dependencies**: Task: Persist and reconcile grouped placements; Task: Schedule local date rollover.
  - [ ] **Task: Render and navigate the grouped list**
    - **Description**: Add the Group panel and shared headings, and adapt selection, motion, and actions to occurrence identity.
    - **Acceptance criteria**:
      - [ ] Launch/Docs renders two occurrences; Done sends one action, removes both, and selects the next distinct row.
      - [ ] Moving a selected item preserves or follows its occurrence; removal falls back backward or clears. #21 row, focus, and motion behaviors remain intact.
    - **Dependencies**: Task: Publish authorized group edits and snapshots.
- [ ] **Story: Pin views in the left column**
  - [ ] **Task: Save pins and publish the directory**
    - **Description**: Add the pin boolean to the view patch and receipts, and publish confirmed directory changes without rebuilding membership.
    - **Acceptance criteria**:
      - [ ] Catch up, All, and To do pin settings round-trip; pinning To do does not duplicate its entry.
      - [ ] The directory carries live, distinct counts for inactive views, including pinned views.
    - **Dependencies**: Task: Render and navigate the grouped list.
  - [ ] **Task: Render sidebar pins and switch**
    - **Description**: Add Pin to sidebar in View settings and render directory-backed entries in the shared shell.
    - **Acceptance criteria**:
      - [ ] Pinning Catch up shows its count; unpinning the last eligible entry hides Pinned. To do, Browse all conversations, and view chips stay reachable.
      - [ ] Entry styling, 200–420px resize, registered toggle, and non-resizing overlay match the design spec.
    - **Dependencies**: Task: Save pins and publish the directory.
- [ ] **Story: Work through a fixed triage queue**
  - [ ] **Task: Capture and navigate the fixed queue**
    - **Description**: Implement the client-only queue reducer, capturing distinct refs once and tracking cursor, outcomes, and access withdrawals.
    - **Acceptance criteria**:
      - [ ] A new To do match does not alter current, next, or queue length and appears in the live view on exit if still matching.
      - [ ] Ordinary filter exits do not change the rail, progress, or reachability. J and K follow the original order.
      - [ ] Withdrawal purges the ref and outcome, removes its rail circle, recalculates progress and tally, and advances if current was withdrawn.
    - **Dependencies**: Task: Render sidebar pins and switch.
  - [ ] **Task: Connect triage to previews and decisions**
    - **Description**: Reuse preview, dwell, source links, and attention actions; fence writes to session and scope and keep their receipts out of list Undo.
    - **Acceptance criteria**:
      - [ ] Quick Catch up navigation does not record an open. A post-dwell item leaves Catch up but remains undecided in triage and can be revisited with K.
      - [ ] K revisits an authorized decided item even after it leaves the view. A replacement changes one tally entry; failures and late receipts do not advance incorrectly or add Undo entries.
    - **Dependencies**: Task: Capture and navigate the fixed queue; #20 attention actions.
  - [ ] **Task: Build triage mode and completion UI**
    - **Description**: Compose the shared item panel, rail, and actions; wire the registry, source list selection, focus, and queue-derived progress and completion.
    - **Acceptance criteria**:
      - [ ] T, J/K, registered actions, fixed exit keys, and rebinding work without hard-coded shortcuts.
      - [ ] Escape and the toggle restore focus and the reconciled pre-triage selection, including fallback when it departed. Completion Back, Return, and Escape use the same return path.
      - [ ] Undo after exit never undoes a triage decision; an eligible earlier list action retains ordinary Undo.
      - [ ] Nine full-size circles, reserved overflow counts, no fade, and motion behavior match the design. The one-screen tally accounts for every nonwithdrawn queue item exactly once.
    - **Dependencies**: Task: Connect triage to previews and decisions.
- [ ] **Story: Verify and document the feature**
  - [ ] **Task: Reconcile issue #22 acceptance text**
    - **Description**: After approval, have the issue owner update the conflicting text or post a correction linking the approved spec. Record the issue edit or correction link before implementation review.
    - **Acceptance criteria**:
      - [ ] Issue #22 or its correction names the fixed queue, distinguishes view exits from access withdrawals, and replaces the mid-session Enzo arrival expectation with the service and client expectations in this spec.
    - **Dependencies**: Human approval of this spec.
  - [ ] **Task: Add shared specimens and verify release behavior**
    - **Description**: Add synthetic group, pin, and triage specimens and run the service, client, lab, lint, and accessibility checks in the testing plan.
    - **Acceptance criteria**:
      - [ ] Service and client tests cover Priya and the corrected Enzo scenario with real contract and DOM shapes, including continuity of the fixed queue while the source view updates.
      - [ ] Required width/theme/density checks pass with no new style exceptions and WCAG AA pairings; unavailable suites and outstanding verification are recorded explicitly.
    - **Dependencies**: Task: Publish authorized group edits and snapshots; Task: Build triage mode and completion UI; Task: Reconcile issue #22 acceptance text.
  - [ ] **Task: Record the implementation map**
    - **Description**: Update the code map and relevant agent storage, live, and design documentation in the same changes as their implementation.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` names the group engine and rollover/publication paths, the Mac sidebar and pin settings, and the fixed triage queue, action wiring, and tests.
      - [ ] New shared patterns are documented with lab specimens. Do not edit the views concept.
    - **Dependencies**: Task: Render and navigate the grouped list; Task: Render sidebar pins and switch; Task: Build triage mode and completion UI.
