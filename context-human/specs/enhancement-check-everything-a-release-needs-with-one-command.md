---
created: 2027-01-01
last_updated: 2027-01-01
status: approved
issue: 285
specced_by: autocatalyst
---
# Enhancement: Check everything a release needs with one command

`pnpm release:check 1.0.2` reports what is ready, what to fix, and what couldn't be checked before the owner creates a release tag. It uses the existing `gh` login and builds the same read-only verifier as the release workflow. It does not start a release or require any workflow, CI setting, app, database, concept, or ADR changes.

## Safety rules

These rules apply to every agent, test and script. The owner uses this Mac and the installed Accomplice app every day, and the Mac CI runner is this same Mac.

1. Don't stop, restart, update, profile or read the data of the installed app. Don't touch its service, port 43127, any Keychain, login items, launch jobs, ~/Library/Application Support/Accomplice*, /Applications/Accomplice.app or ~/accomplice-installed.
2. The command and its tests only read. Never create, change or delete a tag, release, environment, secret, ruleset, setting or workflow run. Never start the release workflow.
3. Never read a secret's value. Never read ~/accomplice-signing. Secret checks use names only.
4. Tests use made-up GitHub responses. Don't call GitHub from a test. The operator runs the command against the real repository.
5. The repository is public. No tokens, names or account details in code, tests or output beyond what the release scripts already contain.

The operator permits `gh api` to use its own existing login. The command never retrieves the token or accesses a Keychain directly. The only checkout writes allowed are verifier build outputs in the ignored `apps/mac/src-tauri/target` directory. Downloads and verification inputs go in a private temporary directory outside the checkout and are removed afterward.

## Parent feature

[Self-signed Mac install](feature-self-signed-mac-install.md) ships the app and service together. [Publish releases and update the Mac app from inside the app](enhancement-update-the-installed-mac-app-from-inside-the-app.md) adds the numbered release workflow. This check runs before that workflow; its gates stay in place.

## What

Check the current tip of GitHub's `main` for the requested stable version. Give the operator one report, even when individual checks fail. A blocker or an unanswered check makes the command exit with an error.

## Why

The 1.0.1 release stopped for a missing `mac-publish` environment and for automatic CI that had skipped required jobs. Find those problems together before starting a release.

## User stories

- The operator can see which commit and full CI attempt the check covers without supplying a run ID.
- The operator can see independent blockers together and tell which fixes need the owner.
- The owner can check the previous published release against the candidate's trust pins without touching the installed app.

## Design changes

*(Added by design specs stage.)*

```mermaid
flowchart LR
    A[Check before tagging] --> B[Read main and run the checks]
    B --> C[Print one report]
    C --> D{All checks ready?}
    D -- Yes --> E[Exit 0]
    D -- No --> F[Show fixes or missing evidence and exit 1]
```

Print `Ready` or `Not ready`, the version, and the full commit SHA if known. Print each row once under **Ready**, **Blocking**, or **Couldn't check**, in that order. Within each group, keep this order: Main snapshot; Version; Remote tag; Release record; Changelog; Full CI; mac-release environment; mac-publish environment; Signing secret names; Immutable releases; Version tag rules; Release trust pins; Previous release metadata; Previous release verification; Release notes history. Show `None` for an empty group. Give a fix for each blocker and a reason for each unanswered row. Prefix owner-only fixes with `Owner:`. Invalid arguments print usage and exit `2` before any requests or builds.

### Example for 1.0.2

This example shows the layout and both known blockers from the recorded observations, not a live run. Where the example says evidence was not recorded, the actual command reports what it read or why it couldn't complete that check.

```text
Not ready: v1.0.2 on main at 0965a00d46afdb583a40c1e4f173b925c6737a80

Ready
- Version: 1.0.2 is newer than the latest published version, 1.0.1.
- Immutable releases: enabled.
- Version tag rules: only admins can create version tags; version tags cannot move or be deleted.
- Previous release metadata: v1.0.1 is immutable and has Accomplice.dmg and update.json.

Blocking
- Changelog: no approved 1.0.2 entry. Add dated release notes on main.
- Full CI: no full manual run on this commit. Once the notes are on main, run CI manually on the new main commit.

Couldn't check
- Main snapshot: branch protection and the final main re-read are not recorded.
- Remote tag: tag availability is not recorded.
- Release record: the candidate draft and release list is not recorded.
- mac-release environment: main only, no admin bypass; reviewer check not recorded.
- mac-publish environment: main only, no admin bypass; reviewer check not recorded.
- Signing secret names: the mac-release names list is readable; required-name comparison not recorded.
- Release trust pins: validation is not recorded.
- Previous release verification: the manifest and DMG have not been verified in this report.
- Release notes history: needs approved candidate notes and verified previous release notes.
```

