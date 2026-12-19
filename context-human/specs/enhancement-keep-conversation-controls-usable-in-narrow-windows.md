---
created: 2026-12-19
last_updated: 2026-12-19
status: complete
issue: 144
specced_by: autocatalyst
---
# Enhancement: Keep conversation controls usable in narrow windows

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) lets readers select a conversation, read its preview, edit the view, and act without leaving the list. This enhancement retains the [Mac shell](enhancement-mac-app-shell.md) layout model and the [Done, Mute, and Undo](enhancement-make-done-and-mute-reversible-across-the-three-modes.md) behavior. The [UX](../concepts/ux.md), [Views](../concepts/views.md), and [Reading](../concepts/reading.md) concepts govern the interaction.

## What

Keep the selected conversation readable while the user edits a view or narrows the Mac window. View settings opens over the list, not the preview. The sidebar folds and the preview stacks as the window narrows. The list hides summaries that have too little room, and the list-mode preview moves its actions into More without losing keyboard access. Disabled primary controls look neutral and remain legible.

## Why

Readers often keep Accomplice beside another window or drag the divider to give one pane more room. They should be able to see what their view settings change, recognize the selected conversation, and finish an action without widening the window or finding their place again.

## User stories

- A reader can edit the active view while keeping the selected conversation's preview lead in sight.
- A reader can narrow the window or drag the divider without losing the selected conversation, row order, or Undo access.
- A keyboard user can find and invoke the same available actions at any width and keep a useful focus target when a control moves.
- A reader can distinguish a disabled primary control from an available one in either theme without losing its label.

## Design changes

*(Added by design specs stage — delta on the parent feature.)*

```mermaid
flowchart TD
    A[Read a selected conversation in list mode] --> B{Edit or resize?}
    B -->|Open View settings| C[Edit over the list with the preview lead visible]
    C -->|Dismiss| D[Return to toolbar More or keep newer focus]
    B -->|Resize window or divider| E[Keep the selected item and adapt the panes]
    E --> F{Preview pane under 400 CSS px?}
    F -->|Yes| G[Use More or an existing shortcut]
    F -->|No| H[Use inline actions, More, or an existing shortcut]
```

### Width rules

| Measured width | Exact boundary | Result |
| --- | --- | --- |
| WebView window (`window.innerWidth`) | `<= 900` CSS px | Sidebar is hidden by default and opens over the content. Above 900, retain the in-place behavior and user toggle. Neither peek nor explicit overlay changes pane widths. |
| WebView window | `<= 680` CSS px | A shown preview stacks below the list, which keeps about 40% of the pane area height. Hide the width splitter and toolbar counts. Above 680 the panes are side by side when the preview is shown. Stacking neither hides the preview nor saves a different preferred width. |
| WebView window | `<= 440` CSS px | Keep the existing rule that hides the unavailable Chat button. |
| List pane | `< 460` CSS px | Hide the summary completely, with no reserved space. At `>= 460`, a supplied summary may show only if its own slot meets the minimum below. |
| Summary slot in each row | `< 8ch` in the summary's font | Hide the summary instead of showing a one-letter fragment. At `>= 8ch`, use existing single-line truncation. Do not impose a minimum width that would squeeze out the title, chips, or time. |
| List-mode preview pane | `< 400` CSS px | Leave only More in the preview action strip. At `>= 400`, keep the current inline actions and More. Let the title wrap without clipping or horizontal overflow; keep the place label in the lead. |

Keep the existing inclusive window thresholds. Although #144 says “below 900” and “below 680,” exactly 900 still folds and exactly 680 still stacks. The new pane thresholds are strict: exactly 460 allows a summary if the slot has room, and exactly 400 shows inline actions. The panes can become wider when the sidebar folds or the preview stacks, so a smaller window does not always mean fewer inline controls.

### View settings and tooltips

Keep the toolbar More → View settings path and the configured shortcut. With a visible preview pane, align the popover to the list pane, not the toolbar trigger. Keep its visible bounds over the list in both layouts. Use the existing 360px preferred width, shrink to fit the pane, and scroll the panel when the list area is too short. Leave the preview's place, title, and action strip unobscured at its current scroll position. With no visible preview pane, use the existing viewport-constrained placement at the toolbar trigger.

