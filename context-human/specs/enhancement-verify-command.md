---
created: 2026-12-04
last_updated: 2026-12-04
status: draft
issue: 79
specced_by: autocatalyst
---
# Enhancement: One command to verify a change

## Parent feature

[Scaffold the Nx monorepo](feature-nx-monorepo-scaffold.md) defines the pinned pnpm workspace, Nx affected-project checks, and the split between common and macOS CI checks. The [self-signed Mac install](feature-self-signed-mac-install.md) defines the signed disk-image and packaged-service checks this enhancement must preserve.

## What

A contributor can run `pnpm verify` from a clean checkout on a Mac to run the checks that apply to a pull request against `main`. The command can also run the full check set, list the check groups, or run one group by name. CI and Autocatalyst use the same checks. A failure names the group and leaves the failing command's output at the end so a contributor or repair agent can act without rerunning the entire suite.

## Why

Recent Autocatalyst PRs reached review without running checks that later failed in CI. The build sandbox cannot bind loopback, so it could not prove service integration or browser behavior; it also did not exercise Mac packaging. Running verification on the host Mac catches those failures before build review and before a PR update. Sharing the entry points with CI keeps that evidence useful as checks change.

## User stories

- A contributor can verify a branch before pushing and tell which groups ran, which were not selected, and why a failure occurred.
- A contributor can rerun a named group or force the complete check set, including a signed package and its smoke tests.
- Autocatalyst can run the same groups in fresh checkouts and route a named failure and its output to repair.
- A reviewer can confirm that verification covers what CI covers and that packaging does not disturb the Mac's login keychain or leave a disk image mounted.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

No app screens or product settings change. The new interface is the root CLI:

| Command | Behavior |
| --- | --- |
| `pnpm verify` | Apply PR selection to the committed checkout against `main`. Run unconditional checks even when no Nx projects are affected. |
| `pnpm verify --all` | Run the full common and native check set, plus the signed package and its smoke tests. No `main` ref is needed. |
| `pnpm verify --list` | Print `static-unit`, `browser`, `integration`, `native-mac`, and `packaging`, in execution order, without fetching, installing dependencies, or running checks. |
| `pnpm verify --only integration` | Run just this group's selected checks. Report an explicit skip if none apply. Combine `--only` with `--all` to force a group. |

Require a clean committed checkout. Reject tracked changes and nonignored untracked files rather than silently verifying a different tree. Invalid arguments, an unknown group, a missing comparison, and missing prerequisites fail with corrective instructions. The full host run targets the same Apple silicon build prerequisites as Mac packaging CI. An unsupported host must not turn selected Mac work into a successful skip.

```mermaid
flowchart LR
    A[Contributor starts verify] --> B{List or run?}
    B -->|List| C[Print stable group names]
    B -->|Run| D[Resolve checkout and select checks]
    D --> E[Report selection and run each selected group]
    E -->|First failure| F[Name the group and end with its diagnostic]
    E -->|All selected checks pass| G[Exit zero and distinguish passes from skips]
```

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `package.json`, `tools/verify/`, and `.gitignore` — add the root script, group registry, comparison and setup helpers, verification tests, and a checkout-local ignore rule for preparation state.
- `.github/workflows/ci.yml` — call the same named groups while preserving triggers, runners, comparison inputs, and hosted-only cache policy.
- `packages/store/generate-migrations.mjs` and `packages/store/drizzle.config.ts` — let verification generate into an isolated copy of the migration baseline without changing normal migration generation.
- `tools/mac/ci-package.sh`, `tools/mac/package.mjs`, `tools/mac/smoke-service.mjs`, and related helpers and tests — isolate disposable signing and mounts, preserve diagnostics, and test the repository's own compiled payload.
- `AGENTS.md`, `context-agent/standards/`, and `context-agent/wiki/{commands,code-map,installed-mac}.md` — document the command, measured declaration, host prerequisites, and script rules. Record durable tooling decisions in `context-agent/decisions/`.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and architecture