A ready report is a snapshot. The release workflow still checks the created tag, rehearses, signs, and verifies publication.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `tools/mac/release-check.mjs`, `tools/mac/release-check.test.mjs`, and `package.json` — add the command, offline fixtures, and pnpm entry. No new dependency.
- `tools/mac/release-pipeline.mjs` — share read-only checks and allow injected reads where needed. Reuse `release-notes.mjs` and `release-version.mjs`; split or export existing helpers rather than copying them.
- `AGENTS.md` — add one line to run the check before starting a release.
- `context-agent/wiki/commands.md`, `context-agent/wiki/code-map.md`, and `context-agent/wiki/installed-mac.md` — record the command and put it before tagging in the release steps.

### Changes

*(Added by tech specs stage.)*

#### Read GitHub and select the commit

The baseline is local `origin/main` at `0965a00d46afdb583a40c1e4f173b925c6737a80`. Use `gh api` for the fixed repository, as the release pipeline does. Pass paths with query strings, no method or field flags, so all API requests are GET. Follow pagination and capture HTTP status through `--include` or `gh` error output. Do not print raw responses or subprocess output. If `gh` is missing or signed out, say once to install it or sign in using the normal `gh` setup. Mark affected rows couldn't check and exit `1`. A 401, 403, rate limit, timeout, unreadable response, or unconfirmed 404 is couldn't check, not proof that something is missing.

Accept one canonical stable `MAJOR.MINOR.PATCH` with a positive major. Reuse the version helpers and form `v` plus that number. Read `/repos/{repo}/branches/main` for the candidate SHA and read committed changelog and trust inputs by that SHA. The local checkout never chooses the candidate. Do not fetch, move branches or edit tracked files.

The release workflow's first job requires `github.ref_protected`. Use the `protected` boolean from the same branch read in the **Main snapshot** row. Re-read the branch once at the end. That row is ready only if both reads report `protected: true` and the SHA is unchanged. If either read reports `protected: false`, block with `Owner: restore protection on main before releasing.` If main moved, block and ask for a rerun on the new tip. If neither blocker is known but a read fails or the protection value is missing or unreadable, report couldn't check. A known blocker takes precedence over missing evidence. Keep the other results tied to the original SHA and continue checking whenever the SHA is known, even if the branch is unprotected.

Use the pipeline's stable release order and require `/releases/latest` to agree with it. The candidate must be newer. If no published stable release is found, say couldn't check; there is no first-release or seed path. Confirm the exact remote tag is unused with a successful refs read, not a bare 404. List any draft or release for that tag and block unless the workflow's own draft rule accepts it; an occupied tag always blocks separately. Do not claim there is no draft if the list lacks draft visibility.

#### Find full CI

List `ci.yml` runs on `main` for the exact SHA with `event=workflow_dispatch`. Pick the latest dispatched manual run with a finished current attempt, not the latest successful one. Read its paginated jobs for that attempt and use `requireCI`; re-read the run to rule out an attempt change. Report the run ID and attempt on success. An automatic run never counts. If there is no matching run, tell the operator to start full **CI** manually, not the release workflow. If there is only an in-progress manual run, tell them to wait. If the latest finished run failed or skipped required work, tell them to fix the cause and run full CI again; do not fall back to an older green run. A failed read or an attempt that changed during the check is couldn't check.

#### Check protections and signing names

