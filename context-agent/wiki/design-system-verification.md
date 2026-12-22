# Design system build verification

## Read-only Markdown lab repair (#154, 2026-12-22)

- The scoped previews case matched the new Markdown table's `Dry run / Ready` row
  instead of the contrast measurement. Scoping to the named contrast table exposed
  axe's duplicate Markdown region names; each region now includes its scheme. A
  focused Chromium probe against routed build assets reproduced the old locator and
  passed the corrected row, swatch colors, and axe at rest and with the accent picker
  open in all four theme/density combinations. This was not the full browser group.
- The `light / compact: required specimens and real control states` tooltip dismissal
  case is a known intermittent failure unrelated to this change.
- Local `pnpm verify` could not run static-unit, browser, integration, or native-mac:
  the sandbox denied pnpm's store operation lock. The direct lab suite also could
  not bind loopback. Packaging is CI-only on this host.

## Keyboard shortcuts (#52, 2026-12-01)

- Catalog, SDK, Mac unit and component checks ran with synthetic bindings and service responses.
  The Mac fixtures cover focus return, list selection and preview toggling, Option rejection,
  conflict cancellation, a held save, logical punctuation, and native menu event/label projections.
  The emitted SQLite writer test covered rejected values, replay, an atomic transfer, restart,
  and restoring defaults without touching Appearance.