If the preview pane appears or disappears while View settings is open, switch placement in place. Keep the same open panel, subpanel, draft input, and focused control as long as the same view remains editable. Losing a selected item does not by itself close the panel: if a preview placeholder still occupies the pane, keep the list anchor; if the pane goes away, use the toolbar anchor. Preserve existing dismissal when the view changes or is no longer editable, and clear withdrawn preview content through the existing authorization path. Resize or anchor change alone neither saves nor discards edits and does not enable shortcuts that the open panel already blocks.

Dismiss visible tooltips when a menu opens and suppress new ones in its overlay scope until it closes. This includes toolbar More, preview More, and View settings. Closing a menu or handing off from toolbar More to View settings must not flash a tooltip. Ordinary tooltip behavior resumes on fresh pointer entry or keyboard focus, not on automatic focus return or under a stationary pointer after resize.

### Preview actions and focus

Use the existing list-mode More actions menu. The overflow order is **Done → Mute → Ask → Open in source → Reading mode**, followed by existing Undo. Done, Mute, and Open in source already ship. Reserve positions for Ask and Reading mode without rendering placeholders or adding handlers, buttons, or bindings. Preserve labels, checked state, applicability, and confirmed shortcut hints. A command with no assigned shortcut shows none. Shortcuts continue to work in their existing contexts; inside an open menu, use normal menu keyboard navigation rather than bypassing the menu with global dispatch.

In list mode, keep focus on the same element when it survives a resize. If a focused inline preview action disappears, move focus to preview More without opening it or showing its tooltip. Widening does not take focus back from More or close an open More menu. Keep the existing sidebar and splitter focus fallbacks. A resize must not steal newer focus, activate a command, reset selection, or dismiss feedback. If the selected item departs or access is withdrawn, existing reconciliation takes precedence over layout focus restoration.

The 400px rule and its focus handoff apply only to the list-mode preview. In Triage, Open in source stays inline at every width; there is no preview More fallback. Reading mode is unchanged.

A disabled shared primary button or icon button uses a neutral fill with readable text or glyph and no enabled hover or press effect. Preserve native disabled behavior for text buttons, the existing accessible, focusable disabled icon behavior, and the separate busy state.

## Technical changes

### Affected files

- `packages/ui/src/components/shell.tsx` and `packages/ui/styles/shell.css` — retain shell and pane geometry; provide the list query container and View settings anchor.
- `packages/ui/src/components/display.tsx`, `packages/ui/src/components/live-view.tsx`, and `packages/ui/styles/components.css` — adapt the shared row and list-mode preview actions, and specify the disabled primary state.
- `packages/ui/src/components/menus.tsx`, `overlays.tsx`, and `buttons.tsx` — extend the existing Radix controls, overlay scope, and disabled guards for menu-open tooltip suppression and list-bounded popover placement.
- `apps/mac/src/shell/mac-shell.tsx`, `apps/mac/src/live/view-settings.tsx`, and `apps/mac/src/live/item-actions.tsx` — wire the anchor and existing preview actions, hints, and focus fallbacks. Preserve selection and feedback in `scratch-list.tsx` and session Undo in `attention-actions.ts`; neither gains a width-dependent lifetime.
- `packages/ui/src/lab/shell-specimen.tsx`, `component-gallery.tsx`, and the existing browser and component tests — show and verify the shared rules with synthetic data.
- `context-agent/wiki/design-system.md` and `context-agent/wiki/code-map.md` — record behavior and module ownership. Record the width and focus decisions in `context-agent/decisions/` in the implementation change.

### Changes

*(Added by tech specs stage — delta on the parent feature.)*

#### Ownership and measurement

Use `useShellWidth` and `shellGeometry` as the only source for window decisions. Feed the existing sidebar mode and `PaneFrame` stacked state; do not add CSS viewport breakpoints for those decisions or replace in-place, overlay, or peek. Change grid geometry in place without changing the list or preview keys, refs, or parent hierarchy. Window resize and stacking do not write a preference; the splitter still saves only a completed resize intent. Rebase motion geometry without treating width changes as item movement.

Make the shared list pane a named inline-size query container. Measure its content box, outside the row scroller and before row padding or scrollbar space. Below 460 CSS px, remove the `RowBody` summary slot (`state` on the live row) from layout and the accessibility tree. At 460 and above, give the summary a named inline-size slot that flexes beside the title as today. Query the slot's content-box width against `8ch` using the summary's font, and hide the inner text from layout and the accessibility tree below that minimum. Keep the slot's allocation independent of whether its text is visible, so hiding the text cannot repeatedly change the measurement. The cramped slot may remain empty above the pane cutoff; it must not force a minimum width or change the title, chips, time, unread marker, row height, or selection treatment. Do not classify other properties as summaries or request new data.