- Read each environment and its deployment branch policies, then apply `requireProtectedEnvironment`: only the `main` branch, the existing owner reviewer, and no admin bypass. Confirm an environment detail 404 against a successful, complete environment list for the same repo and login before calling it missing. A listed environment with an unreadable detail or policy is couldn't check. A confirmed absence or policy mismatch gives an owner fix.
- List only secret names under `mac-release`. Require `MAC_SIGNING_P12`, `MAC_SIGNING_PASSWORD`, and `TAURI_SIGNING_PRIVATE_KEY`. `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is optional. A complete list missing a required name blocks with an owner fix. Check names even if the environment policy is wrong; if the environment is absent, say why names couldn't be checked.
- Read `/repos/{repo}/immutable-releases`. `enabled: true` passes; `false` blocks with an owner fix. An unreadable setting is couldn't check. Keep the existing dispatch checkbox and workflow check.
- List tag rulesets and read their details. Match by content, not name. Require two active tag rulesets, each with exactly `refs/tags/v*` included and no exclusions. One has `creation` and only the admin repository role bypass (`RepositoryRole`, actor `5`); the other has `deletion`, `non_fast_forward`, and `update`, with no bypass. Do not merge rules or implement a general pattern matcher. Confirmed differences block with an owner fix. Unreadable details, including a hidden bypass list, are couldn't check.

#### Build the verifier and check release inputs

Start verifier preparation as soon as the candidate SHA is known, alongside the other checks. Require the local `apps/mac/src-tauri` and `tools/mac` trees to match that commit and have no local edits in those paths, including staged changes and untracked source files. Ignore the build target. If the commit cannot be compared locally or either tree differs, mark Previous release verification couldn't check and ask the operator to run from up-to-date main. Remote checks still use GitHub's SHA. Recheck the scoped inputs before using the build result if they could have changed during the build.

Run `cargo build --locked -p accomplice-release-feed` in `apps/mac/src-tauri`, as Qualify does, with build output directed to the ignored `target` folder. Use `target/debug/accomplice-release-feed` only after a successful build for the matched inputs. If Cargo is missing, the build fails, or the binary cannot run, report couldn't check; never fall back to a leftover binary. This builds the verifier package, not the app, and uses no signing material.

Use `changelog` and `section` for the approved candidate entry, and the pipeline's trust loader and Node CDHash requirement for the committed `tools/mac/release-trust.json`. Check the updater key, signing leaf, Node CDHash, helper URL, digest and generation; compare the generation to the committed marker. Invalid checked-in inputs block. Owner review is required for pin changes. Do not print pin values.

Check the predecessor's immutability and exact asset set without waiting for Cargo. Reuse the pipeline's `published` and predecessor checks in `basis` for verification: signed manifest, remotely peeled tag and signed commit, published notes, signed history and omission boundary, and DMG length, hash and signature. The workflow retains its own local tag check. Use `withHistory` to check that the candidate preserves published notes. A verified mismatch blocks; an inaccessible asset is couldn't check unless its absence is confirmed. Do not mount the DMG or run a downloaded helper. Hosted rehearsal, signing, actual signed Node CDHash and helper checks, approvals, and publication remain release-only gates.

#### Dependencies, time, and cleanup

Run independent checks regardless of any blocker. The changelog, trust and full CI need the SHA, not one another. Version and predecessor metadata need published release reads; tag availability and repository settings do not. Previous release verification needs good metadata, readable trust, and a successful verifier build. Release notes history needs the approved candidate notes and verified predecessor history. A dependent row that cannot run says couldn't check and names its missing prerequisite.

Remove temporary inputs and downloads on success, failure, and handled interruption. Keep the pipeline's download host and redirect checks, 96 KiB manifest limit, signed DMG length limit, and four-minute per-asset timeout. For 1.0.1 the two downloads total 84,902,529 bytes: 84,899,852 for the DMG and 2,677 for the manifest. At 10 Mbit/s, the transfer alone takes about 68 seconds; allow a few minutes including Cargo and verification. Cap the whole run at ten minutes, including build and final main read. Stop timed-out work, clean up temporary files, and report unfinished rows as couldn't check.

## Task list

*(Added by task decomposition stage. Planning only.)*

- [ ] **Story: Report release readiness before tagging**
  - [ ] **Task: Add the command and GitHub checks**
    - **Description**: Add the pnpm entry, fixed three-part report, GET-only `gh api` adapter, main snapshot, and release, CI, environment, secret-name and tag rules checks. Share the workflow's read-only predicates without changing its gates.
    - **Acceptance criteria**:
      - [ ] Missing `mac-publish` and automatic-only CI each block with a fix while independent checks still run. Tests cover corroborated and ambiguous 404s, refused reads, changed main, and a missing or signed-out `gh`.
      - [ ] An unprotected `main` blocks with an owner fix, including if protection is removed between the two branch reads. A missing or unreadable protection value is couldn't check when no blocker is known. Both cases leave other checks running and use the existing Main snapshot row.
      - [ ] Fixtures record only GET requests, no request for a secret value, and no credential or raw response in output. No fixture invokes `gh`. Every row appears once; any blocker or unknown exits `1`.
      - [ ] Fixtures reject wrong CI attempts, conflicting release records, missing required names and wrong or unreadable ruleset details; a missing optional signing password does not block.
    - **Dependencies**: None
  - [ ] **Task: Verify the published predecessor**
    - **Description**: Share the notes, trust and predecessor checks. Build the verifier from matching local inputs and use the existing bounded asset checks.
    - **Acceptance criteria**:
      - [ ] Inject Cargo and verifier results. Dirty or mismatched inputs, missing Cargo, and failed builds never accept a stale binary or hide predecessor metadata.
      - [ ] Fixtures cover missing candidate notes, invalid pins, no published release, manifest or DMG rejection, and changed published notes. Timeout and interruption clean up downloads. No app, signing or workflow action runs.
    - **Dependencies**: Task: Add the command and GitHub checks
  - [ ] **Task: Document and exercise the pre-tag step**
    - **Description**: Update AGENTS, the commands wiki, the code map, and installed-Mac release steps. Put the command before tag creation and document its normal `gh` login and Cargo behavior.
    - **Acceptance criteria**:
      - [ ] Fast fixtures run in the existing `static-unit` group with no live GitHub or Cargo calls. Run `pnpm verify` only where the safety rules allow it; report any groups that cannot run.
      - [ ] The operator alone runs `pnpm release:check 1.0.2` against the real repository. It reports `Not ready` with the missing changelog and full manual CI if those blockers remain, without starting a release.
    - **Dependencies**: Task: Verify the published predecessor
