---
created: 2026-12-01
last_updated: 2026-12-01
status: complete
issue: 47
specced_by: autocatalyst
---
# Design system library

## What

Accomplice gets one set of design tokens: named values for color, type, spacing, shape, control size, and motion. The light and dark themes retain the character of their source palettes while adjusting colors where needed for readability. The existing Mac screens adopt the shared font, page background, and default text color without a component redesign.

A developer-only design lab shows the tokens side by side in light and dark. It works in the Mac app launched with the development server and in a browser without a running Accomplice service.

## Why

A color that works as a swatch may fail as secondary text, a focus ring, or a control edge. The system should make those decisions once and check them automatically. The lab gives reviewers a place to see the rendered result and measure contrast before a token change reaches users.

## Personas

- **Enzo: engineering manager** ([product overview](../app.md#personas)) — Uses the Mac app and needs readable text and controls as his system appearance changes. He can inspect the lab when reviewing a client change without setting up the service.
- **Client contributor** (internal role) — Adds or reviews interface code and needs build checks that catch styling and contrast regressions.

## Narratives

### Enzo changes system appearance

Enzo opens the existing Mac app in light mode. It uses the shared typeface, page color, and default text color. When he switches macOS to dark mode, the base styles update without a restart. His current screen and selection stay where they are.

### A contributor checks an accent

A contributor opens the design lab in a browser with the service stopped. They pick a different accent and compare the light and dark previews. Each contrast pairing shows the actual colors, its measured ratio, and the target. They switch to regular density and use the keyboard to check the controls with reduced motion.

Before submitting the change, they launch the Mac app with the development server and use the lab shortcut to see the same screen in the web view. The release bundle has neither the shortcut nor the lab code.

## User stories

**Enzo changes system appearance**

- Enzo can read the existing screens using the shared base styles in either system appearance.
- Enzo can switch system appearance without losing the current screen or selection.
- Enzo can use the release app without the development shortcut taking over a key binding.

**A contributor checks an accent**

- A contributor can open the lab without a service in a browser and by shortcut in the Mac development-server app.
- A contributor can compare one accent choice across both themes and see the measured contrast for each supported pairing.
- A contributor can check both densities and preview reduced motion without changing app settings.
- A contributor gets a failing check when derivation breaks a contrast rule or client code introduces one-off styling.

## Goals

- Meet 4.5:1 for every supported text pairing and 3:1 for every supported control edge, focus indicator, and meaningful graphic pairing. Verify both shipped palettes, all offered accent choices, and fixed difficult palettes through `pnpm nx run @accomplice/ui:test`.
- Make raw colors, arbitrary Tailwind values, and inline styling fail Mac lint. Prove that the Mac app can import the UI library and that non-client consumers cannot.
- Open the same token lab in the Mac development-server app and at a documented browser URL. Always show both preview themes; run axe for each combination of light and dark surrounding controls and compact and regular density. Exclude the lab from packaged Mac builds.
- Keep existing Mac client tests unchanged and passing. Pass both **Common checks** and **macOS native checks**.

## Non-goals

- No new product components, icon set, shortcut key caps, shell layout, or component restyling. The lab starts with token specimens and controls, not a component-state or row-motion gallery.
- No new appearance settings UI, settings storage, theme import, or changes to existing motion settings, motion styles, or service contracts. Expose token overrides for later work without adding the user-facing setting now.
- No service, SDK, or native transport changes. No hosted lab or lab in packaged builds, including debug bundles.

## Related features

The design baseline (#43, merged in PR #46) is present. Follow [ADR-012](../adrs/adr-012-design-tokens.md), [ADR-013](../adrs/adr-013-design-settings.md), [ADR-014](../adrs/adr-014-design-system-enforcement.md), and [ADR-015](../adrs/adr-015-design-system-library.md), the [UX concept](../concepts/ux.md), the [design system](../../context-agent/wiki/design-system.md), and the [UI standard](../../context-agent/standards/ui.md). The [Mac live view](feature-mac-client-live-view.md) and [native HTTP transport](feature-mac-client-native-http-transport.md) are behavior baselines, not redesign targets.

## Design spec

### Entry and exit

```mermaid
flowchart LR
    A[Open Mac app] --> B{Launched via mac:dev?}
    B -->|Yes| C[Press the lab shortcut]
    B -->|No| D[Continue in the app; no lab action]
    E[Open the standalone Vite URL] --> F[Inspect light and dark previews]
    C --> F
    F --> G[Change density, accent, or reduced motion]
    G --> F
    F -->|Mac: Close lab or Escape| H[Return to the prior app screen and focus]
```

For this feature, **Mac development build** means the existing `pnpm nx run mac:dev` workflow, where the Tauri window loads the Mac Vite development server. Packaged builds use built web assets, even when the native binary is a debug build such as `tauri build --debug`. They do not expose the lab. The browser entry is separate.

The lab opens in the Mac development app even when the service is down. Opening moves focus to the lab heading and keeps the underlying app out of the tab and accessibility order without resetting its state. Close lab and Escape return focus to the previous target, or to the app heading if that target is gone. Escape first dismisses an open child control. The standalone page opens directly in the lab and has no Close lab action.

### Layout and controls

```text
Design lab                                  [Close lab: Mac only]
Density [Compact / Regular]  Accent [Mauve ▼]  Reduced motion [Off / On]

Light · Latte                     Dark · Macchiato
Color roles and ratios            Color roles and ratios
Type scale                        Type scale
Spacing and radius                Spacing and radius
```

- The surrounding lab interface—the page background, heading, control bar, and Mac-only Close lab button—follows system appearance in both hosts. It uses the shipped default accent for its current theme. The previews remain explicitly Latte and Macchiato regardless of system appearance. A system change updates the surrounding interface without resetting lab choices or swapping the previews.
- Defaults are compact, mauve, and the system reduced-motion preference. Density applies to the whole lab, including its controls; accent changes apply only to the previews. The picker shows only named hues available in both shipped palettes and applies each theme's own swatch. No choice changes app settings.
- Keep the theme columns side by side. At narrow widths, keep controls reachable and allow a labeled comparison region to scroll horizontally rather than clipping previews or creating page-wide overflow. Give each column its own heading and theme scope.
- Show actual foregrounds and backgrounds with role names, measured ratios, targets, and a text result. Color alone never conveys pass or fail. Show dividers, overlay edges, shadows, and scrims as decorative specimens without standalone pass/fail targets. Show the overlay against its page and check the content drawn inside it.
- Show the approved type scale and code face, and named spacing, radius, and control sizes. Use token-based focus styling and Radix primitives where available. Use a small token-timed specimen transition to demonstrate motion, not a row-motion gallery. If the OS requires reduced motion, suppress that transition, show that the setting is enforced, and do not offer to disable it.

### Owner decision for human review

**Which shortcut opens the lab in the Mac development app?** The design baseline leaves this to the owner. Choose the binding before wiring the Mac entry, check it against existing and reserved shortcuts, and register it once for development only. Do not guess a binding or add it to production rebinding. The browser entry does not depend on this choice.

## Tech spec

### Introduction and overview

Use the existing pnpm/Nx and React/Vite/Tailwind v4 setup (ADR-002 and ADR-010). `packages/ui` is a private workspace library named `@accomplice/ui`. A **palette** holds source colors. A **semantic token** names a role, such as page text. A **pairing** names a foreground or edge and the background it must contrast against. The guarantee covers documented uses, not every possible combination of two tokens. No API, schema, or migration changes.

### System design and architecture

```mermaid
flowchart LR
    P[Shipped palettes and fixed tokens] --> D[Pure derivation in packages/ui]
    D --> C[Generated Tailwind theme CSS]
    C --> M[Mac app base styles]
    C --> L[Shared lab screen in packages/ui]
    D --> L
    V[Standalone Vite entry] --> L
    W[Mac development-server entry] --> L
    M --> S[Existing SDK and service path, unchanged]
```

- Expose production entry points for base/theme CSS and presentation helpers. Keep the lab in a separate entry that production entries never import or re-export. The UI library has no SDK, product logic, or data fetching.
- Give the library `type:lib` and `scope:client`. Use a UI-specific tag and a client-app-specific allowance so the rule means **client applications only**, not all clients or all apps. Preserve the existing client-to-contract allowance. Enforce the boundary for root and subpath imports, supplementing Nx with a stylesheet import check where its TypeScript rule does not see them. The UI project does not depend on another workspace project.
- Follow existing build and test conventions. Mac and lab builds consume the same generated token artifacts. Include palette, generator, CSS, fonts, and lint policy inputs in the relevant Nx hashes and affected selection. Verify resolution on a clean frozen install before libraries are built.

```mermaid
sequenceDiagram
    actor Contributor
    participant Lab as Shared lab
    participant Derive as Token derivation
    participant Views as Scoped light and dark specimens
    Contributor->>Lab: Select an accent hue
    Lab->>Derive: Derive once for each theme's swatch
    Derive-->>Lab: Semantic colors for both themes
    Lab->>Views: Apply scoped variables and show measured pairings
    Views-->>Contributor: Updated colors, ratios, and targets
```

### Detailed design

**Palette and output.** Accept opaque sRGB colors for page, sunken, and deep backgrounds; primary and muted text; accent; and ok, warn, and danger hues. Include source colors for borders and ordered optional tone candidates for muted text and lighter overlays. Keep Catppuccin swatches and hue lookup inside the library. Use Latte and Macchiato with mauve by default, and pass accents as resolved colors, not arbitrary CSS strings. The pure function returns semantic colors and the overlay treatment; fixed tokens are separate. Reject malformed or incomplete palettes. A failed runtime update leaves the last valid theme active; invalid shipped inputs fail the build.

**Pairing contract.** Use a typed inventory shared by the lab and tests. Independently assert which rows are required so removing a pairing cannot make a regression pass. Measure emitted, quantized sRGB values using WCAG relative luminance: `(Llighter + 0.05) / (Ldarker + 0.05)`. Measure effective colors after compositing where a specimen uses transparency. Compare unrounded results; show enough precision or round down so a failure cannot display as a pass.

| Roles | Required pairings | Minimum |
| --- | --- | --- |
| Body and muted text, including placeholders | Page, sunken, deep, overlay, and each accent or status tint on which the role is used | 4.5:1 |
| Accent text | Page and supported accent tints, including the strong tint where used | 4.5:1 |
| Ok, warn, and danger text | Page and each role's own tint | 4.5:1 |
| On-accent text | Accent fill | 4.5:1 |
| Accent fill used for a control or meaningful mark | Supported surrounding surfaces, including accent tint when used as the background of a selection ring | 3:1 |
| Control border and focus ring | Every supported adjacent surface, including tints where used; for an offset ring, measure against the adjacent outer surface | 3:1 |

The one-pixel overlay edge is decorative. It uses `color-border-strong` as specified in the design system and does not impose a ratio against the page or darken the shared key-cap border. Overlay text, controls, and focus indicators still meet their targets against `overlay-bg`. Decorative dividers, tints used only as backgrounds, and shadows have no standalone threshold. A tint cannot be the sole indicator of a meaningful selection if it does not meet the indicator target. Document a new use in the pairing inventory before a consumer relies on it.

**Derivation order and edge cases.**

1. Resolve structural tones. If the palette has a lighter background tone than the page, use the nearest lighter tone for the overlay with a soft shadow and no edge. Otherwise use the page tone, a one-pixel decorative `color-border-strong` edge, and a lighter shadow. Use tone values, not theme names, to select the branch. Macchiato takes the lighter-tone branch; Latte takes the edge branch.
2. Blend accent and status source hues toward the page for their tints. The strong accent tint uses more accent than the normal tint. Derive foregrounds against the final surfaces, not the source swatches. For muted text choose the least prominent approved tone that passes all its pairings, using the baseline source choices of Latte `subtext1` and Macchiato `subtext0` when they pass.
3. Preserve a selected source exactly if it passes every pairing for its role. Otherwise search lighter and darker in a perceptual color space such as OKLCH, keeping hue fixed and reducing chroma only as needed to fit sRGB. Use a bounded search with a stable tie break to find the smallest passing lightness change among candidates, including neutral endpoints. Check after sRGB conversion and quantization. Derive on-accent text against the final accent fill. Never emit a best-effort failure.
4. If no shared foreground can pass across its surfaces, first weaken its tints toward their base and retry. If it still cannot pass, normalize the surfaces and tints to a single contrast band, chosen by whether black or white has higher contrast on the requested page (fixed tie break). Use relative luminance at most 0.15 for the dark band or at least 0.25 for the light band. Preserve the page if it already fits and still leaves room for the required tone order; reserve a distinct lighter step for the lighter-overlay branch. Re-derive against those surfaces. An opposite neutral endpoint then gives at least 5:1 on dark surfaces or 6:1 on light surfaces, and an accent fill at that endpoint admits on-accent text at the other endpoint. This extreme-input fallback keeps the original overlay branch and is not a per-theme override. Recheck the entire required inventory before publishing.

**CSS, defaults, and fonts.** Map semantic roles to Tailwind v4 theme variables; keep raw palette values private. Generate both shipped defaults with the function used at runtime. In the Mac app, use the system theme and matching `color-scheme`, compact density, and mauve before the service responds. In both lab hosts, give the lab root explicit system-selected tokens and matching `color-scheme` from `prefers-color-scheme`. Keep any portaled lab controls in that scope. Each preview overrides both semantic colors and `color-scheme` explicitly, and runtime accent overrides apply only to that preview. Lab styles and choices never affect the underlying app.

Use the design system's type sizes (11/12/13/14/16/20px), line heights (16/20px), weights (400/500/600), and tabular numerals; spacing (4/8/12/16/20/24px); radius (4/6/8px and full); compact control/row/toolbar sizes (28/32/40px), regular sizes (32/40/44px), regular base type (14px), and documented column widths. Include 120/180ms motion durations and the documented ease-out curve. Keep lab motion separate from existing live-row motion. Bundle licensed Inter and Fira Code with their notices as same-origin font files. The UI typeface token defaults to Inter and can be overridden to the system stack without changing Fira Code. Do not add remote font requests, data-URL font dependencies, or native CSP exceptions.

**Mac adoption and lint.** Replace `font: menu`, `Canvas`, and `CanvasText` on the Mac page root with library base roles. Keep existing layouts, selectors, component appearance rules, Radix dialogs, and live-row behavior. Move existing component CSS that the new rule cannot allow into a narrow library compatibility stylesheet. Do not promote legacy one-offs to new tokens or use that stylesheet for new code. Move only the row-effect DOM geometry write to a small library helper that takes the measured rectangle; leave measurement, timing, and animation behavior in place. Rename the `ScratchList` motion prop if needed to distinguish it from DOM `style`.

Use repository ESLint to reject raw CSS color literals and functions in styling values, Tailwind arbitrary values/properties/variants (including variant-prefixed brackets), and DOM inline styling, including JSX, property writes, and style attributes. Cover literal and statically composed styling values without confusing prose or array indexing with styling. Keep Mac CSS import-only and check it in the Mac lint target so direct definitions cannot bypass the policy. A genuine exception under ADR-014 needs a line-local suppression with a reason; no blanket legacy exemptions. Runtime token writes stay in the library.

**Lab hosting and release exclusion.** Give the library its own standalone Vite HTML entry and config using Tailwind, with no Tauri imports or headers. Propose `http://127.0.0.1:4179/` as a strict loopback URL; document it with the new Nx serve target. Both hosts render the same lab component. In `apps/mac`, use a compile-time flag that is true only for the Mac Vite development server used by `mac:dev`. Keep the shortcut registration and lazy lab import inside that branch. Do not use `import.meta.env.DEV` alone: default the flag to false in Vitest, and leave it false for every Mac `vite build` regardless of mode or `NODE_ENV`. Existing Mac tests import the normal entry without loading the lab or registering its shortcut. Any packaged native app, including one built with `tauri build --debug`, gets lab-free web assets. Keep the standalone HTML entry out of the Mac bundle. Verify the build contains neither a lab route, code, assets, nor shortcut registration; hiding navigation at runtime is not sufficient.

### Security, privacy, and compliance

Use invented specimens only. The standalone lab binds to loopback. Neither host sends lab choices to the service, telemetry, or persistent storage. Only validated colors reach the library CSS writer. Keep native capabilities and CSP unchanged. Include font redistribution notices. Passing the stated contrast and axe checks does not establish full accessibility conformance.

### Observability

The lab shows role names, measured ratios, and targets. Contrast failures name the palette, accent, foreground, background, and ratio. Accessibility failures identify the surrounding theme, density, rule, and affected nodes. No runtime telemetry or alerts are needed.

### Testing plan

| Layer | Verification |
| --- | --- |
| Derivation and CSS | Test default Latte and Macchiato, every offered shipped accent, and fixed very light, very dark, low-saturation, near-clashing, and mixed-luminance palettes. Cover pass-through, hue retention, both overlay branches independent of theme names, quantization boundaries, unsatisfiable shared foregrounds, invalid inputs, and static build/runtime parity. Verify the decorative edge uses the shared border without enforcing a ratio. Temporarily relax a real correction rule (for example, allow Latte's stock muted tone below 4.5:1) and prove an independent assertion fails. Restore the rule and do not commit the mutation. |
| Boundary and lint | Exercise the real policy: Mac-to-UI allowed, service and another non-client library to UI rejected, and UI-to-SDK rejected. Check public subpaths and stylesheets. Prove a raw hex value, a bracket Tailwind class such as `w-[17px]`, JSX `style`, a DOM style write, and a direct CSS definition fail the actual Mac lint path. Assert specific diagnostics, not parser errors. Confirm semantic utilities and non-styling strings pass. |
| Browser | With the service stopped, emulate `prefers-color-scheme: light` and `dark` in the headless browser. For each value run axe at compact and regular density on the whole lab, including its controls and both previews. Assert that surrounding colors and `color-scheme` actually change while Latte and Macchiato stay side by side and fixed to their own schemes. Check keyboard operation, an opened accent picker in both surrounding themes, scoped accent re-derivation, pairing readouts, and OS reduced-motion precedence. Assert no service or remote font requests. Include browser checks in the UI project's tests and provision the pinned browser in Common checks. |
| Mac and packaging | Pass existing `@accomplice/mac:test` unchanged. Add a separate guard check that Vitest's normal entry does not load or register the lab. Smoke-test `mac:dev` on macOS: open with the confirmed shortcut while the service is unavailable, check both surrounding themes including Close lab, and verify keyboard exit and focus restoration. Change system appearance without resetting app or lab state. Inspect the production asset graph for absent lab code/assets, including the web build used by debug packaging, and launch a native release bundle to verify the shortcut does not open the lab. Verify local fonts in the web view. Both **Common checks** and **macOS native checks** must be green. |

### Alternatives considered

- **Hand-maintained semantic CSS per theme.** Simpler to start, but later accent or palette changes would bypass the guarantee. Derive both generated and runtime themes from the same function.
- **A separate component explorer.** Adds a second toolchain and cannot show the lab in the Mac web view. A shared screen with two thin hosts meets both review needs.
- **Lab in packaged debug builds.** Would need a second native packaging path with lab-enabled web assets. Use the existing development-server workflow instead so all packaged builds share a lab-free web build.

### Risks

- Extreme palettes can require larger adjustments than expected. Preserve passing swatches on the normal path, keep the fallback deterministic, and do not ship palette import in this feature.
- Legacy styling or cached results can hide lint gaps. Isolate compatibility styles, run the actual lint target on fixture changes, and verify affected selection after policy-only and token-only changes.
- A guard can hide the screen while still shipping it. Inspect built asset graphs and exercise the native release shortcut, not just the visible navigation.

## Task list

These tasks are planning output for human review, not authorization to implement.

- [ ] **Story: Make the library a client-only workspace project**
  - [ ] **Task: Scaffold the UI project and public entries**
    - **Description**: Register the private library in pnpm and Nx, with separate production and lab entries and existing target conventions.
    - **Acceptance criteria**:
      - [ ] Nx finds `@accomplice/ui` as a client-scope library, and a clean frozen install resolves its workspace entries.
      - [ ] The build exposes production assets without re-exporting the lab. Changes to production inputs invalidate dependent Mac builds.
    - **Dependencies**: None.
  - [ ] **Task: Enforce and test the client-app import boundary**
    - **Description**: Extend Nx and stylesheet import checks to restrict UI consumption to client apps and prohibit UI dependencies on other workspace projects.
    - **Acceptance criteria**:
      - [ ] The real policy accepts Mac-to-UI and existing Mac-to-SDK imports, rejects service and non-client library imports of UI, and rejects UI-to-SDK.
      - [ ] Root, subpath, and stylesheet imports obey the boundary. Fixtures resolve before build without becoming real workspace edges.
    - **Dependencies**: Task: Scaffold the UI project and public entries.
- [ ] **Story: Generate and verify contrast-safe tokens**
  - [ ] **Task: Define palettes and the semantic pairing inventory**
    - **Description**: Add shipped swatches, supported accent names, typed inputs and outputs, and explicit required pairings.
    - **Acceptance criteria**:
      - [ ] Both palettes resolve mauve and every offered accent. Raw swatches are private to the library.
      - [ ] The inventory covers required roles and targets. The overlay edge and other decorative specimens have no required ratio.
    - **Dependencies**: Task: Scaffold the UI project and public entries.
  - [ ] **Task: Implement the pure derivation and overlay rules**
    - **Description**: Resolve structural tones and tints, correct foregrounds, and handle impossible shared-background combinations before publishing colors.
    - **Acceptance criteria**:
      - [ ] Passing swatches stay unchanged on the normal path; adjusted colors pass after sRGB conversion and quantization.
      - [ ] A lighter tone gives a soft-shadow overlay with no edge. Without one, the overlay uses the page color, lighter shadow, and a one-pixel decorative `color-border-strong` edge without darkening that token to satisfy an overlay ratio.
      - [ ] Difficult valid inputs yield complete passing output deterministically. Invalid input produces no CSS update.
    - **Dependencies**: Task: Define palettes and the semantic pairing inventory.
  - [ ] **Task: Add the contrast regression suite**
    - **Description**: Test the real derivation with independent ratio assertions, required-pair coverage, and named fixed fixtures from the testing plan.
    - **Acceptance criteria**:
      - [ ] `pnpm nx run @accomplice/ui:test` includes the contrast suite.
      - [ ] A deliberate correction-rule relaxation fails the relevant ratio assertion; restoring the rule makes it pass.
    - **Dependencies**: Task: Implement the pure derivation and overlay rules.
  - [ ] **Task: Ship generated themes, fixed tokens, and local fonts**
    - **Description**: Generate Tailwind v4 CSS, add scoped density and font overrides, and package Inter and Fira Code.
    - **Acceptance criteria**:
      - [ ] CSS for both shipped defaults matches runtime derivation; compact and regular use the documented values.
      - [ ] The UI font can resolve to the system stack without changing Fira Code. Font files are local and have license notices.
    - **Dependencies**: Task: Implement the pure derivation and overlay rules.
- [ ] **Story: Adopt the base styles without redesigning the Mac app**
  - [ ] **Task: Integrate Mac base styles and isolate legacy presentation**
    - **Description**: Consume UI base CSS and relocate legacy style definitions and row-effect geometry writes without changing component behavior.
    - **Acceptance criteria**:
      - [ ] Mac uses the shared page font and colors and follows system appearance without losing state.
      - [ ] Existing selectors, settings behavior, and live-row effects are preserved; no network fonts or CSP changes are needed.
    - **Dependencies**: Task: Ship generated themes, fixed tokens, and local fonts; Task: Enforce and test the client-app import boundary.
  - [ ] **Task: Enable Mac styling lint and add policy fixtures**
    - **Description**: Enable the ESLint style rule and import-only stylesheet check in Mac lint and exercise them through the real configuration.
    - **Acceptance criteria**:
      - [ ] Raw hex, arbitrary Tailwind values, JSX inline styles, DOM style writes, and raw CSS definitions each fail Mac lint.
      - [ ] Semantic utilities and non-styling strings pass. Policy and stylesheet changes invalidate stale lint results.
    - **Dependencies**: Task: Integrate Mac base styles and isolate legacy presentation.
- [ ] **Story: Inspect and test the tokens in both hosts**
  - [ ] **Task: Build the shared two-theme token lab**
    - **Description**: Render specimens from the pairing inventory and add local density, accent, and reduced-motion controls. Follow system appearance for the surrounding interface independently of the preview themes.
    - **Acceptance criteria**:
      - [ ] Both columns show effective pairings at or above their targets, with decorative overlay treatment labeled separately and no ratio threshold for its edge. Type, spacing, size, and radius specimens reflect tokens.
      - [ ] Surrounding controls follow system appearance, while previews stay fixed to Latte and Macchiato. Choices stay local, work by keyboard, and respect OS reduced motion. No SDK or product data is used.
    - **Dependencies**: Task: Ship generated themes, fixed tokens, and local fonts; Task: Add the contrast regression suite.
  - [ ] **Task: Add the standalone Vite host and browser checks**
    - **Description**: Serve the lab on loopback and run the browser checks with a pinned headless browser in Common checks.
    - **Acceptance criteria**:
      - [ ] The documented URL works with the service stopped and issues no service or remote font requests.
      - [ ] Axe passes in four runs: light/compact, light/regular, dark/compact, and dark/regular, with system appearance emulated, surrounding styles asserted, and both fixed previews present in each run. Browser checks also cover keyboard controls, accents, contrast readouts, and reduced-motion precedence.
    - **Dependencies**: Task: Build the shared two-theme token lab.
  - [ ] **Task: Wire the development-only Mac lab entry**
    - **Description**: Register the owner-selected shortcut and lazy-load the lab only in the Mac development-server path.
    - **Acceptance criteria**:
      - [ ] `mac:dev` opens the lab with the confirmed shortcut while the service is unavailable. Close lab and Escape restore the prior screen and focus.
      - [ ] Vitest's default entry loads no lab or shortcut and existing Mac tests pass unchanged. The web assets used by release and debug packaging contain no lab code, assets, or shortcut registration. The shortcut has no lab effect in the release bundle.
    - **Dependencies**: Task: Build the shared two-theme token lab; Task: Integrate Mac base styles and isolate legacy presentation; owner shortcut decision in human review.
- [ ] **Story: Record and verify the shipped foundation**
  - [ ] **Task: Update the developer references and verify CI**
    - **Description**: Update the code map, commands wiki, and design system in the same change. Record durable decisions and collect verification and package evidence for implementation review.
    - **Acceptance criteria**:
      - [ ] The docs describe module boundaries, tokens and pairings, the compatibility layer, system-following lab controls, the lab URL and shortcut, the development-server-only Mac entry, and exact commands and prerequisites for browser and Mac checks. They distinguish this token lab from the future component gallery.
      - [ ] Existing Mac tests pass unchanged. Common checks and macOS native checks are green, with development and release smoke results recorded.
      - [ ] New external packages use exact pins to the newest release at least two weeks old at selection time. The implementation PR lists each new package, pin, and release date, or states that none were added.
    - **Dependencies**: Task: Enable Mac styling lint and add policy fixtures; Task: Add the standalone Vite host and browser checks; Task: Wire the development-only Mac lab entry.
