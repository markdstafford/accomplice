# Workspace commands

## Verify a change

Run `pnpm verify` from the checkout with the pinned Node and pnpm on `PATH`.
It compares the working tree to the merge base of `HEAD` and `origin/main`
(local `main` only if `origin/main` is absent). Refresh it first with
`git fetch origin main` if you need the current upstream comparison. Verification does not fetch
in working-tree mode. It reports staged, unstaged and nonignored new paths and checks
the files on disk. Do not edit or stage files during the run.

```sh
pnpm verify --list
pnpm verify
pnpm verify --only integration
pnpm verify --only integration --all
pnpm verify --all
```

`--all` needs no comparison ref. It forces all groups (or the group named by
`--only`) but does not bypass a prerequisite. A selected group that could not run makes the
exit nonzero. A failed check stops later checks and prints its diagnostics after the
group results. With plain `pnpm verify`, pnpm can append its one-line `ELIFECYCLE`
exit notice. Use `/bin/bash tools/verify/bootstrap.sh` if you need the check's own
output to be the final line. With the pinned tools already confirmed, you can also
use `pnpm --reporter=silent verify` to omit the footer for that invocation only.

pnpm does not auto-install before scripts in this workspace, so `pnpm verify --list`
does not prepare dependencies. Verification does a frozen install when a group
needs one. For other workspace scripts, run `pnpm install --frozen-lockfile` first.

Host packaging is disabled: a selected `packaging` reports that it is not yet proven safe
on this host and CI covers it. The other runnable groups still run. Do not use
`ci-package.sh` to bypass this gate. The CI workflow signs and mounts a real disk image.

PR CI uses the last-successful Nx base where available, with a PR merge-base fallback.
Packaging uses the separate merge base of the PR base and the checked-out merge commit.
Main pushes run static checks against the affected comparison. Nightly and manual runs
exercise the full common and native suites plus packaging. PRs and candidates select the
same project and native inputs when they compare the same changes; CI splits common
integration across four runners, while the Mac declaration keeps one serial integration
group.
To replay explicit CI selection on a clean checkout of the logged check SHA:

```sh
GITHUB_EVENT_NAME=pull_request VERIFY_MODE=affected \
  VERIFY_HEAD="$HEAD_SHA" VERIFY_NX_BASE="$NX_BASE_SHA" VERIFY_PACKAGE_BASE="$PR_PACKAGE_BASE_SHA" \
  node tools/verify/ci.mjs replay integration
```

Use the same comparison values from the workflow; set `VERIFY_INTEGRATION_SHARD`
to the job's `1/4` through `4/4` to replay only that shard. Replay never signs or mounts.
Use `VERIFY_MODE=bootstrap` without a base only when CI reported bootstrap. For candidate
setup, the bootstrap fetches only public Accomplice `main`, records the tip and merge base
without creating refs, and does not fetch again in check. Fix connectivity or checkout history
if it cannot resolve the comparison; do not edit source to work around that failure.

### Minimal Mac environment

Put the pinned tool directories on `PATH` or put paths in
`~/.config/accomplice/verify.conf` in the real macOS account home. The bootstrap reads this
file using the account record, not the child `HOME`. Use one `KEY=/absolute/path` per line
(no quotes or shell expansion; blank lines and lines beginning with `#` are allowed):

| Key | Points to |
| --- | --- |
| `NODE_BIN` | Directory containing the pinned `node`. |
| `PNPM_BIN` | Directory containing the pinned `pnpm`. |
| `FNM_DIR` | FNM provider root; bootstrap reads `node-versions/v<pin>/installation/bin`. |
| `RUSTUP_HOME` | Read-only Rustup provider root. Defaults to `.rustup` in the real account home if not set. |
| `CARGO_HOME` | Optional read-only Cargo provider root. Verification copies only crates.io sparse index files and archives that match `Cargo.lock` from its `registry` directory. |

Use `/bin/bash tools/verify/bootstrap.sh` for the same local CLI when the shell must locate
Node first. Runtime homes and temporary files are private. The ignored `/.verify/` directory
holds dependencies' store, browser and Rust caches, and the candidate comparison records.
Setup and check may use unrelated caller homes and temp paths. Delete `.verify/` only
between verification runs if you want a fresh setup. The two browser target/configuration
pairs and both common and native service integration run without Nx test-cache reuse.

