---
created: 2026-12-04
last_updated: 2026-12-04
status: complete
issue: 79
specced_by: autocatalyst
---
# Enhancement: One command to verify a change

## Parent feature

[Scaffold the Nx monorepo](feature-nx-monorepo-scaffold.md) defines the pinned pnpm workspace, Nx affected-project checks, and the split between common and macOS CI checks. The [self-signed Mac install](feature-self-signed-mac-install.md) defines the signed disk-image and packaged-service checks this enhancement preserves.

## What

Contributors and agents can run `pnpm verify` before reporting a change ready, including before committing it. The command selects the same checks as CI for the same change, lists the check groups, and lets callers rerun one group. CI and Autocatalyst share check entry points. The command distinguishes a failed check from one that could not run. Selected packaging remains a real signed-package check in CI even when it cannot safely run on a developer or Autocatalyst host.

## Why

Recent Autocatalyst PRs reached review without running checks that later failed in CI. The build sandbox cannot bind loopback, so it could not prove service integration or browser behavior, and it did not exercise Mac packaging. The four non-packaging groups can catch most of those failures on the host Mac before build review or a PR update. They should not wait for proof that packaging can safely share that Mac.

## User stories

- A contributor can verify staged, unstaged, and new files without committing or stashing them, and see which changes were included.
- An implementer can run verification in the build sandbox, fix failures it can reproduce, and report which checks need an unrestricted host.
- Autocatalyst can run named groups in fresh candidate checkouts and return a failed group's output to repair.
- A reviewer can measure the declaration on the owner's Mac and tell whether packaging ran, could not run safely on the host, or was not selected.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

No app screens or product settings change. The new interface is the root CLI:

| Command | Behavior |
| --- | --- |
| `pnpm verify` | Verify the current working tree against the merge base with `main`. Include committed branch changes, staged and unstaged changes, and nonignored untracked files. Print whether the tree is dirty and list the local paths included. |
| `pnpm verify --all` | Select all five groups, including packaging, without needing a `main` ref. This run cannot pass if host packaging is not enabled. |
| `pnpm verify --list` | Print `static-unit`, `browser`, `integration`, `native-mac`, and `packaging`, in execution order. Do not fetch, install, or run checks. The packaging name is always present. |
| `pnpm verify --only integration` | Select just that group and apply its affected rules. Combine with `--all` to force it. Other groups do not affect the result. |

Report each requested group as **passed**, **failed**, **could not run** with a reason, or **not selected**. A selected group that could not run makes the overall result nonzero, including when it is the only group requested. A known unavailable group does not prevent other runnable groups from running. After the first actual check failure, stop and mark pending groups as not run because verification stopped; end the output with the failing check's own diagnostics. A selected but disabled host packaging group reports `packaging: packaging is not yet proven safe on this host; CI covers it` and returns nonzero overall.

```mermaid
flowchart LR
    A[Start verify] --> B{List or run?}
    B -->|List| C[Print all five names]
    B -->|Run| D[Report tree and select groups]
    D --> E[Preflight and run selected checks]
    E -->|Check fails| F[Name failure and end with its output]
    E -->|No check fails| G[Report passes, unselected groups, and blockers]
    G --> H[Exit nonzero if any selected group was blocked]
```

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `package.json`, `tools/verify/`, and `.gitignore` — root CLI, registry, comparison and setup helpers, measurement harness, fixture tests, and ignored checkout-local preparation state.
- `.github/workflows/ci.yml` — shared entry points with existing CI runners, event policy, comparison inputs, and cache restrictions.
- `packages/store/generate-migrations.mjs` and `packages/store/drizzle.config.ts` — support verification output in an isolated copy of the working migration baseline.
- `tools/mac/package-selected.mjs`, packaging scripts and tests — reuse the path predicate, preserve CI packaging coverage and stderr, and add a regression against compiled workspace output. Add a small reviewer probe separate from CI signing and from normal host verification.
- `AGENTS.md`, `context-agent/standards/`, `context-agent/wiki/{commands,code-map,installed-mac}.md`, and `context-agent/decisions/` — verification rules, declaration and evidence, module map, and durable tooling decisions.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and delivery

