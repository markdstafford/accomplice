---
created: 2026-12-16
last_updated: 2026-12-16
status: complete
issue: 122
specced_by: autocatalyst
---
# Enhancement: Fix installed Claude Team sign-in detection

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) owns connection checks and task routing. [Installed Claude Team and split scans](enhancement-claude-team-split-scan-pr.md) delivered the named-seat Team route in #104, merged in #120. This enhancement changes only that route’s preflight on the merged baseline `3cdc224`.

## What

The installed adapter recognizes an existing first-party Claude Team sign-in when the official CLI and the SDK agree on the named seat and organization, even when the SDK calls the subscription `Claude Team` and the CLI calls it `Team`. Inspection sends no model prompt. Passing inspection does not enable a route or authorize a submission.

## Why

The #122 qualification found two consecutive blockers with Claude Code `2.1.328` and Agent SDK `0.3.346`. On the tested host, the isolated CLI reported signed out; adding only the OS account’s username made the same check pass twice. The SDK then reported `Claude Team`, which the adapter rejected before model selection. Neither qualification sent a prompt. This evidence supports two preflight fixes, not a new sign-in mechanism or a change to dispatch behavior.

## User stories

- The owner can use **Check connection** to verify an existing Claude Team sign-in without signing in again or sending a model prompt.
- The owner can verify the same seat and organization when the CLI reports `Team` and the SDK reports `Claude Team`.
- The owner can rely on a failed identity check to stop preparation without sending a prompt or choosing another route.

## Design changes

*(Not applicable — this is a service-only change.)* Keep the existing Settings flow, controls, copy, diagnostics, and recovery states. Checking the connection, recording workspace evidence, and enabling selected routes remain separate.

## Technical changes

### Affected files

- `apps/service/src/claude-inspect.ts` — add the OS-derived username to the shared launch environment and recognize the verified SDK plan label.
- `apps/service/src/claude-inspect.test.ts` and an adjacent test-only process fixture — exercise the installed child-launch methods, prompt-free failure paths, and plan-label cases.
- `context-agent/wiki/ai.md` and `context-agent/wiki/code-map.md` — document the launch and validation behavior alongside implementation. Record the narrow environment decision in `context-agent/decisions/` using the repository format.

### Changes

#### Use one isolated launch environment

In `checkedClaudeSession`, resolve `USER` once per check from `node:os.userInfo().username` inside the existing fail-closed preparation path, before running the CLI or loading the SDK. If lookup throws or returns a missing, empty, or whitespace-only username, return no checked session and use existing temporary-directory cleanup. Do not fall back to inherited `USER`, `LOGNAME`, or a value inferred from `HOME`.

Add only `USER` to the existing explicit child environment. Use the same launch descriptor for the pinned CLI version and `auth status` commands and for the Claude process started through the SDK’s `spawnClaudeCodeProcess` callback. Keep the callback’s command and argument checks; do not substitute SDK-supplied or inherited environment values at spawn time. Apply the change in the shared path for inspection and dispatch preparation. Keep the private worker’s own environment, fixed executable resolution, pinned versions, and disposable working directories unchanged.

#### Recognize the SDK label without weakening identity checks

Accept SDK `subscriptionType` only when absent or null, as today, or when the whole string lowercases to exactly `team` or `claude team`. Do not trim the plan label or match a substring. The CLI must still report a signed-in, first-party account using a supported sign-in method and the bare `team` label after case folding. The SDK must still report `firstParty`, match the CLI seat email and organization name exactly under the existing field validation, and report no API key (`none` or nullish). Keep the CLI organization ID in the binding identity. A Team label does not replace any of these checks.

#### Preserve the existing boundaries

Keep credentials inside the unmodified Claude CLI. Do not inspect credentials, use another configuration profile, or inherit API keys, provider or endpoint overrides, or proxies. Keep the existing isolation, exact-model and same-session checks, workspace permission, billing evidence and exposure authorization, explicit route opt-in, final admission, and no-fallback guards. Do not change public APIs, storage schemas, dependencies, diagnostics, or post-handoff behavior. Do not use live provider or account checks, real app data, deployment, or installed service restarts.

Passing preflight does not establish workspace permission or actual billing. Inheriting the caller’s environment would admit settings unrelated to sign-in, and substring matching could accept an unverified subscription. Limit the changes to the OS-derived value and the exact SDK labels.

#### Verification after approval

Reuse the existing `ClaudeBoundary` parameter in `claude-inspect.test.ts`. Make the installed boundary methods importable within the service for fixture composition. Keep the real `version`, `account`, and `spawn` methods; replace only `isolated` and `sdk`. This avoids reading the host’s Claude managed settings or loading the real SDK. Do not add another injection parameter, runtime flag, or executable override.

At the fixed pinned versions path under a disposable home, write a regular `#!/bin/sh` script with mode `0700`. Use shell built-ins so the fixture runs with the unchanged `PATH` of `/usr/bin:/bin:/usr/sbin:/sbin`, without depending on where Node is installed. For `--version`, print exactly `2.1.328 (Claude Code)` as one line to stdout and exit successfully. Do not widen the environment or bypass the executable checks to run the fixture.