Keep the existing pins and Nx targets under [ADR-001](../adrs/adr-001-language-and-runtime.md) and [ADR-002](../adrs/adr-002-monorepo-tooling.md). A small Node runner under `tools/verify/` owns check selection and execution. The root script, CI, and a shell bootstrap for host verification all dispatch to it. Setup actions provide tools and artifacts; they do not own check logic. There are no app API, schema, or settings changes.

Do not shorten or split the service integration suite (#76), change test coverage or test deadlines, fix flakes or test port allocation, add release signing, or apply the declaration to the Autocatalyst project. If #76 lands first, map the then-current integration command into the same group without changing what it covers. The owner applies the declaration after merge.

#### Comparison and selection

- **Local PR mode:** resolve `HEAD` and take the merge base with the fetched `origin/main` ref, falling back to local `main` only if the remote-tracking ref is absent. Print the source ref and resolved SHAs. Tell contributors to refresh `origin/main` before checking. A checkout equal to `main` has an empty affected set; it still runs unconditional checks. Use `--all` for the full baseline.
- **CI:** retain `nx-set-shas`, its last-successful comparison where available, merge-base fallback, and checked-out-head validation. Pass that resolved comparison to the runner. On PRs, compute the packaging base separately from the PR base and checked-out merge head, as CI does today. Preserve current event policies: full common targets outside PRs; macOS service checks on main; Rust affected or full on bootstrap; packaging off for main pushes and on for nightly and dispatch. Workflow timeouts and caches remain job concerns, not alternate check implementations.
- **Autocatalyst:** the disposable checkout has a detached candidate and reachable objects but no remote or `main` ref. In candidate mode, fetch only `refs/heads/main` from the canonical public Accomplice HTTPS URL, with credentials and prompts disabled. Fetch the objects into the disposable repository and obtain the fetched tip from `FETCH_HEAD`; do not create or update branches, tags, or remote-tracking refs. Take `git merge-base <fetched-tip> HEAD` and use that base for both Nx and packaging. Do not require the fetched tip itself to be an ancestor, and do not infer the base from the candidate's parents. For example, if upstream advances from `B` to `M` while a separate candidate still contains `B`, use `B..HEAD` rather than failing because `M` is not in the candidate. Never include files from the newer `main` in the tree being tested.

Each Autocatalyst entry resolves the comparison once in setup, then uses that exact comparison in its check. Entries do not share state with each other. Log the fetched tip, merge base, and candidate head, so any real change in the base across entries is visible. Ordinary upstream advancement with the same merge base must not change selection or send work to repair. An unreachable upstream, incomplete history that prevents a valid base, or no common ancestor fails as a named comparison setup error. Identify it as a repository or host prerequisite problem, not a failed test; direct the operator to check connectivity or history and rerun verification, not to edit code. Do not change Autocatalyst's failure routing in this issue.

Use the same Nx and package selectors for all callers. For identical SHAs and policy, selections must match. Ordinary local and candidate runs use PR merge-base semantics, not GitHub's last-successful-run metadata, which is not supplied to them. Document how to reproduce CI's explicit head, Nx base, and package base in a local run. Validate comparison inputs as commits and verify that the supplied head is the checkout. `--all` bypasses affected and changed-file selection. An invalid comparison never silently becomes `--all` or a pass.

#### Check groups

| Group | Checks and selection |
| --- | --- |
| `static-unit` | Always run format, `node --test tools/mac/*.test.mjs`, generated local-service settings, migration baseline, OpenAPI drift and the existing prior-baseline compatibility check, and the CI parity test. Run build, lint, typecheck, and unit targets with CI's affected or full selection. Keep `--parallel=1` for units and run `boundary-check:test:unit` explicitly when PR selection did not include it. The Mac TypeScript unit target is part of this group. |
| `browser` | Move the existing `@accomplice/ui:test:unit` target (including the design lab browser test) and `@accomplice/mac:test:integration` target (including the Settings/browser fixture) here, intact. Use the same affected/full eligibility each had in its original phase. Omit these exact target/configuration pairs from the corresponding common loops; keep the other UI and Mac test configurations where they were. Install pinned Chromium when a browser target is selected; Linux CI retains Playwright's system-dependency setup. Run the browser work rather than treating an Nx cache hit as fresh browser evidence. |
| `integration` | Run the remaining common integration targets with the existing `--parallel=1 --skip-nx-cache` options and original affected/full selection. This includes the emitted service suite when selected. |
| `native-mac` | Keep the native lane's selected store/service unit and service integration reruns, including the plist and SQLite checks. Keep `@accomplice/mac:rust-check` and its existing prerequisites and selection. The common groups already run `@accomplice/mac:test` in its unit and integration configurations; do not substitute Rust for either one. |
| `packaging` | Use `tools/mac/package-selected.mjs` against the PR package range, or force it under full packaging policy. Keep the unsigned payload audit, pinned Rust and Tauri setup, disposable certificate and signed disk image, strict signature and payload verification, and the existing packaged smoke checks. A packaging-script-only diff selects this group even if Nx selects no Mac project. |

Generate migrations with the existing generator and seed metadata but with output in a per-run copy. Compare paths and contents and report additions, changes, and removals. Preserve the generator's fail-closed checks, including errors where Drizzle exits zero. Put the prior OpenAPI baseline in a fresh temp directory. Treat an absent baseline at a valid commit differently from a Git read error. Neither check modifies tracked files. When splitting Nx invocations, test the union of project/target/configuration tuples against the previous CI behavior so nothing is duplicated or lost within the common lane.

The workflow calls the three common groups on Linux and the two Mac groups in the native job through the same dispatcher. A test parses the workflow and checks that group invocations match the registry in both directions, including job placement and duplicates. Checks belong in the registry, not in extra inline `run` steps; allow only identified orchestration, provisioning, and cache steps outside the dispatcher. The parity check runs unconditionally in `static-unit`.

#### Bootstrap, diagnostics, and concurrent runs

- The public `pnpm verify` spelling requires an invokable pnpm on `PATH`. Provide `/bin/bash tools/verify/bootstrap.sh` for declarations that must find pinned tools before pnpm can start. Resolve Node and pnpm against `.node-version` and `packageManager`, and Rust/Cargo against the Tauri toolchain and lock. Packaging still checks the official arm64 Node binary digest and the pinned Tauri CLI version. Do not fall back to an unpinned tool.
- Use `PATH` and one optional paths-only file, `.config/accomplice/verify.conf` in the macOS account's real home as resolved from the account record, not the child `HOME`. Document absolute-path keys for Node/pnpm bin directories, `FNM_DIR`, `RUSTUP_HOME`, and `CARGO_HOME`. Parse the file as data; never source it. Do not point runtime `HOME` at the user's account or write to tool-provider directories. Missing-tool errors name the pin or missing path and point to setup instructions. CI provisioning can provide pinned binaries on `PATH`.
- Make setup group-specific and idempotent. Select packaging before installing package-only tools. Run a frozen install when dependencies are not already prepared for the checkout. Setup and check run in separate shells in the same checkout. The current executor supplies identical private `HOME`, `TMPDIR`, and `XDG_CACHE_HOME` to both phases (see Autocatalyst's `apps/control-plane/src/native-verification.ts`); correctness must not depend on that. Persist comparison and durable preparation state in a private, Git-ignored `/.verify/` directory inside the checkout, alongside checkout-local artifacts such as `node_modules`. Write the comparison record atomically. Include the group, candidate head, fetched tip, and merge base, and validate it before running checks. Reject missing, malformed, or mismatched comparison state in a declared check rather than comparing against a different tip. Store no phase-only temp paths or credentials in the record. Tools prepared for reuse across phases go in checkout-local paths; re-resolve binaries and rebuild any phase-only environment in each shell. A direct root run prepares itself. `--list` and an unselected packaging group install no packaging tools.
- Allocate private homes, temp trees, and writable caches per run or entry. Keep Nx daemon off, use checkout-local Nx state and build outputs, isolate writable pnpm, Playwright, and Cargo state, and do not upload owner state from self-hosted CI. Use the suites' existing ephemeral loopback listeners and private fixtures. Prove overlap with another clone and use shared state only if its concurrency safety is demonstrated. If an existing test allocates a conflicting port, report it as a blocker; don't change or skip the test in this issue.
- Print the group and subcheck before execution, plus explicit skip reasons and resolved SHAs. Stop at the first failure and return nonzero. Inherit stderr, or capture and replay it without truncation when cleanup or a wrapper would bury the original diagnostic. Put cleanup messages and summaries before the failing command's final diagnostic. Test this at the outer `pnpm verify` boundary, including pnpm lifecycle output. Do not suppress child stderr to hide wrapper noise. Report named setup errors when no test has started.

#### Packaging safety gate

The current `ci-package.sh` saves and rewrites the user keychain search list. Restoring it afterward is not safe under cancellation or concurrent use, and a private `HOME` alone is not an OS keychain boundary. Do not expose this path to `verify` on the owner's logged-in account. First prove a disposable signing and mount lifecycle on an arm64 Mac with the required build and Metal capabilities. Test whether an explicitly addressed disposable keychain can be created and used without modifying the login keychain, default keychain, trust settings, or search list. Use only the per-run identity, never the owner's key. Enable the check only with a proven signing context and cleanup mechanism.

Use unique keychain and mount paths and track resources owned by the invocation. Clean up after success, failure, and interruption. Never detach another run's image or recursively delete a live mount. A shell trap is not proof against `SIGKILL` or Autocatalyst's process-group timeout. Prove cleanup in those cases with a lifecycle owner outside the killed worker group or an isolated disposable macOS environment whose teardown removes the resources. Check the owner's keychain and search list during the run as well as before and after it. If the proof fails, stop and report the failing case, signal, and leftover or state change on #79. Do not land a partial green verifier, replace real signing with ad hoc signing, skip the mount or packaged smoke, or require the owner to clean up after interruption.

#### Declaration and evidence

In `context-agent/wiki/commands.md`, publish the copyable Autocatalyst declaration as a JSON array with one entry per group in registry order. Each entry has `name`, `platform: "darwin"`, `setup: { command, timeoutSeconds }`, `command`, and `timeoutSeconds`. Use the bootstrap's `setup <group> --candidate` and `run <group> --candidate` forms, both dispatched to the shared runner. Set numeric timeouts from runs on the owner's Mac with headroom, within 900 seconds for setup and 3600 seconds for checks. Do not publish estimates as measurements.

If measured setup plus headroom will not fit in 900 seconds, keep comparison and prerequisite validation in setup and move slow preparation, such as frozen install, Chromium provisioning, or building the pinned Tauri CLI, to the start of that same group's check. The check still prepares only what selection requires. Remeasure both phases under the same fresh-checkout conditions; count moved work against the check's 3600-second cap and toward total elapsed time. If either hard cap still cannot be met with headroom, stop and report the group, phase, measured duration, and bottleneck on #79. Do not publish an unusable declaration, weaken the check, or work around the cap with an unproved shared writable cache.

Record the Mac and tool versions, compared SHAs, cache conditions, per-entry setup and check times, and total elapsed time. Measure the sequential declaration with independent fresh checkouts and private environments, including setup and checkout overhead, not just a warm `pnpm verify` run. Use a representative non-packaging PR that selects service, browser, and native work; time selected packaging separately. The non-packaging declaration must finish within 30 minutes. If it cannot, report the entry and phase that consume the time and why, rather than dropping checks or assuming #76 will fix it.

#### Verification plan and tradeoffs

Prove CLI and selection behavior with fixture Git histories and instrumented check commands. On an unrestricted Mac, prove the real paths from clean checkouts: clean `main` exits zero; a committed deterministic service-integration failure exits nonzero and names `integration`; a packaging-script-only commit builds and smoke-tests the signed image; `--all` runs the full check set even without a comparison ref. Repeat the three checkout cases under `env -i` with only `PATH`, an empty private `HOME`, and private `TMPDIR`. Also test the Autocatalyst environment variant with `XDG_CACHE_HOME` and `GIT_TERMINAL_PROMPT=0`, using detached checkouts with no refs or remotes. Capture pass, fail, and skip evidence separately; a sandbox denial or a skipped target is not a pass.

Copying workflow shell blocks into a local script would allow the two copies to drift. Declaring a single Autocatalyst command would reuse the runner but make separate timing and repair attribution harder. Named shared groups keep failures actionable at the cost of repeated clean-checkout setup; the measured budget tests that tradeoff.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Contributors and CI run the same named checks**
  - [ ] **Task: Build the group dispatcher and comparison plan**
    - **Description**: Add the root command, stable registry, public flags, and shared local and CI selection in `tools/verify/`.
    - **Acceptance criteria**:
      - [ ] Tests cover listing without setup, names and order, invalid flags or group, clean-tree validation, `--only`, `--all`, and explicit affected or skipped results.
      - [ ] Fixture histories cover no diff, service-only, Rust-only, and packaging-script-only diffs and distinct Nx and package bases. Invalid comparisons fail closed.
      - [ ] A failing fixture command retains its stderr and exits nonzero with the failing group and its own diagnostic at the end of combined output, including through pinned pnpm.
    - **Dependencies**: None
  - [ ] **Task: Move common checks into shared groups**
    - **Description**: Move common validations into `static-unit`, `browser`, and `integration`; use private work files for migration and OpenAPI baseline checks.
    - **Acceptance criteria**:
      - [ ] A coverage test matches the baseline common checks and test target/configuration inventory in affected and full modes, including the unconditional boundary fallback.
      - [ ] The design lab and Mac Settings browser tests run in `browser`; integration remains serial and uncached.
      - [ ] Drift fixtures fail with actionable output and leave the tracked checkout unchanged; clean baselines pass.
    - **Dependencies**: Task: Build the group dispatcher and comparison plan
  - [ ] **Task: Move native store, service, and Rust checks into the shared group**
    - **Description**: Put the existing native validation commands behind `native-mac` and preserve their CI conditions.
    - **Acceptance criteria**:
      - [ ] Service-only, Rust-only, unaffected, main push, and bootstrap cases select the expected native checks.
      - [ ] The native group uses the pinned toolchain and real loopback when selected; missing tools, an unsupported host, or unavailable loopback do not pass.
    - **Dependencies**: Task: Build the group dispatcher and comparison plan
- [ ] **Story: Packaging proves the shipped artifacts without disturbing the host**
  - [ ] **Task: Prove disposable signing and interruption cleanup**
    - **Description**: Demonstrate the safety gate before wiring the host path. Exercise normal exit, injected failure, interrupt, termination, hard kill, and the Autocatalyst timeout sequence with a temporary signing identity and mounted image.
    - **Acceptance criteria**:
      - [ ] Owner login keychain, default keychain, trust settings, and search list are unchanged before, during, and after each run. Overlapping invocations do not touch each other's resources.
      - [ ] No temporary keychain, certificate, or attached image remains after any tested exit, including process-group termination. If this cannot be proved, stop and report it on #79.
    - **Dependencies**: None
  - [ ] **Task: Wire signed package and smoke verification**
    - **Description**: Use the proven lifecycle in `packaging`, retain the real package, signature, and service smoke checks, and preserve subprocess stderr.
    - **Acceptance criteria**:
      - [ ] A packaging-script-only change and `--all --only packaging` exercise the payload audit, signed disk image, mounted signature verification, and complete packaged smoke; an unrelated change skips with a reason.
      - [ ] Cleanup also passes with the real lane. Injected signing, mount, and smoke failures retain original stderr.
      - [ ] A bundling regression test fails if a folder-name filter removes a required path from repository-built `dist` output.
    - **Dependencies**: Task: Build the group dispatcher and comparison plan; Task: Prove disposable signing and interruption cleanup
  - [ ] **Task: Switch CI to shared entry points and enforce parity**
    - **Description**: Route both CI jobs through the registry while preserving comparison inputs, event behavior, runner choice, cache restrictions, provisioning, and the separate packaging deadline.
    - **Acceptance criteria**:
      - [ ] Workflow tests reject a registry-only check, a workflow-only validation, duplicate groups, and a group in the wrong job.
      - [ ] Hosted common and native CI pass for the implementation PR, including selected packaging. Event fixtures prove that main pushes still skip packaging and nightly and dispatch still run it.
    - **Dependencies**: Task: Move common checks into shared groups; Task: Move native store, service, and Rust checks into the shared group; Task: Wire signed package and smoke verification
- [ ] **Story: Autocatalyst gets reliable named results on the host Mac**
  - [ ] **Task: Resolve candidate comparisons across upstream advances**
    - **Description**: Fetch public `main` into the detached checkout, calculate its merge base with the candidate, and persist a validated comparison for the group.
    - **Acceptance criteria**:
      - [ ] In a detached checkout with no remotes or refs, a fixture advances main to a commit absent from the candidate between entry setups. Both entries succeed at comparison, log their fetched tips, and select the expected Nx projects and packaging from the same merge base. No refs or tracked files change.
      - [ ] Advancing upstream between setup and check does not change the entry's recorded comparison or trigger a refetch in check. Unreachable upstream, no valid merge base, or a missing, corrupt, or mismatched record produces a named prerequisite error, not a pass.
    - **Dependencies**: Task: Build the group dispatcher and comparison plan
  - [ ] **Task: Bootstrap pinned tools and isolate phase state**
    - **Description**: Add the shell setup/run entry point, machine-path lookup, pinned dependency preparation, and isolated writable state.
    - **Acceptance criteria**:
      - [ ] Setup and check work in separate shells in a fresh detached checkout, including when supplied different empty `HOME`, `TMPDIR`, and `XDG_CACHE_HOME` directories. The check reuses its checkout-local preparation and recorded comparison without changing tracked state.
      - [ ] A repository harness starts both minimal environment variants. Missing pins produce corrective errors without changing the tool-provider homes or touching the owner's keychain.
      - [ ] Two concurrently verifying clones have separate writable caches and temporary paths and show no listener or resource interference.
    - **Dependencies**: Task: Resolve candidate comparisons across upstream advances
  - [ ] **Task: Measure and document the five-entry declaration**
    - **Description**: Run the demonstration matrix on the owner's Mac, record phase times, and publish the measured declaration for the owner to apply after merge.
    - **Acceptance criteria**:
      - [ ] In fresh minimal-environment clones, clean `main` exits zero, an intentional service integration failure names `integration` and exits nonzero, and a packaging-only commit builds and smoke-tests the signed package. The full `--all` baseline also passes.
      - [ ] The copyable JSON validates against Autocatalyst's schema and records measured setup and check times with headroom. If a setup does not fit 900 seconds, move slow preparation to that group's check and remeasure both phases; if either hard cap still cannot be met, report the group, phase, duration, and cause on #79 instead of publishing an unusable declaration.
      - [ ] The representative non-packaging declaration finishes within 30 minutes or the over-budget entry, phase, and reason are reported on #79. Document tool lookup, comparisons, group names, full runs, and pass versus skip. Do not modify the live project declaration.
    - **Dependencies**: Task: Bootstrap pinned tools and isolate phase state; Task: Switch CI to shared entry points and enforce parity
  - [ ] **Task: Record verification and script rules**
    - **Description**: Update agent instructions, standards, and the code map with the verified workflow and durable decisions.
    - **Acceptance criteria**:
      - [ ] `AGENTS.md` adds one rule: run `pnpm verify` before reporting work done and never report a check as passed if it did not run.
      - [ ] Script standards say never to discard stderr, that a script is not done until it has run, and that folder-name exclusions must be tested against repository-built `dist` output.
      - [ ] The code map, installed-Mac notes, and tooling decision describe the shared entry points and the proven signing and cleanup boundary.
    - **Dependencies**: Task: Measure and document the five-entry declaration