Install the exact Rust channel from `apps/mac/src-tauri/rust-toolchain.toml` with rustfmt and
clippy before host verification. Rustup proxies on `PATH` alone do not prove that the
toolchain is installed. The verifier uses direct binaries from the provider or from `PATH`;
it never runs a host toolchain download. CI provisions missing pinned tools separately.

For local and candidate checks, pnpm installs from the frozen lockfile into `.verify/store`,
never an owner's or shared store. Remove the obsolete `PNPM_STORE` line if you configured it
while reviewing an earlier revision. Candidate setup records the comparison and checks the
Node and pnpm pins. The check phase handles the install, Nx selection, and any additional
group prerequisites or preparation. An install can take longer than setup's 900-second cap.

Cargo only reads the configured provider, verifies archive hashes before copying them,
and runs with its own Cargo home. It first tries the locked dependencies offline, then
fetches cache misses. Fixture tests cover overlapping installs into separate pnpm stores
and rejection of bad Cargo archive hashes. The build sandbox seeded 273 locked archives
from the configured Cargo registry and then passed
`cargo fetch --locked --offline --target aarch64-apple-darwin` with the private Cargo home.
The sandbox denies pnpm's real store operation lock.

### Autocatalyst declaration

The four entries took 13.6 minutes on the owner's Mac on 2026-12-04 (one `--short` run;
see the measurements under "Verification budgets (#76)"). Each check timeout below is
about four times that entry's measured time, so a check that slows badly fails instead
of drifting. One cold pnpm install once took 23 min 24 s under #79; an install that slow
now fails the entry, which is intended. Remeasure with `--short` after a change to the
groups and adjust the timeouts. `packaging` is still pending outside the declaration.

```json
[
  {
    "name": "static-unit",
    "platform": "darwin",
    "setup": {
      "command": "/bin/bash tools/verify/bootstrap.sh setup static-unit --candidate",
      "timeoutSeconds": 120
    },
    "command": "/bin/bash tools/verify/bootstrap.sh run static-unit --candidate",
    "timeoutSeconds": 900
  },
  {
    "name": "browser",
    "platform": "darwin",
    "setup": {
      "command": "/bin/bash tools/verify/bootstrap.sh setup browser --candidate",
      "timeoutSeconds": 120
    },
    "command": "/bin/bash tools/verify/bootstrap.sh run browser --candidate",
    "timeoutSeconds": 900
  },
  {
    "name": "integration",
    "platform": "darwin",
    "setup": {
      "command": "/bin/bash tools/verify/bootstrap.sh setup integration --candidate",
      "timeoutSeconds": 120
    },
    "command": "/bin/bash tools/verify/bootstrap.sh run integration --candidate",
    "timeoutSeconds": 1800
  },
  {
    "name": "native-mac",
    "platform": "darwin",
    "setup": {
      "command": "/bin/bash tools/verify/bootstrap.sh setup native-mac --candidate",
      "timeoutSeconds": 120
    },
    "command": "/bin/bash tools/verify/bootstrap.sh run native-mac --candidate",
    "timeoutSeconds": 1200
  }
]
```

### Owner's Mac review evidence

Arm64; Node 26.13.1, pnpm 12.23.0, Rust 1.100.1. Candidate `6733fc0`,
public main `88b5699`, merge base `94324a0`. Fresh, ref-free candidate checkouts
used cold private caches. The full matrix took 1 hour 40 minutes.

| Entry | Setup | Check | Samples |
| --- | --- | --- | --- |
| static-unit | 12–18 s | 1.7 min | 3 |
| browser | 24–30 s | 1.8 min | 3 |
| integration | 12–18 s | 6.0–6.2 min | 3 |
| native-mac | 20 s | 7.0 min | 1 |

Sequential declaration: about 18 minutes, including checkout overhead. The sole successful
native sample was separate from the matrix, using configured `FNM_DIR`, `RUSTUP_HOME` and
`CARGO_HOME` and system-only `PATH`. The matrix's native launches without that config
did not pass; they attempted a private toolchain install and failed. Host verification now
uses an installed provider or reports the missing prerequisite without downloading Rust.