The installed `account` method runs the script via `execFile` for `auth status`. The fake SDK invokes the adapter’s real `spawnClaudeCodeProcess` callback, and the installed `spawn` method starts the same script in its fake Claude mode. Verify the environment from inside both actual children, not from `Launch.env`, SDK options, or reimplemented launch methods. This exercises the installed child-launch methods, not the private worker’s IPC.

Have the fake CLI require the expected OS username, supplied to the fixture independently of `USER`. Prove the fixture rejects both missing and incorrect values. In the adapter regression, use the actual OS lookup and set a different parent `USER` plus synthetic API credentials and provider, endpoint, and proxy overrides. Both children must observe the same OS-derived `USER` and none of the injected extras. Record only the required observations, not a full environment dump. Bound and clean up the child processes and fixture files, restore the parent environment, and wait for any started fake prompt iterator to settle before asserting zero prompts.

For OS lookup failures, use a scoped Vitest module-level partial mock of `node:os` that passes through by default and overrides only `userInfo` for the case under test. Simulate a throw and missing, empty, and whitespace-only values; reset the mock after each case. Verify no version or account command, SDK load, or child spawn is attempted and no prompt is yielded. Since `close()` starts directory removal without awaiting it, use bounded `vi.waitFor` polling to observe removal of the adapter’s working directory before fixture teardown. Do not add sleeps or change production cleanup for the test. Production continues to call the OS directly, with no injected username source or fallback.

Run the focused regression, existing adapter isolation and runtime tests, and emitted Team admission coverage in `ai-process.int.test.ts`. Then run `pnpm verify` and normal required PR checks under separate authorization. Record results by verification group and explain any group that could not run; runner unavailability is not a pass. Coordinate Darwin and self-hosted CI with the Mac lead. Hold any reviewed green PR for separate merge coordination. No tests or builds run during spec authoring.

## Task list

*(Planning only. Autocatalyst pauses at `spec.human_review`; this list does not authorize implementation or publication.)*

- [ ] **Story: Recognize an existing Team sign-in without sending a prompt**
  - [ ] **Task: Share the OS username at both child process boundaries**
    - **Description**: Add OS-derived `USER` to the shared launch environment. Use the existing boundary parameter with installed `version`, `account`, and `spawn` plus fake `isolated` and `sdk` methods.
    - **Acceptance criteria**:
      - [ ] The regular `0700` `/bin/sh` fixture runs at the fixed pinned versions path with the unchanged restricted `PATH`. The real version check accepts its exact `2.1.328 (Claude Code)` output.
      - [ ] The fake CLI rejects missing and incorrect `USER`. With a conflicting parent `USER` and synthetic credentials and overrides, the auth-status child started by installed `execFile` and the fake Claude child started by installed `spawn` both observe the OS-derived username and no injected extras. Inspection succeeds with zero prompts. Dropping `env` from either installed launch would fail the regression.
      - [ ] Scoped `node:os` mocks cover a thrown lookup and missing, empty, and whitespace-only usernames. Each returns no checked session, attempts no CLI or SDK startup, and yields zero prompts. Bounded polling confirms the adapter removes its working directory before fixture teardown. Fixed path resolution, the private worker launch policy, and spawn guards remain unchanged.
    - **Dependencies**: None
  - [ ] **Task: Accept only the verified SDK Team labels**
    - **Description**: Update the SDK plan check and exercise it through the adapter with otherwise valid synthetic account and model evidence.
    - **Acceptance criteria**:
      - [ ] Mixed-case `Claude Team`, bare `Team`, and absent or null SDK labels pass with valid CLI Team evidence. An unrelated plan, a string containing the Team label, and a whitespace-padded label fail. The CLI still rejects `Claude Team` as its own plan label.
      - [ ] With a Team-labeled SDK response, a different email, a different organization, a non-first-party provider, and an API key each fail independently. Every failed check returns no checked session and yields zero prompts; SDK account failures stop before model selection.
    - **Dependencies**: Task: Share the OS username at both child process boundaries

- [ ] **Story: Verify the fix without changing admission or dispatch**
  - [ ] **Task: Record regression, admission, and CI evidence**
    - **Description**: Update the agent docs and run the focused fake regression, existing isolation and admission coverage, and normal verification after approval.
    - **Acceptance criteria**:
      - [ ] The agent wiki, code map, and decision record explain the shared OS username and exact SDK label match. The implementation leaves post-handoff behavior and diagnostics unchanged.
      - [ ] Record focused results, `pnpm verify` results by group, and required CI results, with reasons for any unrun checks. Coordinate Mac checks with the Mac lead and leave any reviewed green PR unmerged. Verification uses no live providers, real accounts or app data, deployments, or installed service restarts.
    - **Dependencies**: Task: Share the OS username at both child process boundaries; Task: Accept only the verified SDK Team labels