Measure the shared `PreviewPane` border-box inline size, including pane padding and excluding its outer margin and the divider, with the shared UI's `ResizeObserver` pattern. Seed from the mounted pane before paint and update only when the `< 400` result changes; do not round before comparing or measure the shrinking action strip. Disconnect on unmount. Only the list-mode `PreviewHeader` uses that result. Keep its More trigger, menu root, and menu item IDs stable at both widths. Do not wire Triage's inline source button to this measurement or focus fallback.

Build the list-mode icons and menu items from the same descriptors in `item-actions.tsx`. Use the current authorized selection, existing callbacks, and confirmed shortcut map. Share applicability checks, including missing source handler or link and the existing Done/Mute busy and scope guards. Keep checked-state and Undo logic. Do not change the row context menu, shortcut dispatcher, access fences, or action transport. Capture focus before removing an inline action and restore it only if the removal left focus unowned and the same preview still owns the interaction. Use the existing tooltip-safe focus restoration and Mac list/heading fallbacks without synthesizing navigation or resetting the list's active descendant.

#### Popover and control state

Use the visible list rectangle as the shared Radix popover anchor and collision boundary whenever a preview pane occupies space. A placeholder counts as a visible pane; an explicitly hidden or absent pane does not. Otherwise use the toolbar trigger and viewport collision boundary. Change the positioning inputs in place on resize and visibility changes, without replacing or reopening the popover root or content. Keep the trigger as the focus-return target, the themed portal outside the scrollers, and existing Radix dismissal, keyboard navigation, and outside focus handling. If the view itself becomes invalid, the existing close and focus fallback take precedence over repositioning.

Track open menu surfaces in the invoking overlay scope, including nested menu/select surfaces used by View settings, so closing one cannot re-enable tooltips underneath another. Clear suppression on close or unmount and preserve it during the More-to-settings handoff. Do not change tooltip behavior in unrelated scopes.

Use `color-bg-sunken`, `color-text-muted`, and `color-border-control` for the disabled primary fill, ink, and edge. Verify both native-disabled and action-disabled paths without changing the busy style. Verify the actual ink/fill pair reaches 4.5:1 using the shared contrast inventory. No new color tokens are expected.

#### Design system, lab, and documentation

Land each rule in all three places in the same implementation change. The lab uses the production components, not copies of the thresholds or styles.

| Rule | Shared design system | Design lab | `context-agent/wiki/design-system.md` |
| --- | --- | --- | --- |
| Inclusive window thresholds | `useShellWidth`, `shellGeometry`, `ShellFrame`, `PaneFrame` | Full-size shell | Window sizes, with non-overlapping ranges |
| View settings over the list | List boundary and shared Radix `Popover` | Full-size shell with View settings and a preview that can be shown or hidden | Placement in both layouts and anchor switching without lost edits or focus |
| No tooltip while a menu is open | Shared menu/popover and overlay-scoped `Tooltip` suppression | Live view controls and Full-size shell menu triggers | Overlay scope, suppression, and focus return |
| Summary pane cutoff and slot minimum | Named list-pane and summary-slot queries with shared `RowBody` styling | Full-size shell rows with roomy, crowded, and absent summaries | Both measurements, exact cutoffs, and no change to row height or other affordances |
| List-mode actions below 400 | `PreviewPane` measurement, `PreviewHeader`, and shared More menu | Full-size shell preview with the same controls and resize focus behavior | List-mode action order, measurement, cutoff, and explicit Triage exception |
| Neutral disabled primary | Shared `Button` and `IconButton` styles and semantic roles | Gallery's disabled primary text and icon controls in both themes | Button states and token roles |

#### Verification and CI cost

