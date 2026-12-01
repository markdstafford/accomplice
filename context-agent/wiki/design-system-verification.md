# Design system build verification

## Shared component baseline (#48)

### Build and host evidence

- **Pass:** UI, Mac, and policy build/lint/typecheck targets run with the installed dependencies.
  All 46 non-browser UI tests, 81 Mac tests, and 39 policy tests pass. Mac's web release guards
  exclude the gallery and lab shortcut from production and debug-mode web assets. The Mac-host
  DOM test runs three Escapes and observes focus return to the app.
- **Pass (diagnostic):** all 17 browser tests passed with pinned Chromium loading the standalone
  build through routed assets. The independent inventory, keyboard and focus checks passed in both
  themes and densities. Axe found no violations in the full resting page or active overlay
  subtrees in the four surrounding theme/density cases. Toast geometry and reduced motion
  checks passed, including scrolling,
  resize, dismissal, and replacement.
- **Unrun:** the normal loopback Playwright target and interactive standalone smoke are blocked by
  `listen EPERM 127.0.0.1` in this sandbox. The local test target stopped at the suite's bind;
  its 46 non-browser tests still passed. Common checks uses the Vite loopback harness, not the
  routed-build diagnostic.
- **Unrun:** native `mac:dev` with the service stopped, packaged shortcut, and Rust checks. The
  `@accomplice/mac:dev` and `@accomplice/mac:rust-check` attempts both stopped at
  `cargo: command not found`. The Mac-host DOM test and release guards do not replace these
  checks in the native WebView.
- **Unrun:** frozen install on the pinned toolchain. This sandbox has Node 24.22.3 rather than
  26.13.1; pnpm 12.23.0 stops at the engine constraint.
- **Implementation gap:** the cache and sandbox registry access do not provide
  `@radix-ui/react-toggle` or `@radix-ui/react-toggle-group`. Both registry lookups failed
  DNS resolution in round 2, and the npm/pnpm caches had neither package. The native pressed
  button and Radio Group are not spec equivalents. Replace them when the registry metadata
  and eligible integrity-checked packages are available.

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
desktop walkthrough of every overlay, and the native checks are still **unrun**.

### Component dependency pins

Cached npm metadata records stable release dates and the matching integrity entries. Selection was
2026-12-01 05:42 UTC (November 30 local time), with a two-week cutoff of
2026-11-17 05:42 UTC. Lucide 1.74.0 was published at 06:12 UTC that day, after the cutoff.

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
