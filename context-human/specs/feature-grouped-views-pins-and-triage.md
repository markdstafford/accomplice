---
created: 2026-12-03
last_updated: 2026-12-03
status: draft
issue: 22
specced_by: autocatalyst
---
# Grouped views, sidebar pins, and triage

## What

Users can group a view by one property, pin their most-used views to the sidebar, and work through any view one item at a time in triage. A conversation can appear under several headings without becoming several items. To do is always in the sidebar, and pinned views show their live counts.

Triage works through a live queue without replacing the item the user is reading. Users can decide, move on without deciding, or go back to a reachable item and change a decision. The session ends with a tally and one way back to the view.

## Why

Priya needs to see conversations in the context of each project they affect without counting or clearing the same work twice. Enzo needs to work through decisions without rescanning a changing list or missing work that arrives while he is reading. Pinning keeps frequently used views close without creating another list of conversations to maintain.

## Personas

- **Priya: product manager** — Uses topic groups to review conversations spanning several projects and pins Catch up for daily reading.
- **Enzo: engineering manager** — Works through To do in short sessions while new requests for his input keep arriving.

## Narratives

### Priya reviews launch and docs

Priya opens All and selects Topics in View settings → Group. A rollout conversation appears under both Launch and Docs. Each heading counts the conversation once, and the All count includes it only once.

Priya marks it done from Launch. Both occurrences leave, and selection moves to the next distinct conversation rather than jumping to the duplicate under Docs. Later she pins Catch up. It appears with its count below To do, and she can still find it among the view chips.

### Enzo works through To do

Enzo starts triage in To do. Halfway through the session a new input item arrives that would sort ahead of the item he is reading. His item stays on screen. When he marks it done, the new input is next.

Enzo presses J to leave a request undecided until he has more information. It still counts in To do. At the end he sees “1 left undecided” and the decision tally. He presses Return on Back to To do and returns to the live list.

## User stories

**Priya reviews launch and docs**

- Priya can set or clear one grouping property and hide headings with no rows.
- Priya can distinguish confirmed-empty values from values that are not yet known.
- Priya can act once on a conversation from any occurrence and continue at the next distinct row.
- Priya can pin or unpin a view without losing access to it through the view chips.

**Enzo works through To do**

- Enzo can enter, navigate, act, and exit triage from the keyboard.
- Enzo can see new work at its sorted place without losing the item he is reading.
- Enzo can move without deciding or go back and replace a decision without Undo.
- Enzo can tell what he decided and what he left undecided, then return to the same view.

## Goals

- Service and client tests reproduce the Launch/Docs duplicate, a single Done action, and selection of the next distinct item.
- Pinning Catch up updates the sidebar from the live directory; To do appears once and view chips stay available whether or not their views are pinned.
- An input arrival that sorts before current is offered immediately after it when the arrival is first among unpresented items.
- Tests verify quick and post-dwell navigation in Catch up, access withdrawal, decision replacement, both completion states, and selection and Undo behavior on return.
- Browser checks cover both themes, both densities, and widths of 1280, 900, 680, and 360px, with WCAG AA contrast and an automated accessibility check.

## Non-goals

- Expanding pins into a second list of items.
- Creating, editing, or deleting user-built views as a feature. Group and Pin use the saved-view model, not a hard-coded list of view names.
- Views over new item kinds, conditional coloring, new density or preview-placement settings, or changes to what Done and Mute mean.
- Shared or persisted triage sessions, Undo for triage decisions, a second pass, or suggestions for another view from the completion screen.
- Compatibility shims for deployed clients; there are no deployed clients or users. Keep existing authorization, replay, and data-migration guarantees.

## Design spec

Use [UX](../concepts/ux.md), the [design system](../../context-agent/wiki/design-system.md) (The shell, View settings menu, Triage, Keyboard), and the [UI standard](../../context-agent/standards/ui.md).

