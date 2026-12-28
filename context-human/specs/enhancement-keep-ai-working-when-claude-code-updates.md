---
created: 2026-12-28
last_updated: 2026-12-28
status: draft
issue: 243
specced_by: autocatalyst
---
# Enhancement: Keep AI working when Claude Code updates

**Scope: Replace executable discovery and delivery, not the Claude subscription adapter.** Accomplice supplies one verified copy of Claude Code and keeps its existing send checks. No new endpoint, table, migration, background job, or Settings screen. This follows #234 and must land before AI is turned on.

**Owner decision at spec review:** This draft proposes bundling Claude Code. Neither that choice nor the wording below is approved yet.

| Trade-off | Bundle one unmodified copy (proposed) | Accept a tested range from the Mac |
| --- | --- | --- |
| Terms | Under the [published Commercial Terms](https://code.claude.com/docs/en/legal-and-compliance), run the program as published, with its built-in sign-in methods intact. The owner builds and installs the app and uses their own paid account. Keep the executable out of the public repository, shared caches, and uploaded artifacts. | The same terms apply to running a separately installed copy. Neither choice lets Accomplice offer its own Claude.ai sign-in or handle its credentials. |
| Security updates | The operator ships relevant security fixes in an Accomplice update. Until then the old copy stays installed. | Anthropic can update the Mac sooner, but a new version is not usable until qualified. The updater can prune the last qualified version. |
| Size | About 244 MB → 560 MB installed and about 320 MB more per retained backup app. The disk image is about 81 MB today; 230 MB with Claude Code is an estimate. | No app or image growth; the owner installs Claude Code separately. |
| Qualification | The operator tests one exact SDK/program pair against `stable` about monthly, or sooner for a relevant security fix or required model. The Mac job checks packaging. | The operator qualifies and retests multiple combinations as releases enter and leave the range, quickly enough to stay ahead of pruning. |
| Never had 2.1.328 | Sign in with the packaged pair; no separate install. | Sign in if a separately installed version is in the qualified range. |
| Existing sign-ins | Keep the same private config directory and account identity; prove reuse with the real pair before merge. | Keep the same directory and identity, and prove reuse across the versions Accomplice can select. |

Bundling best meets the requirement that a normal Mac update must not stop AI. The [native installer](https://code.claude.com/docs/en/setup) retains the launcher target, versions in use, and the two newest versions, not an Accomplice pin. The supplied registry history counted 45 SDK patch releases from October 22 to December 24, 2026; even patch releases can break the [SDK/program contract](https://code.claude.com/docs/en/agent-sdk/hosting). Bundling is worth the size only if the operator can keep up with relevant security fixes and qualify the real pair. If either condition fails, do not ship; revisit the choice with the owner. A first-use download keeps the image small but adds progress, retry, offline, and disk-space states to sign-in. It takes the same space after download. Do not use it here.

## Parent feature

[Configure AI providers, profiles, and task routing](feature-ai-provider-configuration.md), as changed by [#234](enhancement-let-each-type-of-check-use-any-provider.md) and [AI Settings provider stops](enhancement-make-ai-settings-one-page-and-show-when-a-provider-stops.md). Keep the existing provider binding, repair actions, send checks, and request review holds.

## What

A Claude subscription keeps working when a separate Claude Code installation updates or removes older versions. An Accomplice update can bring a tested newer pair without requiring sign-in again or treating the account as changed. New subscriptions connect without a separate Claude Code install. When Accomplice's copy is unusable, the subscription stops before it sends a check, and Settings explains how to repair it.

## Why

Accomplice currently expects a file Anthropic's installer can delete even though the owner's subscription is still valid. Installing the old version is not a lasting repair. The version Accomplice uses should change only when Accomplice has tested a replacement.

## User stories

- The owner can keep running checks after the Mac's Claude Code installer removes older versions.
- The owner can update Accomplice without reconnecting an unchanged Claude account.
- A first-time subscription user can connect without ever installing 2.1.328.
- The owner can tell when reinstalling Accomplice will repair a stopped subscription.

## Design changes

*(Added by design specs stage — delta on the parent feature's design spec.)*

```mermaid
flowchart LR
  A[Settings → AI: sign in or check connection] --> B{Installation check}
  B -- Pass --> C[Continue with existing sign-in or connection check]
  B -- Missing or invalid copy --> D[Show reinstall instruction]
  D --> E[Replace app without resetting data]
  E --> A
  B -- Temporary failure or other stop --> F[Keep existing feedback]
```

Reuse the existing stopped-provider status, **Check connection** action, and failed-sign-in feedback. Reinstall means replace the app, not reset app data. A failed check keeps the binding and private sign-in. After reinstall, the owner checks the existing connection or restarts an unsuccessful first-time sign-in. Keep the outside-Settings warning, non-Claude provider copy, and existing UI components unchanged.

| Where | Old wording | Proposed wording |
| --- | --- | --- |
| Claude provider status | Version not supported | Claude Code missing |
| Claude provider detail | Claude needs attention. Accomplice needs Claude Code {version}. Install that version, then choose Check connection. (Without a version: Accomplice needs a different version of Claude Code. Install the version it needs, then choose Check connection.) | Claude needs attention. The copy of Claude Code in Accomplice is missing or damaged. Reinstall Accomplice, then choose Check connection. |
| Failed Claude sign-in | Accomplice needs Claude Code {version}. Install that version, then try signing in again. (Without a version: Accomplice needs a different version of Claude Code. Install the version it needs, then try signing in again.) | The copy of Claude Code in Accomplice is missing or damaged. Reinstall Accomplice, then try signing in again. |

Keep the existing provider/account prefix when a label is present. Show reinstall guidance only for `version-unsupported`, not for a transient launch error, managed settings, or an account or session isolation failure.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `packages/ai/src/claude.ts`, `apps/service/package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tools/mac/bundle-service.mjs` — pin the matched pair; keep SDK optional native packages out of the install and staged service. Keep the staged SDK import and no-MCP peer handling aligned with the pin.
- `tools/mac/claude-code.mjs` (new), `tools/mac/package.mjs`, `tools/service/project.json`, `.gitignore` — provision and verify the executable without caching it alongside each service bundle.
- `tools/mac/package-selected.mjs` and `tools/mac/package-selected.test.mjs` — require the existing Mac packaging job when either the pin or executable resolver changes on its own.
- `apps/service/src/claude-inspect.ts`, `claude-login.ts`, and `claude-runtime.ts` — use one private executable for inspection, sends, sign-in, and sign-out. Preserve `ai-sign-ins.ts` cleanup behavior.
- `packages/ai/src/configuration.ts`, `apps/mac/src/ai/providers.ts`, and `apps/mac/src/ai/connect-form.tsx` — stop producing and reading `requiredVersion`; change the three Claude messages. Leave the optional field unused in the v1 contract under [ADR-005](../adrs/adr-005-api-and-live-updates.md). No OpenAPI or saved-settings change.
- Existing Claude unit and process tests, Settings tests, and Mac packaging fixtures — replace the old path and version assumptions, prove fixture isolation, and cover failure and recovery.
- `context-agent/decisions/claude-code-pair.md` (new) and `context-agent/wiki/{ai,installed-mac,commands,code-map}.md` — record the decision, update routine, commands, and code map. No other `context-human/` edits.

### Changes

*(Added by tech specs stage — delta on the parent feature's tech spec.)*

#### Obtain and package the pair

1. Use `claudeRuntime` as the exact SDK/CLI pin and add the `darwin-arm64` size and SHA-256 there. Today SDK 0.3.346 expects CLI 2.1.346, not the separately pinned 2.1.328. The operator confirms the initial candidate, Claude Code **2.1.352** (`stable` on December 27, 2026), against the matching SDK's `claudeCodeVersion`, the lockfile, and the SDK and [publisher release manifests](https://downloads.claude.ai/claude-code-releases/2.1.352/manifest.json). The supplied values are **332306800 bytes** and `366bea1a9845844a54b928f99fb746a1c1924c3eaceac684b9f601e7a65d5148`. Do not infer the SDK version from its name or apply 2.1.358's native inspection findings to this candidate. A mismatch between the staged SDK's version or `claudeCodeVersion` and the pin fails packaging.
2. Provide one explicit development provisioning command, `node tools/mac/claude-code.mjs` after building the AI package. `mac:package` uses the same helper. On native arm64 macOS, fetch only the pinned version from `https://downloads.claude.ai/claude-code-releases/<version>/darwin-arm64/claude` over HTTPS. Use the checked-in size and digest, not metadata fetched alongside the executable. Do not expose a caller-supplied URL or version. Boot, provider actions, dependency installs, and local verification do not fetch it; retain pnpm's `ignoredOptionalDependencies` rule.
3. Cache one verified file per version at `apps/service/.claude-code/darwin-arm64/<version>/claude`, ignored by Git. Reuse it only after checking type, mode, size, streamed SHA-256, and a valid strict Anthropic signature with Team ID `Q6L2SF6YDW` and identifier `com.anthropic.claude-code`. Download with a deadline and size cap into a unique temp file in the destination directory. Publish atomically only after verification. A bad response, short read, digest or signature mismatch, interruption, or disk error fails provisioning with a reason and an instruction to rerun. Remove that invocation's temp file on handled failure; hard-kill leftovers are ignored and may be removed when no provisioning is running. Reject unsafe cache paths without following links. Replace an invalid regular cache entry only with verified bytes; never fall back to an older release. Document removal of unused version directories.
4. After copying the staged service, place only the verified executable at `Contents/Resources/service/app/.claude-code/darwin-arm64/<version>/claude`. Exclude the development cache from Nx inputs and payload copies. Do not add the executable to `service:bundle`, its Nx outputs, pnpm, or shared CI caches. The PR Mac job may provision in its job workspace but does not upload the app, image, or executable. Preserve owner image creation and backup handling.
5. Require the exact packaged executable in the Mach-O inventory. Skip only that verified path in the re-sign loop; never strip, patch, re-sign, or add entitlements to it. In the staged app after outer signing and again in the mounted image, check pinned size and digest, strict Anthropic signing requirement, and the existing arm64, macOS 14.0 deployment, library, and outer-app signature checks. Confirm the emitted service's resolver points to the verified image path without launching Claude. Fail before publishing the image if any check fails. Keep installed helper continuity and the existing image smoke checks; the smoke does not run Claude or use a real account.
6. Add `packages/ai/src/claude.ts` and `apps/service/src/claude-inspect.ts` to packaging selection. Test each as the sole changed path. Do not rely on a lockfile change or another file under `tools/mac/` to select packaging.

#### Resolve, check, and recover

- `claudeLaunch` resolves the executable from the service module location, relative to the parent of `dist/`. Development uses the checkout's provisioned copy; the installed app uses the copy beside its own `dist/`, including after relocation. Inspection, sends, the sign-in helper, and `forget` use the same rule. Never derive the executable path from the owner's home, working directory, or `PATH`; no SDK fallback, environment redirect, or setting. Keep the sanitized child environment and private `CLAUDE_CONFIG_DIR`. Use [Anthropic's `DISABLE_UPDATES=1`](https://code.claude.com/docs/en/env-vars) for all launches of this copy. Continue to let Claude handle its own sign-in without reading its sign-in output, collecting credentials, or altering its built-in sign-in methods.
- **Definite installation failure (`version-unsupported`):** the expected file or directory is absent before spawning, a component below the service root is a link or the wrong type, the file has unsafe write bits or lacks read/execute permission for the service user, its size differs from the pin, or a successfully completed `--version` reports the wrong output. Keep the exact SDK version check as well. Full digest and signer verification belongs to provisioning and packaging, not each send.
- **Uncertain launch failure (`unavailable`):** signal termination, cancellation, timeout, resource exhaustion such as `EAGAIN`, `EMFILE`, or `ENOMEM`, or another probe/launch error that does not establish a bad copy. In particular, spawn `ENOENT` after the file passed preflight can mean a missing interpreter and is not proof the file is absent. Do not recommend reinstall for those failures. Keep managed-settings denial as `isolation-unverified`. Neither a failed installation check nor an uncertain launch permits account inspection, login, logout, or a prompt. Keep the existing stop/recheck flow; other providers continue to work.
- Keep exact spawned-executable and invocation restrictions, first-party paid subscription and no API-key fallback, CLI/SDK email and organization corroboration, plan consistency, and exact bound identity (normalized email plus organization ID). Keep the existing deadlines and the 64 KB `claudeContextBytes` (#88 owns changes to it). Keep tools, external settings, hooks, commands, skills, and MCP servers out. Require the exact selected model and acknowledged selection before handoff. Keep init and stream evidence, including CLI version and model, and the existing hold if evidence fails after possible handoff. Do not turn that hold into an automatic retry.
- Do not widen the plugin allowlist. Team must show the built-in security guard; Pro, Max, and Enterprise may show it or an explicitly empty list. Keep the control reply's source and error checks and the init check on guard identity and count. The operator runs a real signed-in check with the candidate before merge, outside the run and with the owner's approval. A newly enabled built-in or missing evidence can stop the check as `isolation-unverified`. Disable an extra built-in by exact name in invocation settings only, as the adapter already does for three built-ins, and requalify. If it cannot be disabled or required evidence cannot be obtained, reject the pair. Keep the prior qualified release only if still safe and accepted upstream; otherwise leave Claude AI stopped.
- Replacing the app or pair does not move a private sign-in directory, change the identity tuple, clear a binding, or start login. Keychain lookup is expected to use the same `CLAUDE_CONFIG_DIR`; real reuse remains a release check. Failed sign-out remains log-only: the disconnected account is immediately out of use. When logout or its signed-out proof fails, keep the folder and retry on restart and on the existing backoff (5 seconds, doubling to 5 minutes). Reinstalling restores the executable for a later retry. Never delete the folder before Claude proves sign-out. Public evidence uses only versions, safe reason codes, and opaque IDs; no account names, credentials, local paths, or message text.

#### Keep fixtures away from the real copy

- Unit tests use fake process/filesystem boundaries or call the shared executable check with a temporary root and small test pin passed as internal function arguments. Production wraps that check with its module-derived root and compiled pin only. Tests exercising real file checks use temporary files, not a production launch context with a mocked home.
- For process tests in CI, stage the required emitted service modules as files in a temporary service root, with their dependencies. Supply a fixture-local `@accomplice/ai` export that re-exports the real package except for `claudeRuntime`, which names the fixture version and exact stand-in byte count. Provide a fixture SDK at the worker's normal module resolution point that reports matching metadata and synthetic session evidence. Write the stand-in only under the temporary managed path. Import `installedClaude` from that temporary `dist/`, so the parent `forget`, the forked sign-in helper, and the forked inspection/send worker all resolve relative to it. Do not symlink those service modules back to the checkout, rely on a parent-only mock for a child, or add a production override. Test homes and sign-in directories are temporary; the stand-in uses no Keychain.
- No unit, integration, or service smoke fixture may stat, read, write, copy, or execute anything in the real checkout's `.claude-code` cache, even if populated. Provisioning tests inject both a temporary cache and download/signature checks. Convert the `claude-runtime.test.ts` last-session/`forget` case to use the isolated runtime: keep its worker substitute and use an empty **fixture** managed path, not an empty home, to prove `forget` waits and leaves the folder. Audit the other default-boundary tests and subprocess entry points for the same assumption. Add a regression with a populated look-alike checkout cache containing a poison stand-in, outside the temporary service root. With that checkout as the caller's working directory, prove misses do not fall back, and successful look, prepare, sign-in, and `forget` use only the fixture executable. Assert resolved paths and no poison invocation. Never seed or inspect the real checkout cache for this test.
- Replace the test named “only a program that is not there is an unsupported version.” Its missing-file expectation stays; definite file defects and wrong completed version output now also stop with the reinstall reason. Test missing, linked/wrong-type, unsafe/non-executable, wrong-size, and wrong-version files. Keep the killed process, missing interpreter, and aborted probe expectations as `unavailable`; inject timeout and resource errors rather than actually exhausting the host. Make launch-error stand-ins pass the metadata checks first. Test both service outcomes and that only the installation outcomes show reinstall guidance.

#### Routine version changes

Record these steps in `context-agent/decisions/claude-code-pair.md`:

1. About monthly, choose `stable` and its exact SDK. Advance sooner for a relevant security fix or a required model. Review vendor release notes and whether the old pair is still safe and accepted; upstream support for old versions is not guaranteed.
2. Update the pair, size and digest, package extension, bundle peer check, and lockfile together. For #243 the operator makes this pin/lock change by hand on the current branch after spec approval and before the build. No automated implementation task changes the SDK or waits for a binary download.
3. Run fixtures and the selected Mac job. The operator qualifies the actual pair on a clean setup and on an app replacement that retains a private sign-in. Record pass/fail and safe reason codes. Reject a plugin or continuity failure until a corrected pair qualifies; do not relax checks or require another sign-in as a workaround.
4. Ship through an Accomplice update only after Mac packaging and the owner-approved live proof pass. Record measured app and image sizes. The installed copy does not patch itself.

#### Issue acceptance and evidence

| #243 acceptance criterion | Evidence required |
| --- | --- |
| AI works after a regular Claude Code update removes older versions. | Fixture: prepare and send with the managed stand-in, change/remove a decoy native installation under a synthetic home, and repeat. Operator: a harmless check using the installed app succeeds with the old native executable absent. |
| Moving to a newer version is routine and tested, with no sign-out or changed-account result. | Fixture: a replacement pin and stand-in preserve the private folder, binding, and identity; no login is called; a different verified account still fails. Mac job: the actual pair packages unchanged. Operator: a harmless check succeeds with the real pre-existing sign-in after app replacement. Fixtures and CI cannot prove Keychain reuse. |
| Someone who never had 2.1.328 can connect. | CI integration: the forked login and inspection worker connect using only a managed stand-in and a clean synthetic home. Operator: without the old native install, complete Claude's own sign-in and a harmless check. Fixtures cannot prove live subscription sign-in. |
| No usable version stops cleanly and tells the owner how to fix it. | Unit tests distinguish definite invalid copies from uncertain launch errors and assert no account call or prompt follows either. Settings tests assert the three new strings and existing check action only for the installation stop. Restore the stand-in and recheck without changing the binding. Test failed sign-out retention and successful cleanup separately. |
| Account, plugin, and isolation checks stay as strict before each send. | Keep positive and negative fixtures for managed settings, version, identity/org/plan, guard source/count, extra plugins, skills, commands, MCP servers, and exact model. Assert no prompt after failed preflight and unchanged post-handoff holds after bad init or stream evidence. The operator's signed-in check is required to establish the candidate's actual plugin list on the tested plan. It proves nothing about untested plans. |

Only the selected PR Mac packaging job proves real-binary architecture, macOS floor, library links, digest and Anthropic signature after signing and mounting, and compatibility with the outer app signature. The build uses stand-ins and injected downloads and does not read, copy, or run a real Claude executable on the owner's Mac, sign in, or touch its Keychain. Run `pnpm verify` during implementation and report any groups that could not run and why. Integration runs only in CI; local verification does not package. Prefer updating existing tests; add no slow suite and raise no limits. Reconcile `configuration.ts` narrowly if #108 lands first; do not take its contract changes or migration 0050.

## Task list

*(Added by task decomposition stage. Planning only; this list does not authorize implementation.)*

- [ ] **Story: Own the exact Claude Code pair**
  - [ ] **Task: Pin the matched SDK and program**
    - **Description**: Have the operator commit the matching pin, release metadata, dependency, and lockfile changes before the offline build.
    - **Acceptance criteria**:
      - [ ] SDK and publisher metadata agree with the exact pin and the native optional dependency exclusion remains.
      - [ ] The build starts from the operator's commit and neither downloads the program nor changes the SDK.
    - **Dependencies**: Owner approval at spec review; #234.
  - [ ] **Task: Provision and package an unchanged copy**
    - **Description**: Add explicit provisioning outside the cached service bundle and verify the one inventory exception without re-signing it.
    - **Acceptance criteria**:
      - [ ] Injected unit tests cover cache hit and corruption, interrupted/short/oversized downloads, and failed integrity or signer checks; no unverified final file is published.
      - [ ] Each pin-only and resolver-only diff independently selects packaging. The job checks the staged and mounted payload without publishing the executable or image.
    - **Dependencies**: Task: Pin the matched SDK and program.
- [ ] **Story: Keep subscriptions working and repairable**
  - [ ] **Task: Share one executable resolver and preflight**
    - **Description**: Change the common launch and installation checks for all four operations and preserve subscription and send fences.
    - **Acceptance criteria**:
      - [ ] Tests distinguish every listed definite copy defect from temporary launch failures, including signal, timeout, missing interpreter, and injected resource errors.
      - [ ] No prompt follows failed preflight; invalid init or stream evidence retains existing holds. A failed logout keeps the folder without reactivating the account, and a later proved logout removes it.
    - **Dependencies**: Task: Pin the matched SDK and program.
  - [ ] **Task: Isolate Claude fixtures from the checkout cache**
    - **Description**: Stage executable-backed process tests under a temporary service root with fixture pin/SDK exports, and remove tests' dependence on provisioning in the real checkout.
    - **Acceptance criteria**:
      - [ ] Forked sign-in and inspection/send and parent-side `forget` use only the stand-in. An empty fixture path stays empty even with a populated decoy checkout cache; no fixture accesses the real cache.
      - [ ] The last-session `forget` test waits and keeps the folder when the fixture copy is absent. A replacement fixture pair preserves the existing sign-in and binding without calling login.
    - **Dependencies**: Task: Share one executable resolver and preflight.
  - [ ] **Task: Replace standalone installation guidance**
    - **Description**: Apply approved Claude-only wording and stop emitting or reading `requiredVersion` without removing its optional v1 schema slot.
    - **Acceptance criteria**:
      - [ ] Service and Settings tests prove reinstall guidance for installation failures only and recovery through Check connection. Other providers and warning headlines are unchanged.
      - [ ] Search all tests, fixtures, and inventories for `2.1.328`, `0.3.346`, the old native path and wording, and `requiredVersion`. Keep only intentional compatibility or negative-test references.
    - **Dependencies**: Task: Isolate Claude fixtures from the checkout cache.
- [ ] **Story: Qualify this release and the next one**
  - [ ] **Task: Document and verify the release**
    - **Description**: Record the version-update routine, update the four agent wiki files, and keep offline, Mac packaging, and live evidence separate.
    - **Acceptance criteria**:
      - [ ] `pnpm verify` results distinguish passed checks from blocked groups; CI integration and Mac packaging pass without raised limits.
      - [ ] Before merge, the operator records the owner-approved plugin check, first sign-in without the old CLI, a harmless send with the old CLI absent, and continuity across app replacement. Missing or failed live evidence blocks merge.
    - **Dependencies**: Task: Provision and package an unchanged copy; Task: Replace standalone installation guidance.
