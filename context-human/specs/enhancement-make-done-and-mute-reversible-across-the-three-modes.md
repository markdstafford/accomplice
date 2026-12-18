---
created: 2026-12-18
last_updated: 2026-12-18
status: complete
issue: 143
specced_by: autocatalyst
---
# Enhancement: Make Done and Mute reversible across the three modes

## Parent feature

[Mark items done or muted](feature-mark-items-done-or-muted.md) defines the recorded choice, scoped undo, and last-opened behavior. This enhancement extends the client behavior shipped in #77. It follows the [attention](../concepts/attention.md), [views](../concepts/views.md#acting-on-items), and [UX](../concepts/ux.md#telling-the-user-what-happened) contracts and clarifies what clearing means in [reading](../concepts/reading.md#correcting-a-decision).

## What

Done and Mute apply as soon as the service accepts them. Where the conversation remains reachable, its active choice is shown as pressed. Choosing the other action replaces it; pressing the current action again undoes that choice in place and may restore an earlier choice. Command-Z reverses recent choices newest first, even after confirmations disappear or the user changes views or modes in the same service session. The list and existing triage mode use this behavior now. The future reading and triage pages get the same action and undo results without new pages in this slice.

## Why

A wrong key or an expired notice should not make a decision permanent. Undo restores the previous choice without pretending the conversation was never opened or forcing it into a view it no longer matches. This behavior supports the recovery view in #146 and the pages in #165; neither is needed to ship this enhancement.

## User stories

- Priya can undo three recent decisions in reverse order after their notices disappear, including after changing views or entering or leaving triage.
- Priya can replace Mute with Done and undo the replacement back to Mute. She can also press the current choice again to undo it without moving on if the conversation remains reachable.
- Curtis can move to the next distinct conversation after acting, without landing on a grouped duplicate or leaving a stale preview when the list empties.
- Curtis can return to the affected conversation on Undo when it is still authorized and reachable. Undo never restores a conversation he has lost access to.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
  A[Choose Done or Mute] --> B{Already the active choice?}
  B -->|No| C[Apply or replace choice]
  B -->|Yes| D[Undo that choice and show the resulting state]
  U[Command-Z or existing Undo control] --> E[Undo the targeted history entry]
  C --> F[Confirm and move on]
  D --> G[Stay if the item is still reachable]
  E --> H[Return to the item if currently reachable]
  F --> I[Use current membership and counts]
  G --> I
  H --> I
