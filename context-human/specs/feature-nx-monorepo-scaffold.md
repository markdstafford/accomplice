---
created: 2026-11-29
last_updated: 2026-11-29
status: complete
issue: 1
specced_by: autocatalyst
---
# Scaffold the Nx monorepo

## What

Give Accomplice contributors a repository they can check from a fresh clone. The service, Mac client, and shared libraries have a defined home, a smoke test, and the same four checks. Pull requests run those checks and reject imports that cross project boundaries in the wrong direction. Both apps start with placeholders only.

## Why

The next issues should be able to add product code without choosing their own tooling or guessing where dependencies belong. Contributors and reviewers should get the same results from the same commit. A broken build or a forbidden import should fail a check before it lands.

## Personas

The [product personas](../app.md#personas) do not use this scaffold directly. Its users are the people who build Accomplice for them.

- **Contributor** — adds code to an existing project and checks it locally.
- **Reviewer** — uses the project graph and CI results to check a proposed change.

## Narratives

### Get a clean baseline

A contributor clones Accomplice to start the first service issue. They install the recorded tools and dependencies and run the four common checks on Linux without configuring a database or installing Rust. The service smoke test confirms the compiled entry runs and exits successfully.

The code map shows where the new code belongs, and the Nx graph confirms the project's tags. On a Mac, the contributor can also open the placeholder window without starting the service.

### Review the right checks

A reviewer opens a pull request that changes only the Mac shell's Rust source. The affected-project check still selects the Mac project, and the macOS job reports the native checks. An unrelated change skips the native work.

On another pull request, the Mac client imports a service library. The lint error names the forbidden dependency. The committed policy tests also check that the client can import the SDK, so a rule that blocks all imports cannot pass.

## User stories

**Get a clean baseline**

- A contributor can reproduce the local installation from pinned tools and lockfiles.
- A contributor can run all common checks without macOS native tooling.
- A contributor can find each project's purpose and tags in the code map and inspect its tags in Nx.
- A contributor can verify that the compiled service prints one startup line and exits successfully.
- A contributor on macOS can build and open the unsigned placeholder app.

**Review the right checks**

- A reviewer can distinguish allowed and forbidden imports using the repository's actual lint policy.
- A reviewer can verify that a Rust-only change selects the Mac project.
- A reviewer can tell why CI ran or skipped the native checks.
- A reviewer can see failed install, format, build, lint, type-check, and test steps fail CI.
- A reviewer can verify that a push to `main` runs the common checks across the workspace.

## Goals

1. On a fresh clone with the pinned Node and pnpm, `pnpm install --frozen-lockfile` followed by `pnpm nx run-many -t build lint typecheck test` succeeds for the 17 layout projects and one non-shipping boundary test tool. The common targets run on Linux and macOS without Cargo or native Tauri builds.
2. `pnpm nx graph` shows all 18 projects with their exact tags. The committed suite proves that all six required forbidden imports produce `@nx/enforce-module-boundaries` errors and that permitted imports across the rule families remain allowed.
3. A Rust-only committed diff selects `apps/mac` in `pnpm nx show projects --affected`. The macOS CI job runs `rust-check` when that project is selected. The unsigned `bundle` target works on macOS without signing credentials.
4. The landing PR has green CI. The repository records the exact versions, layout, commands, boundary rules, and testing conventions.

## Non-goals

- Service behavior: Fastify, the instance lock, and the database (#2).
- Contract schemas, OpenAPI, and SDK behavior or generation (#2, #4).
- Product UI, keychain access, and service supervision (#5).
- Signing, notarization, installation of the app or launch agent, and the service bundler decision (#24).
- Product native dependencies such as `better-sqlite3`, `sqlite-vec`, and `node-llama-cpp`, or a remote Nx cache.

## High-level requirements

- Use one pinned workspace and one dependency policy. Keep Rust in the Mac shell.
- Enforce import direction in local checks and CI. Keep the client out of service code and prohibit cycles even where concepts exchange information in both directions.
- Separate common checks from macOS-only work. Neither path needs Slack data, application credentials, or a running service.

## Related features

Issue #1 has no implementation prerequisite and blocks #2 and #5. Issues #4 and #24 extend the SDK and packaging respectively.

## Design spec

### Placeholder window

```mermaid
flowchart LR
    A[Contributor opens the unsigned app on macOS] --> B{Window opens?}
    B -->|Yes| C[Window titled Accomplice displays Accomplice]
    C --> D[Contributor closes it with the standard window control]
    B -->|No| E[Contributor checks Tauri output; smoke check fails]
```

The React shell renders one visible heading, `Accomplice`. Use default presentation and native window controls. There are no product controls, navigation, loading states, or service connection. [ADR-010](../adrs/adr-010-client-stack.md) defines the client stack; this placeholder does not need design tokens, shared components, or a mockup. Test the web heading with Vitest and check the title and rendering separately by opening the native bundle on macOS.

## Tech spec

### Introduction and overview

[ADR-001](../adrs/adr-001-language-and-runtime.md) governs runtime and versions, [ADR-002](../adrs/adr-002-monorepo-tooling.md) governs tooling and import direction, and [ADR-010](../adrs/adr-010-client-stack.md) governs the client shell. [The central technical overview](../spec.md#the-repository) assigns the layout to the agent code map. The current repository has documentation and ignore rules but no application code or executable workspace. This feature has no dependency on a product API, database schema, authentication flow, or frontend state model.

An Nx **project** is a unit the workspace tracks; a **target** is a named command for that project. **Affected** means Nx selects the project for a Git diff using changed files and the project graph. A tag declares an import constraint, not a dependency edge.

### System design and architecture

```mermaid
flowchart TD
    W[pnpm workspace and lockfile] --> N[Nx project graph and local targets]
    N --> S[Service and 15 libraries]
    N --> M[Mac web shell]
    N --> T[Boundary test tool]
    T --> E[Repository ESLint config and Nx resolver]
    M --> R[macOS-only Rust and bundle targets]
```

```mermaid
sequenceDiagram
    participant A as Author
    participant G as GitHub Actions
    participant N as Nx
    participant E as ESLint
    A->>G: Open or update PR
    G->>G: Install pinned tools and frozen dependencies; check formatting
    G->>N: Run common checks for the comparison range
    N->>E: Lint affected code and check boundary fixtures
    E-->>N: Report rule diagnostics
    G->>N: Select and run applicable macOS Rust checks
    G-->>A: Report results and any native skip
```

### Detailed design

#### Toolchain and workspace

- At scaffold time, verify the newest supported Node.js LTS line against the official Node.js release schedule. Pin that line's latest patch identically in `.node-version` and `engines.node`. Put `pnpm@<exact version>` in `packageManager`, match it in `engines.pnpm`, and set `engine-strict=true` and `save-exact=true` in `.npmrc`.
- Choose the latest mutually compatible stable releases, with Tauri on major version 2. Use exact versions for all external dependency declarations in every `package.json`; use `workspace:<exact member version>` for internal declarations. Commit `pnpm-lock.yaml`. Include `apps/*` and `packages/*` in `pnpm-workspace.yaml` and configure an explicit, empty or minimal build-script allowlist. Use `onlyBuiltDependencies` when the selected pnpm supports it as the documented mechanism; if that release supersedes it, use the documented equivalent in the same file and record the setting and reason in the version decision. Unlisted dependency scripts must not run. Do not downgrade pnpm just to retain a setting name or broadly approve install scripts.
- Use ESM (`"type": "module"`) and shared `tsconfig.base.json` options `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and `verbatimModuleSyntax`. Use pnpm workspace links and TypeScript project references, not TS `paths` aliases. Each library declares its package name and a non-null root export (`exports["."]`). Configure exports, references, and target ordering so a clean checkout needs no prebuilt `dist/`, including for the SDK's dependency on `contract`. Do not let `typecheck` and `build` write the same outputs concurrently.
- Use named inputs in `nx.json` for locally cacheable `build`, `lint`, `typecheck`, and `test`. Exclude tests and fixtures from `production`; hash them for targets that consume them. Include shared configuration and relevant dependency inputs. Delegate `pnpm build`, `pnpm lint`, `pnpm typecheck`, and `pnpm test` to Nx `run-many`, and `pnpm format` and `pnpm format:check` to Nx formatting with Prettier. Check managed source and configuration regardless of affected-project selection. Keep the existing `.gitignore` entries and add `.nx/cache`, `.nx/workspace-data`, and Tauri-generated outputs without hiding `Cargo.lock` or source configuration.

#### Project layout

Each listed project has a `package.json`, exact tags in `project.json` or the `nx` field, `src/index.ts`, a one- or two-line purpose `README.md`, and at least one passing Vitest test. Libraries use `@accomplice/<directory name>`. The private app packages are `@accomplice/service` and `@accomplice/mac`; register both as Nx applications, not merely projects with the `type:app` tag.

| Path | Exact tags | Future responsibility |
| --- | --- | --- |
| `apps/service` | `type:app`, `scope:service` | Service entry and composition |
| `apps/mac` | `type:app`, `scope:client` | Mac window and client UI |
| `packages/contract` | `scope:contract` | Shared API schemas and types |
| `packages/sdk` | `scope:contract` | Client access through the contract |
| `packages/store` | `scope:service`, `layer:platform` | Persistence |
| `packages/jobs` | `scope:service`, `layer:platform` | Background work |
| `packages/ai` | `scope:service`, `layer:platform` | AI provider configuration and calls |
| `packages/embeddings` | `scope:service`, `layer:platform` | Embedding generation |
| `packages/properties` | `scope:service`, `layer:concept`, `concept:properties` | Property definitions and values |
| `packages/sources` | `scope:service`, `layer:concept`, `concept:sources` | Source connector contracts and ingestion |
| `packages/source-slack` | `scope:service`, `layer:concept`, `concept:sources` | Slack connector |
| `packages/participants` | `scope:service`, `layer:concept`, `concept:participants` | Participant identity and relationships |
| `packages/conversations` | `scope:service`, `layer:concept`, `concept:conversations` | Conversation formation and membership |
| `packages/lifecycle` | `scope:service`, `layer:concept`, `concept:lifecycle` | Conversation outcome, state, and fidelity |
| `packages/topics` | `scope:service`, `layer:concept`, `concept:topics` | Topic ownership and assignment |
| `packages/attention` | `scope:service`, `layer:concept`, `concept:attention` | Attention and importance judgments |
| `packages/views` | `scope:service`, `layer:concept`, `concept:views` | View definitions and results |

- Each library builds with `tsc` to `dist/` and has `lint`, `typecheck`, and `test` targets. Its entry exports a `packageName` constant, which its test checks against the exact package name. Declare and reference the SDK's dependency on `contract`; `contract` declares no internal dependency. Do not add dependencies merely because the policy permits them.
- The service compiles `src/main.ts` with `tsc` to `apps/service/dist/main.js`. It prints `Accomplice service` as one line, opens no listener, and exits 0. A colocated `*.int.test.ts` Vitest test spawns `process.execPath` with the emitted entry, without importing `main.ts`. It asserts the single stdout line, empty stderr, and exit 0 within five seconds; a timeout kills the child and fails the test. Declare `build` as a same-project dependency of the service's `test` target. Include tests and shared config in the test inputs and hash the emitted `main.js` using Nx dependent-task output inputs. Declare the build output directory so a local cache hit restores the entry before the test. Verify that `pnpm test` alone works from a clean checkout and that changing the startup line invalidates a previously cached test.
- The Mac web project uses Vite, React, TypeScript, and configured Tailwind CSS in `apps/mac`, with source in `src`. Its four common targets check only the web project. The minimal Tauri 2 shell lives in `apps/mac/src-tauri`, with no native commands or service integration.
- Pin the exact Rust toolchain and the `rustfmt` and `clippy` components in `apps/mac/src-tauri/rust-toolchain.toml`. Pin direct Rust dependency versions and commit `apps/mac/src-tauri/Cargo.lock`. On macOS, `rust-check` runs `cargo fmt --check`, `cargo clippy --locked -- -D warnings`, and `cargo test --locked` from the shell directory. On macOS, `bundle` runs the pinned Tauri CLI's `tauri build` from the app project to produce a local unsigned app.
- Both native targets declare `{projectRoot}/src-tauri/**/*`, `{projectRoot}/src-tauri/Cargo.lock`, `{projectRoot}/src-tauri/rust-toolchain.toml`, and `{projectRoot}/src-tauri/tauri.conf.json` as inputs. Keep those files visible to Nx under `apps/mac` for project ownership and affected selection. Demonstrate with a script or documented test using two commits whose diff touches only a tracked file under `src-tauri`; use an unrelated committed diff as a control. Do not cache native build outputs in this scaffold.

#### Boundary policy

Use flat `eslint.config.mjs` with `@nx/eslint-plugin`. Every project lint target enables `@nx/enforce-module-boundaries` at error severity. Keep Nx's app-import and cycle checks enabled without cycle exceptions or blanket import allows. For a source with multiple matching constraints, the target must satisfy all of them; any one allowed target tag satisfies an individual constraint.

| Source tag | Allowed target tags for that constraint |
| --- | --- |
| `scope:client` | `scope:contract` |
| `scope:contract` | `scope:contract` |
| `scope:service` | `scope:service`, `scope:contract` |
| `layer:platform` | `layer:platform` |
| `concept:properties` | `layer:platform`, `scope:contract`, `concept:properties` |
| `concept:sources` | `layer:platform`, `scope:contract`, `concept:properties`, `concept:sources` |
| `concept:participants` | `layer:platform`, `scope:contract`, `concept:properties`, `concept:sources`, `concept:participants` |
| `concept:conversations` | Participants allowlist plus `concept:conversations` |
| `concept:lifecycle` | Conversations allowlist plus `concept:lifecycle`; not `concept:topics` |
| `concept:topics` | Conversations allowlist plus `concept:topics`; not `concept:lifecycle` |
| `concept:attention` | Conversations allowlist plus `concept:lifecycle`, `concept:topics`, `concept:attention` |
| `concept:views` | Attention allowlist plus `concept:views` |

Nothing can import an app. The service app has no layer tag and can import every service and contract library. No app or library can import the tooling project. SDK may import `contract`, but `contract` cannot import an internal project. The two share a tag, so add a contract-scoped ESLint restriction on `@accomplice/*` imports including subpaths, and verify that `contract` has no outgoing internal graph edge. Nx also rejects cross-project relative imports. Later, the service can pass information between concepts without introducing reverse source imports.

#### Boundary conformance tool

Register `tools/boundary-check` as the eighteenth Nx project, named `boundary-check` and tagged only `type:tool`. It has its own TypeScript source, Vitest suite, and all four common targets. Keep its tool dependencies in the root workspace manifest; it is not shipped.

Commit each case as `*.ts.fixture` inside its source project's `src/__boundary_fixtures__/`. The non-source extension keeps fixture imports out of Nx's JS/TS dependency scan. Normal lint, build, type-check, test discovery, and coverage exclude the fixture directory. Read each fixture body and call the ESLint Node API's `lintText` using the root config and a synthetic `.ts` filename in the same project directory. Exclude fixtures via normal lint target file selection, not a global ESLint ignore that would also hide the synthetic filename. If needed, use a fixture parser override for untyped linting; keep the same boundary rule and options.

**Resolution without dependency edges.** Use Nx's workspace package-entry-point lookup, not Node or TypeScript resolving a pnpm link from the importing package. Discover all libraries as workspace package projects, with their real manifest names and root exports in Nx's JS project metadata. Select the latest mutually compatible stable Nx and Nx plugins under ADR-001, then verify that the boundary rule's `TargetProjectLocator` resolves bare specifiers from those entry points without an importer dependency or build output. On a frozen install before any build, prove that `apps/mac` → `@accomplice/store` resolves to `packages/store` without a Mac dependency on `store`. Record the version and result in `boundary-tags.md`.

**If the resolution proof fails.** If the latest mutually compatible stable Nx cannot resolve the undeclared fixture imports through its rule, stop boundary conformance work and record the tested Nx and plugin versions, the failing source and target, and the reproduction in issue #1 for the project owner. Treat this as a blocker to completing #1. Do not choose an older Nx for this reason, add fixture-only dependencies, references, links, aliases, or graph edges, or weaken or skip the checks. Resume the blocked work only after the owner approves a revised design. If a later Nx upgrade loses this behavior, leave the existing verified pin in place and block the upgrade pending the same review.

Before linting, generate the current Nx project graph and make it available to the rule. Use a small test-only adapter to the pinned Nx locator used by the rule. For **every** fixture, pass the actual import literal and synthetic workspace-relative path to that locator and assert the returned internal node has the intended project root. Also assert the synthetic path belongs to the intended source project and the effective config enables the rule at error severity. An unresolved or external result, the wrong node, a missing lint result, or a parse failure fails the case. Keep the locator adapter isolated and recheck it on Nx upgrades. Pointing a separate resolver at the package manifests is not enough to prove the rule can resolve them.

| Source project | Bare import | Expected result |
| --- | --- | --- |
| `apps/mac` | `@accomplice/store` | Nx boundary error |
| `packages/contract` | `@accomplice/store` | Nx boundary error; contract restriction may also report |
| `packages/store` | `@accomplice/properties` | Nx boundary error |
| `packages/properties` | `@accomplice/sources` | Nx boundary error |
| `packages/lifecycle` | `@accomplice/topics` | Nx boundary error |
| `packages/conversations` | `@accomplice/attention` | Nx boundary error |
| `packages/contract` | `@accomplice/sdk` | Contract restriction error; Nx may also report the cycle |
| `apps/mac` | `@accomplice/sdk` | Allowed: client to contract scope |
| `packages/sdk` | `@accomplice/contract` | Allowed: contract scope to contract scope |
| `apps/service` | `@accomplice/attention` | Allowed: service app to service library |
| `apps/service` | `@accomplice/contract` | Allowed: service app to contract scope |
| `packages/store` | `@accomplice/jobs` | Allowed: platform to platform |
| `packages/properties` | `@accomplice/store` | Allowed: concept to platform |
| `packages/views` | `@accomplice/contract` | Allowed: concept to contract, including service-library to contract scope |
| `packages/source-slack` | `@accomplice/sources` | Allowed: same concept tag |
| `packages/attention` | `@accomplice/lifecycle` | Allowed: downstream concept to upstream concept |

Assert the exact rule ID and error severity on the six required Nx negatives, the scoped restriction on the seventh, and no boundary or contract restriction errors on allowed controls. Check that fixture-only imports add no graph edges; the real SDK-to-contract edge stays. Hash all fixture files, lint and workspace config, and project metadata used by the suite. A fixture-only edit must invalidate the tool's cached test result. Run the tool in `pnpm test` and on each PR, running it directly if affected selection does not pick it up. The `main` full run already includes it.

#### Continuous integration

- `.github/workflows/ci.yml` triggers on `pull_request` and pushes to `main`. Check out full history. Set up pnpm from `packageManager` and Node from `.node-version`, cache the pnpm store keyed on `pnpm-lock.yaml`, then run `pnpm install --frozen-lockfile` and `pnpm format:check`. On PRs use `nrwl/nx-set-shas` for base/head and run `pnpm nx affected -t build lint typecheck test`. If no successful run exists, use the PR merge base and verify both refs. On `main` run `pnpm nx run-many -t build lint typecheck test`. A comparison or selection error is not an empty result.
- A separate macOS job uses the same event's comparison range and runs `pnpm nx affected -t rust-check`. Check whether Nx selected `apps/mac` before installing Rust or restoring the Cargo cache. If Nx successfully reports that the Mac project is unaffected, report the skip. For a push with no successful baseline, compare to the previous `main` commit; if none exists on bootstrap, run `rust-check` directly rather than skipping. Install from the Rust pin. Cache the Cargo registry keyed on `Cargo.lock`. Do not share native build outputs; future caches for native artifacts must include platform, architecture, toolchain, and the relevant lockfile.
- Propagate install, format, build, lint, type-check, test, and applicable Rust failures. CI does not sign, notarize, or publish anything. Verify the full common target set on a clean clone, even when the landing PR runs affected checks.

#### Repository documentation

Update `context-agent/wiki/code-map.md` with all 18 paths, package or tool names, exact tags, intended purposes, import direction, and the rule and fixture locations. Add `context-agent/wiki/commands.md` for install, common targets, formatting, graph, affected checks, and native targets, with platform prerequisites. Add `context-agent/standards/testing.md` for Vitest, `cargo test`, colocated `*.test.ts`, and `*.int.test.ts` integration tests. Use the repository's decision format for `typescript-workspace-setup.md`, `boundary-tags.md`, and `toolchain-versions.md` in `context-agent/decisions/`. Record the date and exact Node.js, pnpm, Nx, TypeScript, Vitest, ESLint, Rust, and Tauri versions. No new concept or ADR requires an index update.

#### Data and APIs

No data model, migrations, HTTP APIs, or native commands. The service entry, placeholder window, and workspace commands are the only new entry points.

### Security, privacy, and compliance

CI needs no application credentials or signing secrets. Use read-only repository and workflow access as needed for SHA selection. Keep Slack data, tokens, and everything under `data/` out of source control and build and cache inputs. Future product native packages require explicit build-script approval when introduced. Module boundaries police source dependencies, not runtime authorization.

### Observability

The service prints a single startup line. Nx and CI report failed targets. Fixture failures identify the source project, specifier, expected target, and expected rule. CI reports base/head, affected Mac selection, and any reason for skipping native checks. No product telemetry or alerts.

### Testing plan

- **Common targets:** on a cold clone, install from the pinned tools and lockfile and run all four common targets. Check tags and project count in the Nx graph. Assert library constants, compiled service subprocess behavior, and the Mac web heading. Verify the service smoke test runs when you invoke `pnpm test` before any manual build and catches a changed startup line after a cached successful run.
- **Boundary integration:** check all fixture target resolutions and diagnostics against the repository policy. Verify that a missing export or mismatched expected target cannot pass as an allowed case. Verify fixture-only imports create no graph edges and that fixture edits invalidate the cache without entering normal lint, TypeScript, or coverage. In isolated policy trials, allowing a forbidden import or dropping a permitted platform or contract tag must break the suite.
- **Affected and native checks:** compare Rust-only and unrelated committed diffs. On macOS run `rust-check`, build the unsigned bundle, and open it to verify the placeholder flow. On Linux verify the common targets do not invoke Cargo or require native artifacts.
- **CI failure checks:** use isolated trial changes to confirm an unformatted managed file, stale pnpm lockfile, lint error, type error, and failing test each fail CI. Verify the PR affected path, the `main` full-run path, and both native run and native skip. Do not leave trial defects in the landing changes.

### Alternatives considered

- **TS aliases or test-only workspace dependencies:** either can make a fixture import resolve, but can change the real dependency graph or create a second resolution policy. Use existing package entry-point metadata and assert that the pinned rule uses it.
- **Lint only real application files:** simpler, but an empty scaffold cannot demonstrate enforcement. Use the real ESLint rule on committed negative and positive fixtures.
- **Bundle on every PR:** covers packaging sooner but adds slow native work outside the release scope. Use affected Rust checks in CI and verify unsigned bundling separately.

### Risks

- **Stable versions may not work together.** Verify compatibility with the required LTS line and a clean install. Verify the selected pnpm enforces its recorded allowlist. A missing Nx resolution capability is a blocker to report, not a reason to downgrade or bypass the suite.
- **A skipped rule can appear to pass an allowed case.** Check project ownership, the pinned locator, effective configuration, and exact errors on negatives. Do not treat a parser failure as a boundary result.
- **Caching or a bad comparison can hide work.** Verify cold installs, service build-output restoration, fixture edits, Rust-only changes, and bootstrap comparisons. Fail on comparison or selection errors.
- **If delivery needs splitting**, land the pinned workspace, all 17 tagged projects, and common CI first. Then add the boundary policy and tool, the macOS Rust job, and declared Tauri inputs. Issue #1 is complete only after both slices meet this spec.

## Task list

These tasks are planning output for review, not authorization to implement.

- [ ] **Story: Reproducible workspace**
  - [ ] **Task: Pin the workspace toolchain**
    - **Description**: Verify the Node release schedule, choose compatible stable tools, and configure the workspace and install policy.
    - **Acceptance criteria**:
      - [ ] `.node-version` and `engines.node` agree with the verified LTS patch. `packageManager`, `engines.pnpm`, and `.npmrc` enforce the specified pinning and install settings.
      - [ ] The workspace includes `apps/*` and `packages/*`, has a fail-closed build-script allowlist for the pinned pnpm, and installs from the committed lockfile with `--frozen-lockfile`.
      - [ ] Package declarations are exact, workspace links are exact, and the version record contains the resolved JavaScript tools, date, and any allowlist setting substitution.
    - **Dependencies**: None
  - [ ] **Task: Configure common Nx targets and conventions**
    - **Description**: Set up the strict ESM TypeScript base, project references, local caching, root scripts, and shared formatting and test defaults.
    - **Acceptance criteria**:
      - [ ] All four required TypeScript flags are present and the workspace setup decision explains package links, exports, and references.
      - [ ] Nx caches all four common targets locally. Production inputs exclude tests and fixtures; applicable targets invalidate on shared configuration changes.
      - [ ] All six scripts delegate to Nx. Formatting uses Prettier. Existing ignores remain, with Nx and Tauri outputs added and source and lockfiles still visible.
    - **Dependencies**: Task: Pin the workspace toolchain
- [ ] **Story: Tagged projects and runnable placeholders**
  - [ ] **Task: Create contract and platform libraries**
    - **Description**: Scaffold `contract`, `sdk`, `store`, `jobs`, `ai`, and `embeddings` with the common library setup.
    - **Acceptance criteria**:
      - [ ] All six have the exact names and tags, root exports, manifests, READMEs, source constants, and passing Vitest tests.
      - [ ] All four targets work with clean outputs and builds emit to `dist/`. The SDK links and references `contract`; `contract` has no internal dependency.
    - **Dependencies**: Task: Configure common Nx targets and conventions
  - [ ] **Task: Create concept libraries**
    - **Description**: Scaffold the nine concept libraries and give each a short purpose README.
    - **Acceptance criteria**:
      - [ ] All nine have exact layout tags, including `concept:sources` on both source libraries, with manifests, root exports, source constants, and passing Vitest tests.
      - [ ] The four common targets pass and builds emit to `dist/`.
    - **Dependencies**: Task: Configure common Nx targets and conventions
  - [ ] **Task: Scaffold and test the service entry**
    - **Description**: Create the service app, compile the Node entry, and test it as a child process started from the emitted file.
    - **Acceptance criteria**:
      - [ ] The service has its required files and exact tags and passes all four targets.
      - [ ] The Vitest integration test asserts the single startup line and zero exit, and fails on unexpected stderr or timeout.
      - [ ] The service test depends on `build` and hashes the declared emitted entry. A test-only run on clean outputs passes, and changing startup output invalidates a cached test and fails the assertion.
    - **Dependencies**: Task: Configure common Nx targets and conventions
  - [ ] **Task: Scaffold the Mac web entry**
    - **Description**: Configure Vite, React, TypeScript, and Tailwind and render the placeholder heading.
    - **Acceptance criteria**:
      - [ ] The Mac app has its required files and exact tags and a Vitest test asserting `Accomplice`.
      - [ ] The four common targets run on Linux and macOS without native compilation or a service connection.
    - **Dependencies**: Task: Configure common Nx targets and conventions
  - [ ] **Task: Add the native shell and affected proof**
    - **Description**: Add the minimal Tauri 2 shell, Rust pin, committed lockfile, native targets, and reproducible affected-selection check.
    - **Acceptance criteria**:
      - [ ] The toolchain record includes Rust and Tauri; the shell registers no commands.
      - [ ] Both targets declare the four native inputs, a Rust-only committed diff selects `apps/mac`, and an unrelated control diff does not.
      - [ ] `rust-check` runs formatting, Clippy with warnings denied, and Cargo tests. The unsigned `bundle` opens the specified window on macOS.
    - **Dependencies**: Task: Scaffold the Mac web entry
- [ ] **Story: Enforced import direction**
  - [ ] **Task: Encode the boundary policy**
    - **Description**: Configure flat ESLint with the directional tag constraints and separate contract restriction. Record the tag decision.
    - **Acceptance criteria**:
      - [ ] Every project lint target reports boundary violations as errors. The complete allowlist is encoded, including distinct lifecycle and topics branches, no app imports, and no cycle exceptions.
      - [ ] `contract` cannot import SDK despite their shared tag. The graph has no outgoing internal edge from `contract`.
    - **Dependencies**: Task: Create contract and platform libraries; Task: Create concept libraries; Task: Scaffold and test the service entry; Task: Scaffold the Mac web entry
  - [ ] **Task: Add lint conformance fixtures and runner**
    - **Description**: Validate workspace-entry-point resolution on the selected Nx version before building out the fixture runner. If the proof fails because Nx lacks the capability, report the blocker and follow the escalation rule above.
    - **Acceptance criteria**:
      - [ ] The cold proof on the latest mutually compatible stable Nx resolves Mac-to-store without a declared link or build output. The pinned locator resolves every actual fixture literal from its synthetic path to the intended project; the decision record explains how.
      - [ ] All six required cases report the Nx rule, the extra contract case reports the scoped restriction, and every permitted control passes, including concept-to-platform, concept-to-contract, and both service-app target scopes.
      - [ ] Missing resolution, skipped lint, and parser failures fail the suite. Fixtures create no graph edges and stay out of normal source checks. The tool has four targets, runs in `pnpm test`, and invalidates its cached result when a fixture changes.
    - **Dependencies**: Task: Encode the boundary policy
- [ ] **Story: CI and contributor verification**
  - [ ] **Task: Add common GitHub Actions checks**
    - **Description**: Add pull request and `main` checks with full history, pinned tools, a pnpm store cache, frozen install, and formatting before project checks.
    - **Acceptance criteria**:
      - [ ] Pull requests use `nrwl/nx-set-shas` and valid refs for affected checks; pushes to `main` run all common targets for all registered projects.
      - [ ] A missing comparison is not a silent skip; install, format, build, lint, type-check, and test failures fail the workflow.
    - **Dependencies**: Task: Create contract and platform libraries; Task: Create concept libraries; Task: Scaffold and test the service entry; Task: Scaffold the Mac web entry
  - [ ] **Task: Require boundary tests in CI**
    - **Description**: Ensure the boundary fixture suite runs even if affected selection does not select the tool.
    - **Acceptance criteria**:
      - [ ] Both PR and `main` workflows run the boundary suite, including for a fixture-only edit. A conformance failure makes CI fail.
    - **Dependencies**: Task: Add lint conformance fixtures and runner; Task: Add common GitHub Actions checks
  - [ ] **Task: Add the macOS Rust CI job**
    - **Description**: Select native checks using the CI comparison and restore the Cargo registry only when needed.
    - **Acceptance criteria**:
      - [ ] A Rust-only diff runs affected `rust-check`; an unaffected Mac project skips before Rust setup. A bootstrap push with no baseline runs the native target.
      - [ ] The Cargo registry cache uses `Cargo.lock`; failures propagate and native build outputs are not shared.
    - **Dependencies**: Task: Add the native shell and affected proof; Task: Add common GitHub Actions checks
  - [ ] **Task: Document and verify the complete scaffold**
    - **Description**: Update the agent code map, commands, and testing standards, then verify the scaffold on a cold clone and the landing PR.
    - **Acceptance criteria**:
      - [ ] The code map describes all 18 projects, the import policy, and the boundary tool. The command and testing docs cover the full scaffold.
      - [ ] A frozen install and the exact four-target `run-many` command pass from a clean clone; the graph shows all projects and their exact tags.
      - [ ] Boundary, native, and CI proofs pass; the landing PR is green and tracks no local data, secrets, or generated artifacts.
    - **Dependencies**: Task: Require boundary tests in CI; Task: Add the macOS Rust CI job
