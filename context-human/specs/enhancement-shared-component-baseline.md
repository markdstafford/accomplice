---
created: 2026-12-01
last_updated: 2026-12-01
status: complete
issue: 48
specced_by: autocatalyst
---
# Enhancement: Shared component baseline

## Parent feature

[Design system library](feature-design-system-library.md) (#47) established `@accomplice/ui`, contrast-safe tokens, and one token lab shared by the standalone browser and the Mac development app. That foundation is present on the source branch. This enhancement adds the reusable components and state gallery that #47 deliberately left out.

## What

Add the shared interface components described in the design system and extend the design lab so reviewers can see and exercise every documented state in light and dark, at compact and regular density. The same lab works without the Accomplice service in a browser and in the Mac development app. Existing Mac screens do not change.

## Why

Tokens show that individual colors and sizes work. They do not show whether someone can tell focus from selection, find a field error, or use a menu without a mouse. A shared baseline lets contributors reuse those behaviors and gives reviewers one place to check them before any product screen adopts the components.

## User stories

- A client contributor can import a shared component instead of rebuilding its appearance and keyboard behavior for each screen.
- A reviewer can compare the same states side by side in light and dark, switch density, and inspect transient states such as an open menu or invalid field.
- A keyboard-only reviewer can operate every interactive specimen, tell focus from selection, and return to the invoking control after closing an overlay.
- A contributor can rely on CI to fail when a required specimen is missing, a keyboard contract breaks, the lab has an axe violation, or a new color pairing fails contrast.

## Design changes

### Lab flow

```mermaid
flowchart LR
    A[Open standalone lab or use Mac development shortcut] --> B[Compare light and dark specimens]
    B --> C[Choose compact or regular density]
    C --> D{Inspect a component}
    D -->|Persistent state| E[Read labeled specimen]
    D -->|Interactive state| F[Use pointer or keyboard to reach state]
    F -->|Dismiss or reset| D
    E --> D
```

Keep the existing token specimens, system-following controls, accent picker, and reduced-motion control. Add matching, labeled component sections to both preview columns. Density applies to both columns, the controls, and open overlays. The accent choice applies only to the previews and their overlays. Keep the comparison region keyboard-scrollable at narrow widths, without page-wide horizontal overflow. Overlays must remain in the viewport rather than clipping to the scroller.

```text
Light · Latte                        Dark · Macchiato
Controls                             Controls
  Danger button · busy                 Danger button · busy
  Text field · invalid                 Text field · invalid
    Project name is required.            Project name is required.
Overlays                             Overlays
  [Open example menu]                  [Open example menu]
```

Persistent examples render directly. Hover, focus, press, and open examples have labeled live targets and a repeatable way to enter the state. A visual mirror may make a brief state easier to compare, but it is not an interactive duplicate and never replaces testing the real state. Open modal examples one at a time so they do not compete for focus. All demo actions use invented data and affect only the lab.

### Required specimen inventory

The [design system](../../context-agent/wiki/design-system.md) supplies dimensions and appearance. Each row below applies in **both themes and both densities**. Grouped entries mean each named component gets coverage; combine axes where stated.

| Component | Required states and behavior |
| --- | --- |
| Button; icon button | For each of primary, secondary, ghost, and danger: default, hover, focus, momentary press, disabled, and busy. Also show an icon toggle off and persistently pressed, including pressed plus focus. Disabled and busy actions do not invoke handlers; becoming busy does not displace focus. Every icon button has its own accessible name and a tooltip that opens on hover and keyboard focus, including busy and disabled specimens. Keep a disabled icon button focusable for its explanation without allowing activation. Include a key hint when supplied; emit `aria-keyshortcuts` only for an actual shortcut. |
| Text field; secret field | For each: default, focus, filled, placeholder, disabled, invalid with visible error, and help. The label names the input; associate help and error programmatically and expose invalid state. The secret field uses the code typeface and starts masked. Its named Show/Hide icon button preserves the DOM value and keeps focus on the toggle. Disabled prevents both edit and reveal. Do not mirror the secret in React state, status text, logs, or another node. |
| Select; menu; context menu | Each shows an open surface with a highlighted item, a distinct current item, a disabled item, and key hints. Show the select's closed trigger and selected value too. Arrow navigation and supported typeahead work; activation commits only an enabled choice. Support right-click and keyboard opening for the context menu (Context Menu key or Shift+F10). Key hints do not register shortcuts. |
| Switch; checkbox; radio; segmented control | Off/on or unselected/selected, focus, and disabled for each; include a selected-and-focused example. Use Space or the appropriate activation key, and arrows within single-choice groups. Segment selection uses the documented tint, a meaningful non-color cue, and exposed single-choice state; focus adds a separate outline. |
| Section label; form row; card; panel | Show the documented section label, both sunken surfaces with their own radii and no border, and form rows with base, help, error, and Saved examples. Label and control edges do not shift when a message appears. The Saved note sits in the margin and is announced as a status without moving focus. The lab simulates saving; the shared row does not save anything. |
| Dialog; popover; tooltip | Show closed triggers and open content. A named dialog uses a scrim, moves focus inside, and traps it until dismissal. A popover does not trap focus. Escape dismisses only the top layer and returns focus to its trigger or a logical surviving target; in the Mac lab it does not also close the lab. A tooltip is noninteractive and dismissible and keeps its inverted surface in both themes. |
| Toast; undo marker | Show one toast at a time, centered at the bottom of the invoking preview's visible content area as defined below, and announce it without stealing focus. Show an in-row undo marker with action text, a synthetic title, and a keyboard-operable Undo button. Show the key hint only on the example that is next to undo. Use local demo state to exercise undo and expiry. Do not build the product undo stack or toast routing. |
| Badge; tag; single-select value; banner | Show all five badge tones (ok, warn, danger, accent, plain), each with and without a dot. Show the neutral squared tag and the neutral single-select label with a status dot and readable label. Show warn and danger banners. Meaning does not rely on color alone. |
| Rows and selection | Show read and unread rows with a title, muted truncating state line, right-aligned property chips, and time; include selected, keyboard-focused, and selected-plus-focused states. Selection uses an inset 1.5px accent ring, 6px radius, and tint without recoloring the contents. Keyboard focus adds a 2px `color-ring` outline 2px outside the row. Show a current nav item and active chip with tint, no selection ring, and a non-color current cue distinct from focus. Do not add a live view or navigation system. |
| State pane; skeleton | Show centered empty and error examples with a mark, title, explanatory line, and at most one action; no stale rows or preview appear behind them. Show row and preview skeletons. Skeletons have no pretend interactive elements and stop pulsing with either lab or OS reduced motion. The caller decides when to show loading. |
| Key cap and `Keys` | Show a single key (`E`), a combination (⌘ and K side by side), a sequence (`G` then `J`), and alternatives (`J` or `↓`). Use the same rendering in tooltips, menu items, and standalone specimens. Give symbols and relationships a readable spoken form without announcing decorative caps twice. Do not add binding or shortcut execution. |

### Overlay treatment

Select, menu, context menu, dialog, popover, and toast use `overlay-bg`, `overlay-border`, and `overlay-shadow` from the invoking scope. Macchiato uses a raised tone with no edge; Latte uses the page tone with a decorative one-pixel edge. Dialog scrims use the semantic scrim role.

The tooltip uses the same edge and shadow as other overlays, but substitutes its documented inverted fill for `overlay-bg`. It has one painted surface: `color-text` fills the entire tooltip up to its edge, and `color-bg` colors its text and key-hint glyphs. There is no outer overlay fill, separate inner label surface, or padded frame. Verify 4.5:1 for `color-bg` text against `color-text` fill, not against `overlay-bg`. Record this surface override in the design system in the same change as the tooltip.

### Alignment and toast placement

In each preview, use one pane-local reference edge. The section heading and form label start 16 CSS px from it; row and card specimen fills start 8 CSS px from it. In the first column the heading still shares the toolbar's text edge. Use Lucide icons at 14px, 1.75 stroke, and `currentColor`. Label the control, not its decorative SVG.

For the toast, the visible content area is the intersection of the invoking preview's content rectangle, the comparison scroller's visible client rectangle, and the lab viewport. Center the toast horizontally in that intersection, with its bottom edge 8 CSS px above the intersection's bottom edge. Anchor to this rectangle even though the toast mounts outside the scroller. Recompute after scroll or resize; allow the message to wrap to fit. If the intersection is empty or the toast cannot fit inside it, dismiss rather than clipping or jumping to the other preview. Opening a toast from the other preview replaces the first and uses the second preview's tokens and anchor. A toast never moves focus.

### Scope boundary

Do not migrate, redesign, or wire new behavior into `apps/mac` screens. Preserve the lab shortcut and host entry; the expanded lab remains available only through `mac:dev` or standalone loopback Vite. Do not add the four-style row-motion gallery, settings persistence, a shortcut registry, product actions, service calls, or lab code in packaged Mac builds.

## Technical changes

### Affected files

| Area | Change |
| --- | --- |
| `packages/ui/src/components/` (new), `packages/ui/src/index.ts`, `packages/ui/package.json`, `pnpm-lock.yaml` | Add typed components and production exports, including icon and shortcut helpers. Add only necessary external packages. Keep `@accomplice/ui/lab` separate. |
| `packages/ui/styles/components.css` (new), `styles/fixed.css`, `src/tokens/pairings.ts` and token tests under `packages/ui/` | Add scoped styles and named shared measures. Cover new color uses; change derivation and regenerate theme CSS only if needed. Leave `mac-compat.css` alone. |
| `packages/ui/src/lab/design-lab.tsx`, `lab.css`, `lab.browser.test.ts`, and new lab fixtures/tests | Add the gallery, scope overlay mounts, and extend Playwright and axe. Preserve both lab hosts and the token checks. |
| `eslint.config.mjs`, `tools/style-policy/`, policy fixtures, UI lint target as needed | Keep the Mac no-one-off rule and enforce semantic-only component styles at the library boundary. Include policy files and fixtures in the inputs of checks that depend on them. |
| `.github/workflows/ci.yml` | Reuse Common checks and pinned Chromium. Change wiring only if needed so the affected UI test target runs the expanded lab suite on PRs and the main build continues to run it. |
| `context-agent/wiki/design-system.md`, `code-map.md`, `commands.md`, and `design-system-verification.md` | Record the component API, inventory, tooltip treatment, overlay scope, checks, and verification evidence. Record new durable technical decisions under `context-agent/decisions/`. |

### Changes

**Architecture and public API.** Follow [ADR-010](../adrs/adr-010-client-stack.md), [ADR-012](../adrs/adr-012-design-tokens.md) through [ADR-015](../adrs/adr-015-design-system-library.md), the [UI standard](../../context-agent/standards/ui.md), and the [UX concept](../concepts/ux.md). The lab imports the production components; production entries do not import or re-export gallery code. Export component styles separately so clients can adopt them without changing Mac base styles. Keep existing exports available. Callers own values, business validation, save results, and product actions. Use stable IDs for labels, descriptions, and errors. No data model, migration, SDK, service API, native capability, or CSP changes.

**Icon button contract.** `IconButton` requires a nonblank `label` prop. Use it for the accessible name and always render it inside the internal Radix tooltip; callers cannot opt out or satisfy the contract with a native `title`. An optional key hint supplements the tooltip, not the accessible name. If the action is disabled or busy and remains discoverable, expose `aria-disabled`, add `aria-busy` when busy, and suppress pointer, keyboard, and form activation while keeping the tooltip trigger focusable. Use `IconButton` for Show/Hide in the secret field and for every icon-only action in the gallery.

**Primitives and dependencies.** Wrap Radix Select, Switch, Checkbox, Radio Group, single-selection Toggle Group, Dialog, Popover, Dropdown Menu, Context Menu, Tooltip, and Toast; use Radix Toggle for persistent icon toggles. Use native buttons, inputs, and semantic structure where Radix supplies no equivalent primitive. Preserve native and Radix focus, role, and keyboard behavior. If a host does not generate a context-menu event from the keyboard, bridge the standard gesture to the same Radix opening path rather than maintaining a second menu. Reuse the installed Radix Dialog. For each new direct external package, including Lucide, choose the newest eligible compatible stable release at least two weeks old at selection time, use an exact pin, and update the lockfile. Record package, pin, release date, and cutoff for the eventual implementation PR.

**Scope and focus.** Use an explicit portal target for the originating UI scope. In the lab, mount outside the comparison scroller but inside the active lab modal when hosted in Mac. If the target is outside its preview subtree, give it the same theme, semantic accent overrides, density, type, and reduced-motion scope from the same inputs. Place nested overlays inside their owning modal's accessible and focusable subtree, not under `document.body` where the parent modal can hide them. Verify Radix Select content, the Toast viewport, and a popover inside a dialog. For the toast, compute placement from the measured visible content rectangle, not the portal target's bounds. Release state and geometry observers on dismissal. Preserve the existing Mac host focus behavior and shortcut gate.

**State and privacy.** Keep the secret in an uncontrolled password input; toggle its type without re-mounting it. Read it only at an owning form's explicit submission boundary if the caller needs it. Use a made-up sentinel to test reveal and mask. Keep demo state, toast replacement, and deterministic expiry controls in the lab rather than an app-wide store. Do not add runtime telemetry or include field values in test diagnostics.

**Semantic styles and contrast.** Before component styling starts, enable the policy check for production component sources and styles. Components consume semantic roles only. Palette reads are confined to token inputs, derivation, and preview token plumbing. Every task that adds or changes a color use must cover it in `packages/ui/src/tokens/pairings.ts` and pass the contrast tests in the same change as the component or gallery style. Reuse an existing pairing only if it covers the actual foreground and surface. For the tooltip, explicitly cover the reversed `bg` foreground on `text` background in the typed inventory and tests; if necessary, extend the inventory types and derivation constraint mapping without deriving a separate tooltip color. Check meaningful marks on their actual surfaces and focus against the outer surface. Use 4.5:1 for text and 3:1 for meaningful control edges and graphics. Do not use opacity or hard-coded colors to bypass those checks. The decorative overlay and key-cap edges, scrim, and shadow are not contrast indicators.

### Automated verification in Common checks

| Check | Pass condition |
| --- | --- |
| Inventory | Stable component/state IDs match an explicit required-state inventory derived from the spec, independent of the fixture list. Browser tests check rendered or reachable live states for both previews at each density. Removing a required specimen or making its live state unreachable fails. Cover all four button variants through the listed states and each badge tone with and without a dot. |
| Browser and axe | Extend `pnpm nx run @accomplice/ui:test` with the existing Playwright/axe harness. For surrounding light/compact, light/regular, dark/compact, and dark/regular, assert both fixed preview scopes, run a full-page resting audit, and audit each overlay type open in each preview one at a time. Include invalid/help fields and live feedback. Wait on observable state, not sleeps. Fail on any violation and report the rule, nodes, theme, density, and specimen state. |
| Keyboard and focus | In both previews at both densities, Playwright drives each interactive family using Tab/Shift+Tab and its standard keys. Assert that enabled actions activate, choices commit and groups navigate by arrow, context menu opens from the keyboard, disabled/busy actions do not fire, and state changes do not strand focus. Assert modal containment, top-layer-only Escape, focus on the invoking or surviving target, and a real visible focus outline distinct from selection. For the selected-and-focused row, assert an inset 1.5px selection ring and an outer 2px outline with 2px offset coexist; for other selectable controls, assert the selection cue remains when the focus outline appears. Check help/error associations, reveal without losing the input value, and accessible status output without stealing focus. |
| Icon buttons | Enumerate every live icon-button specimen, including toggle states, disabled and busy cases, and Show/Hide actions. Assert its accessible name with the tooltip closed. Independently hover and reach it by keyboard, starting with the tooltip closed each time; assert a visible tooltip with the matching label on both paths. Fail if either path lacks a tooltip. Test that interactively changing the label updates the name and tooltip together. |
| Overlay styles | After a preview accent change, assert the invoking theme, density, accent, and `color-scheme` on portal content. For ordinary overlays assert the computed `overlay-bg`, light 1px/dark 0px edge, and shared shadow. For each theme's tooltip assert one painted background from `color-text`, text and hint glyphs from `color-bg`, the same edge widths and shadows, and no second painted surface. Verify the tooltip's reversed contrast pair in the derivation suite. |
| Toast geometry and motion | At 1280px and a horizontally scrolled 680px lab viewport, trigger each preview's toast. In each case assert its center is within 1 CSS px of the visible-area midpoint and its bottom is 8 CSS px above the visible-area bottom within 1 CSS px. Assert it stays inside the area, repositions on scroll/resize while it fits, and dismisses when that area disappears. Trigger from the other preview and assert replacement, matching tokens, and unchanged focus. Assert skeleton pulse is suppressed by either reduced-motion path. Keep the existing 320px no-page-overflow check. |
| Policy, contrast, and release guards | The real UI lint path rejects raw colors and palette access and accepts semantic use; Mac lint and boundary fixtures pass. Derivation verifies every required pairing on shipped palettes, supported accents, and existing difficult inputs. Generated CSS has no drift. Frozen install, build, lint, typecheck, and affected UI tests pass. Existing Mac tests and native checks pass; the asset guards exclude lab code, gallery fixtures, and shortcut registration from both production and debug packaging web assets. |

### Manual review evidence

- In the standalone lab, check 1280×800 (the design system's alignment reference), 900×800, and 680×800 CSS px. These widths exercise the documented window thresholds without implementing the Mac shell's responsive changes. Check both densities and both preview themes at each width. Measure each preview from its local pane origin: section heading and form label at 16px, row and card fills at 8px. The toolbar and first heading share the 16px edge. Record the observed offsets, rounded to CSS pixels.
- Against the design system's Components, Rows and selection, and overlay rules, confirm that hover and press are recognizable, selection stays visible under keyboard focus, focus is never clipped, and menu content and toast remain readable after scrolling the comparison region. Tab and Shift+Tab through each section without a mouse; the order follows the visible layout and no enabled specimen is skipped or trapped outside an open modal. Check that the 680px view can reach both columns without page-wide horizontal scrolling.
- With the service stopped, smoke-test the standalone URL and ⌘⇧D under `mac:dev`. In the Mac lab, open a specimen dialog and its nested overlay. Three Escapes close the nested overlay, then the specimen dialog, then the lab; focus returns to the previous app target. Confirm the shortcut has no lab effect in a packaged build. These host checks do not authorize changes to Mac screens.
- Record the width, theme, density, measured offsets, visual and keyboard outcomes, overlay placement, and host results in `context-agent/wiki/design-system-verification.md`. Record each check as pass, fail, or unrun. Manual evidence is required for implementation review; it is not an axe result or a replacement for the Playwright gate.

**Alternatives and risks.** A separate explorer would duplicate the host and would not prove behavior under the Mac lab modal. Static replicas would miss the real accessibility tree, keyboard behavior, and portal theme. Use live shared components with deterministic fixtures. Explicit scope and geometry checks catch escaped overlays; deliberate selected-and-focused cases catch confusing focus; open-state assertions prevent an axe pass on a page where the overlay never opened.

## Task list

These tasks are planning output for human review, not permission to implement. The same-change pairing rule in Technical changes applies to every task that introduces a color use.

- [ ] **Story: Set up shared component checks and exports**
  - [ ] **Task: Prepare the shared entry and dependency pins**
    - **Description**: Define production component and style exports, keep the lab entry separate, and verify direct Radix and Lucide selections against the dependency rule.
    - **Acceptance criteria**:
      - [ ] Frozen install resolves exact pins; record package, version, release date, and eligibility cutoff for the eventual implementation PR.
      - [ ] Existing imports resolve and production component entries do not import the gallery or compatibility styles.
    - **Dependencies**: #47, present on the source branch.
  - [ ] **Task: Enable semantic styling checks before component work**
    - **Description**: Enforce semantic-only styling in component modules and styles. Exercise the actual UI lint path and preserve Mac rules and boundaries.
    - **Acceptance criteria**:
      - [ ] The UI lint rule rejects both raw-color and palette-access fixtures and passes a semantic-use fixture. Mac lint and import boundary checks still pass.
      - [ ] Policy changes invalidate the relevant check cache, and each component task can run the pairing and derivation tests for its own changes.
    - **Dependencies**: Task: Prepare the shared entry and dependency pins.
- [ ] **Story: Share controls and overlay behavior**
  - [ ] **Task: Build icons and shortcut hints**
    - **Description**: Add Lucide defaults and reusable `KeyCap` and `Keys` rendering.
    - **Acceptance criteria**:
      - [ ] Icons use 14px, 1.75 stroke, and `currentColor`. All four shortcut forms have readable text equivalents and do not register actions.
    - **Dependencies**: Task: Enable semantic styling checks before component work.
  - [ ] **Task: Build scoped dialogs, popovers, and tooltips**
    - **Description**: Add shared overlay styles and portal targeting, then implement the Radix wrappers.
    - **Acceptance criteria**:
      - [ ] Dialogs and popovers use the invoking scope's overlay treatment. Dialogs have a scrim and trap focus; a nested overlay closes first and returns focus without closing its parent.
      - [ ] A tooltip uses one inverted surface with the shared edge and shadow. The reversed contrast pairing passes, and `design-system.md` records the single-surface rule in the same change.
    - **Dependencies**: Task: Build icons and shortcut hints.
  - [ ] **Task: Build buttons and icon buttons**
    - **Description**: Add all four variants, momentary and persistent press behavior, busy and disabled behavior, and the mandatory icon tooltip.
    - **Acceptance criteria**:
      - [ ] Momentary press and persistent toggle state are distinct; disabled and busy controls do not activate.
      - [ ] `IconButton` requires a nonblank label, uses it for the accessible name, and always renders it in the internal tooltip. Hover and keyboard focus both open the tooltip, including when the action is busy or disabled.
    - **Dependencies**: Task: Build scoped dialogs, popovers, and tooltips.
  - [ ] **Task: Build fields and form rows**
    - **Description**: Add native text and secret fields and form rows with associated label, help, error, and Saved messaging.
    - **Acceptance criteria**:
      - [ ] Field states expose the right name and descriptions without shifting edges; Saved announces without moving focus.
      - [ ] An `IconButton` toggles secret reveal without losing the uncontrolled value or focus. Disabled prevents editing and reveal; the sentinel is not copied into state, messages, or logs.
    - **Dependencies**: Task: Build buttons and icon buttons.
  - [ ] **Task: Build choice controls**
    - **Description**: Wrap Radix Switch, Checkbox, Radio Group, and single-selection Toggle Group with token styles.
    - **Acceptance criteria**:
      - [ ] Selection is announced and remains visually distinct from keyboard focus, including when both are present. Disabled items do not change state.
      - [ ] Keyboard activation and group navigation work without a pointer.
    - **Dependencies**: Task: Enable semantic styling checks before component work.
  - [ ] **Task: Build selects and menus**
    - **Description**: Wrap Radix Select, Dropdown Menu, and Context Menu with shared overlay scope and key hints.
    - **Acceptance criteria**:
      - [ ] Each overlay distinguishes highlight, current state, and disabled items; only an enabled choice can activate.
      - [ ] Keyboard open, navigation, commit, and dismissal work. The context menu opens by right-click and by keyboard.
    - **Dependencies**: Task: Build scoped dialogs, popovers, and tooltips.
- [ ] **Story: Share structure and feedback**
  - [ ] **Task: Build structure and status displays**
    - **Description**: Add section labels, cards, panels, badges, tags, single-select values, and banners.
    - **Acceptance criteria**:
      - [ ] Structure uses the documented type, radius, and sunken-surface rules. Badges and tags have distinct shapes.
      - [ ] All specified status and dot variants render. Meaningful status remains readable without color.
    - **Dependencies**: Task: Enable semantic styling checks before component work.
  - [ ] **Task: Build rows and undo markers**
    - **Description**: Add the row, current nav item, active chip, and in-place undo marker without live navigation or undo-stack logic.
    - **Acceptance criteria**:
      - [ ] Unread, selected, and focused rows retain content colors; selected plus focused shows both rings. Current nav items and active chips do not use the selection ring.
      - [ ] Undo can be invoked by keyboard; the demo can distinguish which marker is next and exercise expiry.
    - **Dependencies**: Task: Build structure and status displays; Task: Build buttons and icon buttons.
  - [ ] **Task: Build scoped toast feedback**
    - **Description**: Wrap Radix Toast and add lab coordination and placement against the visible preview rectangle.
    - **Acceptance criteria**:
      - [ ] One toast is shown at a time, uses the invoking preview's tokens, and announces without moving focus.
      - [ ] Bounds follow the specified center and 8px bottom gap, including when the preview is partially scrolled. The toast dismisses when it cannot fit rather than crossing into the other preview.
    - **Dependencies**: Task: Build scoped dialogs, popovers, and tooltips.
  - [ ] **Task: Build state panes and skeletons**
    - **Description**: Add empty and error panes and row and preview skeletons without coupling them to service state.
    - **Acceptance criteria**:
      - [ ] Empty and error examples have a mark, text, and at most one operable action, with no stale content.
      - [ ] Both skeletons render without focusable placeholders and do not pulse when reduced motion is active.
    - **Dependencies**: Task: Build structure and status displays.
- [ ] **Story: Review every state in the lab**
  - [ ] **Task: Add the two-theme component gallery**
    - **Description**: Place the shared components and labeled fixtures in both previews, with repeatable ways to enter live states and an independent required-state inventory.
    - **Acceptance criteria**:
      - [ ] Every required specimen is present or reachable in both previews at both densities; coverage fails when a required specimen is removed.
      - [ ] Token displays and controls still work. The comparison scrolls without page-wide overflow, and gallery interactions are local and synthetic.
    - **Dependencies**: Task: Build fields and form rows; Task: Build choice controls; Task: Build selects and menus; Task: Build rows and undo markers; Task: Build scoped toast feedback; Task: Build state panes and skeletons.
  - [ ] **Task: Extend browser audits and keyboard tests**
    - **Description**: Add the Playwright and axe gates specified above for state coverage, keyboard operation, names, focus, overlay styles, and placement.
    - **Acceptance criteria**:
      - [ ] Common checks run the suite in all four surrounding theme/density cases and audit both preview themes and each real open overlay; axe reports zero violations.
      - [ ] Playwright verifies real keyboard actions and distinct visible focus, every icon-button tooltip on both hover and keyboard focus, single-surface inverted tooltip styles, and toast geometry at both specified widths.
    - **Dependencies**: Task: Add the two-theme component gallery.
  - [ ] **Task: Verify hosts and document the shipped baseline**
    - **Description**: Run build and packaging guards, perform the manual visual and keyboard review and native smoke check, and update the agent references.
    - **Acceptance criteria**:
      - [ ] Manual evidence in `context-agent/wiki/design-system-verification.md` records the 1280px, 900px, and 680px checks, the 16px text and 8px fill measurements, and pass/fail/unrun results for keyboard flow and overlay placement in both themes and densities.
      - [ ] Both lab hosts work without the service; nested Escape preserves the outer host until dismissed. Packaged assets exclude the lab. Existing Mac screens and tests are unchanged; Common checks and macOS native checks pass.
      - [ ] The design system, code map, and commands describe the shipped components, state coverage, scope behavior, and check commands. Verification records new package pins and release dates for the eventual implementation PR.
    - **Dependencies**: Task: Extend browser audits and keyboard tests.
