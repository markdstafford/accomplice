---
date: 2026-11-28
status: accepted
superseded_by: null
---
# Scaffold toolchain versions

**Decision:** Pin exact tool versions and use an explicit, minimal dependency build-script allowlist.
**Rationale:**
- On 2026-11-28 the operator checked the [Node.js release schedule](https://github.com/nodejs/Release/blob/main/schedule.json)
  and [release index](https://nodejs.org/dist/index.json) for the newest LTS patch, Node.js
  26.13.1, and checked registry metadata for the stable compatible releases.
- JavaScript tooling: pnpm 12.23.0, Nx and Nx ESLint plugin 24.1.0, TypeScript 6.0.3,
  Vitest 5.1.2, ESLint 10.16.0, and Prettier 3.10.1.
- Native tooling: Rust 1.100.1 with `rustfmt` and `clippy`, Tauri 2.13.0,
  `tauri-build` 2.8.0, and Tauri CLI 2.13.0. The pinned Cargo CLI is only needed for bundling.
- pnpm 12 uses `allowBuilds` instead of `onlyBuiltDependencies`. Allow only `esbuild` and
  `nx`, and fail when a dependency has unreviewed build scripts (`strictDepBuilds`).
  Keep `engineStrict` and `saveExact` in `pnpm-workspace.yaml` because pnpm 12 does not
  read these workspace settings from `.npmrc`. Keep the matching `.npmrc` entries as well.
**Constraints:** Nx 24.1.0 supports TypeScript 5.8 or 6, and typescript-eslint 8.74.0
requires TypeScript below 6.1. The registry's TypeScript 7.0.2 is not mutually compatible.
**Rejected:** Unpinned installs, unrestricted scripts, and downgrading pnpm to retain the old allowlist.

## Verification

- A clean source export on macOS installed all 468 dependencies with `pnpm install
  --frozen-lockfile --offline` from the operator's registry-populated store, using the pinned
  Node and pnpm. Formatting and all 72 common tasks passed without Cargo on PATH.
- `pnpm test` also passed before any manual build. A fixture-only edit and a changed service
  startup line each invalidated the corresponding cached test and failed its assertion.
- Changing either exact engine in a scratch copy failed with `ERR_PNPM_UNSUPPORTED_ENGINE`.
  Removing Nx from the allowlist failed with `ERR_PNPM_IGNORED_BUILDS` instead of running
  its postinstall script.
- A separate clean copy passed the cold boundary proof before any build. The native
  `rust-check` then built the Mac web assets and passed formatting, locked Clippy, and
  locked Cargo tests. The locked release build produced `Accomplice.app` without bundle signing.
- A local replay of the workflow's shell steps at `240960e` passed the PR affected and main
  full-workspace commands and selected both the native run and skip as expected. Separate
  trials rejected format drift, a stale lockfile, a forbidden import, a type error,
  and a failing test. This used the prepared toolchain and store, not GitHub Actions.

Hosted CI and the graphical launch still need verification. The sandbox's LaunchServices
returned `kLSNoExecutableErr` for both the built app and a minimal AppKit control bundle,
despite both executables being present. A direct launch also aborted during macOS application
registration; this sandbox cannot verify the visible window.
