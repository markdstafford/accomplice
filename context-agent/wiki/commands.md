# Workspace commands

## Common (Linux and macOS)

Install the exact Node version in `.node-version` and the exact pnpm release in
`package.json#packageManager`. No Rust, pre-existing service, database, or application credentials
are needed. On macOS the service build uses the Xcode Command Line Tools. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @accomplice/ui exec playwright-core install --only-shell chromium
pnpm nx run-many -t build lint typecheck test
pnpm format:check
```

`pnpm build`, `pnpm lint`, `pnpm typecheck`, and `pnpm test` run their targets across the
workspace. `pnpm test` alone builds the service executable and the SDK's referenced contract as
needed. Use `pnpm format` to apply Prettier to managed files. Use `pnpm nx graph` to inspect the
projects and their tags, or `pnpm nx graph --file=graph.json` to write the graph to a local file.
Remove that file when done.

```sh
pnpm nx show projects --affected --base="$BASE" --head="$HEAD" --json
pnpm nx affected -t build lint typecheck --base="$BASE" --head="$HEAD"
pnpm nx affected -t test -c unit --base="$BASE" --head="$HEAD"
pnpm nx run boundary-check:test:unit
pnpm nx affected -t test -c integration --base="$BASE" --head="$HEAD" --parallel=1 --skip-nx-cache
```

PR CI checks the comparison from `nrwl/nx-set-shas`, with a PR merge-base fallback, and
runs boundary checks even if Nx did not select the tool. Main CI runs the full common target
set. Common CI runs migration generation before affected selection, even for higher-layer
schema changes. The macOS job shares the comparison. On pull requests it runs the store and
service backend tests (including `plutil -lint` and service integration) only when Nx selects
`@accomplice/service`; on main it always runs them. Rust setup runs when Nx selects native
Mac checks or the packaged smoke is selected. A workflow edit is an Nx shared input and
selects every project. The initial push with no previous main commit runs Rust checks directly.

Packaging does not run on pushes to main, which would repeat the PR's run. It runs
nightly (10:00 UTC) and on manual dispatch, where CI checks everything as on a bootstrap
push, to catch drift such as a new runner image. On PRs its own changed-file filter
(`tools/mac/package-selected.mjs`) selects packaging tools, the native Mac project,
native sources and dependency manifests, raw migrations, the toolchain and lockfiles,
or the workflow itself; ordinary product-only changes skip it. Hosted Rust checks
and packaging share Cargo registry and target caches. The package lane also caches
the Cargo Tauri CLI binary by pinned version and architecture. Budget roughly 2–4
added minutes for a warm packaging run and 5–10 more on a cold Tauri CLI cache
miss; these are estimates pending a hosted run. Unrelated PRs pay only for the
changed-file check, not the build or disk-image smoke.

The macOS job runs on `vars.MACOS_RUNNER`, or `macos-15` (arm64) when that repository
variable is unset. GitHub's macOS arm64 runners were short on 2026-12-01: three jobs were
cancelled unassigned after 15 minutes and others ran 2.3 times slower. To use a registered
Mac, start its runner (`~/actions-runner/run.sh`) and run
`gh variable set MACOS_RUNNER --body self-hosted`; `gh variable delete MACOS_RUNNER`
switches back. The repository is public, so keep fork pull request approval at
`all_external_contributors` and stop the runner when it is not needed: a pull request
can edit the workflow to target any registered runner. The job skips the pnpm and cargo
caches on a self-hosted runner: those paths are the owner's shared stores, and a cache
save would upload them. Its logs are public and show local paths and the runner name.

CI passes `--parallel=1` to every unit test command. Hosted Linux runners have two cores and
each Vitest run already uses two workers, so Nx's default of three concurrent test tasks only
time-slices them. That inflated every test's wall-clock time about 14 times on PR 55 and pushed
a 0.6-second synchronous test past the 5-second unit limit. Local commands keep Nx's default.

### CI-like tests

Run both phases, uncached, in the order CI uses. Nx runs one integration target at a time,
and Vitest runs one integration file at a time within each target. The integration reporter
logs individual tests that take over one second. Use this mode before signing off on
integration changes; an unfiltered `pnpm test` can still run units alongside integration work.

```sh
export NX_DAEMON=false
pnpm nx run-many -t test -c unit --skip-nx-cache &&
  pnpm nx run-many -t test -c integration --parallel=1 --skip-nx-cache