Local baseline: 0.8 min, exit 0. Packaging-only: 1.1 min, nonzero with the named host
packaging blocker. Broken integration: nonzero with `integration: failed` and the injected
marker. Its private pnpm download took 23 min 24 s, above the setup cap if repeated in
candidate mode. Dependency preparation now runs in check, where the hard cap is 3600 s. Both
overlapping local runs passed the four non-packaging groups in 15.4 and 15.5 min.
Ref-free `--all` passed static-unit, browser and integration in 15.5 min; native failed
during tool preparation and host packaging remained disabled. Fixture output polluted
the old harness verdicts; none of those fixture lines count as check evidence.

### #87 partial build evidence

On the sandboxed arm64 Mac with the pinned Node and pnpm, build round 2
`pnpm verify` passed static/unit in 57.49 s with warm dependency and Nx caches.
Browser (0.02 s), common integration (0.00 s), and native-mac (0.40 s) were
selected but blocked by IPv4 loopback policy. Packaging (0.02 s) was selected
and blocked by host packaging policy. The blocked durations are time to report
or partially run a group, not passing times or hosted runner samples.

In build round 1, the injected emitted-service held-page regression ran separately (5.25 s for
the Vitest invocation). The emitted job-inventory, 1,000-key outage,
five-rejection, and invalid-output cases also passed in a focused invocation
(15.72 s). Neither run replaces the full integration group.

In build round 2, the focused Ask, history-held service, and worker inventory
integration files passed together (58 tests in 25.13 s). The held-page case
checks nonempty Browse against the first committed history-page timestamp and
checks real Settings, First Run, and Done requests without a storage retry.
The held-page and 12-place import tests passed together in 61.79 s. The latter
sends SIGTERM with a pending history page, checks that the real service lock is
released in under five seconds, and compares resumed history with an
uninterrupted import. This is a Slack page-cursor test, not the staged replay
subcursor, 1,500-conversation writer-hold, or scheduled load fixture.

Build round 3 `pnpm verify` passed static/unit in 74.07 s. Browser (0.02 s),
common integration (0.00 s), and native-mac (0.40 s) were blocked by IPv4 loopback
policy; packaging (0.02 s) was blocked by host policy. These are local results.
The five affected service integration files passed together (70 tests in 94.13 s).
Nine selected cases also passed in 19.24 s, including pause/cancel before page
acceptance, matching model wake or retirement at a real Slack access barrier, and
SIGTERM during normalization of a legacy delta with 10,000 anchors. The latter
preserves and resumes the committed byte cursor and checks the full ordered anchor
list. It does not interrupt the placement reducer, run a 1,500-conversation import,
or assert the production replay writer-hold ceiling.

No new hosted load slice or scheduled matrix is enabled in this partial build;
ordinary Mac verification still selects the existing history tests. The
matched baseline/candidate timings for all four Linux shards, the five PR
critical-path runs, and the scheduled per-mode and side-scenario timings are
unmeasured. The +30 s slice and 600 s critical-path limits are not verified.

After the build restart, migration 0036 and the isolated planner passed 63
focused tests (62 conversation tests and the emitted planner unit test).
The single `pnpm verify` run passed static/unit in 73.47 s, including migration
drift. Browser (0.02 s), common integration (0.00 s), and native-mac (0.36 s)
were blocked by this sandbox's IPv4 loopback policy; packaging (0.02 s) was
blocked by host policy. No hosted timings were attempted. See
[task progress](build-replay-progress.md) for what this verification does not cover.

### Measure on the owner's Mac (reviewer)

Prepare four commits in a disposable checkout, with no real account data. Each revision
must include the current verifier so it can write a final evidence record:

- **BASELINE:** the clean implementation candidate with no synthetic changes. Local mode uses
  this as the fixture main ref; ref-free candidate entries still fetch actual public main.
- **BROKEN:** based on BASELINE; add a failing assertion with the literal message
  `VERIFY_MEASURE_INTEGRATION_FAILURE` in an existing emitted service integration test.
- **PACKAGING:** based on BASELINE; add only a comment in `tools/mac/package.mjs`.
- **REPRESENTATIVE:** based on BASELINE; add harmless code comments in an existing service
  module, Mac TypeScript module, and UI module. Do not touch native sources, manifests,
  packaging scripts, or common inputs. This exercises browser, service, and native work.

With the pins on `PATH` and the Mac SDK available:

```sh
node tools/verify/measure.mjs --short "$FIXTURE_REPO" "$REPRESENTATIVE" "$ABSOLUTE_RESULTS_JSON"
node tools/verify/measure.mjs --short --expect=docs-only "$FIXTURE_REPO" "$DOCS_ONLY" "$DOCS_RESULTS_JSON"
node tools/verify/measure.mjs --short --expect=client-only "$FIXTURE_REPO" "$CLIENT_ONLY" "$CLIENT_RESULTS_JSON"
node tools/verify/measure.mjs --full "$FIXTURE_REPO" "$BASELINE" "$BROKEN" "$PACKAGING" \
  "$REPRESENTATIVE" "$ABSOLUTE_RESULTS_JSON"
```

Use `--short` to remeasure the four candidate entries once.
`--full` runs the entire matrix, including ref-free `--all` and two overlapping
representative checkouts. Each candidate group gets a fresh detached checkout and separate
setup and check shells. Progress prints per scenario and phase. The harness reads the dispatcher’s
final status record, not fixture logs. It writes evidence even when a scenario misses its expectation;
return the JSON during review. Use synthetic inputs only and inspect it before sharing.
Remeasure the new phase split and adjust the timeouts plus headroom within the 900/3600-second
caps. Report unresolved caps and any remaining overage of the 30-minute four-entry target on #79.
The owner applies the declaration after merge and green hosted CI; do not apply it from this checkout.

This build sandbox rejects pnpm's store lock and may deny loopback and browser
setup. Focused fixtures can run with the lock-matched dependencies already provisioned
in a checkout; they are not evidence of a passing cold declaration or successful signing.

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

### Verification budgets (#76)

The hosted columns hold budgets, not measured results. The PR target is **10 minutes
wall time** without packaging; compare the critical path, not the sum of the parallel
jobs. The Mac target is **10 minutes total** across the four serial candidate entries,
including their checkouts and private dependency preparation. The Mac column is based on
the measurement below. The Mac does not meet its target yet: the declaration takes 13.6
minutes, and the integration group alone takes 6.9.

| Check | PR CI | Main push | Nightly / dispatch | Owner Mac |
| --- | --- | --- | --- | --- |
| Comparison and required-status checks | 2 min cap each; together aim for ≤1 min of the critical path | Same | Same | Candidate comparison is budgeted with each group |
| Static + browser | Independent Linux job; 5 min budget, 10 min cap | Static checks only | Both full | Static-unit 2 min; browser 2.5 min |
| Common integration | 4 parallel Linux shards; 6 min per shard, 12 min cap | Skip | 4 shards over every project | 7 min for the serial affected integration group (over; the 10-minute target needs about 3.5) |
| Native Mac | Independent; 8 min budget, 16 min cap without packaging | Skip | Full service integration and Rust | 1.5 min for a representative web + service change (native service smoke only); 2 min when native inputs change and Rust runs with warm crates |
| Signed package | Only packaging inputs | Skip | Sign, mount and smoke a real DMG | Disabled |

With packaging the macOS job has a 45-minute cap, including the unchanged 25-minute
DMG check. Packaging still has its own changed-file predicate and independent PR base.
Mac service smoke checks native SQLite and plist units, emitted startup and process
behavior, and the secret process. The full native service rerun is nightly or explicit
`--all`. It can catch macOS-specific failures in other integration suites before
release, but will not block a common PR. Browser and full integration no longer repeat
on a squash-merge main push; checks deferred to nightly can catch merge interactions
or runner drift after merge. Rust checks run on PR/Mac verification when native or
shared build inputs change, not for a web-only edit; build and browser checks still
exercise the frontend generated assets. Docs-only changes retain the static baselines
and policy checks, without browser, integration, or native checks.

Use the job's `Duration:` and `Timing:` lines for group and subcommand time, and
`Slowest test files` for the ten slowest files per test command. The default Vitest
reporter also prints each file's time. Nx task timing separates build and tests within
a command and counts cache hits; those task times can overlap. For a hosted run, use the elapsed job and step
times in Actions to account for checkout, cache restore, and queue delay; record all
four shard times. Under `measure.mjs --short`, the JSON includes each entry's checkout,
setup and check time, along with command durations and the slow-file summaries. Take
three runs of the representative change and one docs-only and one client-only run.
For docs-only/client-only measurements, the two short modes use the same four entries
and check the expected skips. Base those fixtures on an upstream commit that already
contains the verifier changes so the comparison does not also include the CI/tooling edit. Compare five consecutive
non-packaging hosted PR runs before claiming the PR budget.