**Decision for review:** Issue #22’s main acceptance criteria and Enzo outcome require a live queue: new matches join during the session and nonmatches leave remaining work. This reverses the November 30, 2026 fixed-queue decision in the [views concept](../concepts/views.md), including its rule that new matches wait until triage ends and its earlier Enzo example. Approval of this spec includes that reversal. Separately, the December 2 design criteria govern no Undo, the single tally screen instead of “All caught up,” the nine-circle rail, and pins that do not expand. Track reconciliation of the human-owned concept text separately; do not edit it without approval.

### User flow

```mermaid
flowchart TD
    A[Open a view] --> B[View settings]
    B --> C[Set one Group property or None]
    B --> D[Toggle Pin to sidebar]
    C --> E[Work in the live list]
    D --> E
    A --> F[Start triage]
    F --> G{An item to present?}
    G -- Yes --> H[Read one item]
    H -- Done or Mute saves --> G
    H -- J moves forward --> G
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

- A pressed-state toolbar toggle starts triage on any ready view. Show “Triage” with the view name as a tag, hide the left column, and remove the app settings button. From an active item, Escape or the toggle returns to the source view. Every exit restores focus to the toolbar trigger when available and restores the source list’s own reconciled selection, not the last triage item.
- Place the item in a centered column up to 720px on a sunken panel. Show progress at the top right, such as “3 of 7.” Place the rail 8px to the left of the item: 16px circles, with a check for done, a gray mark for muted, an empty ring for undecided, and an outer ring for the current item. Do not show row titles in the rail; use app tooltips for authorized titles. Provide accessible position and status text independent of glyphs and color.
- Show at most nine full-size circles. Center the current circle when there are at least four entries on each side; clamp the window at the ends. Clip cleanly without a fade. Reserve space above and below for muted `+N` labels, shown only where entries are hidden. A one-item move that shifts the window slides the rail one step using shared motion tokens; Reduce Motion changes it without animation. At narrow widths keep the rail and progress readable and let buttons wrap without horizontal scrolling.
- Under the item show **Done**, **Mute**, and **Open in source** with key caps. Use registered defaults E, M, V and J/K for next/previous. Activate Triage in the registry with default T and remove “Coming later.” Dispatch and hints use confirmed bindings; Escape and Return use the registry’s fixed-key conventions. There is no Skip or Undo control and no list Undo dispatch inside triage. Open in source does not advance the queue by itself. Item transitions use the user’s motion style and speed and honor Reduce Motion.
- Save a decision at once and advance after confirmation. On failure, keep the decision and position unchanged, show the existing action error treatment, and allow retry. Show completion centered on the same sunken panel. Use a green mark with “<view> is clear” when no presented items were left undecided, including an initially empty queue. Otherwise show “N left undecided” without the mark. The tally reads “D done · M muted” and adds “· N not decided” when N is nonzero. It reports session outcomes, not the current view count or the size of the navigable rail. The only exit offered on the completion panel is **Back to <view>**; Return and Escape activate it. No arrivals reopen a finished session.

### Visual references

Use the shell and triage layouts linked above, with the nine-circle and completion rules in this spec taking precedence. In the design lab, show a two-topic list with selection and pending/empty headings, the left column with and without pins, and triage with a long rail, both completion states, and a narrow action row. Use synthetic data and the same library components as the app. Add any missing pattern to `@accomplice/ui`, the lab, and `design-system.md` together. No one-off client styles or new ADR-014 exceptions.

## Tech spec

### Introduction and overview

Build on [#21 live views](feature-live-views.md) and [#20 attention actions](feature-mark-items-done-or-muted.md), using the [Properties](feature-properties-core.md) and [Topics](feature-personal-topics.md) contracts. Reuse #49 shell behavior, #5/#50 motion, and #52 shortcuts. SQLite and the writer own saved views and projections ([ADR-004](../adrs/adr-004-persistence.md)); REST and SSE retain snapshot, marker, and authorization guarantees ([ADR-005](../adrs/adr-005-api-and-live-updates.md)). Use durable jobs ([ADR-009](../adrs/adr-009-background-work.md)) and local interaction state ([ADR-010](../adrs/adr-010-client-stack.md), [technical overview](../spec.md)).

An **item** is a stable kind and ID. An **occurrence** is an item’s placement in a specific group or the flat list. **Remaining** means matching items not yet presented this session. **History** means presented items that can be revisited under the rules below; it is not view membership. A session **outcome** records whether a presented item was decided and what its latest confirmed session decision was. At a settled marker, applying the live edits and reading a fresh snapshot must yield the same unique item order, group order, occurrences, and view counts.

### System design and architecture

```mermaid
flowchart LR
    P[Properties and Attention read ports] --> W[Service SQLite writer and view jobs]
    W --> D[(Definitions, placements, and change log)]
    D --> H[Fastify authorized reads and SSE]
    H --> S[Contract and SDK]
    S --> M[Mac view cache and local list or triage state]
    M -->|Settings and attention actions| H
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
    HTTP-->>Mac: Publish directory and grouped edit at committed position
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
| Date | Today, Yesterday, Earlier this week, Last week, Earlier this month, Older. Use local calendar boundaries in the saved IANA zone, with Monday as the week start. Check buckets in order so yesterday takes precedence across week or month boundaries. For shipped historical timestamps, clock-skewed future values stay in the newest bucket until the clock catches up. |
| Number | Ordered, named ranges declared by the property owner, with inclusive lower and exclusive upper bounds. Validate that ranges cover the value domain without gaps or overlaps. For message count use fewer than 10, 10–49, and 50 or more. A number without range metadata is not offered for grouping. |
| Flag | True, then false. |
| Text or structured | Unsupported; reject on the service and exclude from the picker. |

