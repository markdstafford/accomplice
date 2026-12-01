---
created: 2026-12-01
last_updated: 2026-12-01
status: complete
issue: 49
specced_by: autocatalyst
---
# Enhancement: Rebuild the Mac app shell

## Parent feature

[Open the Mac client and render a live view](feature-mac-client-live-view.md) supplies the scratch view, connection and recovery behavior, keyboard selection, and row motion. Replace its placeholder window, not its data flow. This work depends on [#48, Shared component baseline](enhancement-shared-component-baseline.md), which is complete and present on the source branch. Reuse its production components and design lab.

## What

Give the Mac app a toolbar, a views column that can hide and resize, and a list with a preview of the selected scratch item. Show current counts when known, distinguish keyboard focus from selection, and explain when the list is empty, loading, or unavailable. Let people inspect source trouble without leaving the view. On smaller windows, the views column opens over the content and the preview moves below the list.

## Why

The placeholder shows that the service can deliver a live list, but it leaves no place to read a selection and makes the user infer too much from connection messages. The new shell makes room for reading, keeps the list steady when the views column opens, and distinguishes a source problem from a service outage without showing stale content.

## User stories

- A reader can resize the list and preview, then narrow the window and still see the selected item below the list.
- A reader can hide the views column, bring it back with the toolbar or edge peek, and keep the content widths unchanged when it opens over them.
- A keyboard-only reader can tell where focus is and which item is selected, and can reach the shell’s available controls without a pointer.
- A reader can tell whether to wait, retry, or open Sources, without mistaking old rows or counts for current results.

## Design changes

*(Added by the design specs stage.)*

### Window flow

```mermaid
flowchart TD
  Open[Open the window] --> Ready{Is the scratch view current?}
  Ready -->|Current and nonempty| List[Show list and preview frame]
  Ready -->|Current and empty, or fixture absent| Empty[Show centered empty state]
  Ready -->|Waiting or catching up| Wait[Announce why; show skeletons after a short delay]
  Wait --> Ready
  Ready -->|Terminal failure| Error[Show centered error and Retry]
  Error -->|Retry| Ready
  List -->|Select an item| Preview[Read its current preview]
  List -->|Toggle views or peek at edge| Views[Show views column in place or over content]
  Views -->|Dismiss or leave peek| List
  List -->|Inspect source warning| Trouble[Read the problem and optionally open Sources]
```

### Toolbar and views column

Use one sunken toolbar with native macOS window controls, then Views and Chat. The content group contains the view title and counts, the centered **Search or ask** field, then View settings and App settings. Hide the native title text visually so it does not compete with the toolbar heading. Keep the native window title **Accomplice** for system uses such as Mission Control; it does not track the view. No footer. App settings opens the existing Settings entry; the native menu and ⌘, keep their behavior. Do not offer another app settings action while Settings is active. Give icon buttons accessible names and tooltips.

Chat and View settings are visible but unavailable. The search field is a non-editable placeholder, not an entry into a search or chat mode. The designed ⌘K key cap above 680 CSS px is part of the unavailable treatment; do not bind it or expose it as an active shortcut. Omit triage. Use one persistent toolbar `h1`, with `tabIndex={-1}` for programmatic focus but no regular Tab stop. Its text is **Scratch view** while the fixture is current and **Accomplice** otherwise; do not replace the element when the text changes. The count format for a view with both values is **N unread | N total**. Scratch provides only a total: show **N total**, including confirmed zero for a current empty view. Never infer unread from rank or row count. Suppress the count group when freshness or the total is unknown and at 680 CSS px and below.

The column has **To do**, a **Pinned** section, and **Browse all conversations**. Browse does not switch or reload the fixture. It focuses the scratch listbox if mounted, otherwise the toolbar `h1`. To do is labeled but unavailable, without a count, and Pinned is empty. Neither shows synthetic product data nor starts a request. Start the column at the shared 244px width. Drag its right edge between 200 and 420 CSS px; double-click resets.

**Explicit opening.** Views and `[` toggle the column. The Views button shows its pressed state while the column is explicitly open. Above 900 CSS px the toggle shows or hides the in-place column without moving focus into it. If hiding it removes the focused control, focus Views. At 900 CSS px and below, opening the overlay with either input moves focus to **Browse all conversations**, including when opening explicitly from a peek. The overlay is nonmodal: Tab is not trapped. Dismiss it on Escape, another toggle, Browse, pointer press outside the column and Views button, or focus entering another control outside the column and Views button. Escape and a closing toggle return focus to Views if focus was inside; Browse uses its content target. For outside interaction, let the clicked or tabbed-to control keep focus and its normal action. If the outside press has no focus target and removal would leave focus on the document body, focus Views. Escape handles only the topmost surface: it does not dismiss the column through a modal or another open popover. Pointer leave alone never closes an explicitly opened overlay.

**Edge peek.** When the column is hidden, expose a 10 CSS px pointer zone starting a few pixels inside the left edge so the native resize grip still works. Entering it shows only the views column over the content, without moving focus or changing explicit visibility. Moving between the zone and the panel, including its handle, keeps the peek open. Leaving both closes it unless keyboard focus is inside or a resize is active; dismiss once neither is true and the pointer is still outside. Browse or Escape can also dismiss it. Browse focuses content; otherwise return focus to Views only if dismissing removes the focused control. Use the documented 220ms slide for the peek and no slide with reduced motion. The Views button and `[` work without a peek.

### List and preview

Keep the existing listbox and item-reference selection. Use the shared row look: a reserved unread-dot gutter, a title, and slots for a muted state line, properties, and time if supplied. Scratch supplies a title and rank; use rank only for ordering, and leave unsupported row fields absent. Selected uses the tint and inset 1.5px accent ring; keyboard focus adds the separate 2px outline, 2px out from the row. Show both when the selected row is the focused listbox descendant. When the list has focus but no active descendant, show list focus without selecting an item. Clicking a row selects it and focuses the listbox; Up/Down keeps existing bounds and survivor behavior. Leaving the list removes the focus treatment, not selection.

Show a sunken preview panel with an 8px radius and 8px right margin. Before selection it prompts **Select an item to preview**. After selection it displays the current scratch title. Do not invent a place, messages, properties, or preview actions, and do not fetch a separate item. A title edit updates the selected preview from the same commit as its row. If an item leaves or is withdrawn, resolve the surviving selection before rendering the preview; never leave the old item in it.

| WebView content width | Views column | List and preview |
| --- | --- | --- |
| Above 900 CSS px | Open in place by default; can be hidden. A peek is always an overlay. | Beside one another. |
| Above 680 through 900 CSS px | Hidden by default; Views opens it over the content. | Beside one another; opening or resizing the overlay does not change either width. |
| 680 CSS px and below | Same overlay behavior as the middle range. | Preview below the list; list gets about 40% of available pane height. Drop toolbar counts and the search key cap. |

For side-by-side layout, the 8px gap is the preview resize handle. Default preview width is 44% of the width available to the two panes after subtracting the gap and right margin. Double-click the handle to reset. In stacked layout the gap is not a width handle; stacking does not overwrite the saved share. The preview is never removed because of width alone. Only empty and error replace the list and preview with one pane; loading may use skeletons in their place. Keep both live panes scrollable, with no window-level horizontal overflow. Shrink the placeholder search field and truncate the title before toolbar controls overlap.

Use the [design system’s shell diagram and alignment reference](../../context-agent/wiki/design-system.md#alignment-reference) as the visual reference. At a 1280×800 CSS px WebView in compact density, measure from each pane’s own edge: 16px for text and nav icons, 8px for nav and row fills, and 30px for row titles after the unread gutter. Check that the first nav item, first row, and preview start on one top line and that the search field’s center line follows the content column, not the full window. Separately, measure 16px from the native window’s left edge to the first traffic light at the default scale (use logical points, not physical pixels on Retina). Use a manual Mac measurement or native window measurement, not WebView DOM geometry, and record it in the implementation PR evidence.

### Content states and trouble

| Input | Shell output |
| --- | --- |
| `connecting`, `waiting-for-keychain`, `starting`, `reconnecting`, or `ready` with the view held back | Immediately announce the existing status message (including Keychain waiting or reconnecting as appropriate). Show row and preview skeletons only if this loading interval lasts 200ms. No live content, counts, or Retry during the wait. |
| Ready, healthy, current scratch view with items | List and preview frame. Show a total only from the committed projection and only at widths above 680. |
| Ready, healthy, current scratch view with no items | Centered green-mark **No items yet** with an explanatory line and no action. Hide the preview; show zero total only when confirmed and above 680. |
| Ready, healthy, fixture absent (`scratch` snapshot `not_found`) | Centered green-mark **No views available**, explaining that no scratch view is available. No preview, counts, or stream. |
| Terminal view failure after a healthy service check | Centered red-mark **Couldn’t load this view**, with safe copy such as “Accomplice is reachable, but this view couldn’t load. No rows are shown.” One Retry; no preview, counts, or red service-down icon. |
| `not-installed` or service-level `unavailable` | Same centered error layout. Keep the existing distinct service messages and known guidance, one Retry, and a named red service status icon in the toolbar. Do not show a second warning or banner. |

Empty and error replace the content rather than covering it. During loading, skeletons have no fake controls or duplicate announcements and stop pulsing under reduced motion. Cancel the delay when the loading interval ends. Status announcements are polite and do not move focus. If activating Retry removes the focused button, focus the persistent toolbar `h1` as the error pane unmounts. Neither a successful retry nor a renewed error moves focus again, including when the user has moved to another control during the wait.

When fresh source health reports degradation, show one amber toolbar button. It opens a small, nonmodal panel naming the problem in plain language and offering **Open Sources**, which goes straight to the existing Sources screen in Settings. Escape returns focus to the button. If the warning disappears while it or its panel owns focus and no modal is active, focus App settings if available, otherwise the toolbar `h1`. Do not move focus from an unrelated control. Healthy or unknown source health shows no warning. A source warning does not hide a current scratch list or its count. Service-down presentation takes precedence; the separate broken-source banner is not part of this increment.

While a Settings dialog is active, the shell’s amber button, panel, and App settings action are not available. **Open Sources** closes the panel without restoring its trigger and hands focus to the Sources screen’s existing heading inside Settings. If health changes while the dialog is open, keep focus in the dialog; do not run a toolbar fallback. After the last Settings dialog closes, restore focus to the invoking control if it is available. For a Sources entry from the warning, restore to the amber button if it is still shown; otherwise use App settings, then the toolbar `h1` if that button is unavailable. Wait until the modal is closed before focusing the shell, and never restore to a detached or hidden control.

### Scope boundary

Do not build saved-view navigation, view chips or menus, pinning, To do semantics, view settings, search results, chat, triage, row actions, or undo markers. Do not redesign Settings, introduce appearance controls for theme or density, or implement shortcut rebinding. The width memory is local to the open app, not the future per-view service preference in ADR-013. Keep the existing motion styles and saved-setting behavior; this is not the row-motion redesign.

## Technical changes

### Affected files

- `apps/mac/src/app.tsx`, `styles.css`, and new `src/shell/` modules — compose the toolbar, layout, state panes, source warning, and Settings entry; keep shell state independent of the live cache.
- `apps/mac/src/live/scratch-list.tsx` and, if needed for layout-only resets, `src/motion/row-motion.ts` — expose the selected current item to the preview, preserve listbox and motion lifecycle, and share row styling.
- `apps/mac/src/connection/controller.ts` — expose a safe terminal failure reason without changing the existing phases or retry rules.
- `apps/mac/src-tauri/tauri.conf.json` — configure the integrated toolbar with native traffic lights and hidden native title text. Keep the system title set to **Accomplice**, preserve the native menu and controls, and verify that the drag region excludes interactive controls.
- `packages/ui/src/components/`, public exports, and `packages/ui/styles/` — add missing shared shell layout, splitter, and row presentation primitives. Remove superseded placeholder rules from `mac-compat.css`; keep unrelated Settings compatibility styles intact.
- `packages/ui/src/lab/`, Mac tests beside the source, and `context-agent/wiki/{design-system,design-system-verification,code-map}.md` — cover new shared states with synthetic specimens, test product behavior, and document what ships. Update command notes if verification wiring changes and record any new durable decision in `context-agent/decisions/`.

### Changes

**Architecture.** Follow [ADR-010](../adrs/adr-010-client-stack.md), [ADR-012](../adrs/adr-012-design-tokens.md), [ADR-013](../adrs/adr-013-design-settings.md), [ADR-014](../adrs/adr-014-design-system-enforcement.md), [ADR-015](../adrs/adr-015-design-system-library.md), the [UX concept](../concepts/ux.md), and the [UI standard](../../context-agent/standards/ui.md). `App` continues to own `ConnectionController`, `LiveView('scratch')`, the TanStack Query cache, motion preference, and Settings. Pass the shell the gated presentation and callbacks. Do not copy committed rows into shell state, introduce a second view subscription or snapshot fetch, or move SDK access to `packages/ui`. No schema, migration, service API, persistence, or transport changes.

**Layout state.** Keep explicit wide visibility and explicit overlay visibility separate. Start wide open; on entering the overlay range close the overlay, and on returning above 900 restore the previous wide choice. Crossing 680 does not change overlay visibility. Track peek separately. If a breakpoint change hides a column that owns focus, return focus to Views; if the column remains visible, keep focus on its current control. Use one breakpoint source so styling and input handling agree at the exact boundaries. Size overlays outside the content grid. Store the preview share by `LiveView.viewId` in app memory and retain it across holdback, layout changes, and Settings for the life of the window. For side-by-side rendering, clamp the effective width to leave at least 200 CSS px for each pane without changing the stored share on window resize. A drag updates the share against the current usable width. Clamp the left column independently.

**Separators and shortcuts.** Implement pointer capture for the handles and release on end, cancel, or mode change. Use labeled, focusable `separator` elements with vertical orientation, an `aria-controls` reference to the pane being sized, and current, minimum, and maximum pane widths exposed in CSS px. Left/Right move the divider 8 CSS px in the indicated direction within those bounds. Home and End set the controlled pane to its exposed minimum and maximum respectively. Enter and double-click restore the default width; Enter is a reset, not a collapse toggle, because the splitter does not hide either pane. When stacking removes the preview handle, move focus only if it owned focus: use the listbox, or the toolbar `h1` when no listbox is mounted. Route only shipped shell actions through a single local action definition per action. Do not capture shortcuts in editable controls or active dialogs. Use library-owned geometry and styling for drag values, not inline styles in `apps/mac`.

**Selection and motion.** Reuse the shared row presentation without changing the DOM contract to toggle buttons: preserve `listbox`, `option`, `aria-selected`, `aria-activedescendant`, stable item keys, and the motion hook’s row and layer refs. Keep the selection owner mounted through same-session holdback and key it by session as today. Run `resolveSelection` against the gated projection before producing either row state or preview. Restore list focus after holdback only if it owned focus before and the user hasn’t moved elsewhere. A resize, column toggle, or switch between stacked and side-by-side must not remount the list or create row-motion tracks. Rebase layout measurements on layout-only changes, cancel obsolete effects, and keep existing live-update, withdrawal, and reduced-motion behavior. Ordinary exit effects remain content-free.

**Failure reason and freshness.** Keep `unavailable` as the terminal controller phase. Add a view-failure discriminator only when `LiveView.follow` reports a terminal snapshot or stream failure after the service was healthy. Denied view requests remain terminal, with no additional health probe or kickstart. Authorization reread, transport loss, readiness failures, deadlines, and health-probe failures retain their current service recovery or terminal classification. Scratch snapshot `not_found` remains absent, not an error. Clear the discriminator on any new attempt. Use the same controller Retry and existing abort fences for both error panes. Derive rows, preview, total, and effects from `ready && healthy` plus current committed presentation. A null count after withdrawal stays hidden until an authoritative commit; never substitute the visible row length.

**Source read.** Use the current session’s typed `listSources` read; connection `/health` is not a source health feed. Read immediately when ready and visible, on return to a visible ready window or from Sources, then every 30s while visible and ready. Use at most one request in flight, a 5s timeout, and abort or ignore the response on session change, holdback, or unmount. While Sources is open, its existing reads and writes own that screen; suspend shell polling and refresh when it closes. Drop shell health on session change, holdback, or a failed read. A failed read means unknown, not degraded or service down, and never drives connection Retry.

Map a retained disconnected source, an access issue or pending global access check, a validation notice, live `behind` or `needs-attention`, or an unexpired rate-delay notice to one amber warning. If several apply, explain access or disconnection before validation, live delay, or rate delay. No configured source, normal initial backfill or `not-started`, a scoped conversation check alone, and settled historical coverage limits alone do not trigger an amber warning. Sources retains those details. Present named, safe summaries, not raw errors. Close the warning panel if health clears, service goes down, or Settings opens. Use the shared `Popover`, `IconButton`, and `OverlayScope` with a portal target outside both pane scrollers and inside the active theme scope. Coordinate popover and dialog close autofocus with the existing Settings handoff so only the active surface sets focus.

**Privacy and diagnostics.** Keep the existing native HTTP scope, CSP, Keychain, and navigation guards. Render titles and source health text as text. Do not write source or row data, credentials, markers, or request bodies to storage or logs. Keep the existing structured connection diagnostics; do not add telemetry. Use invented data in tests, lab examples, and review evidence.

**Verification.** Keep the existing connection, live-view, selection, and motion assertions; change selectors only where markup requires it. Use deterministic Vitest fixtures for status transitions, delayed skeletons, terminal view failure versus service failure, count invalidation, source read races, preview withdrawal, Retry, and focus. Exercise explicit opening and dismissal separately from peek. Run the existing Mac and UI test and lint targets, boundary checks, contrast tests, and lab browser/axe checks. Use a real browser or WebView for content geometry, not jsdom, and a Mac window for the native traffic-light offset. Measure 901/900 and 681/680 CSS px, compare both pane widths before and after opening and dragging the overlay, and verify that the stacked preview remains reachable. Check light and dark in compact and regular, keyboard-only operation, and reduced motion; record results in the eventual PR. Run the documented `@accomplice/mac:rust-check` and unsigned-bundle smoke check for native traffic lights, title/drag behavior, resizing, and Settings menu access. Use the existing scratch fixture tools to check live changes, service stop and recovery, and sleep/wake.

**Alternatives and risks.** Replacing the listbox with per-row toggle buttons would reuse the shared `Row` whole, but would change keyboard and selection semantics. Share its presentation instead. Persisting widths now would introduce a service change and a migration path for a view that is only a fixture; keep a view-keyed in-memory share. Responsive changes can masquerade as item movement, and delayed callbacks can restore stale content or steal focus. Verify layout-only changes, service-loss races, and Settings handoff independently rather than relying on screenshots or final-state checks alone.

## Task list

*(Added by the task decomposition stage. These tasks are for review, not authorization to implement.)*

- [ ] **Story: Open and resize the shell**
  - [ ] **Task: Compose the toolbar and native window**
    - **Description**: Adopt shared controls and a themed overlay scope, align the toolbar with native traffic lights, and wire App settings to the existing entry.
    - **Acceptance criteria**:
      - [ ] Views, Chat, the toolbar heading and count slot, search placeholder, View settings, and App settings are present. Unavailable controls do not activate, search does not edit or open anything, and there is no footer.
      - [ ] App settings and the native Settings action preserve focus restoration. Native controls and window dragging work without swallowing toolbar interaction. Only the toolbar title is visible; the native title stays Accomplice when the toolbar title changes.
    - **Dependencies**: [#48 shared component baseline](enhancement-shared-component-baseline.md).
  - [ ] **Task: Build the views column and edge peek**
    - **Description**: Add the navigation slots, explicit toggle, accessible width handle, and temporary edge peek.
    - **Acceptance criteria**:
      - [ ] To do and Pinned do not invent data; Browse focuses the current listbox or toolbar heading without reloading. The handle clamps at 200/420px, Home and End reach those bounds, and Enter or double-click resets to 244px.
      - [ ] At 900 and at 680, Views and `[` explicitly open the overlay and focus Browse. Test Escape, toggle, Browse, outside press, and focus leaving with Tab. Check the specified destination for each and that an outside click still operates its target.
      - [ ] Peek does not move focus on entry, alter explicit visibility, or animate under reduced motion. Zone-to-panel movement keeps it open, and pointer leave does not close an explicit overlay.
    - **Dependencies**: Task: Compose the toolbar and native window.
  - [ ] **Task: Lay out the list and preview at both breakpoints**
    - **Description**: Add the pane frame and shared separator. Route the view-keyed share through the frame and stack it at 680px.
    - **Acceptance criteria**:
      - [ ] At 901 the explicitly open column is in place; at 900 it opens as an overlay without changing either pane width. The same overlay behavior holds at 680 and below.
      - [ ] At 681 the panes are side by side; at 680 the preview is below a roughly 40%-height list, with no width handle, counts, or search key cap. The preview share is restored after stacking.
      - [ ] Drag and arrows resize the preview within the exposed bounds; Home and End reach the minimum and maximum; Enter or double-click resets the share to 44%.
    - **Dependencies**: Task: Build the views column and edge peek.
- [ ] **Story: Read a current selection or understand why it is unavailable**
  - [ ] **Task: Restyle scratch rows and render the selected preview**
    - **Description**: Share row presentation without changing listbox semantics, and derive the preview from the resolved selection in the current commit.
    - **Acceptance criteria**:
      - [ ] Selected, focused, and selected-plus-focused are distinct. Arrow and pointer selection, reorder, survivor fallback, and focus restoration behave as specified.
      - [ ] A title edit updates the preview; withdrawal removes old preview data and effects in the same render. Layout-only changes create no row animations. Existing selection and motion tests pass.
    - **Dependencies**: Task: Lay out the list and preview at both breakpoints.
  - [ ] **Task: Map connection and view states to content panes**
    - **Description**: Add the terminal view-failure reason and implement the loading delay, empty panes, error panes, and count rules using shared feedback components.
    - **Acceptance criteria**:
      - [ ] Every state in the mapping has a fixture. Fast loads skip skeletons; longer loads animate only when allowed. View failure and service down use the correct title, icon, and Retry route.
      - [ ] When focused Retry unmounts, focus lands on the same persistent toolbar `h1`; later success or failure does not steal focus after the user tabs elsewhere.
      - [ ] Initial holdback, sleep, partial replay, service down, and withdrawal never expose stale rows, preview, counts, or effects. Fixture-off starts no stream; confirmed empty can show zero. Existing connection and live-view tests pass.
    - **Dependencies**: Task: Restyle scratch rows and render the selected preview.
  - [ ] **Task: Show source trouble and open Sources**
    - **Description**: Add the bounded source-health read and classification, nonmodal warning panel, and handoff into the existing Sources screen.
    - **Acceptance criteria**:
      - [ ] Degraded reports produce one amber warning; healthy, unknown, normal setup, and settled historical limits alone do not. Read failure and late old-session responses do not change connection state or repopulate the warning.
      - [ ] Escape returns focus to the warning; Open Sources focuses its heading and makes the warning, panel, and App settings unavailable while Settings is active. Test a warning that clears while Sources is open: focus stays in Settings until close, then returns to App settings or the toolbar heading, not a hidden trigger. If the warning still exists on close, focus returns to it.
      - [ ] Service down closes and replaces the warning without showing a duplicate banner or stale explanation.
    - **Dependencies**: Task: Map connection and view states to content panes.
- [ ] **Story: Verify the shell in the design system and in the Mac window**
  - [ ] **Task: Cover new shared components in the lab**
    - **Description**: Add synthetic specimens for each new or changed shared component state and record the APIs and measurements in the agent docs.
    - **Acceptance criteria**:
      - [ ] Both themes and densities cover the new states; axe, contrast, style-policy, and boundary checks pass. Lab code remains out of packaged builds.
      - [ ] The design system and code map describe the shipped components, layout and state ownership, and verification steps.
    - **Dependencies**: Task: Show source trouble and open Sources.
  - [ ] **Task: Measure and smoke-test the integrated window**
    - **Description**: Verify the reference geometry, responsive behavior, keyboard and motion flows, and real Mac chrome using synthetic scratch data.
    - **Acceptance criteria**:
      - [ ] At 1280×800 in compact density, the test or eventual PR records the 16px text and nav-icon offsets, 8px fill offsets, 30px row title start, shared top edge, and search center line. The PR separately records a manual or native Mac measurement of the first traffic light’s 16px offset from the native window’s left edge.
      - [ ] Boundary measurements prove that overlays do not resize the content and stacking does not remove the preview. The eventual PR records light/dark, compact/regular, keyboard-only, and reduced-motion results along with native checks and bundle smoke results. It distinguishes manual evidence from automated results and calls out any unrun checks.
    - **Dependencies**: Task: Cover new shared components in the lab.