- **Mac geometry and keyboard:** Extend one existing light/compact `live To do geometry, preview and row actions` case in `apps/mac/src/settings/browser.int.test.ts`. Resize the same loaded page through 1280, 960, 860, 640, and 560px and through 899/900/901 and 679/680/681. Verify 439/440/441 in an existing shell case. Assert pane placement and that opening the overlay sidebar leaves pane widths unchanged. Open View settings by menu and shortcut; check that the panel fits the list and does not intersect the preview lead in either layout. Resize while an input in a subpanel owns focus. Check Escape, focus return, and tooltip suppression for both a tooltip already open and hover while a menu is open. Activate an enabled action by keyboard from narrow More, cross a layout boundary with feedback present, and exercise Undo through the existing receipt path. Assert the same list and preview nodes, selected occurrence, and active descendant across resize alone.
- **Anchor changes:** In the existing Full-size shell fixture, drive preview visibility off and back on while View settings remains open and a subpanel input contains draft text and owns focus. In both directions assert the correct anchor and boundary, the same panel and input nodes, unchanged draft, and unchanged focus. Drive visibility through fixture state rather than enabling a shortcut through an open popover. Use a colocated Mac fixture to verify that losing selection or withdrawing the current item does not retain item content; keep the list anchor if a preview placeholder remains, use the toolbar anchor if the pane disappears while the view stays editable, and preserve existing dismissal if the view becomes invalid.
- **Pane boundaries and crowded rows:** Resize panes independently of the window using the existing splitter or lab fixture. Measure the list at 459/460/461 and the list-mode preview at 399/400/401 before checking visibility. In the Full-size shell use a synthetic row titled “Review the rollout checklist before the next deployment window,” with several long property chips, a timestamp, and summary “Waiting for the release owner to sign off.” At a measured list-pane width in 460–480px, assert that its summary slot is below 8ch and no summary text is visible or announced. At the same pane width, prove that a roomy comparison row shows its summary. Widen until the crowded row's slot reaches at least 8ch and verify that its summary returns. Check the precise `< 8ch` comparison with a controlled slot in the same fixture: below the minimum hides, equality shows if the pane permits it. Below 460 verify no summary slot occupies row layout. Check unchanged row height and affordances, the preview title and strip fitting without horizontal overflow, and stable More focus and menu state on expansion. In an existing Triage case, check that a measured Triage item panel below 400px still has the inline Open in source button and no More fallback; do not add a Triage width matrix.
- **Component checks:** Use colocated component/Mac tests for More order, absent commands, checked and disabled parity, current versus cleared or remapped shortcut hints, tooltip lifecycle, and no action or preference write on a layout-only transition. Keep existing accessibility and motion checks.
- **Theme and density:** Extend the existing `packages/ui/src/lab/lab.browser.test.ts` matrix only for disabled primary legibility and stable density-specific row height across the summary cutoff. Check Latte and Macchiato at compact and regular density. Verify inertness, detailed geometry, and keyboard behavior in one theme and density. Reuse fixture pages and browser launches, batch measurements per resize, and wait for observed state rather than sleeping. Do not add a `test.each` dimension, an axe scan per width, or service-backed integration work.
- **Cost and evidence:** Estimate up to **5 seconds** of added Browser fixture time in total, unmeasured at authoring, and **0 seconds** of added work on Integration shard 3, already over its 600-second budget. Keep browser assertions in existing Browser fixture targets; do not change integration discovery, shard allocation, or timeouts. Compare fixture timings before and after on the same runner where available. If the Browser cost exceeds the estimate, consolidate reads and reuse setup without dropping threshold coverage. During implementation, run `pnpm verify`, record unrun groups and why, and report the actual **Browser** job wall time and run link from implementation PR CI, with a comparable baseline when available. Keep timings separate from behavioral assertions.

#### Scope, alternatives, and risks

Use measured panes rather than window-width approximations: dragging the divider can narrow one pane at a fixed window width. A pane cutoff alone would still allow a one-letter summary in crowded rows at or above 460px; the local slot minimum avoids shrinking higher-priority content to keep the summary. Use one stable More menu rather than swapping headers, and switch the View settings anchor rather than recreating the panel. Watch for stale focus restoration, tooltip flashes during overlay handoff, and tests that measure the wrong box.

No service, API, contract, schema, data, logging, row order, search, command inventory, Triage or Reading layout, or #165 page-layout changes. Use synthetic fixtures and retain existing access checks. No earlier issue is required; this slice blocks #165 and can proceed alongside #140–#143 as their prerequisites permit. It builds on #143's merged behavior rather than redefining it.

## Task list

*(Added by task decomposition stage. Planning output only.)*