```

- **Choice controls.** Show one pressed choice or neither, from the current authorized `activeChoice`, not from suppression alone. A mute remains pressed when a new ask breaks through it. Use the existing Done and Mute labels, shortcut hints, and shared controls. Toggle buttons expose pressed state; menus that show the choice expose the equivalent checked state.
- **Product contract decision: clear the active choice, not the choice history.** This deliberately narrows the current wording in `reading.md`: pressing the same choice again undoes only that action. If Mute replaced Done, pressing Mute again restores Done when still eligible, so Done becomes pressed. With no eligible predecessor, neither control is pressed. Never issue a second undo just to reach no choice. Update the reading contract in the same implementation change, subject to human approval. Carry the same rule into #146's acceptance expectations: the recovery row stays if a restored choice still matches its filter and leaves if the resulting state no longer matches. #143 does not build that view.
- **List selection.** Applying or replacing a choice moves on even if the affected row still matches. From the acted-on occurrence, look forward in the previous order for the next surviving distinct conversation, then backward for the previous one. Skip every other occurrence of the acted-on conversation. If there is no surviving neighbour but new distinct rows are present, select the first such row in the current order. If only the acted-on item remains, keep its occurrence if possible. If the list is empty, clear selection and preview. Repeating the active choice stays on the same occurrence if reachable, falls back to another occurrence of the same conversation, then uses the departure rule if it no longer matches. A failed action does not itself advance selection.
- **Undo in a list.** Use the current filter, not the one at decision time. Return to the acted-on occurrence if it exists in the current view, otherwise to its first current occurrence. If the conversation is absent, leave selection to ordinary reconciliation. Do not switch views, insert a cached row, or override a selection the user made while the request was pending.
- **Confirmation and counts.** Show one `UndoMarker` per confirmed Done/Mute batch: one accepted apply or replacement receipt, not one marker per affected group or occurrence. Anchor it at the first affected on-screen slot, including for an action from the preview. Fill a vacated slot or anchor beside a row that stays without taking away its controls. Use the existing bottom notice if there is no on-screen anchor. Notices expire independently after about five seconds; only the notice for the next Command-Z target shows the shortcut hint. A notice's Undo targets its own choice while eligible. Dismissal and expiry do not prune history. Counts change with committed membership, not marker expiry; neither markers nor grouped duplicates count as items.
- **Page modes.** Keep the existing triage queue, rail, advance, and completion layout. Share Undo there, including at completion, and reuse the existing bottom notice. Undo updates recorded outcomes and returns to the item if it remains in the authorized queue. Repeating a pressed choice updates its outcome without advancing. Reading has no new UI in this slice. Use the [design-system feedback examples](../../context-agent/wiki/design-system.md#feedback) as the visual reference.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `apps/mac/src/app.tsx`, `apps/mac/src/shell/mac-shell.tsx`, `apps/mac/src/live/item-actions.tsx` — own one session action controller and route typed results, keyboard shortcuts, and native menu actions through the active mode.
- `apps/mac/src/live/use-live-view.ts` and its connection-controller wiring — keep observed access barriers across a same-session view switch without carrying over view-local projection or preview state.
- `apps/mac/src/live/occurrences.ts`, `apps/mac/src/live/scratch-list.tsx` — reconcile advance and return against committed occurrences; keep markers, counts, and preview selection consistent.
- `apps/mac/src/live/triage-mode.tsx`, `apps/mac/src/live/triage-session.ts` — consume shared results and update the existing queue cursor and outcomes without rebuilding the queue.
- `packages/ui` — reuse shared controls and `UndoMarker`. Add any new retained-row anchor or pressed/checked rule in the shared component, the design lab, and `context-agent/wiki/design-system.md` together, under ADR-012, ADR-014, and ADR-015. No one-off client styles.
- `context-human/concepts/reading.md` — with human approval, document single-choice undo and its possible restored predecessor. Carry the acceptance example into #146's planning handoff.
- Existing tests listed below — add focused assertions or extend existing cases in place. Update `context-agent/wiki/code-map.md` and record durable session and selection rules in `context-agent/` with implementation.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Existing service contract

Keep the architecture in the parent spec and [ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), and [ADR-010](../adrs/adr-010-client-stack.md). `actions/commands.ts` validates the scope of Done and Mute and every affected part of Undo before commit. `choices/coverage.ts` undoes the target and restores only the coverage superseded by that target. The action record and the `active`, `undone`, `reopened`, and `superseded` states remain authoritative. Confirm the Mute → Done → undo result in the existing split command test before changing the client.

Use `markItemDone` and `muteItem` with the current `scopeVersion`. For **clear**, call `undoAttentionChoice` once with the item's current `activeChoice.actionId`, even if that choice predates the session's stack. For **history undo**, call the same command with the recorded action ID. Do not require the original item to be in the current list or to be the only affected part. The service checks current authorized scope. Use the request target as the undone ID and each returned item's final `activeChoice` as the restored choice, including `null` if a restored Done immediately reopens. Do not infer restoration from a prior client value.

No new route, action kind, table, migration, or change to `prepareActionScope`, `choices/new-asks.ts`, coverage semantics, or last-opened rules. Done and Mute still record a companion open; Undo neither erases it nor records another. Stop and ask if the proofs require any of those changes. New reading or triage pages, layout changes, and the Done & muted recovery view are out of scope. No earlier issue is required; #143 blocks #146 and #165.

#### Shared history and typed results

Own history in memory above list and triage mounts, keyed to the ready service session identity. Keep it through view and mode switches and temporary holdback or resnapshot within that session. The `session:view:generation` binding still fences preview reads, marker placement, and selection effects; it no longer owns history. Drop history, pending work, retries, and feedback on service-session replacement or teardown. Do not persist or reconstruct the stack from the durable action record.

Order confirmed Done/Mute choices newest first by action, not by item key or notice timer. Serialize choice writes and undo through the shared controller, and deduplicate by receipt ID. Keep a known superseded entry **dormant** and ineligible; reactivate it at its original position only when an admitted undo receipt reports that exact ID active again. For example, with Mute A, Done A, then Done B, Command-Z undoes Done B, then Done A and restores Mute A, then undoes Mute A. Do not add pre-session choices to the stack, or add undo or clear as redo entries.

An entry **retired** after a successful undo, `not_found`, `attention_undo_conflict`, withdrawal, or retirement of its scope is terminal for this session's stack. A later receipt naming that ID may update the pressed state but never re-enrolls the retired entry or recreates its notice. In particular, a split can hide a partial supersession from the client. If Undo of the older merged choice returns `attention_undo_conflict`, retire it even if a later undo of the replacing choice makes it active again. The conflict does not distinguish a temporary supersession from a stale target. A fresh press on a currently authorized active choice can still undo it directly. A rejected Command-Z does not silently consume the next entry in the same keystroke.

Expose a client-only discriminated result for accepted `apply`, `clear`, and `undo`. Include the receipt ID, undone action ID for clear or undo, affected item refs with final active choices, and a selection intent (`advance`, `stay`, or `return`) with the originating item and occurrence when known. Do not return a row snapshot for consumers to insert. Deliver an admissible receipt to history even if the initiating surface unmounts; discard surface-local effects if the binding or interaction revision changed. Only the active mode handles the registered Undo action. Keep the shortcut registry, native menu dispatch, text-editing behavior, and overlay exclusions.

#### Projection, focus, and permissions

Use committed live projection for membership and counts. Apply the authorized receipt to the choice affordance where current, then reconcile with fenced row or preview reads. A late receipt must not overwrite a newer admitted value. Capture the origin and occurrence order before dispatch; reconcile at most one advance whether the receipt or stream update arrives first. Keep Catch up's ordinary-open linger, but do not let the companion open from an accepted decision hold an excluded row in the preview. An Undo return intent can wait for the corresponding committed update or refresh, then expires if the item is still absent. A new binding, later navigation, or withdrawal cancels it earlier. Use the existing empty-list focus behavior.

Preserve the access ledger across `LiveView.select` in the same service session. Compare the submission's access barriers with current barriers before applying a receipt or allowing a retry, including for affected refs learned from the response. Observed withdrawal or retirement purges affected history, markers, pending feedback, and return intents. Re-entry does not resurrect them; a new decision against a freshly authorized scope can create a new entry. A filter exit is not a withdrawal. Hold commands when the connection or active surface is not ready. The existing writer and publication checks still authorize the entire undo and receipt if access changes off-view or ahead of the stream. Never display an inadmissible receipt or attempt a partial restore.

Refresh after `attention_undo_conflict` or `attention_scope_changed` before acting on stale state. On a retryable or uncertain failure, use existing failure feedback where still safe. Do not advance or fabricate a result. An ambiguous retry reuses the exact request and receipt identity, never across a changed service session or access barrier. Use existing outcome telemetry; add no logs containing titles, content, or source identifiers.

#### Testing plan and risks

| Proof | Existing PR CI coverage |
| --- | --- |
| **AC1: Three reverse undos after expiry; replacement restoration.** | Extend the item-action case in `apps/mac/src/app.test.tsx` with three decisions, fake-timer expiry, exact reverse targets, and a replacement. In `apps/service/src/conversation-asks.int.test.ts`, reuse `undo after a split returns every affected part, or none when a later replacement wins one`: where it already undoes `bDone`, assert that the returned part has the original Mute action ID and retains the last-opened value from `bDone`. In `choice snapshots, dwell, rollback, durable replay and undo leave an open on a watch item`, tighten the existing Done → Mute → undo assertion to the original Done action ID. No separate service scenario is needed. |
| **AC2: Skip grouped duplicates, clear an empty preview, reject revoked scope.** | Extend `apps/mac/src/live/builtin-views.test.ts` for distinct occurrence ordering and `apps/mac/src/app.test.tsx` for preview clearing, both stream/receipt orders, and withdrawal while a receipt is pending. Reuse the existing split command test's 404 and unchanged-log assertions for no partial service restore. |
| **AC3: No Catch up return without new activity; return after a reaction.** | Reuse `Catch up distinguishes opening from Done, and Undo follows qualifying activity` in `apps/service/src/conversation-asks.int.test.ts` unchanged. It already proves both outcomes with the existing source-reaction path. Keep the existing coverage and activity boundaries in `packages/attention/src/choices/choices.test.ts` and `packages/views/src/views.test.ts`. |
| **Toggle semantics, session fences, and terminal conflicts.** | In the existing Mac item-action and triage cases in `apps/mac/src/app.test.tsx`, return a replacement Mute on a reachable authorized preview backed by the fixture, such as a breakthrough Mute in To do. Assert Mute `aria-pressed` (and checked state where the menu shows it), press Mute again, and assert one undo of that Mute ID, restored Done pressed when the fixture still makes the item reachable, and no explicit advance. Also cover a clear without a predecessor, a pre-session choice, filter changes, view/mode continuity, and a 409 followed by a receipt naming the retired ID that does not re-enroll it. In the existing triage case, replace the expectation that triage is excluded from Undo; check tally and return from completion. Extend `apps/mac/src/live/use-live-view.test.ts` and `apps/mac/src/live/triage-session.test.ts` for access lifetime and fixed queue outcomes. |
| **Live feedback and counts.** | In `apps/mac/src/settings/browser.int.test.ts`, keep the existing marker placement and single-marker checks in all four permutations of `live To do geometry, preview and row actions at $width, $scheme`. Only in `width === 1280 && scheme === 'light'`, assert the committed toolbar count while the marker is still visible and use Command-Z in place of clicking Undo. Reuse the same row-return and marker-removal assertions; the other three permutations keep their existing marker-button Undo path. Leave pressed and checked assertions to `app.test.tsx`; the browser To do row leaves after Done. |

Reuse fixture setup, browser launches, and existing test cases. Do not add sleeps, service restarts, browser permutations, or new suites. Run the existing PR static/unit, browser, and integration checks and `pnpm verify` before reporting implementation done. The main risks are advancing twice when the stream wins the race and letting delayed receipts restore withdrawn state. Test both orderings and the access fence with controlled receipts. Tying history to notice lifetime or a view binding would lose recoverable decisions; reconstructing history from the durable record would widen scope and defeat the session boundary.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Confirm the service and product contracts**
  - [ ] **Task: Verify replacement, access, and Catch up**
    - **Description**: Add exact receipt assertions to the split and choice-snapshot command tests already in `conversation-asks.int.test.ts`. Reuse the existing revocation and Catch up proofs; do not add a service scenario or widen its fixture.
    - **Acceptance criteria**:
      - [ ] The existing split test's undo of `bDone` returns the original Mute action ID and does not alter last open. The existing choice-snapshot test asserts the original Done ID restored by undoing its replacement.
      - [ ] Existing split 404/unchanged-log assertions and both outcomes of the existing Catch up reaction test remain in PR CI.
      - [ ] No command, schema, coverage, new-activity, or `prepareActionScope` change is needed. Stop for input if the existing contract cannot express the required behavior.
    - **Dependencies**: None
  - [ ] **Task: Align the reading contract and recovery expectations**
    - **Description**: After human approval, update `reading.md` in the same implementation change and carry the clarified behavior into #146's acceptance expectations. Do not implement the recovery view.
    - **Acceptance criteria**:
      - [ ] The reading contract says repeating the current choice undoes it once and stays in place where reachable. It gives an example where a predecessor becomes pressed instead of both controls clearing.
      - [ ] The #146 handoff states that a row remains when the restored choice still matches and leaves when the resulting state no longer matches. It does not promise to erase all prior decisions.
    - **Dependencies**: Task: Verify replacement, access, and Catch up
- [ ] **Story: Share one reversible action history**
  - [ ] **Task: Move history and access fences to the service session**
    - **Description**: Separate shared action state from view-local preview and feedback. Wire one controller above list and triage mounts, and preserve same-session access barriers across view switches.
    - **Acceptance criteria**:
      - [ ] Existing Mac tests prove three reverse undos after notice expiry and reactivation of a known dormant predecessor at its original position.
      - [ ] View and mode switches preserve history; replacement clears it and discards old results. Withdrawal during a request cannot recreate history, feedback, or a return intent on re-entry.
      - [ ] A 409 retires the entry permanently, even if a later receipt returns it as active. Neither a conflict nor a denial consumes another entry in the same keystroke. An ambiguous retry reuses its identity only within the original access and session fences.
    - **Dependencies**: Task: Verify replacement, access, and Catch up
  - [ ] **Task: Route toggles and Undo through typed results**
    - **Description**: Use existing routes for apply, replace, clear, and history undo. Return receipt-derived choices and selection intents to the active mode through the existing shortcut and native menu wiring.
    - **Acceptance criteria**:
      - [ ] `app.test.tsx` proves that pressing active Mute over Done sends one undo for Mute, uses the returned Done as the pressed state when reachable, and does not explicitly advance. Accessible pressed and applicable checked assertions live in this Mac test, not Chromium. Clearing without a predecessor leaves neither pressed; a pre-session choice can be cleared.
      - [ ] Existing triage uses shared Undo, updates its tally, and returns to an authorized queued item from completion. Text editing keeps native Undo. No reading or triage page is built.
    - **Dependencies**: Task: Move history and access fences to the service session; Task: Align the reading contract and recovery expectations
- [ ] **Story: Keep list movement and feedback predictable**
  - [ ] **Task: Reconcile list selection with the current projection**
    - **Description**: Extend `occurrences.ts` and `scratch-list.tsx` to apply advance and return against committed occurrences using the original order and interaction fence.
    - **Acceptance criteria**:
      - [ ] Existing Mac tests prove next distinct then previous, grouped duplicate skipping, and preview clearing when the last row leaves. Advance occurs once in both receipt/stream orders.
      - [ ] Undo returns to a reachable occurrence under current filters, not a revoked or filtered-out row. Navigation or a settled nonmatch cancels a delayed return. An accepted Done does not linger as an ordinary Catch up open.
    - **Dependencies**: Task: Route toggles and Undo through typed results
  - [ ] **Task: Verify shared feedback and live counts in CI**
    - **Description**: Reuse `UndoMarker`, the existing notice, and shared controls. Extend only the 1280 px light Chromium permutation with new toolbar-count and Command-Z coverage, and document durable wiring and any new shared UI rule.
    - **Acceptance criteria**:
      - [ ] One marker appears per accepted decision batch at the first visible affected slot with off-screen fallback. Only the next Undo target shows the shortcut hint. Expiry does not change counts or history.
      - [ ] All four existing Chromium permutations retain marker placement and single-marker coverage. Only `width === 1280 && scheme === 'light'` checks the committed toolbar count before expiry and uses Command-Z instead of clicking Undo. The other three still click Undo. No pressed-state browser fixture is added.
      - [ ] Any new UI rule appears in the UI library, design lab, and design-system wiki together. Existing PR CI groups cover the regressions without new suites, browser launches, or fixed waits. The code map describes the session owner and mode consumers.
    - **Dependencies**: Task: Reconcile list selection with the current projection