After value groups, add **Empty** for confirmed-empty values and **Not yet known** last for pending or stale-unusable values. Use stale values only while usable and authorized. Reference groups require a readable target and label. If a permitted property read cannot resolve all targets, retain only proven memberships and give the item one Not yet known occurrence for the unresolved portion; never reuse an old target or name. Show the two special buckets only when occupied. With Hide empty groups off, include zero-row buckets from finite definition sets (choice, labels, date, number, flag); never enumerate unused reference targets.

Store the user’s IANA zone at `ui.timeZone` through the existing config API. Validate and normalize it on the service; use UTC until reported. The Mac supplies its OS zone if the setting is absent and reports OS-zone changes it observes; opening another client does not continually overwrite the setting. A zone commit invalidates date-grouped views and replaces the scheduled boundary. Schedule one durable keyed job per owner with date-grouped views for the next local day boundary, which also covers week and month changes. Recompute using the actual current local date on execution or startup; do not replay missed midnights. Re-read zone, date-view set, and revisions before commit. Enqueue the next boundary in the same transaction; do not reschedule when no date grouping remains. Use calendar arithmetic across daylight-saving changes and the existing bounded projection drain, not a 24-hour timer or scans of unrelated views on the write path.

#### Storage and live publication

- Keep `views.definition_json` and `view_membership` from #21. Add optional `hideEmptyGroups` with effective default `true`; reuse `group` and `pinned`. Distinct row ordinals and unread bits in `view_membership` remain the source of view totals. Use existing config rows for the time zone.
- Add derived `view_groups(view_id, group_id, ordinal)` with primary key `(view_id, group_id)`, unique `(view_id, ordinal)`, nonnegative ordinal, and cascading view foreign key. Add `view_group_membership(view_id, group_id, item_kind, item_id)` with all columns in the primary key and cascading composite foreign keys to `view_groups` and `view_membership`. Index `(view_id, item_kind, item_id)` for reverse lookup. Persist opaque identities and placements, not rendered labels. Resolve labels under current publication permission. Use a forward Drizzle migration, mark projections dirty, and rebuild from saved definitions; preserve existing sort, filter, and pin values. No triage schema.
- Commit distinct order, group placements, and identifier-only change-log obligations under the same settled projection fence. Property updates, topic/participant/place renames or visibility changes, settings, and date rollover invalidate affected group placements even when distinct membership does not change. Use owner ports for invalidation and a bounded fallback rebuild if a precise affected set is unavailable.
- A built-in snapshot retains unique `items` in view order and adds `groups`: ordered `{ id, label, count, items: ItemRef[] }` records with row references into `items`. Omit `groups` when ungrouped; `[]` is an empty grouped projection. A typed `view-groups` SSE edit has `position`, `viewId`, final `order: GroupId[] | null` (`null` means grouping off), and replacement records for new or changed groups. Omission from `order` removes a group. Replacement row refs express occurrences entering, leaving or moving, including several groups changing for one item. Distinct item edits retain #21’s frames. Apply group and distinct edits for a projection change together before updating visible rows, counts, selection, or triage. Deduplicate by stable position/frame identity and advance the resume marker only after applying the complete change. Use safe snapshot fallback for edits over the publication budget, not partial groups or reconstructed historical labels.
- Follow the [live stream rules](../../context-agent/wiki/live-stream.md) and the existing publication permit. On withdrawal, remove affected content and placements before ordinary replay. If a grouping label or ref cannot be proven readable, invalidate affected cached groups and re-read before painting. On resume, an unverifiable or inconsistent edit requests a fresh snapshot. Preserve the dev scratch stream’s separate behavior; do not add legacy-client negotiation.