- [ ] **Story: Keep the list and preview readable while editing or resizing**
  - [ ] **Task: Keep shell thresholds and hide cramped summaries**
    - **Description**: Retain the inclusive window rules and existing shell modes. Add shared pane and row-slot queries for the summary. Update the Full-size shell specimens, design system wiki, and code map.
    - **Acceptance criteria**:
      - [ ] Sidebar folds at 900, preview stacks at 680, and unavailable Chat hides at 440; each keeps its wider behavior one pixel above. Overlay and peek do not resize the panes.
      - [ ] The summary slot is absent below 460. At and above 460, a supplied summary is visible only with at least 8ch of space; the crowded 460–480px fixture shows no fragment and the roomy row still shows its summary.
      - [ ] Resize preserves row height, order, other row affordances, selection, mounted panes, and saved preview share. It triggers no item motion or settings write.
    - **Dependencies**: None
  - [ ] **Task: Place View settings over the list**
    - **Description**: Use a list anchor while a preview pane is visible and the toolbar anchor otherwise. Switch in place without replacing the trigger, portal, or open settings content. Update the lab and design system wiki.
    - **Acceptance criteria**:
      - [ ] The panel fits the visible list and leaves the preview lead unobscured in both layouts; overflowing settings scroll inside the panel.
      - [ ] Resize and anchor switches in both directions preserve the open subpanel, draft input, and focused control for the same editable view. Selection loss, withdrawal, and invalid-view dismissal follow the specified precedence.
      - [ ] Escape and Tab preserve the existing dismissal and focus paths; no-preview placement is unchanged.
    - **Dependencies**: Task: Keep shell thresholds and hide cramped summaries
- [ ] **Story: Keep commands and control states clear at every width**
  - [ ] **Task: Share menu-open tooltip suppression and the disabled primary state**
    - **Description**: Extend shared overlay suppression and apply the existing neutral token roles to disabled primary controls. Update the menu and disabled control specimens and the design system wiki.
    - **Acceptance criteria**:
      - [ ] Opening More or View settings closes any tooltip in the invoking scope. Hover, nested menus, handoff, and automatic focus return do not reopen it; a fresh interaction can show it again.
      - [ ] Disabled primary text and icon buttons have at least 4.5:1 ink-to-fill contrast, cannot activate by pointer or keyboard, and have no enabled hover or press styling. Busy behavior is unchanged.
    - **Dependencies**: None
  - [ ] **Task: Move list-mode preview actions into More without losing focus**
    - **Description**: Use the measured preview pane width and shared header with existing Mac callbacks and shortcut hints. Keep More stable and reuse the existing focus handoff pattern. Update the preview specimen and the design system wiki.
    - **Acceptance criteria**:
      - [ ] In list mode, only More occupies the strip at 399; inline actions remain at 400 and 401. The title fits in both layouts. In Triage, Open in source stays inline below 400 and there is no preview More fallback.
      - [ ] More keeps the specified order and Undo, matches inline availability and checked state, and shows current shortcuts without entries for unshipped commands.
      - [ ] A focused disappearing action hands off to More without opening it. An open menu, surviving focus, selection, and Undo remain usable on resize; newer focus or withdrawal wins over layout restoration.
    - **Dependencies**: Task: Keep shell thresholds and hide cramped summaries; Task: Share menu-open tooltip suppression and the disabled primary state
- [ ] **Story: Verify narrow layouts without increasing integration cost**
  - [ ] **Task: Extend existing fixtures and report verification**
    - **Description**: Add the geometry, focus, shortcut, and state checks in the verification plan to existing tests. Update ownership notes for changed modules and collect implementation CI evidence.
    - **Acceptance criteria**:
      - [ ] Existing pages cover the five requested window widths, both sides and equality of the cutoffs, the crowded row, both anchor transitions, and the Triage exception. Only legibility and density-sensitive row-height checks use the full theme-by-density matrix.
      - [ ] Tests cover stable mount and selection, menu usability, preview lead visibility, unavailable actions, tooltip lifecycle, and Undo after resize.
      - [ ] No new browser launches, browser test permutations, or Integration shard 3 work. Report `pnpm verify` results and any unrun groups, measured fixture cost, and the Browser job duration and link from PR CI.
    - **Dependencies**: Task: Place View settings over the list; Task: Move list-mode preview actions into More without losing focus