# Service only, with its build prerequisites:
pnpm nx run @accomplice/service:test:integration --parallel=1 --skip-nx-cache
```

For more contention on a fast machine, run the service phase under a controlled number of
CPU burners. This is a local stress test, not an emulation of the GitHub runner's timing.
Set `LOAD_WORKERS` to adjust the load (default: two workers). Run this Bash snippet from
the repository root:

```bash
(
  workers=()
  trap 'for pid in "${workers[@]}"; do kill "$pid" 2>/dev/null || :; done; wait' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  for ((i=0; i<${LOAD_WORKERS:-2}; i++)); do
    yes >/dev/null & workers+=("$!")
  done
  NX_DAEMON=false pnpm nx run @accomplice/service:test:integration --parallel=1 --skip-nx-cache
)
```

The service phase needs a runner that permits IPv4 loopback binds. For issue #40, collect
five consecutive full CI runs without reruns and record the slow cases from the integration
logs on main. A green local run is not a substitute for the hosted streak.

Local baseline (2026-11-29, arm64 macOS): the workspace unit phase and all package integration
tests passed. With ten CPU burners, 45 service integration tests passed, the GUI check skipped,
and 15 tests stopped at `listen EPERM` before binding. The slowest completed cases were the
12-place Slack import/restart (31.1 s), directory due-date recovery/reconnect (10.6 s), and
directory stale-profile fencing (9.6 s). The 500-input sqlite-vec case took 0.31 s in a
focused run. These are local measurements; the five-run hosted check is still outstanding.

## Per-user service

```sh
pnpm nx run @accomplice/service:build
node apps/service/dist/main.js
pnpm nx run @accomplice/store:test
pnpm nx run @accomplice/jobs:test
pnpm nx run @accomplice/properties:test
pnpm nx run @accomplice/service:test
```

To run just the emitted-writer crash/restart proof on a runner without loopback TCP, build the
service first and run `pnpm exec vitest run --config ../../vitest.config.ts src/properties-crash.int.test.ts`
from `apps/service`. This does not replace the HTTP subprocess suite.

Run the foreground entry for debugging only, with the launch agent stopped. The supported
settings are `ACCOMPLICE_DATA_DIR` (default `~/Library/Application Support/Accomplice/`),
`ACCOMPLICE_PORT` (default `43127`), `ACCOMPLICE_LOG_LEVEL` (default `info`), and
`ACCOMPLICE_SECRET_STORE` (default `keychain`, or `memory` for tests and CI).
The development entry is `apps/service/dist/development.js`; only it registers `dev.test`.
Memory contents and bearer do not survive a process restart. The effective account's lock
is always under the standard Accomplice directory, even with a data override.

In a logged-in macOS GUI session, install the development agent (use keychain mode):

```sh
pnpm nx run service:install-agent
launchctl kickstart -k "gui/$(id -u)/com.accomplice.service.dev"
pnpm nx run service:uninstall-agent
```

The install snapshots the validated launch settings into the plist.
`SIGTERM` and `SIGINT` exit 0 after draining; the agent stays registered but down.
`kickstart` starts it again. `SIGKILL` or any unsuccessful exit (including lock contention,
exit 2) restarts a registered agent under launchd's throttle policy. A hand-started duplicate
is not supervised. Uninstall unregisters the agent and removes the plist, but leaves
settings, logs, and keychain items in place. Never delete lock files to stop a service.

Check health without exposing the bearer to shell arguments, environment, or output.
Use the installed port if it differs from the default. This script requires a built
store and a keychain item readable by the same user:

```sh
node --input-type=module - <<'JS'
import { KeychainSecretStore, LOCAL_ACCESS_ITEM } from './packages/store/dist/index.js';
try {
  const bearer = await new KeychainSecretStore().get(LOCAL_ACCESS_ITEM);
  if (!bearer) throw new Error();
  const port = Number(process.env.ACCOMPLICE_PORT ?? 43127);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
  const result = await fetch(`http://127.0.0.1:${port}/health`, {
    headers: { authorization: `Bearer ${bearer}` },
  });
  const { status, database, version } = await result.json();
  console.log(result.status, { status, database, version });
} catch {
  console.error('Could not check service health');
  process.exitCode = 1;
}
JS
```

An unauthenticated `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:43127/health`
returns `401` when the listener is present. Inspect the private `service.log` in the data
directory for fixed startup stages. The launch agent directs its stdout and stderr to
`launch-agent.stdout.log` and `launch-agent.stderr.log` there. Do not dump keychain values.

Run the actual launchd and keychain restart suite only in a disposable logged-in macOS
account with no existing Accomplice launch agent or local access keychain item:

```sh
pnpm nx run @accomplice/service:test-gui
```

### Migrations

After a schema change, generate and inspect the SQL and journal/snapshot metadata together.
With a clean committed baseline, generation must leave all migration files unchanged.
Schema files import built workspace packages, so the target builds the service first.
drizzle-kit exits 0 when it cannot load a schema; the target's wrapper turns that into a
failure. Don't call drizzle-kit directly in a check.

```sh
pnpm nx run @accomplice/store:generate-migrations
test -z "$(git status --porcelain --untracked-files=all -- packages/store/migrations)"
```

## Design system and component lab

With dependencies installed and the service stopped:

```sh
pnpm nx run @accomplice/ui:serve
# Open http://127.0.0.1:4179/ in a browser.
pnpm nx run @accomplice/ui:test
pnpm nx run @accomplice/ui:lint
pnpm nx run boundary-check:test
pnpm nx run @accomplice/mac:lint
```

The UI suite starts its own loopback Vite server on an available port and launches the Chromium
revision pinned by `playwright-core`. Install it with the command in Common above; on Linux CI use
`--with-deps --only-shell chromium`. A runner that denies IPv4 loopback cannot run the browser
suite. Common checks uses the same target on main and when UI is affected. To run the focused
component, derivation, and CSS parity tests without a browser:

```sh
pnpm nx run @accomplice/ui:test --skip-nx-cache -- src/components/contracts.test.tsx src/tokens/derive.test.ts
```

After changing shipped palettes or variable generation, run
`pnpm nx run @accomplice/ui:generate-theme` and keep the generated stylesheet in the change.
The UI build checks the generated stylesheet for drift. Prettier skips that file so the generator
owns its formatting.

The Mac Vite gate is set by `mac:dev` and remains false on every build and by default under Vitest.
With the service stopped, run `pnpm nx run mac:dev` and press ⌘⇧D. Verify heading focus, picker Escape,
then open a gallery dialog and its nested popover. Three Escapes should close the popover, dialog,
and lab in that order, then restore app focus. Check Close lab and repeat at both densities. Then build a
native release and verify ⌘⇧D does nothing. `@accomplice/mac:test` checks the shortcut and emitted
web assets in both build modes; this does not replace the native smoke checks. Test the real font
files in the WebView.


## Installed Mac distribution

Use `pnpm nx run service:bundle` for the unsigned arm64 service stage and
`pnpm nx run mac:package` for the installed app's disk image. These are separate
from the unsigned development bundle below. See
[installed Mac](installed-mac.md) for the current macOS compatibility gate, signing,
maintenance, and removal instructions.

## Native (macOS only)

Install Xcode command-line tools and `rustup`. Rustup selects the pinned toolchain in
`apps/mac/src-tauri`, including `rustfmt` and `clippy`. From the workspace root:

```sh
pnpm nx run @accomplice/mac:rust-check
pnpm nx run @accomplice/mac:test
```

The TypeScript suite uses fake fetch or simulated IPC, not a real service or WebView.
The Rust suite uses a local notification center for sleep/wake and a mock WebView
runtime for startup and ACL checks. `rust-check` builds the web assets first and runs
the vendored plugin’s tests using the app’s lock. Its wire checks require IPv4 loopback
binds; rerun on an unrestricted Mac if those fail with `EPERM`. Neither suite installs
an agent or proves transport in the bundle.

Install the pinned Tauri CLI for both development and bundling:

```sh
(cd apps/mac/src-tauri && cargo install tauri-cli --locked --version 2.13.0)
```

From the workspace root:

```sh
pnpm nx run mac:dev
pnpm nx run mac:bundle
# Equivalent scoped bundle target:
pnpm nx run @accomplice/mac:bundle
# Open the built app on a Mac desktop:
open apps/mac/src-tauri/target/release/bundle/macos/Accomplice.app
```

The output of `mac:bundle` has no Developer ID signature; the linker’s ad-hoc
signature may remain. Normal dev and bundled builds use native HTTP for the
resolved service origin. The installed agent’s captured port is authoritative
when its plist exists. For invalid or conflicting settings the app opens with
the unavailable state and no HTTP access. Correct the settings and relaunch;
Retry cannot change the origin resolved at launch.

If a resolved origin cannot be registered as a runtime capability, the app
exits without a window or Finder alert. To capture the diagnostic and exit
status, execute the bundle’s binary from the workspace root:

```sh
apps/mac/src-tauri/target/release/bundle/macos/Accomplice.app/Contents/MacOS/accomplice-mac
printf 'exit status: %s\n' "$?"
```

The registration failure prints only `native-http-capability-registration-failed`
to stderr and exits with status `1`. See the
[transport decision](../decisions/client-transport.md) for unproven bundle and
disposable-login checks.

After editing the shared service settings source, regenerate its Rust and TypeScript modules:

```sh
node tools/generate-local-service-settings.mjs
node tools/generate-local-service-settings.mjs --check
```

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

## Typed API and scratch demonstration

```sh
pnpm nx run contract:openapi
node packages/contract/scripts/openapi.mjs --check
pnpm nx run @accomplice/contract:test
pnpm nx run @accomplice/sdk:test
```

The first command writes the full artifact only. The release projection can
be inspected with `node packages/contract/scripts/openapi.mjs --released`.
Update the seeded `packages/contract/openapi/baseline/v1.json` only at a deliberate
release after comparing the previous baseline. CI compares both the current
baseline and the prior committed baseline when present.

Use a disposable native Keychain-backed development service with fixtures on:
`ACCOMPLICE_DEV_FIXTURES=1 pnpm nx run service:install-agent`. In separate
terminals start a subscriber and use the mutator:

```sh
pnpm nx run service:scratch-subscribe -- /private/path/scratch.marker
pnpm nx run service:scratch-mutate -- create one First 1
pnpm nx run service:scratch-mutate -- create two Second 2
pnpm nx run service:scratch-mutate -- rank two 0
pnpm nx run service:scratch-mutate -- title one Edited
```

Expect entered and count for creation, moved for the rank, and property for the
title. Stop the subscriber after catch-up. While it is down, change one's title
and hide two, then run the subscriber command with the same marker file.
The first replay frame withdraws two before the property frame for one.
The scripts read the bearer from Keychain without printing it.

`ACCOMPLICE_STREAM_REPLAY_LIMIT` (1–10,000, default 1,000) controls only initial
replay. `ACCOMPLICE_ACTION_RECEIPT_RETENTION_MS` is a positive safe-integer age
(default 2,592,000,000). Neither changes the publication limits.

## AI settings and broker

```sh
pnpm nx run @accomplice/store:generate-migrations
pnpm nx run contract:openapi
pnpm nx run @accomplice/ai:test
pnpm nx run @accomplice/service:test
pnpm nx run @accomplice/mac:test
```

AI protocol tests inject fetch and never contact a provider. The emitted-service
fixture in `ai-process.int.test.ts` uses the same database worker and Fastify route
catalog as the service, without a TCP bind. The independent service loopback
suite and native bundle still need their usual runner conditions.

To opt into the single paid Anthropic smoke call, provide
`ACCOMPLICE_LIVE_AI_KEY` through your environment and run
`ACCOMPLICE_LIVE_AI_SMOKE=1 pnpm nx run @accomplice/ai:test --skip-nx-cache`.
Optionally set `ACCOMPLICE_LIVE_AI_MODEL` to a structured-output-capable
Anthropic model. With either the opt-in or the key unset, the test skips.

### Scratch shell smoke checks

Use the unsigned bundle above on a desktop that allows AppKit and WebView to launch.
Before exercising the connected state, use the synthetic scratch service fixture documented
under [live views](live-stream.md). Do not substitute workspace conversations.

- With Accessibility Inspector (or a native window probe), subtract the native window frame's
  left x-coordinate from its close button's left x-coordinate. Expect 16 logical points.
  Record this separately from the WebView's CSS pixels. Resize and drag the toolbar's empty
  background; verify that the native buttons, toolbar actions, and both splitters instead do
  their own jobs. Confirm Mission Control still uses **Accomplice** and ⌘, reaches Settings.
- At a 1280×800 WebView, compare text and fills to the 16px and 8px edges. Resize through
  901/900 and 681/680. At 900, compare both pane widths before and after opening Views and
  dragging its overlay. At 680, verify the selected title is still reachable below the list.
- Repeat with light/dark, compact/regular, keyboard only, and macOS Reduce Motion. Check
  warning-to-Sources focus handoff, create an edit and a withdrawal, then stop/recover the
  service and exercise sleep/wake. Record each environment and any unrun checks.

### Live views and Settings browser fixture

The Settings browser test builds an invented fixture into memory and intercepts its assets in Chromium;
it needs the same Chromium installation as the design lab, but no loopback listener. The native menu,
WebView focus return, and development design lab shortcut still need a logged-in Mac smoke test.
Run the focused Mac unit and browser tests with:

```sh
pnpm nx run @accomplice/mac:test -- src/app.test.tsx src/settings src/topics
```

For a manual walkthrough, run Vite from `apps/mac` with `pnpm exec vite` and open
`/src/settings/browser.test-support.html` on its dev URL. This page uses only invented data; it
does not connect to a service. It opens on To do, with conversation previews and a live
Done, Mute and Undo loop. Use Browse all conversations to see Catch up and All, or App
settings to inspect the Settings fixture. It accepts `scheme`, `density`, and `font` query
parameters.
Without `holdSaves=1`, fixture saves settle automatically.

## First run and Profile

```sh
pnpm nx run @accomplice/service:test:integration -- src/onboarding.int.test.ts src/conversation-asks.int.test.ts
pnpm nx run @accomplice/mac:test:unit -- src/app.test.tsx src/topics/settings.test.tsx
pnpm nx run @accomplice/mac:test:integration -- src/settings/browser.int.test.ts -t 'first run and Profile|in-place AI validation'
```

The emitted-writer tests use synthetic Slack records and an in-process fake provider.
The browser fixture uses invented data and exercises keyboard, Axe, themes, densities,
widths, and reduced motion. Its Chromium launch requires access to macOS Mach services
for browser subprocesses; an EPERM at launch runs no browser assertions.

## Offline attention agreement

`pnpm nx run attention:evaluate` uses the local review and answer files under `data/lab/`.
It uses the configured attention and topic-assignment routes when credentials are available.
Pass `--formal-only` to make no provider calls and ignore cached AI decisions. The report includes
scored counts, expected-by-predicted confusion tables, and case IDs and rule names for
disagreements. The report and cache are private, gitignored artifacts under `data/lab/`.
The guarded suite is `vitest run --config ../../vitest.config.ts --mode local-model` from
`packages/attention`; it skips in CI or when the owner files are absent.