#### API contract changes

| Route | Contract and validation |
| --- | --- |
| `PATCH /v1/views/:viewId` | Add optional `group: PropertyName \| null`, `hideEmptyGroups: boolean`, and `pinned: boolean` to current fields. Omitted fields stay unchanged; `group: null` clears grouping but preserves the hide preference. Require a nonempty strict patch and validate group against the saved view’s catalog. Return `200 ViewDefinition`, `400 invalid_request` for invalid patches, `404 not_found` for missing or non-owned views, and existing authorization, key-conflict, and storage errors. Reuse installation-scoped receipts. Do not change To do’s filter. |
| `GET /v1/views`, `GET /v1/views/:viewId/snapshot`, `GET /v1/stream` | Add `groupable` per catalog capability and return the extended saved definition through the directory. Add group payloads above to snapshots and built-in SSE, retaining existing authorization and failures. Pin-only writes publish the directory without recomputing placements. Use the directory for live counts even when the pinned view is not active. |
| `PUT /v1/config/ui/timeZone` | Use the existing `{ value }` config request with an IANA zone string and return the config record on success. Invalid values return `400 invalid_config` without a write or job. Keep existing authorization, receipt, and storage errors. Read the saved value through the normal config read. |

The current preview endpoint checks view ownership and item visibility, not membership in the view. Reuse it for triage history and obtain a fresh scope version for replacement actions. No new attention action endpoint or view-creation API is needed.

#### Occurrence selection and return from triage

Flatten visible groups and their rows in display order, excluding headings. Keep both selected occurrence ID and item ref. For live edits, keep the occurrence if it survives. If it disappears and the item still matches, follow its first visible occurrence in the new order. If the item leaves, or a successful list action advances selection even though the item still matches, walk the old flattened order forward from the selected occurrence and then backward. Use the first surviving candidate, skipping every occurrence of the acted-on or leaving item. Find a candidate by item ref if its exact occurrence moved to another group. If none survives, clear selection and preview. Keep #21’s ordinary list dwell exception while its selected Catch up preview is visible, but never retain an occurrence after access loss. A list action’s receipt and live removal advance selection only once. Actions target item refs, not occurrence IDs.

When entering triage, keep the source list’s selection separate from triage’s cursor. Reconcile that selection through admitted changes using the same occurrence rules while the list is hidden; hidden selection does not run list preview dwell or retain opened-only rows. A triage decision affects the hidden selection only through live membership changes, not an explicit list advance. All exits restore the resulting selection in the current live list. For example, if the selected occurrence survives, it is still selected on return; if its item left, restore the next or previous surviving distinct row, or no selection. If no selection existed on entry, do not create one from the triage cursor. Toolbar focus on exit is independent of row selection.

