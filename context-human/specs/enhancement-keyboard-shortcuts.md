---
created: 2026-12-01
last_updated: 2026-12-02
status: complete
issue: 52
specced_by: autocatalyst
---
# Enhancement: Keyboard shortcuts

## Parent feature

[Open the Mac client and render a live view](feature-mac-client-live-view.md) owns list selection, the native Settings entry, and service-backed client preferences. This enhancement replaces the Keyboard placeholder in [#51, Settings as a page](enhancement-settings-page.md), builds on the [Mac app shell](enhancement-mac-app-shell.md), and reuses [#48, Shared component baseline](enhancement-shared-component-baseline.md). Both issue dependencies are present on the source branch. The [UX Keyboard contract](../concepts/ux.md#keyboard) and [design-system Keyboard section](../../context-agent/wiki/design-system.md#keyboard) define the behavior and defaults.

## What

Open a searchable shortcuts sheet with `?`, or go to Settings › Keyboard to record, disable, or reset a shortcut. When a proposed binding overlaps another one, see what already uses it and decide before anything changes. Once a change saves, the app uses and displays the new binding without a restart. Escape, Return, and the arrow keys keep their existing behavior.

## Why

People should be able to learn shortcuts where they work, tune them to their habits, and trust that the displayed key is the one that works. Saving bindings with the user's other preferences means they do not have to set them up again after a restart or when another client reads the same service settings.

## User stories

- A keyboard-first reader can search for an action and see its current binding, including any fixed keys.
- A user can record a binding and see the confirmed change in the sheet, menus, tooltips, and Settings without restarting.
- A user can remove one alternative, resolve a conflict without losing unrelated alternatives, or restore one or all shipped bindings.
- A returning user can use saved shortcuts after a restart without losing the default list navigation behavior.

## Design changes

*(Delta on the Mac shell, shared components, and Settings page.)*

### Find a shortcut

```mermaid
flowchart TD
  A[App or Settings, outside editing and overlays] -->|Current sheet binding| B[Shortcuts dialog]
  C[Help menu: Keyboard shortcuts] --> B
  B --> D[Search grouped actions or bindings]
  D -->|Close or Escape| E[Restore focus to the invoker or current heading]
  D -->|Keyboard settings| F[Open Settings: Keyboard and focus its heading]
```

Use the shared Radix dialog, text field, key caps, and scoped overlay target. Focus Search on open. Filter case-insensitively by action name, group, displayed key glyphs, and spoken key names. Keep group and row order stable, hide empty groups while filtering, and show “No matching shortcuts” when nothing matches.

The sheet is read-only. **Keyboard settings** goes directly to Keyboard without starting a Sources visit. Ordinary Settings entry still opens Sources; repeating it while Settings is open leaves the current section alone. Closing a sheet opened over Settings returns to that section. Going to Keyboard from that sheet preserves the original return-to-app target. Keep **Keyboard shortcuts** in the native Help menu even if its binding is disabled.

### Change or restore a binding

```mermaid
flowchart TD
  A[Settings: Keyboard] -->|Select a binding| B[Edit and record a draft]
  A -->|Reset one| C[Check proposed binding]
  B -->|Save valid draft| C
  B -->|Cancel or Escape| A
  C -->|No conflict| E[Save one complete shortcut map]
  C -->|Assignable conflict| D[Name affected actions: Use here or Cancel]
  D -->|Use here| E
  D -->|Cancel| H[Return without saving; keep a recorded draft]
  A -->|Confirm Reset all| E
  E -->|Confirmed| F[Apply everywhere and show Saved]
  E -->|Failed or unconfirmed| G[Keep confirmed bindings and offer recovery]
```

- Use the existing Settings layout and feedback patterns. Group actions by **Navigate**, **Item actions**, and **App**, with fixed controls separately labeled. Mark changed bindings with an accent tint and a text cue. Show **Reset** on changed rows and **Reset all** when there is something to restore. Label keys **Fixed** or **Reserved** as appropriate and actions with no handler **Coming later**; editing those actions does not enable them. Show **Not assigned** when an action has neither fixed nor editable alternatives.
- Open a recorder dialog from an editable binding. Seed the draft with its current editable alternatives. Use a focused capture control to replace a stroke, and explicit controls to add a second step for navigation or add another alternative. Give every editable alternative its own **Remove** button with an accessible name that identifies the alternative. Keep the remaining alternatives in order. After removal, focus the next alternative's Remove button, the previous one if there is no next one, or **Add alternative** if none remain. Removing the last editable alternative or choosing **Disable shortcut** leaves an empty draft; neither removes a fixed key or takes effect before Save and service confirmation.
- Show the captured keys before Save. Keep Tab and Shift+Tab for focus traversal, Escape for Cancel, and Return for ordinary control activation. An unsupported key leaves the draft intact and explains what is not supported, including “Option combinations aren’t supported” for Option. Return focus to the invoking row on close, or the Settings heading if the row is no longer focusable.
- A conflict names each affected action and the alternatives it will lose. **Use here** removes only overlapping editable alternatives and saves the result in one write. **Cancel** leaves all bindings unchanged and preserves a recorded draft for revision. Fixed and reserved keys cannot be taken from their owners. **Reset** proposes that row's shipped binding and follows the same conflict rules. **Reset all** confirms once and restores the entire shipped set together.
- Keep dispatch and hints on the last confirmed map while saving. Announce **Saved** beside the changed control or at Reset all. On failure explain which shortcuts remain in use and show Retry or reload as appropriate. For a section-wide outage show a single notice and disable editing. The sheet remains readable with the last confirmed shortcuts, or defaults when none have been confirmed.

### Scope and defaults

| Group | Action and shipped binding | What runs in this enhancement |
| --- | --- | --- |
| Navigate | Next item `J` or Down; previous item `K` or Up | Move only in the focused, nonempty live list. Arrows remain fixed even if J or K changes. |
| Navigate | Toggle Views `[`; toggle preview `]` | Reuse the Views toggle. Add an explicit, mouse-accessible preview toggle using the existing layout. Start shown, retain the last preview width and selection, and do not animate rows on toggle. If hiding removes focused preview content or the divider, focus the list or app heading. A narrow window still stacks a visible preview; width alone never hides it. |
| Navigate | View settings `.` | Listed as Coming later. |
| Item actions | Done `E`; mute `M`; open in source `V`; ask about this `A`; triage `T`; undo `⌘Z` | Show the planned defaults without attaching scratch mutations or opening unfinished screens. Native text undo remains independent. None of these actions accepts sequences. |
| Item actions | Snooze `S` | Reserved, not dispatched or editable. |
| App | Chat `⌘J`; search or ask `⌘K` | Listed as Coming later. |
| App | Settings `⌘,`; shortcuts `?` | Run the existing Settings entry and the new sheet entry. |
| Fixed controls | Escape, Return, Up, Down, Left, Right | Keep local dismissal, activation, movement, and resize behavior. Show these keys in the sheet and Settings without assigning new global handlers. |

Only next item, previous item, toggle Views, toggle preview, and view settings accept sequences. Coming-later entries can store valid bindings except for reserved Snooze. This issue does not implement those actions, add shortcuts for every form button, or change live data, source, or Appearance behavior. The development-only `⌘⇧D` lab entry stays outside the production registry, sheet, Settings, and bundle; it cannot be reassigned.

## Technical changes

### Affected files

- `packages/contract/src/` and `apps/service/src/namespaces.ts` — add the shared catalog and value schema and register `ui.shortcuts` in both writer compositions. Use the existing config HTTP and persistence harnesses.
- `apps/mac/src/app.tsx`, `apps/mac/src/settings/`, and a new `apps/mac/src/keyboard/` module — own the confirmed map, recorder, dispatch, sheet, and editor. Share existing `ui` config reads without changing motion or Appearance read schedules.
- `apps/mac/src/shell/actions.ts`, `views-column.tsx`, `mac-shell.tsx`, and `apps/mac/src/live/scratch-list.tsx` — replace local configurable shortcut literals and matchers with registry projections and existing callbacks. Preserve the listbox's fixed-arrow path.
- `apps/mac/src/connection/native.ts` and `apps/mac/src-tauri/` — bridge native menu clicks and live hint updates through the main window; remove the hard-coded Settings accelerator.
- `packages/ui/src/components/keys.tsx`, shared overlay/menu components and styles where needed, and `packages/ui/src/lab/` — render mixed bindings and verify new UI states with invented examples. Update the agent design system, code map, service storage notes, and decision notes in the implementation change.

### Changes

*(Delta on the existing Mac action handlers and typed configuration store.)*

#### Architecture and commit flow

Use Tauri, React, and Radix ([ADR-010](../adrs/adr-010-client-stack.md)), typed REST and the SQLite writer ([ADR-005](../adrs/adr-005-api-and-live-updates.md), [ADR-004](../adrs/adr-004-persistence.md)), and the design settings and library rules ([ADR-012](../adrs/adr-012-design-tokens.md) through [ADR-015](../adrs/adr-015-design-system-library.md)). Put stable IDs, labels, groups, defaults, and static binding rules in one pure catalog in the contract package. Compose it in the client with one handler and applicability predicate per implemented action. The service validates the setting as data; it does not dispatch keys, track focus, or resolve conflicts for the user. The UI library renders supplied data and does not import service dependencies. The confirmed registry snapshot feeds dispatch, WebView hints, native menu labels, the sheet, and Settings.

```mermaid
sequenceDiagram
  participant K as Keyboard Settings
  participant R as Client shortcut registry
  participant S as Config API
  participant DB as SQLite config and receipts
  K->>R: Propose draft against confirmed revision
  R-->>K: Show conflict choices, if needed
  K->>R: Accept final map
  R->>S: PUT ui/shortcuts with action identity
  S->>DB: Validate and commit value plus receipt
  DB-->>S: Committed record
  S-->>R: Map and revision
  R-->>K: Publish confirmed map to all consumers
```

#### Binding data and validation

- A stroke is `{ key, modifiers }`. Use the logical `KeyboardEvent.key`, not `code`: ASCII letters normalized to lowercase, digits, or printable ASCII punctuation. Use a unique modifier array in the order `Control`, `Shift`, `Meta`. Option (`Alt`) is not supported in this release: reject any event reporting Option or AltGraph before character normalization, including events whose result is a printable symbol or `Dead`. Do not accept a bare modifier, composing event, dead key, or unidentified key as a stroke. Reject stored `Alt` values too; do not strip the modifier and interpret the stroke as something else.
- When the reported character is punctuation, store that character and omit Shift; keep Control and Command if present. On a US layout Shift+1 is `!`, not `Shift+1`, and Shift+/ is `?`, so the shipped sheet binding continues to match the question mark on the active layout. Retain Shift when the event actually reports a letter or digit. Use the same normalization in capture and dispatch; do not guess a physical key from a character.
- Reserve Tab, Space, Escape, Return, arrows, Snooze's bare `S`, native menu and text-editing equivalents, and known OS equivalents from custom assignment. Reserve `⌘⇧D` in all builds. The one native-editing exception is exact `⌘Z` as a **complete, one-stroke branch for app Undo only**. Undo may keep or record it alongside another allowed alternative, such as `⌘U`, or restore it with Reset. No other action may claim it, even if Undo drops it; it is never eligible for **Use here** reassignment. Native text undo stays independent and continues to work even if app Undo has no binding. Keep these rules in the shared schema and use them in the recorder and conflict checks.
- A branch is one or two strokes. One stroke with no modifier is a single key; one with modifiers is a combination; two strokes form a navigation sequence. A binding is an ordered array of up to three branches, its alternatives. For example, `{"nextItem":[[{"key":"g","modifiers":[]},{"key":"j","modifiers":[]}]]}` assigns `G then J` to next item and leaves Down fixed.
- Store a strict JSON object of optional known editable action IDs to bindings, with no additional fields or reserved IDs. A missing ID means its shipped editable branches; `[]` suppresses those branches without affecting fixed keys. Missing `ui.shortcuts` or `{}` means defaults. Reset removes that row's override; Reset all writes `{}` once. Omit overrides equal to their defaults and skip no-op writes. Reject malformed and noncanonical strokes, duplicate branches, sequences on acting IDs (including Done and Mute), and overlaps in the effective map.
- An overlap is an exact branch match or a complete branch that is the prefix of another. Two distinct two-stroke branches may share a first stroke. Reject self-overlaps and check across all assignable actions, even if their contexts differ. Validate the final map after removing overlapping branches and again before sending the write. If the confirmed revision or session changes with a draft or conflict prompt open, invalidate the proposal and require review against the new map.

#### Dispatch, hints, and native menus

1. Route configurable keydowns through one app dispatcher. Respect consumed events, active dialogs and interactive menus/popovers, recorder capture, composition, inactive windows, and editable targets. Do not intercept ordinary typing, Tab, native text editing, or fixed keys. Scope Views and preview to the normal shell and item movement to the focused listbox. Settings and the sheet can open without a live list; Settings entry is a no-op when already open, and neither command bypasses an active overlay. Use the same command availability checks for native menu clicks, without requiring a keyboard target. Unavailable actions do not consume keys or start sequences.
2. Match immediate actions on keydown without waiting. Only an applicable sequence may consume a first stroke; wait up to 750 ms for its second stroke, then discard the prefix. On an unmatched stroke, clear the prefix and evaluate that stroke once from idle if eligible. Clear on focus change, window blur, mode or overlay change, Escape, confirmed binding change, or service-session change. Repeats cannot start or complete a sequence or invoke a one-shot action. Preserve Up/Down repeat, bounds, no-selection entry, `aria-activedescendant`, scrolling, and survivor selection; immediate J/K use the same movement and repeat behavior. Keep click selection and preview updates unchanged.
3. Derive adjacent caps for held keys, **then** between strokes, and **or** between alternatives from the effective binding. Extend shared `Keys` to compose mixed branches and speak them in order. Preserve existing callers. Use `aria-keyshortcuts` only for active immediate branches that can be expressed accurately in ARIA modifier notation; use descriptive text for sequences and layout-dependent characters whose physical chord is not known. Do not expose an active hint on an unavailable control or add fake item context menus for actions with no handler.
4. Keep Settings and Keyboard shortcuts clickable in the native menu. Do not install native accelerators for either configurable command: the WebView is the sole shortcut dispatcher, so a native accelerator cannot swallow a capture stroke or invoke twice. Project the bindings as readable suffixes on those two native menu titles, without a suffix when unassigned. Use a narrowly scoped main-window command that updates only those menu items with bounded, sanitized hint text. Serialize projections so a stale update cannot win. Preserve native Edit and system menu equivalents. Verify in a packaged Mac that the default `⌘,` reaches the WebView, changed bindings work once, native titles update without restarting, and menu clicks work with no binding.

#### Service contract and preference lifecycle

- Reuse `GET /v1/config/ui` (`listConfig`) and `PUT /v1/config/ui/shortcuts` (`putConfig`). GET returns `200` with `{ namespace, records }`. PUT takes `{ value: <override map> }` and the existing `Idempotency-Key`; `200` returns `{ namespace, key, value, revision, updatedAtMs }` after commit. Use existing `400 invalid_request` and `400 invalid_config` validation, authorization (`401`/`403`), receipt conflicts (`409`), and service/storage errors (`5xx`). Validation failure changes no config record. Exact successful replay returns its receipt without bumping the revision. One write to the existing SQLite `config_records` key `(ui, shortcuts)` covers both sides of a conflict or reset. No new route, table, seed, migration, legacy format, or older-client support. For separate clients, the last committed whole map wins; live synchronization and merge are out of scope.
- Consume accepted startup, reconnect, and other existing `ui` reads through the same read path as Appearance. Do not poll or start a read just by opening the sheet or Keyboard. An explicit load retry may issue one bounded read. Start with defaults and edits disabled until a valid read. A malformed present record is not a missing key: keep the same-session confirmed map, or defaults if none was confirmed, mark editing unavailable, and leave unrelated config consumers unaffected. Retain confirmed values on same-session outage. On session replacement restore defaults and discard old drafts and intents.
- Allow one session-scoped write at a time, even across section changes. Publish a response only if it has the expected namespace, key, canonical value, and advancing revision, or an authoritative read confirms the intended value above the starting revision. Fence reads and replies by session, intent, read order, and revision. On definite rejection keep the confirmed map; Retry starts a new intent only after revalidating against the current map and asking again if the conflict choices changed. On timeout, lost reply, or invalid success reply, reuse a suitable in-flight read or perform one bounded recovery read. If a newer different map arrives, adopt it and require a new edit. If still uncertain, Retry uses the original identity and identical body. Block a second edit while the first outcome is unresolved. A replay receipt older than an accepted snapshot cannot replace it.

#### Security, privacy, and observability

Use existing loopback authorization, config validation, transaction receipts, and sanitized failure diagnostics. Register the same schema in development and production. Only the focused capture control records draft strokes. Do not log keystrokes, drafts, config bodies, or native hint text; add no shortcut telemetry or new alerts. Do not grant general menu IPC or install a global keyboard hook.

#### Verification, alternatives, and risks

- Unit-test catalog inventory, logical key normalization, fixed and reserved key protection, effective-map overlaps, capture and dispatch, and sequence expiry with a fake clock. Test removal of one alternative, both reset paths, no-op saves, conflict cancellation and replacement, delayed reads and replies, lost acknowledgments, exact replay, and session replacement.
- Use typed service integration tests for rejected values, the Undo exception, atomic multi-action edits, restart persistence, and fresh-client reads. Use the Mac browser fixture for live hint changes after confirmation, existing Sources and Appearance request scopes, keyboard-only sheet and editor flows, and default list behavior under live updates. Run existing UI lab and accessibility checks in light and dark, both densities, narrow layout, open overlays, and reduced motion.
- Use the documented Rust and packaged Mac checks for menu dispatch, text-editing priority, and the dev lab boundary. On a real Mac with a US input layout, use physical or native OS input, not JavaScript-dispatched events, in the recorder: Option+J and Option+E must show the unsupported message and leave the draft unchanged. Test Option+J outside the recorder with J bound to next item; it must not navigate. Verify Shift+1 records and matches `!`, and that Shift+/ with defaults opens the sheet. Verify native text undo still works when app Undo is disabled.
- Per-action storage would turn a conflict transfer into two visible writes, so use one bounded map. Optimistic dispatch could make a failed save change what a key does, so use a confirmed snapshot. Native accelerators and a WebView listener would have separate focus and capture rules, so use one dispatcher and treat packaged delivery of `⌘,` as a release check. Physical matching just for Option would add a second key identity model; keep logical matching and defer Option support rather than advertise combinations the recorder cannot reliably capture.

## Task list

- [ ] **Story: Define and persist the shortcut map**
  - [ ] **Task: Define the catalog and binding rules**
    - **Description**: Add stable IDs, labels, groups, applicability metadata, shipped defaults, canonical grammar, and effective-map validation to the contract package.
    - **Acceptance criteria**:
      - [ ] An independent inventory test covers the shipped defaults, fixed arrows, reserved Snooze, and exclusion of the dev shortcut from the production catalog.
      - [ ] Tests accept singles, combinations, navigation sequences, and alternatives. They reject `Alt`, unknown IDs, noncanonical punctuation with stored Shift, duplicates and prefix overlaps, reserved strokes, and sequences for Done or Mute.
      - [ ] Catalog tests accept exact `⌘Z` alone or with `⌘U` for Undo; reject it on another action or as a sequence stroke, including when Undo is disabled; and verify Reset restores Undo's default.
    - **Dependencies**: None.
  - [ ] **Task: Register and verify service storage**
    - **Description**: Register `ui.shortcuts` in both writer compositions and test the existing config route, SQLite record, and action receipts.
    - **Acceptance criteria**:
      - [ ] A map changing multiple rows saves in one revision. The service accepts Undo with `[⌘Z, ⌘U]` as two alternatives; `⌘Z` on another action and any stored `Alt` return `400 invalid_config` without changing the prior record.
      - [ ] Exact replay does not allocate another revision. A fresh client reads the saved map after a service restart, and writing `{}` restores defaults without changing other `ui` keys.
    - **Dependencies**: Task: Define the catalog and binding rules.
  - [ ] **Task: Publish confirmed bindings in the client**
    - **Description**: Add a session-scoped controller that consumes existing `ui` reads, serializes writes, and handles save feedback, replay, and recovery.
    - **Acceptance criteria**:
      - [ ] Defaults apply before the first read; a valid service map replaces them. Missing, malformed, and unavailable records have the distinct behavior described above.
      - [ ] Held reads and replies, a lost successful reply, and session replacement cannot make stale data overwrite newer state. Retry does not duplicate a commit.
      - [ ] Opening the sheet or Keyboard adds no config request and does not change Sources, Appearance, or motion schedules.
    - **Dependencies**: Task: Define the catalog and binding rules.
- [ ] **Story: Use one registry for execution and presentation**
  - [ ] **Task: Route list and shell actions through the registry**
    - **Description**: Replace local configurable matchers, keep fixed listbox behavior, and connect the Views and Settings actions and explicit preview toggle.
    - **Acceptance criteria**:
      - [ ] Up/Down and J/K preserve bounds, repeat, scrolling, and survivor selection. Selection and live updates survive layout toggles and Settings entry and exit.
      - [ ] Immediate actions do not wait for a prefix. Sequences expire and clear on context changes. Editable targets, capture, overlays, unavailable actions, and hidden shell controls do not dispatch unintended actions.
      - [ ] Capture and dispatch share normalization: Option is rejected before character mapping; logical `!` and `?` match, rather than assumed physical digit or slash keys.
    - **Dependencies**: Task: Publish confirmed bindings in the client.
  - [ ] **Task: Render registry hints with shared key caps**
    - **Description**: Extend the shared hint grammar and make applicable Mac controls and WebView menu surfaces read the confirmed registry instead of literals.
    - **Acceptance criteria**:
      - [ ] A mixed binding renders distinct caps, “then,” and “or,” with matching spoken text and valid `aria-keyshortcuts` where representable.
      - [ ] Shared specimens cover mixed, changed, unassigned, and unavailable states without app-local styles; existing hint callers still render correctly.
    - **Dependencies**: Task: Define the catalog and binding rules; #48 Shared component baseline.
  - [ ] **Task: Wire native menu commands and live labels**
    - **Description**: Retain Settings in the native menu, add Keyboard shortcuts in Help, project both hints from the registry, and remove the static Settings accelerator.
    - **Acceptance criteria**:
      - [ ] In a packaged Mac window, default `⌘,` opens Settings once. After rebinding, the old key no longer opens it, the new one works once, and the native label updates without restarting.
      - [ ] Both commands still work by click with cleared bindings, native text editing still works, and the production bundle contains no dev lab binding.
    - **Dependencies**: Task: Route list and shell actions through the registry; Task: Render registry hints with shared key caps; Task: Open and search the shortcuts sheet.
- [ ] **Story: Discover and change bindings**
  - [ ] **Task: Open and search the shortcuts sheet**
    - **Description**: Add the grouped read-only dialog, search, registry sheet action, and direct Keyboard link using the existing shell mode and focus rules.
    - **Acceptance criteria**:
      - [ ] Default `?` opens the sheet when applicable. Search by action name, glyph, or spoken key finds the correct rows, with clear no-results copy. Fixed, reserved, and unavailable entries are distinguishable.
      - [ ] Escape restores focus without closing Settings behind the sheet. The direct Keyboard link focuses its heading without visiting Sources or restarting the live view load.
    - **Dependencies**: Task: Route list and shell actions through the registry; Task: Render registry hints with shared key caps; #51 Settings as a page.
  - [ ] **Task: Record and resolve keyboard edits**
    - **Description**: Replace the placeholder with the grouped editor, recorder, per-alternative removal, conflict decision, disable, Reset, Reset all, and field feedback.
    - **Acceptance criteria**:
      - [ ] A keyboard-only user can record each supported binding kind, cancel safely, and cannot assign a sequence to Done or Mute or replace a fixed key.
      - [ ] Starting from next item bound to `J` or `G then J`, Remove on `G then J` retains `J` without re-recording. Focus stays in the dialog, nothing is written before Save, and the fixed Down alternative remains after confirmation. Removing the last editable alternative shows an empty draft, not a change to the confirmed map.
      - [ ] A conflict or reset collision writes nothing before the user chooses. Cancel leaves both actions unchanged; Use here removes only overlapping editable alternatives in one save. Reset all restores the shipped set in one save. Reset can restore `⌘Z` to Undo, but the recorder never offers Use here to move it to another action.
      - [ ] Settings, sheet, menus, tooltips, and dispatch use the previous binding until confirmation and then update without restart. An error or stale draft never appears as Saved.
    - **Dependencies**: Task: Publish confirmed bindings in the client; Task: Render registry hints with shared key caps; #51 Settings as a page.
  - [ ] **Task: Verify end-to-end behavior and document the wiring**
    - **Description**: Run repository checks and use invented data for browser, accessibility, and native verification. Record the shared UI patterns and config path for future maintainers.
    - **Acceptance criteria**:
      - [ ] Browser and service coverage together prove edit, conflict cancel and accept, reset, restart, same-session recovery, and preservation of default list focus and behavior during live updates.
      - [ ] A real macOS recorder check uses Option+J and Option+E and verifies visible rejection with no draft change. Native input also verifies Shift+1 as `!`, Shift+/ for the default sheet, and native text undo with app Undo disabled.
      - [ ] Lab checks cover both themes and densities, narrow and wide layouts, reduced motion, and open overlays. Native smoke evidence distinguishes packaged behavior from fixture coverage and names any checks not run.
      - [ ] The agent code map, design system, service storage notes, and technical decision notes describe the registry, writer, and native dispatch boundary.
    - **Dependencies**: Task: Register and verify service storage; Task: Wire native menu commands and live labels; Task: Record and resolve keyboard edits.
