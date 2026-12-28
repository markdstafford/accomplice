---
created: 2026-12-28
last_updated: 2026-12-28
status: complete
issue: 243
specced_by: autocatalyst
---
# Enhancement: Keep AI working when Claude Code updates

**Scope: Replace the fixed Claude Code path and exact CLI pin.** Keep the subscription adapter, SDK pin, and send checks. No new endpoint, field, table, migration, job, or screen. After #234, before AI is turned on.

**Owner decision:** Use the Claude Code already installed on the Mac and leave its updates to that installation. This replaces two expectations in #243: there is no list or range of tested versions, and Accomplice does not test and ship each new CLI version first. The minimum is 2.1.328, with no maximum. Meeting the minimum permits a check; it does not prove compatibility. If a release fails the checks, AI stops safely. The rest of #243 stands.

**Limits of the approved wording:** “Install or update it” may not fix an unsafe target or wrong permissions; the installation itself needs repair. “Update Accomplice” is not a guaranteed fix for `isolation-unverified`: managed settings can cause the same stop, and an Accomplice fix for a new CLI release may not exist yet.

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md), as changed by [#234](enhancement-let-each-type-of-check-use-any-provider.md) and [AI Settings provider stops](enhancement-make-ai-settings-one-page-and-show-when-a-provider-stops.md).

## What

Claude subscription checks follow the Mac's current Claude Code installation. A compatible update needs no Accomplice update or new sign-in. If Claude Code is missing, too old, or fails a safety check, Accomplice stops the affected checks and explains what the owner can do next.

## Why

The updater can delete the exact old executable Accomplice expects even when the owner's account and current installation still work.

## User stories

- The owner can keep using the same account after a compatible update removes the old version.
- Someone who never installed 2.1.328 can connect with a newer working version.
- The owner can check the connection again after fixing an installation or compatibility problem.

## Design changes

```mermaid
flowchart LR
  A[Sign in or Check connection] --> B{Installed CLI passes checks?}
  B -- Yes --> C[Continue existing flow]
  B -- No --> D[Show existing stop or sign-in feedback]
  D --> E[Fix the cause and check again]
  E --> A
```

**Check connection** resolves the current launcher again and checks the existing binding. Success clears the applicable provider stop and releases eligible waiting work, but not a hold after a possible send. Keep automatic retries for temporary failures; no version watcher or restart on version change. Leave non-Claude messages unchanged.

| Where | Old | New |
| --- | --- | --- |
| Claude installation status | Version not supported | Claude Code needed |
| Claude installation detail | Claude needs attention. Accomplice needs Claude Code {version}. Install that version, then choose Check connection. (Without a version, it asks for a different version.) | Claude needs attention. Accomplice needs Claude Code 2.1.328 or later. Install or update it, then choose Check connection. |
| Claude installation failure at sign-in | Accomplice needs Claude Code {version}. Install that version, then try signing in again. (Without a version, it asks for a different version.) | Accomplice needs Claude Code 2.1.328 or later. Install or update it, then try signing in again. |
| Claude isolation detail; status stays “Can't send safely” | Claude needs attention. This connection cannot safely send this check. | Claude needs attention. Accomplice can't confirm that Claude Code is safe to use. This can happen after Claude Code updates. Update Accomplice, then choose Check connection. |

## Technical changes

### Affected files

- `packages/ai/src/claude.ts` and the existing `requiredVersion` reply mapping — expose the CLI minimum in place of the exact pin. No contract change.
- `apps/service/src/claude-{inspect,login,runtime}.ts` — share discovery and validation across inspection, send, sign-in, and sign-out. Keep `ai-sign-ins.ts` cleanup and retry behavior.
- `apps/mac/src/ai/{providers.ts,connect-form.tsx}` and existing service, process, and Settings tests — cover wording and recovery.
- `pnpm-workspace.yaml` — change only the comment that promises one exact CLI version. Keep dependency settings and the lockfile unchanged.
- `context-agent/wiki/{ai,installed-mac,commands,code-map}.md` and affected decisions — document discovery and update policy. Revise `context-agent/decisions/claude-builtin-guard.md` to replace its fixed-CLI constraint with the minimum and per-session version check. Keep the SDK pin, guard rules, and historical observations. No other `context-human/` edits.

### Changes

**Discovery.** Check `~/.local/bin/claude` under the service user's home, then `/opt/homebrew/bin/claude`. A missing or dangling first launcher permits the second; a present but unsafe, too-old, or failing first launcher does not. Do not search `PATH`, enumerate version folders, ask the SDK to find a program, or add a setting or environment override.

If both launchers are missing or dangling on the first pass, wait **500 ms** and repeat the ordered lookup once, within the existing deadline and with cancellation. If a launcher returns, continue normally. Only two absent results produce the missing-installation stop. A cancelled or timed-out lookup remains `unavailable`. Do not delay other failures or keep polling: a gap longer than this can still require **Check connection** after the updater finishes.

**One file per operation.** Keep the selected real path and file identity. Require a regular executable without group/other write bits. Use that file for `--version`, account status, and SDK spawn, or for the version check and login/logout commands. Logout's confirmation uses the same file. Recheck identity and permissions before each invocation and immediately before releasing the prompt. Retargeting the launcher does not change the session. If the selected file disappears or changes before handoff, yield no prompt and use the existing retryable pre-send path. The next attempt resolves afresh.

**Launch environment.** Remove `DISABLE_AUTOUPDATER` from the shared sanitized environment; do not add `DISABLE_UPDATES` or inherit either from the parent. Keep `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` for checked sessions, including their version and account probes and SDK child. It may also suppress updates there; do not rely on sends to update Claude Code or reopen other background traffic. Updates can come from the owner's normal use of Claude Code and from Accomplice's standalone login/logout launches, which omit the checked-session flag. Keep private `CLAUDE_CONFIG_DIR` and the rest of the allowlisted environment.

**Version and errors.** Compare the numeric components of a successful `--version` reply against 2.1.328. The first session init event must name exactly the version the probe reported. Keep SDK **0.3.346**. Its declared CLI is 2.1.346, so today's 2.1.328 already differs from that pairing. SDK 0.3.346 with a newer CLI has not been tried here.

- `version-unsupported`: both discovery passes find no executable, the selected target is the wrong type or unsafe/non-executable, or a completed probe reports a version below the minimum. Keep `requiredVersion` in the existing reply and give it the minimum.
- `unavailable`: a killed or timed-out probe, resource error, unrecognized version output, or SDK failure without decisive evidence. A spawn error after validation is not proof of a missing installation. Generic SDK/CLI protocol failures cannot cheaply be distinguished from other errors caught by `checkedClaudeSession`; keep “Not answering” feedback and existing retries.

**Fail closed.** Managed settings still block the session. Missing or malformed CLI/SDK account evidence, an email or organization mismatch, a missing paid-plan proof, or contradictory plan or API-key evidence blocks handoff. Missing, malformed, held, or extra plugin, skill, command, or MCP evidence also blocks handoff. Team must show the built-in security guard; other supported plans may show only that guard or an explicitly empty list. The invocation turns three built-ins off by name; Anthropic documents no switch for all built-ins. An extra built-in stops as `isolation-unverified`, never expands the allowlist. Keep exact model discovery and selection acknowledgment; malformed or missing model proof blocks handoff. Keep init and stream checks. If contradictory evidence arrives after possible handoff, reject the result and preserve the review hold, not an automatic retry. Leave `claudeContextBytes` at 64 KB.

**Account and cleanup.** A CLI version change alone does not sign anyone out, count as a changed account, change saved choices, or redo results. Keep the private sign-in folder and existing email/organization identity rule. Anthropic's documented `CLAUDE_CONFIG_DIR` lookup is why reuse is expected; cross-version reuse remains unverified. Logout resolves the current launcher on each attempt. On failure, retain the folder and existing restart/backoff retries, up to five minutes between attempts. No new Settings warning: the disconnected account is already out of use, and failed cleanup stays in the log.

### Issue acceptance and evidence

| #243 outcome | Test or limit |
| --- | --- |
| Compatible update survives pruning | Fake launcher tests cover updates between and during checks, removal of the selected file, and return after an initial discovery miss. |
| No sign-out or changed account | Swap fake versions and verify the binding, folder, choices, and saved results stay intact. Per-release testing and shipping are superseded by the owner decision. |
| Connect without ever having 2.1.328 | CI sign-in fixture with only a newer working stand-in. |
| Stop cleanly and explain repair | Service and Settings fixtures distinguish missing/too-old or unsafe installations from uncertain failures, assert the approved wording, and recover through Check connection. |
| Send checks stay strict | Negative fixtures deny handoff on invalid account, isolation, or model evidence, including an extra built-in. An init version mismatch rejects the result and preserves any required hold. |

Before AI is turned on, the operator runs one owner-approved, signed-in **Check connection** on the owner's installed CLI, outside the run. This prompt-free check is the first real evidence of SDK handshake and live plugin checks on that installation. It can also verify reuse if the sign-in predates the CLI update. It does not prove a live send or compatibility with future releases. If it fails, leave AI off and report the existing stop. All automated tests use fake programs only.

## Task list

*Planning only; this list does not authorize implementation.*

- [ ] **Story: Follow the installed Claude Code without mixing versions**
  - [ ] **Task: Resolve and validate the executable per operation**
    - **Description**: Share the resolver across the worker, login helper, and logout. Give fixtures a temporary home and inject a fake or absent Homebrew candidate through internal fixture entry points, including forks. Never probe or invoke either real installation in tests.
    - **Acceptance criteria**:
      - [ ] Tests cover precedence, dangling links, unsafe targets, and definite versus uncertain failures. With fake time, a launcher returning within the recheck succeeds; persistent absence produces one stop after two passes; cancellation returns `unavailable`.
      - [ ] Retargeting between checks uses the new file; retargeting during a check keeps the old one while present. Removing or replacing it before handoff sends nothing and retries with fresh discovery. Logout after an update uses the new file; failed logout retains its folder.
      - [ ] Recorded fake environments for version, account, SDK spawn, login, and logout omit both updater flags even if the parent sets them. Only checked-session launches keep the nonessential-traffic flag; the private config directory stays intact.
    - **Dependencies**: #234.
  - [ ] **Task: Accept a minimum version without loosening send checks**
    - **Description**: Keep the pinned SDK and existing checks; bind init validation to the CLI probe result.
    - **Acceptance criteria**:
      - [ ] A below-minimum fixture stops; a clean fixture with only a version far above the minimum connects when its evidence passes. Updating preserves the binding, folder, choices, and saved results.
      - [ ] Invalid preflight evidence cannot release a prompt. A differing init version cannot produce an accepted result or clear a review hold.
    - **Dependencies**: Task: Resolve and validate the executable per operation.
- [ ] **Story: Explain stops and verify recovery**
  - [ ] **Task: Update Settings guidance and agent docs**
    - **Description**: Apply approved copy, document the installed-CLI rule, and record the prompt-free check required before enabling AI.
    - **Acceptance criteria**:
      - [ ] Settings tests assert exact approved copy, the minimum in `requiredVersion`, unchanged generic failure feedback, and recovery without clearing a review hold.
      - [ ] Update all listed agent docs, the guard decision, and the pnpm comment. Search tests, fixtures, and inventories for old paths, exact-version assumptions, wording, and `requiredVersion`.
      - [ ] Run `pnpm verify` and report blocked groups. Integration runs only in CI; no real CLI, sign-in, or Keychain access in the run, no slow suite, and no raised limits.
    - **Dependencies**: Task: Accept a minimum version without loosening send checks.