Triage writes still record normal #20 attention actions, but no triage receipt, including a late receipt after exit, enters the list’s Undo stack or renders an Undo marker there. After exit, Undo can address only an earlier, still-valid list action, never a triage action. Do not carry a superseded list Undo target forward as a way to revert the triage decision.

#### Triage session state

1. Start from the ready, unique order of the active view, ignoring grouping. Hold current ref, visit order, per-item outcomes, and remaining work in Mac memory, bound to the source view and connection identity. Do not store preview content as history. Exiting, reloading, or switching service/account discards the session.
2. Reconcile remaining from the latest admitted unique order minus presented items. Matches arriving or returning before their first presentation enter at their current sort position, even ahead of current. Nonmatches leave remaining immediately. At the frontier, advancing presents the first remaining item, not the first one after an old cursor position. K rewinds through reachable history; J traverses that visited portion before returning to the frontier. K at the first reachable item does nothing.
3. An ordinary filter exit never replaces current. Counts follow the filter immediately. Once the user moves off a nonmatching item with no saved triage decision, remove it from the rail and reachable history; K cannot reopen it while it remains out of the filter. Keep its undecided outcome in the tally. Matching visited items and authorized items with confirmed session decisions remain reachable. This lets K revisit a Done or Muted item even if that decision removed it from the view. A presented item that later matches again can rejoin reachable history in visit order but is not offered as new work. Access withdrawal is different: purge the ref, preview, title, history, and tally contribution at once, and advance if it was current. Never transfer a ref or decision based on a title or speculative merge.
4. Reuse visible-preview dwell, Open in source, and receipt-based Attention operations. J/K before dwell commits no open; after a confirmed dwell, Catch up follows the resulting open immediately while current stays visible. A skipped To do item still needing input stays in the view and counts. Record Done or Mute in the session only on confirmation. Bind intents to session, item, and scope version; suppress repeat submissions and reuse the original key for a retry. Late receipts never advance a replacement item or revive a withdrawn one. Refresh scope before replacing a decision and use a new action identity for the new decision. J/K alone never clears an existing decision. Refresh or follow withdrawal rules on scope failure.
5. Compose the rail from reachable history, current, and remaining without duplicates. Progress is the current item’s one-based position and the rail’s full length before windowing. On advancing past the last reachable item when nothing remains, tally each presented, nonwithdrawn item once by latest confirmed decision or as undecided. Do not count unpresented items dropped by the filter. A replacement moves an entry between outcomes. A withdrawal of the final item ends a reconciled session; do not finish from loading, disconnected, or unreconciled state. The completion tally stops taking new outcomes; a later withdrawal still removes its contribution without reopening the queue.

**Worked example:** Catch up starts with A and B. Enzo lets A’s dwell record an open, then presses J without deciding. A leaves Catch up and stays off the rail after the move. B shows “1 of 1”; K does nothing while A does not match. Enzo marks B Done. The single completion screen says “1 left undecided” and “1 done · 0 muted · 1 not decided.” The rail tracks what Enzo can navigate now; the tally tracks what he presented and decided during this session. The difference is intentional and does not offer a second pass.

### Security, privacy, and compliance

Keep installation authorization and owner checks on every read and write. Do not publish reference labels or counts derived from inaccessible items. Withdrawals reach triage preview and history even off-view. On reconnect, withhold content until reconciliation and revalidate off-view history via authorized preview reads before exposing titles or enabling actions. On 404 discard the item rather than painting cached content. Render names as text and reuse vetted source-link handling. Do not log messages, names, topic labels, tokens, or session history. Use invented records for tests and lab specimens.

### Observability

Use existing job and live diagnostics for boundary scheduling lag, projection duration, numbers of groups and occurrences processed, and resnapshot reason. Record failures in worker attempt logs with safe identifiers and error codes. Surface overdue or dead boundary work through existing background service health. No triage analytics or new monitoring stack.

### Testing plan