A Node runner owns the group registry, selection, and execution. The root script, CI workflow, and Autocatalyst shell bootstrap dispatch to it. Keep the pins and Nx model in [ADR-001](../adrs/adr-001-language-and-runtime.md) and [ADR-002](../adrs/adr-002-monorepo-tooling.md). There are no app API, schema, or settings changes.

The planned delivery is the dispatcher, four runnable non-packaging groups, CI switch including real CI packaging, candidate comparison, bootstrap, and a measured four-entry declaration. Host packaging is a bounded experiment, not on that delivery path. Do not shrink or split the integration suite (#76), change coverage or test deadlines, fix flaky tests or port allocation, add release signing, build a VM or external supervisor, or apply the declaration to the Autocatalyst project. If #76 lands first, map its commands without changing coverage. The owner applies the final declaration after merge.

#### Comparison and selection

- **Local working-tree mode:** take the merge base of `HEAD` and `origin/main`, using local `main` only if the remote-tracking ref is absent. Print the source ref and resolved SHAs; document refreshing `origin/main` for a current comparison. Use Nx working-tree affected selection with the explicit base and no head override, including clearing inherited `NX_HEAD` in this mode. Apply the existing packaging predicate to the union of changed paths: the committed diff from base to `HEAD`, index and unstaged diffs, and nonignored untracked files. Read Git paths with NUL delimiters and include both sides of renames for packaging. Print dirty paths with their Git status. Test files as they stand on disk; never stage, commit, stash, or clean them. Contributors should not edit files during verification. A clean checkout equal to `main` still runs unconditional checks.
- **CI:** require a clean tree with `HEAD` equal to the resolved check commit. Retain `nx-set-shas`, its last-successful comparison where available, and the merge-base fallback. Keep the separate PR packaging range based on the PR base and checked-out merge head. Outside PRs, common checks stay full; Mac service checks still run on main, Rust stays affected or full on bootstrap, and packaging stays off for main pushes and on for nightly and dispatch. Keep runner, timeout, and cache policy.
- **Autocatalyst:** `--candidate` requires a clean, detached committed checkout. In setup, fetch only `refs/heads/main` from the canonical public Accomplice HTTPS URL without credentials or prompts. Read the fetched tip from `FETCH_HEAD`; write no branches, tags, or remote-tracking refs. Use its merge base with the candidate for both Nx and packaging. A newer upstream tip need not be an ancestor. Entries resolve independently; log each fetched tip, merge base, and candidate SHA. Reuse the entry's recorded comparison in its check without refetching. Normal upstream advancement that leaves the merge base unchanged must not change selection or cause a failure. Unreachable upstream, unusable history, or no common ancestor produces a named setup error directing the operator to fix connectivity or history and rerun, not an instruction to edit code.

CI and candidate mode reject staged, unstaged, and nonignored untracked changes; ignored setup artifacts are allowed. For identical clean trees, bases, and policy, selections must match. Local and candidate mode do not have GitHub's last-successful-run metadata. Document how to reproduce CI's explicit head, Nx base, and package base. An invalid comparison never becomes a pass. `--all` bypasses changed-file selection, not prerequisites or the host packaging gate.

#### Check groups

| Group | Checks and selection |
| --- | --- |
| `static-unit` | Always run format, `node --test tools/mac/*.test.mjs`, generated local-service settings, migration baseline, OpenAPI drift and prior-baseline compatibility, and CI parity. Run build, lint, typecheck, and units according to Nx selection, with `--parallel=1` for units. Run `boundary-check:test:unit` explicitly when PR selection did not include it. Mac TypeScript unit tests remain here. |
| `browser` | Move `@accomplice/ui:test:unit` (including design lab) and `@accomplice/mac:test:integration` (including Settings/browser fixtures) here intact. Exclude those exact pairs from other common groups. Install pinned Chromium for selected browser work; Linux CI retains Playwright system-dependency setup. Run browser work rather than counting a cache hit as fresh evidence. |
| `integration` | Run remaining common integration targets, including the emitted service suite when selected, with existing affected/full policies and `--parallel=1 --skip-nx-cache`. |
| `native-mac` | Keep native store/service unit and service integration reruns and `@accomplice/mac:rust-check`, with existing prerequisites and selection. The common groups still exercise both configurations of `@accomplice/mac:test`. |
| `packaging` | Always register it. Select it with the existing path predicate or full packaging policy. CI runs the current unsigned payload audit, pinned Rust and Tauri setup, disposable signing, disk-image build, strict signature and payload checks, and packaged smoke on existing runners. A packaging-only diff selects the group independently of Nx. Local and candidate execution follow the host gate below. |

Generate migrations with the existing generator and seed metadata into a private copy of the working migration directory. Compare paths and contents, preserving the generator's fail-closed checks. Put the prior OpenAPI baseline in a fresh temp directory and distinguish an absent baseline at a valid commit from a Git read error. Neither check modifies the files under test. Test the union of common project/target/configuration tuples against the previous CI behavior.

The workflow calls the three common groups on Linux and the two native groups on the existing Mac runners through the dispatcher. Keep the existing CI packaging path and signing behavior within the workflow's CI context; a public CLI flag or generic `CI=true` must not route a local or candidate run to that path. A workflow parity test checks registry membership in both directions, group placement and duplicates, and rejects new inline validations outside the dispatcher. Allow only identified orchestration, provisioning, and cache steps outside it.

#### Bootstrap, prerequisite checks, and output

- The public `pnpm verify` spelling requires pnpm on `PATH`. Provide `/bin/bash tools/verify/bootstrap.sh` for declared commands that need to locate tools first. Use pins from `.node-version`, `packageManager`, and the Tauri toolchain and lock; keep the arm64 Node digest and pinned Tauri CLI checks for packaging. Do not fall back to unpinned tools.
- Use `PATH` and one optional paths-only `.config/accomplice/verify.conf` in the real macOS account home, resolved from the account record, not the child `HOME`. Document keys for Node/pnpm bin directories, `FNM_DIR`, `RUSTUP_HOME`, and `CARGO_HOME`. Validate absolute paths; never source the file. Do not write to tool-provider homes or use the user's actual home as runtime `HOME`.
- Setup and check run in separate shells within each checkout. They must work with different private home, temp, and cache paths. Atomically store the comparison record and reusable artifacts in private, Git-ignored `/.verify/` or checkout-local dependency paths. Validate the record's group, candidate head, fetched tip, and merge base. Missing, malformed, or mismatched records fail; do not silently re-resolve them in check. Resolve tool paths in each shell, and store no credentials or phase-only paths. Use frozen installs. `--list` needs no setup; unselected or blocked host packaging installs no package-only tools.
- Use private writable homes, temp paths, and caches, with Nx daemon off and checkout-local build outputs. Do not upload owner state from self-hosted CI. Use existing ephemeral loopback listeners. A port conflict from an existing fixture is a blocker to report, not a test to change or omit.
- Before launching a selected check that needs loopback, try an ephemeral IPv4 loopback bind and release it. Treat missing tools, unsupported platform, or confirmed setup connectivity denial as prerequisites, not test assertions. Run what remains runnable. If a shared prerequisite prevents even selection, say so and name the requested groups affected; do not claim they were unaffected. Do not reclassify a launched test's failure as a sandbox limitation from its output alone.
- Print group and subcheck names and retain stderr. If cleanup or a summary would bury the failing command's diagnostic, capture and replay it at the end without truncation. Test combined output and nonzero exit status through pinned pnpm, including lifecycle output.

#### Host packaging safety gate

CI keeps packaging on its existing runners with its current selection, disposable signing, and smoke coverage. The existing `ci-package.sh` saves and rewrites the runner's user keychain search list. Do not expose that path to a developer or Autocatalyst host. A private `HOME` is not a keychain boundary, and later restoration does not make search-list mutation safe during cancellation or overlap. Selected host packaging fails with the named blocker unless an independent host path has passed the safety gate. This does not delay the other four groups or CI packaging.

**Expected result: hard kill leaves resources behind.** A worker can clean up on normal and catchable exits, but cannot handle `SIGKILL`. No supported mechanism is known here that removes an explicitly addressed keychain and detaches a mounted image after its worker group is killed. A next-run sweep, a shell trap, manual teardown, or cleanup by the probe does not satisfy the requirement to leave nothing behind on that run. Do not build a sweep, VM, or supervisor. Plan to ship four entries with host packaging disabled; treat a passing proof as an exception, not a required delivery outcome.

**Implementer: limit initial work to one small probe task, up to four hours.** Supply `tools/mac/probe-host-packaging.mjs`, a minimal test-only worker, and a documented reviewer command. The worker attempts explicitly addressed disposable signing with a per-run certificate, unique keychain and mount paths, and a small signed fixture image. Do not wire the worker into `pnpm verify` or build a full package for this experiment. Test resource ownership, cleanup on catchable exits, stderr, and evidence collection with stubbed macOS commands in the sandbox. The probe is not a production cleanup process.

**Reviewer: run the supplied probe in a prepared disposable test context on a suitable arm64 Mac, in one session of up to 60 minutes.** First check that keychain creation and use do not change the login or default keychains, trust settings, or search list. Then attempt the hard-kill case while the keychain exists and the image is mounted. Inspect resource state after the worker group is gone, before any teardown and without starting another verification. If a resource remains, protected state changes, or the probe cannot be safely completed within the time box, record the case or blocker on #79 and stop host-packaging work. Remove only probe-owned test leftovers after recording the failure. Do not use the owner's key, substitute ad hoc signing, detach another invocation's image, or recursively delete a live mount.

**Only if the hard-kill probe unexpectedly passes:** identify and document the supported cleanup behavior that accounts for the result. Then verify the Autocatalyst process-group timeout, success and injected failure, `SIGINT`, `SIGTERM`, and two overlapping invocations without weakening the same no-leftovers rule. If the complete probe passes, the implementer may adapt the proved resource operations to the real package and smoke routines behind the disabled gate. The reviewer must recheck the lifecycle with the real path and verify the signed image and smoke tests on the supported configuration before an explicit reviewed activation. Do not auto-enable from probe output or an environment flag. Add a measured fifth entry only after that review; otherwise leave host packaging disabled and the fifth entry pending without holding the four-entry delivery.

#### Evidence, declaration, and merge conditions

**Implementer:** Deliver `tools/verify/measure.mjs` and fixture-test its orchestration in the sandbox. Given a checkout and documented synthetic fixture revisions, it creates fresh disposable clones and launches the real command with only `PATH`, a private empty `HOME`, and a private `TMPDIR`. Also exercise the Autocatalyst environment with private `XDG_CACHE_HOME` and `GIT_TERMINAL_PROMPT=0`, including a fresh detached, ref-free checkout per declared entry and separate setup and check shells. Write a JSON results file to a caller-specified location with scenario, platform and tool versions, input and comparison SHAs, cache conditions, selection, exit codes, group statuses and diagnostics, per-entry checkout/setup/check durations, and elapsed declaration time. Exclude credentials and machine secrets. Never generate pass evidence for an unrun check.

**Reviewer on the owner's Mac:** Run the harness during implementation review and return the JSON results as feedback. Exercise a clean main baseline, an intentionally broken committed service integration test, a packaging-script-only commit, `--all` without a comparison ref, and two concurrent clones. The baseline exits zero and the broken integration case exits nonzero with `integration` and its original diagnostics, in both minimal environments. With host packaging disabled, packaging-only and full cases report the named blocker and exit nonzero; the full case still verifies the four runnable groups. If host packaging is later enabled, rerun those cases to prove the signed image and packaged smoke. Measure a representative non-packaging candidate selecting service, browser, and native work; time host packaging separately only if enabled.

**Declaration and follow-up:** In `context-agent/wiki/commands.md`, first provide provisional JSON, labeled unmeasured and not ready to apply. List one entry per enabled group in registry order, with `name`, `platform: "darwin"`, `setup: { command, timeoutSeconds }`, `command`, and `timeoutSeconds`. Use `setup <group> --candidate` and `run <group> --candidate` through the shared bootstrap. Use 900 and 3600 seconds as provisional hard-cap placeholders. While host packaging is disabled, list exactly four entries and document `packaging` as pending outside the JSON. After receiving review evidence, the implementer replaces placeholders with measured timeouts plus headroom and commits durations, selections, and outcome summary alongside the declaration.

If setup plus headroom cannot fit 900 seconds, keep bounded comparison and prerequisite validation there and move slow preparation to the start of that group's check. Have the reviewer remeasure; count moved work against the 3600-second cap and total elapsed time, including checkout overhead. If a hard cap still cannot be met, report the group, phase, duration, and cause on #79 and do not recommend applying the declaration. Target 30 minutes or less for the non-packaging declaration. Rebalance preparation if useful, remeasure, and report any remaining overage and its cause; do not drop checks to meet the budget.

**Before merge:** The reviewer verifies the Mac evidence, and the declaration documents measured results or the unresolved budget blocker. Require green hosted common and native CI on the implementation PR, including real selected packaging on the existing runner. This is a merge condition, not evidence the sandboxed implementer must produce before the PR exists. An unproved host packaging path does not prevent merge.

Keeping copied workflow shell blocks would let checks drift. A single large Autocatalyst entry would make repair attribution harder. Shared named groups trade repeated setup for specific failures; the evidence run measures that cost.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Contributors and CI verify the same change**
  - [ ] **Task: Build the dispatcher and working-tree selectors**
    - **Description**: Add the root command, stable registry, public flags, and local and CI selection adapters.
    - **Acceptance criteria**:
      - [ ] Fixtures with committed, staged, unstaged, renamed or deleted, and nonignored untracked paths show expected Nx and package selection. Report dirty paths, ignore ignored paths, and leave the index and working files unchanged.
      - [ ] Fixtures cover `--list` without setup, `--only`, `--all`, invalid flags and comparisons, and CI rejection of dirty state. Identical clean comparisons select the same checks.
    - **Dependencies**: None
  - [ ] **Task: Move common and native checks into shared groups**
    - **Description**: Implement the four non-packaging groups and private baseline work files.
    - **Acceptance criteria**:
      - [ ] Affected and full coverage matches the previous workflow, including unconditional checks, boundary fallback, browser fixtures, serial uncached integration, Mac service reruns, and Rust checks.
      - [ ] Migration and OpenAPI drift fixtures fail with actionable errors without editing the files under test.
    - **Dependencies**: Task: Build the dispatcher and working-tree selectors
  - [ ] **Task: Preserve CI packaging and enforce workflow parity**
    - **Description**: Register packaging and switch CI to the shared entry points while preserving the existing CI packaging path and policy. Default developer and candidate packaging to blocked.
    - **Acceptance criteria**:
      - [ ] Parity tests reject missing, extra, duplicate, misplaced, and inline checks. Event fixtures preserve PR, main push, nightly, and dispatch selection. The CI packaging route is independent of the host gate.
      - [ ] A selected but disabled host packaging group starts no signing or mount commands, emits the named blocker, and exits nonzero. `--list` still shows it and an unselected package group skips. No public bypass enables the CI path.
      - [ ] Packaging failures preserve stderr. A bundling regression detects folder-name exclusions that remove required files from repository-built `dist` output.
    - **Dependencies**: Task: Move common and native checks into shared groups
- [ ] **Story: Host verification reports honest results from fresh checkouts**
  - [ ] **Task: Resolve and persist candidate comparisons**
    - **Description**: Fetch public `main` and pin the merge base with the committed candidate in checkout-local state.
    - **Acceptance criteria**:
      - [ ] Fixtures prove upstream can advance between entries without false failure when the base is unchanged. Movement between setup and check does not change the stored comparison or trigger another fetch.
      - [ ] Dirty candidate state, unreachable upstream, unrelated history, and missing or stale records give named prerequisite errors. No refs or tracked files change.
    - **Dependencies**: Task: Build the dispatcher and working-tree selectors
  - [ ] **Task: Bootstrap pinned tools and report unavailable checks**
    - **Description**: Prepare pinned tools and dependencies in isolated paths and check prerequisites before launching selected checks.
    - **Acceptance criteria**:
      - [ ] Fresh detached setup and check work with different empty `HOME`, `TMPDIR`, and `XDG_CACHE_HOME` paths and reuse only checkout-local preparation. Tests cover missing pins and denied loopback or required setup connectivity.
      - [ ] Known blockers produce `could not run`; other runnable requested groups continue. A selected blocker returns nonzero. `--only` is unaffected by blockers outside its scope.
      - [ ] An actual command failure is named, retains its original stderr as the last diagnostic through pnpm, and identifies later unrun groups.
    - **Dependencies**: Task: Resolve and persist candidate comparisons; Task: Move common and native checks into shared groups
  - [ ] **Task: Deliver the reviewer harness and provisional declaration**
    - **Description**: Add the fresh-clone matrix and JSON evidence writer. Document the reviewer command and provisional settings in `commands.md`.
    - **Acceptance criteria**:
      - [ ] Sandbox-safe fixtures cover environment stripping, disposable checkouts, independent entry phases, timing aggregation, evidence serialization, expected failures, and enabled and disabled host packaging outcomes.
      - [ ] Provisional JSON validates against the declaration schema, labels hard-cap placeholders, and lists exactly four entries while host packaging is disabled. Document the pending group outside the JSON.
    - **Dependencies**: Task: Bootstrap pinned tools and report unavailable checks; Task: Preserve CI packaging and enforce workflow parity
  - [ ] **Task: Record agent and script rules**
    - **Description**: Document verification and result reporting, and update the code map and durable decisions.
    - **Acceptance criteria**:
      - [ ] `AGENTS.md` adds one rule: run `pnpm verify` before reporting work done, fix failures, list groups that could not run and why, and never report an unrun check as passed.
      - [ ] Script standards require preserving stderr, executing a script before calling it done, and testing folder-name bundling exclusions against repository-built `dist` output.
    - **Dependencies**: Task: Deliver the reviewer harness and provisional declaration
- [ ] **Story: The reviewer supplies real Mac evidence for the planned delivery**
  - [ ] **Task: Review Mac results and finalize declaration evidence**
    - **Description**: The reviewer runs the measurement matrix on the owner's Mac and returns the JSON results during implementation review. The implementer records measured results in `commands.md` without waiting for host packaging proof.
    - **Acceptance criteria**:
      - [ ] Real evidence covers minimal-environment baselines, named integration failure, the host packaging result, full selection, and overlap from two fresh clones. Unrun checks are never passes.
      - [ ] Measured times replace placeholders when both hard caps fit. Otherwise move slow preparation and remeasure; report unresolved caps and any remaining 30-minute overage on #79 with the entry, duration, and cause.
      - [ ] Evidence states whether the four-entry declaration is ready to apply. The live declaration is not changed by this work.
    - **Dependencies**: Task: Deliver the reviewer harness and provisional declaration
- [ ] **Story: A bounded probe checks whether host packaging can ever be enabled**
  - [ ] **Task: Supply a minimal disposable signing and mount probe**
    - **Description**: Spend at most four hours preparing a test-only worker, small signed fixture image, and documented reviewer probe. Do not build the production packaging path first.
    - **Acceptance criteria**:
      - [ ] The probe can kill a worker group while its disposable keychain and mounted image exist and report protected-state changes and leftovers before teardown. Fixture tests distinguish a leftover cleaned by the probe from a worker that left nothing behind.
      - [ ] The probe has no normal CLI or declaration route. Stubs verify explicit resource targeting, ownership, catchable cleanup, and preserved stderr without touching the build agent's keychain.
    - **Dependencies**: None
  - [ ] **Task: Run the hard-kill feasibility probe**
    - **Description**: The reviewer uses the supplied probe in a disposable test context, checks keychain state, and tests hard kill before spending time on the remaining lifecycle cases.
    - **Acceptance criteria**:
      - [ ] An expected leftover, any protected-state change, or inability to finish safely in the one-hour session is documented on #79. Stop the experiment and keep host packaging disabled; teardown or a later sweep does not count as proof.
      - [ ] An unexpected pass records the mechanism that cleaned the resources and is followed by the remaining signal, timeout, failure, and overlap cases within the same time box. No new cleanup infrastructure is built.
    - **Dependencies**: Task: Supply a minimal disposable signing and mount probe
  - [ ] **Task: Integrate host packaging only if the feasibility proof passes**
    - **Description**: This task is conditional. Adapt the proved operations to real packaging behind the disabled gate only after a complete passing probe. Otherwise leave the fifth entry pending.
    - **Acceptance criteria**:
      - [ ] Activation requires real signed-package and lifecycle evidence for the reviewed host configuration; an absent or mismatched approval never invokes host signing or mounts. Failed real smoke or cleanup keeps the gate off.
      - [ ] A fifth entry is added only with passing smoke and measured timeouts. The four-entry declaration and CI switch do not depend on this task.
    - **Dependencies**: Task: Run the hard-kill feasibility probe (passing proof required); Task: Preserve CI packaging and enforce workflow parity
