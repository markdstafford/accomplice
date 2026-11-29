# Scaffold commands

## Common (Linux and macOS)

Install the exact Node version in `.node-version` and the exact pnpm release in
`package.json#packageManager`. No Rust, service instance, database, or application credentials
are needed. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm nx run-many -t build lint typecheck test
pnpm format:check
```

`pnpm build`, `pnpm lint`, `pnpm typecheck`, and `pnpm test` run their targets across the
workspace. `pnpm test` alone builds the service executable and the SDK's referenced contract as
needed. Use `pnpm format` to apply Prettier to managed files. Use `pnpm nx graph` to inspect the
18 nodes and their tags, or `pnpm nx graph --file=graph.json` to write the graph to a local file.
Remove that file when done.

```sh
pnpm nx show projects --affected --base="$BASE" --head="$HEAD" --json
pnpm nx affected -t build lint typecheck test --base="$BASE" --head="$HEAD"
pnpm nx run boundary-check:test
```

PR CI checks the comparison from `nrwl/nx-set-shas`, with a PR merge-base fallback, and
runs boundary checks even if Nx did not select the tool. Main CI runs the full common target
set. The macOS job shares the comparison and skips Rust setup unless Nx selects the Mac
project. The initial push with no previous main commit runs Rust checks directly.

## Native (macOS only)

Install Xcode command-line tools and `rustup`. From `apps/mac/src-tauri`, Rustup selects the
pinned toolchain and its `rustfmt` and `clippy` components. To prepare bundling from that
directory, install the pinned CLI with `cargo install tauri-cli --locked --version 2.13.0`.
Then run from the workspace root:

```sh
pnpm nx run @accomplice/mac:rust-check
pnpm nx run @accomplice/mac:bundle
open apps/mac/src-tauri/target/release/bundle/macos/Accomplice.app
```

The window title and single heading should both read `Accomplice`. The bundle skips signing
and preserves the Apple Silicon linker's ad-hoc signature. No signing identity or service
connection is needed. Native outputs are not cached by Nx.

`rust-check` builds the web assets first, so the same command works locally and in CI with
no existing `apps/mac/dist`. Use a desktop macOS session for the graphical launch check; see
the [version record](../decisions/toolchain-versions.md) for verification status.

### Reproduce Rust-only affected selection

Use a committed scaffold snapshot as `BASE`. Prepare two commits based on it in your normal
development environment: `RUST_HEAD` changes only the tracked `apps/mac/src-tauri/src/main.rs`
file, and `CONTROL_HEAD` changes only `packages/ai/src/index.ts`. Use actual Git SHAs; do not
substitute uncommitted files for this check.

```sh
git diff --name-only "$BASE" "$RUST_HEAD"
git diff --name-only "$BASE" "$CONTROL_HEAD"
set -e
rust=$(pnpm nx show projects --affected --base="$BASE" --head="$RUST_HEAD" --json)
control=$(pnpm nx show projects --affected --base="$BASE" --head="$CONTROL_HEAD" --json)
test "$(printf '%s' "$rust" | node tools/project-selected.mjs @accomplice/mac)" = true
test "$(printf '%s' "$control" | node tools/project-selected.mjs @accomplice/mac)" = false
```

Local verification on 2026-11-28 with Nx 24.1.0 used scratch Git objects without changing
branch refs: the Rust-only diff selected `@accomplice/mac`; the AI package control did not.
