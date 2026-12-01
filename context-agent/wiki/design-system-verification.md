# Design system build verification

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