- **Unit and contract:** Cover all grouping kinds, boundaries, equal-name refs, stale/pending/empty values including pending topics, range edges, group/row orders, and distinct counts. Freeze the clock for midnight, week/month overlap, daylight-saving transitions, zone edits, and restart after a missed boundary. Exercise group edit deduplication, occurrence selection and fallback, live triage additions/removals, dwell, withdrawal, receipt races, replacement, and empty/clear/undecided completion. Add the A/B post-dwell example as a regression for rail length, K reachability, and the exact undecided tally.
- **Service integration:** Extend `apps/service/src/views.int.test.ts` and contract/SDK fixtures. Verify Group set/clear and validation, Pin for each shipped view, distinct counts, rename and rollover, removal of all occurrences by one action, and equivalence to a permitted fresh snapshot after resume. Test withdrawal of grouping evidence and preview authorization when revisiting an item outside the filter. Run `cd apps/service && pnpm exec vitest run --config ../../vitest.config.ts --project=integration` before implementation handback if possible. Use the built-service and loopback instructions in [commands](../../context-agent/wiki/commands.md) when needed; injected tests do not substitute for that suite.
- **Client and lab browser:** Use the production Mac fixture and the lab browser suite. Verify Priya and Enzo’s scenarios, save failure handling, sidebar geometry, rebinding and focus, the nine-circle rail and overflow counts, reduced motion, and both end states with one exit. In Catch up, assert that a post-dwell skip shrinks the rail and cannot be reached by K but still counts as undecided at completion. Test Escape and toolbar toggle exits with the original selection surviving and with it departing while triage is open; assert the reconciled row and restored toolbar focus, not the last triage item. Test Return and Escape from completion and verify that `⌘Z` after leaving does not undo a triage decision; ordinary eligible list Undo still works. Check the required widths, themes and densities, WCAG AA pairings, style lint, and automated accessibility. Use role/name or scoped locators verified against the actual DOM, including Radix overlays. Report each suite not run and why; use a capable runner for missing integration or browser evidence. No tests were run in this spec-only step.

### Alternatives considered

- **Group on the client:** Avoids a derived projection but duplicates property visibility and order rules and invites count or replay drift. Use the service’s settled projection.
- **Freeze the triage queue:** Simplifies navigation but misses new work in issue #22’s Enzo scenario. Keep unpresented work live and distinguish it from revisit history and the session tally.

### Risks

- One ref can have many occurrences. Keep item totals separate, bound edits with the publication budget, and verify incremental output against a fresh snapshot.
- Dwell, action receipts, and live changes can arrive out of order. Test both receipt/frame orderings and fence side effects to the active session, item, and scope.
- Sleep and zone changes can leave date labels stale. Recover from the current clock and committed zone, not the last timer tick.

## Task list

Land grouping end to end before pins and triage. These tasks describe work after approval; they do not authorize implementation.