- Built the unsigned Mac bundle; the Rust app tests also passed, including the bounded hint
  sanitizer. Two unchanged vendored native transport tests could not bind loopback in the
  sandbox. The standard browser harnesses hit sandbox limits (Chromium Mach port registration
  and the design lab's Vite loopback bind). The layout follow-up uses temporary single-process
  Chromium for local verification and serves built lab assets through Playwright routes; the
  checked-in harnesses still use their normal launch configuration. The temporary harnesses
  passed all 28 lab browser cases and all 9 Mac Settings browser cases.
- Use the logical `?` in Playwright: `Shift+/` sends a shifted slash in this fixture. The Mac browser
  test checks the sheet cap and search edges, alignment before and after confirmed Settings
  edits, and the Navigate heading's position when Reset all becomes enabled. The lab checks
  both specimen IDs and the mixed hint's spoken text in both themes and densities.
- Not verified in a logged-in packaged window: actual delivery of default `⌘,` to the WebView;
  one invocation after rebinding; native menu label changes and clicks with no binding; physical
  Option+J and Option+E rejection; Shift+1, Shift+/, native text undo with app Undo disabled,
  and the dev lab key doing nothing in the production bundle. Fixture-dispatched events do not
  establish any of these AppKit and keyboard-layout behaviors.

## Row motion (#50, 2026-12-01)

### Automated checks

- The contract, service, Mac web, and UI builds, lint, and type checks passed. So did
  132 Mac tests, 80 non-browser UI tests, 6 contract tests, 39 boundary tests, and
  51 service unit tests. The emitted-writer motion case passed in both compositions,
  including rejection without revision changes and replay of the original receipt.
- The full service integration run passed 61 tests. The 15 emitted HTTP cases (including
  the motion round trip) stopped at loopback bind with `EPERM`; the optional GUI test was
  skipped. Rerun the normal integration target on a runner that permits loopback.
- After building the contract, `node packages/contract/scripts/openapi.mjs --check` passed
  both with the checked-in baseline and with the baseline extracted using the normal CI
  comparison from merge base `4942cd0`. The baseline was not changed. On 2026-12-01 the owner
  approved the in-place break from a string to `{ style, speeds: { slide, lift, crossfade } }`
  at `ui.motion`; there are no users or deployed clients. Config remains generic JSON in
  OpenAPI, so the key-specific service tests are needed to verify the break.
- The lab's Chromium/axe suite stopped at loopback bind with `EPERM`. A standalone Chromium
  probe also stopped at macOS Mach-port registration, before loading a page. The new browser
  cases for motion, keyboard selection, and overlap still need a normal browser run.

### Review follow-up

The Motion section now records the approved curves. Focused tests cover Speed keyboard
selection in Appearance, easing and phase offsets, one Crossfade silhouette per changed move
or departure, and in-flight retargeting. The lab keyboard test now waits for Radix to focus
the requested option before pressing Enter. The browser rerun still stopped at loopback bind;
it must confirm the landmark and edge fixes and measure Normal Lift at 40% of its duration.

### Manual evidence still needed

No native WebView walkthrough was performed. In the browser lab and on a desktop Mac, use
invented rows to compare Arrive, Move, and Leave for all four styles at both densities in light
and dark. Check selection and preview, foreground opacity and overlap, keyboard-only style and
speed selection, and switching Reduce Motion during movement. Use synthetic stream frames for
ordinary departures in the Mac; scratch hide is a withdrawal. Keep these observations separate
from automated results in the eventual PR.

## Mac scratch shell (#49)

### Automated checks

- The Mac suite passed 106 tests, including loading across session creation, the lifetime of
  an in-flight Sources submission across catch-up, and focus when the last row is withdrawn.
  The 51 non-browser UI tests and 39 boundary tests passed.
  Mac, UI, and boundary lint and type checks passed.
- The normal lab browser target cannot bind loopback in this sandbox (`EPERM`). The browser checks
  passed all 20 cases in Chromium against built lab assets routed without a listener (one retry
  allowed after an intermittent tooltip timing failure). This covers the lab's axe matrix,
  shell specimen inventory, and keyboard-driven selection and separators. The follow-up ran
  six focused browser cases against routed assets: both overlay modes are opaque in both themes,
  the full-size compact reference matches the pane offsets below, and the four theme/density
  axe checks still pass.
- The unsigned Mac bundle built. `rust-check` passed formatting, Clippy, all 11 app tests,
  and 14 vendored transport tests. Two existing transport tests require a loopback listener
  and failed at bind with `EPERM`. The app tests verify the native window configuration,
  not the button's actual screen position.

### Browser measurements

These measurements use the Mac app with invented scratch rows and typed synthetic service
responses in Chromium. Light and dark, compact and regular, passed keyboard flow and axe.
The first toolbar heading and preview text start 16 CSS px from their own pane edges. The
first nav icon starts at 16px; nav and row fills start at 8px; the row title begins at 30px.
At a 1280×800 WebView, the first nav item, first row, and preview all start at y=48px in
compact (52px in regular). The search field's center differs from the content center by
less than 0.02px. The lab's 1280×800 reference additionally asserts the 16px Pinned label
inset, the 8px right margin of the preview, and the centered 13px/600 toolbar heading.

| WebView width | Views | List / preview |
| --- | --- | --- |
| 901px | 244px in place | 358.97px / 282.03px wide |
| 900px | Hidden, then opened and dragged from 244px to 314px | 495.05px / 388.95px wide both before and after |
| 681px | Hidden | 372.41px / 292.59px wide before dragging the preview |
| 680px | Overlay available | Selected preview below the list; compact pane heights 298.39px / 441.59px |

The 40px preview drag survived stacking and returning to 681px. Toolbar controls remained
clickable without horizontal overflow down to 360px. Reduced motion removed the peek slide
and skeleton pulse. Edge peek remained open over the panel and dismissed after leaving it.
The warning popover returned focus on Escape and handed focus to the Sources heading.

### Native evidence still needed

The bundled binary could not open a native window in this sandbox (launch aborted; System
Events could not attach). Do not treat the configured x=16 or the browser measurements as
a native measurement. On a desktop Mac, record the close button inset in **logical points**
from the window frame (expected 16), actual native dragging/title/menu/resizing, and the
synthetic service run through stop/recovery and sleep/wake. Follow [scratch shell smoke
checks](commands.md#scratch-shell-smoke-checks) and include the results in PR evidence.

## Shared component baseline (#48)

### Build and host evidence

- **Pass (orchestrator):** a fresh clone at `f9d8ff6` passed
  `pnpm install --frozen-lockfile --offline` on Node 26.13.1. That commit installed both Radix
  toggle primitives and regenerated the lockfile with pnpm; no local reinstall was needed.
- **Pass (local):** UI, Mac web, and policy build/lint/typecheck passed. So did 50 focused
  non-browser UI tests, three Mac-host DOM tests, and 39 policy tests. The UI tests include the
  new hover and overlay contrast pairings, regenerated CSS parity, and the secret remask after
  disable and re-enable.
- **Pass (routed-build diagnostic):** 19 browser cases passed across the control, overlay,
  accessibility, and layout checks. They measured button fills and busy geometry, mark-only
  choices, joined segments, nav and list alignment, and plain badges against the built styles. The
  diagnostics also exercised the row's primary/context actions, the icon-triggered action
  menu, and the invalid field inside the dialog. Common checks still owns the standard
  loopback run.
- **Earlier local evidence:** build, lint, and typecheck passed for the UI, Mac, and policy targets.
  Mac web release guards excluded the lab and shortcut from production and debug-mode assets.
  The Mac-host DOM test exercised three Escapes and focus return. Before the toggle wrappers
  changed, the 17 routed-build Chromium tests passed, including the resting and open-overlay axe
  audits. These were diagnostics, not the CI or native-host checks.
- **Pending — verified in CI or on a native host by the orchestrator or owner.** The orchestrator
  checks Common checks (including the standard loopback Playwright/axe suite) and macOS native
  checks (including Rust) on the PR before merging. The owner's design reviewer checks the
  standalone URL, `mac:dev` with the service stopped, nested Escape and focus return,
  and the packaged-build shortcut. These checks have not been rerun in this sandbox.

### Standalone layout evidence

Rounded CSS pixel measurements; offsets are relative to each preview's outer edge.

| Viewport | Density | Light heading / form label / row / card | Dark heading / form label / row / card | Routed-build walkthrough (both previews) |
| --- | --- | --- | --- | --- |
| 1280×800 | compact, regular | 16 / 16 / 8 / 8 | 16 / 16 / 8 / 8 | Pass: text aligns, Tab focus is distinct from selection, and menus and toasts are within the viewport. |
| 900×800 | compact, regular | 16 / 16 / 8 / 8 | 16 / 16 / 8 / 8 | Pass: state text truncates without covering chips or time; Tab order and overlay placement hold. |
| 680×800 | compact, regular | 16 / 16 / 8 / 8 | 16 / 16 / 8 / 8 | Pass: both previews are reachable without page-wide overflow; controls and their rings come into view, and the menu and toast remain readable with the comparison offset. |

Measurements and screenshots came from the standalone build in Chromium. The first preview
heading aligns with the toolbar at 16px. The round-2 walkthrough used Tab then Shift+Tab through
all 219 page stops (107 per preview plus five surrounding stops) at each width and density.
It found vertically clipped outlines and partly clipped controls in the dark preview at 680px.
After the fix, the stops reversed in the same order and every specimen's full ring fit. Observed
primary-button hover and 1px press travel, the selected row's two rings, and readable sample
menus and toasts in both previews and densities. The real standalone listener, an unaided
desktop walkthrough of every overlay, and the native checks are **pending CI or owner
verification**, as described above.

### Component dependency pins

The pins from `c97a2eb` used the 2026-11-17 05:42 UTC cutoff, two weeks before selection.
Lucide 1.74.0 was published at 06:12 UTC that day, after the cutoff; 1.82.0 was also too recent.
The two pins added in `f9d8ff6` used the November 17 UTC cutoff and were the newest eligible
stable releases.

| Direct dependency | Exact pin | Release date (UTC) |
| --- | --- | --- |
| `@radix-ui/react-checkbox` | 1.4.1 | 2026-10-12 |
| `@radix-ui/react-context-menu` | 2.4.1 | 2026-10-12 |
| `@radix-ui/react-dropdown-menu` | 2.2.1 | 2026-10-12 |
| `@radix-ui/react-popover` | 1.3.1 | 2026-10-12 |
| `@radix-ui/react-radio-group` | 1.5.1 | 2026-10-12 |
| `@radix-ui/react-select` | 2.4.1 | 2026-10-12 |
| `@radix-ui/react-switch` | 1.4.1 | 2026-10-12 |
| `@radix-ui/react-toast` | 1.3.1 | 2026-10-12 |
| `@radix-ui/react-toggle` | 1.2.1 | 2026-10-12 |
| `@radix-ui/react-toggle-group` | 1.2.1 | 2026-10-12 |
| `@radix-ui/react-tooltip` | 1.4.1 | 2026-10-12 |
| `lucide-react` | 1.73.0 | 2026-11-14 |

Dialog 1.3.1 (2026-10-12) reuses the existing workspace pin. Each of these was the newest
eligible stable version in the cached registry metadata.

## Token library baseline (#47)

## Local evidence

- The orchestrator verified a fresh clone with `pnpm install --frozen-lockfile --offline` at
  `f8ba644`. pnpm regenerated the lockfile with integrity hashes for Fira Code and axe-core.
- The standalone lab and Mac web builds emitted hashed WOFF2 assets for vendored Inter and
  installed Fira Code, with no unresolved font URLs, and included the OFL notice.
- All 43 non-browser UI tests passed, including the standalone font bundle check. A temporary
  stock Latte muted-color bypass failed the independent Latte/mauve check at 4.369496:1
  on the page (target 4.5:1). The bypass was removed.
- All 71 Mac tests passed. The shortcut test verifies that ⌘⇧D opens a single lab under the
  development-server flag and can reopen it after closing. With the flag off, the shortcut
  has no effect. Release guards confirm local font URLs and no lab code or registration in
  production and development-mode web builds. The direct lab host tests cover heading focus,
  nested Escape, and focus restoration.
- All 35 boundary tests passed. UI and Mac type checks and UI, Mac, and boundary lint passed.
  The UI type check includes the browser suite. Nx affected selection included Mac for a
  token-only change and for a policy-only change.
- `pnpm format:check` and the theme generator's `--check` both passed.

## CI and native smoke checks

- **Browser suite: verification in CI pending.** Common checks installs pinned Chromium and runs
  the UI test target, including the axe matrix, computed specimen values and alignment, real
  font loading, and focus return after the accent picker closes. This sandbox does not run
  the browser tests. The orchestrator checks Common checks and macOS native checks before merging.
- **Native smoke checks: pending.** The owner chose ⌘⇧D on 2026-11-30. Verify that it opens the
  lazy-loaded lab in `mac:dev` with the service stopped and has no effect in a native release.
  See [commands.md](commands.md) for the smoke steps.

## Dependency pins

Registry verification used 2026-11-17 as the two-week eligibility cutoff.

| External dependency | Exact pin | Release date | Selection |
| --- | --- | --- | --- |
| `firacode` | `6.2.0` | 2021-12-06 | Newest release and newest eligible release. |
| `axe-core` | `4.14.1` | 2026-11-16 | Newest eligible release. |
| `playwright-core` | `1.65.1` | 2026-11-13 | Newest eligible release. |

`postcss` 8.5.34 was already locked transitively; it is now also a direct tooling dependency.
Inter is an unmodified OFL binary (4.000, git-a52131595 as recorded in the font).

## Grouped views, pins, and triage (2026-12-03)

- The Mac unit suite and shared UI markup/token suite passed. The emitted views worker and
  focused Conversation integration cases passed, including removal of both authorized
  occurrences from one decision, directory pin settings, grouped replay, and normal Catch up.
- The Mac fixture includes light/dark, compact/regular, and 1280/900/680/360px checks with axe.
  Chromium could not start in the managed sandbox: Mach-port registration was denied.
  The lab browser also could not bind IPv4 loopback (`listen EPERM`). These are not browser
  passes. Rerun both on a desktop runner before signing off on geometry or accessibility.
- The full service integration attempt did not pass. The loopback cases failed with
  `listen EPERM`; the run also reported an AI subprocess import failure during a rebuild
  and a participant importance assertion. The emitted views, AI subprocess, and
  participant cases passed on focused reruns against a stable build.
- The owner correction on GitHub #22 has not been verified. Use the approved spec’s fixed
  queue acceptance criteria and record the issue owner’s correction link before review.

### Build review fixes

- Mac unit tests (193), UI non-browser tests (86), TypeScript checks, and scoped style lint
  passed. A focused DOM-only axe check of the two updated specimens passed the reported
  listbox-child, heading-order, and unique-landmark rules. It did not check browser rendering.
- The Mac browser suite now audits the grouped list before triage, checks item entry focus
  and unobstructed progress, measures the item and tally insets and the circle's outer size,
  and navigates a 12-item queue forward and back with each non-calm style.
- Neither browser suite could run in the managed sandbox. The Mac fixture bundled, but
  Chromium launch failed at Mach-port registration. Lab Vite failed at its IPv4 loopback bind.
  Run both suites on a desktop runner to verify the browser regressions.