The 12-place emitted import logs its uninterrupted duration and counts model jobs.
The count must be zero without AI setup on every run. Nightly arm64 Mac also enforces
a coarse 45 s guard: the goal is 29 s, with 16 s of headroom for hosted load, not an
excuse to increase the goal. The whole test also interrupts and resumes a separate
import and compares the normalized rows and change log; its file time is not the
uninterrupted import time.

#### #76 implementation measurements (2026-12-04)

- Issue #76's baseline was 2.8 min for hosted static/unit, 13.1 min for hosted
  integration, and about 9 min in the old single Slack sources file. Its earlier
  owner Mac declaration took 18.6 min: static-unit 1.6, browser 2.4, integration 6.5,
  native-mac 7.0–7.8. A fresh baseline run here could not resolve public GitHub,
  and the pinned pnpm install was blocked by the sandbox's store operation lock.
- With lock-matched dependencies already provisioned for focused tests, the old
  12-place case took 64.2 s for both import paths. After the change the standalone
  case took 61.1 s total, including **22.7 s** for the uninterrupted import and **zero
  model jobs** before AI setup. Another run with other checks active logged 38.8 s
  for the uninterrupted phase. The faster standalone sample meets 29 s; it is not
  a hosted timing or proof that the 45 s nightly guard has headroom on every runner.
- The old sources file's 55 test declarations (67 expanded cases) are preserved.
  An early split-suite pass under load found one history reconnect timeout at its
  original deadline; the focused rerun passed without increasing it. The setup-loss
  test now expects zero parked jobs and still proves formal fallback and restoration.
- Owner's Mac, one `measure.mjs --short` run of the four candidate entries on this
  build during review (2026-12-04, idle machine, all four passed): **13.6 min** for the
  declaration, down from 18.6.

  | Entry | Check time | Largest parts |
  | --- | --- | --- |
  | static-unit | 2.0 min | unit tests 47 s; verifier and parity fixtures 22 s; install 15 s; build, lint and typecheck 15 s |
  | browser | 2.4 min | design lab and UI tests 92 s; Mac Settings fixtures 32 s; install 14 s; Chromium 8 s |
  | integration | 6.9 min | integration tests 388 s; build 15 s; install 13 s |
  | native-mac | 1.9 min | Rust checks 47 s; service smoke 28 s; SQLite and plist units 21 s; install 14 s |

  Setup took under 2 s per entry and checkout about 5 s. The comparison for this run
  included the workflow edit, so Rust ran; without it native-mac is about 1.1 min and the
  declaration about 12.8 min.
- The Mac misses the 10-minute target because of the integration group. Its files run
  one at a time, so splitting the sources file helped the hosted shards and not the Mac.
  Reaching the target needs integration under about 3.5 minutes, which means running
  files in parallel on the Mac (reversing the serial rule in
  [integration test phases](../decisions/integration-test-phases.md)) or cutting the
  suite's own time. That is the owner's decision and is not part of #76.
- The other two measured runs the issue asks for, simultaneous real declarations,
  docs-only and client-only wall times, and the five-run hosted PR streak are still
  unmeasured. Do not replace private caches with shared writable paths; see the
  [cache proposal](../decisions/verification-group-entry-points.md).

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

### #87 replay writer hold

The portable staged-replay tests run in the usual unit selection. The isolated
50 ms wall-hold case runs on hosted Linux integration shard `1/4` where the
service is selected, after common integration reuses the dependency build.
It is not selected in ordinary Mac verification. For focused reproduction:

```sh
ACCOMPLICE_TEST_REPLAY_WRITER=1 pnpm --filter @accomplice/conversations exec vitest run --config ../../vitest.config.ts --project unit src/conversations.test.ts -t '1,500-conversation'
```

The case stages a 1,500-conversation, 10,000-message operation into real SQLite;
it does not replace the authenticated emitted-service harness. The failure
record lists every attributed >50 ms turn with its cursor, CPU and separate
writer wait; success reports the longest turn. A local opt-in run recorded
2,012 turns with a maximum 31.061 ms hold (8.661 ms thread CPU and less than
0.001 ms pre-acquisition wait, stage sequence 25, output ordinal 10,900).
The focused five-case command took 8.50 s. With migration 0037's nested
reducer, the local writer case took 10.12 s and recorded 2,564 turns, with a
maximum hold of 12.617 ms (11.842 ms thread CPU, 0.000125 ms wait).
These are not hosted measurements.
Hosted baseline/candidate and nightly per-mode timings are **unmeasured**.
The +30 s slice and <600 s critical path cannot be accepted on local samples.