- [ ] **Story: Group views without duplicating items**
  - [ ] **Task: Compute groups from property definitions**
    - **Description**: Add range metadata, catalog capabilities, and pure grouping in `packages/views/src/grouping.ts`.
    - **Acceptance criteria**:
      - [ ] Unit tests cover supported kinds, range boundaries, rejected kinds, stable equal-name ordering, and multiple occurrences that keep the view order within each group.
      - [ ] Confirmed-empty values, pending topics, stale unusable values, and zero-row headings follow the grouping rules.
    - **Dependencies**: #21 live views; #6 Properties; #17 Topics.
  - [ ] **Task: Persist and reconcile grouped placements**
    - **Description**: Migrate derived placement tables, implement Group PATCH, and reconcile group changes through the writer and owner ports.
    - **Acceptance criteria**:
      - [ ] Group can be set and cleared and the hide preference saved; invalid properties do not change saved state.
      - [ ] Rename and property changes settle groups without changing distinct membership or totals unless the filter changes.
    - **Dependencies**: Task: Compute groups from property definitions.
  - [ ] **Task: Schedule local date rollover**
    - **Description**: Register the zone setting and its Mac report path, and add the fenced boundary job and recovery path.
    - **Acceptance criteria**:
      - [ ] A valid zone edit and local-midnight tick move rows without item writes; an invalid zone does neither.
      - [ ] Fake-clock tests cover week/month boundaries, daylight saving, zone changes, and wake/restart after missed ticks.
    - **Dependencies**: Task: Persist and reconcile grouped placements.
  - [ ] **Task: Publish authorized group edits and snapshots**
    - **Description**: Extend typed live payloads, SDK, and the Mac reducer to apply coherent group and item edits.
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
- [ ] **Story: Work through a live triage session**
  - [ ] **Task: Reconcile triage queue and visit history**
    - **Description**: Implement a client-only reducer for current, reachable history, remaining order, and session outcomes.
    - **Acceptance criteria**:
      - [ ] A new item sorting before current is offered next at the frontier; nonmatches leave remaining immediately and ordinary updates do not replace current.
      - [ ] Withdrawal purges current or historical content and outcome; tests cover rewinding, duplicate suppression, and reconnect.
      - [ ] With Catch up A and B, after A’s post-dwell skip B shows “1 of 1,” K cannot revisit A, and deciding B yields the specified one-undecided tally.
    - **Dependencies**: Task: Render sidebar pins and switch.
  - [ ] **Task: Connect triage to previews and decisions**
    - **Description**: Reuse preview, dwell, source link, and attention action paths, fencing them to the session and keeping their receipts out of list Undo.
    - **Acceptance criteria**:
      - [ ] Quick and post-dwell Catch up skips and a To do skip give the specified membership and counts.
      - [ ] K can revisit an authorized decision outside the filter; a confirmed new decision replaces it. Failed writes and late receipts do not advance incorrectly or add list Undo entries.
    - **Dependencies**: Task: Reconcile triage queue and visit history; #20 attention actions.
  - [ ] **Task: Build triage mode and completion UI**
    - **Description**: Compose the shared item panel, rail and actions; wire mode, registry, focus, source selection, and completion.
    - **Acceptance criteria**:
      - [ ] T, J/K, registered actions, fixed exit keys, and rebinding work without hard-coded shortcuts.
      - [ ] Escape and the toolbar toggle restore focus and the reconciled pre-triage selection, including fallback when it departed. Completion Back, Return, and Escape use the same return path.
      - [ ] Undo after exit never undoes a triage decision; an eligible earlier list action retains ordinary Undo.
      - [ ] Nine full-size circles, reserved overflow counts, no fade, shared and reduced motion, and both single-exit tally states match the design spec.
    - **Dependencies**: Task: Connect triage to previews and decisions.
- [ ] **Story: Verify and document the feature**
  - [ ] **Task: Add shared specimens and verify release behavior**
    - **Description**: Add synthetic group, pin, and triage specimens and run the service, client, lab, lint, and accessibility checks in the testing plan.
    - **Acceptance criteria**:
      - [ ] Service and client tests reproduce Priya and Enzo’s outcomes with real contract and DOM shapes.
      - [ ] Required width/theme/density checks pass with no new style exceptions and WCAG AA pairings; unavailable suites and outstanding verification are recorded explicitly.
    - **Dependencies**: Task: Publish authorized group edits and snapshots; Task: Build triage mode and completion UI.
  - [ ] **Task: Record the implementation map and concept follow-up**
    - **Description**: Update the code map and relevant agent storage, live, and design documentation in the same changes as their implementation. Track required human-owned concept reconciliation separately.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` names the group engine and rollover/publication paths, the Mac sidebar and pin settings, and the triage reducer, action wiring, and tests.
      - [ ] New shared patterns are documented with lab specimens.
      - [ ] The follow-up identifies the November 30 fixed-queue decision, rules and Enzo example to reconcile, plus the old pin expansion and open completion guidance. No human-owned concept is edited without approval.
    - **Dependencies**: Task: Render and navigate the grouped list; Task: Render sidebar pins and switch; Task: Build triage mode and completion UI.