### #87 history page admission

Focused fake Slack subprocess checks (no TCP listener or paid provider):
```sh
pnpm --filter @accomplice/service exec vitest run --config ../../vitest.config.ts --project integration src/sources/source-history-import.int.test.ts -t 'one accepted page'
```

A local run measured 6.03 s for restart and cancellation. The restart keeps
the parked private response and accepts it after the covering action commit
without another provider fetch for that cursor. The cancellation case asserts
that the staged response disappears without moving accepted history. These
are not the hosted interactive slice or the three-mode matrix.

The local emitted selection covering the two 12-place import paths, held-page
read/action, private-stage restart/cancel, and the two replay SIGTERM cases
passed seven tests in 309.96 s. The resumed and uninterrupted imports each
met the test's existing 180 s coverage deadline. During implementation the
unbatched page-gated version exceeded that unchanged deadline; the final
local result uses stable row paths, bounded reducer and observer batches,
proof-free suffix reuse, and small-batch incremental view updates. This was
not an isolated 12-place timing or a matched hosted comparison. The extra
arm64 import-budget opt-in was not run.

The current 1,500-conversation/10,000-message focused writer check took
8.01 s locally: all 1,241 attributed turns passed. The longest held the
writer for 14.719 ms, with 11.525 ms thread CPU and less than 0.001 ms
pre-acquisition wait.

### #87 authenticated upgrade and rebuild availability

```sh
ACCOMPLICE_TEST_REPLAY_AVAILABILITY=1 pnpm --filter @accomplice/service exec vitest run --config ../../vitest.config.ts --project integration src/sources/replay-availability.int.test.ts
```

This opt-in test uses a fake-only emitted service, authenticated SDK, SQLite
file, and 12-place, 1,500-conversation, 10,000-message installation. It is not
run in ordinary Mac verification, and is not the three-mode import matrix.
Warm setup installs a #86 checkpoint, saved View placements and permission
proofs before startup. Warm Browse returns all 1,500 rows while conversion
is held, and a valid action commits. A live revocation during conversion
keeps only unaffected rows and permits their actions before replacement.
The cold upgrade and viewer-replacement rebuild assert typed Browse
catch-up, no premature receipt, promotion within 30 s, and subsequent
Browse and action within 5 s each. The 25 ms guard still applies to every
snapshot page and final admission. These scenarios do not measure maximum
accepted history debt or the full three-mode matrix. The four cases
passed together locally in 36.33 s including fixture setup and shutdown.

The previous local 12-place emitted import/resume run took 312.26 s with
concurrent work. After sparse View ranks, address-indexed permission checks
and replay diff changes, a local run completed in 131.41 s including
restart and the independent uninterrupted run (59.444 s). This is not a
matched hosted before/after sample. The 13 reported host integration files
were not rerun.

The next local run also enabled the existing `ACCOMPLICE_VERIFY_IMPORT_BUDGET=1`
assertion on arm64. It reached the final wall-clock assertion after 116.21 s
total, with an uninterrupted import of **54.073 s** and no model jobs.
The unchanged **45 s** limit failed. Neither this test nor the held-page
case changed its deadlines or gained a retry. PR-slice and critical-path
budgets still lack hosted measurements.

On this pass, `pnpm verify --only static-unit` passed in 62.911 s and the
unchanged held-page Browse/setup regression passed in 5.91 s. In the focused
writer check, all 1,241 turns met the wall bound: longest hold 15.581 ms,
7.527 ms thread CPU and less than 0.001 ms pre-acquisition wait for that turn.

A separate local run of held-page setup, private page restart/cancel, and
both replay SIGTERM cases passed in 19.48 s. The isolated writer-hold
regression took 7.72 s: 1,241 turns, longest hold 17.987 ms, thread CPU
3.346 ms, and under 0.001 ms pre-acquisition wait for that hold. Hosted PR
and nightly costs remain unmeasured; the full slice and matrix are not routed.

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
