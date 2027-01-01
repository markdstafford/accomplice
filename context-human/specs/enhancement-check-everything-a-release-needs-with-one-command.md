---
created: 2027-01-01
last_updated: 2027-01-01
status: draft
issue: 285
specced_by: autocatalyst
---
# Enhancement: Check everything a release needs with one command

`pnpm release:check 1.0.2` tells the operator what is ready, what to fix, and what could not be checked before they create a release tag. It does not start a release. No workflow, CI setting, secret handling, app, database, concept, or ADR change is needed.

## Safety rules

These rules apply to every agent, test and script. The owner uses this Mac and the installed Accomplice app every day, and the Mac CI runner is this same Mac.

1. Don't stop, restart, update, profile or read the data of the installed app. Don't touch its service, port 43127, any Keychain, login items, launch jobs, ~/Library/Application Support/Accomplice*, /Applications/Accomplice.app or ~/accomplice-installed.
2. The command and its tests only read. Never create, change or delete a tag, release, environment, secret, ruleset, setting or workflow run. Never start the release workflow.
3. Never read a secret's value. Never read ~/accomplice-signing. Secret checks use names only.
4. Tests use made-up GitHub responses. Don't call GitHub from a test. The operator runs the command against the real repository.
5. The repository is public. No tokens, names or account details in code, tests or output beyond what the release scripts already contain.

The only files the command writes are its private temporary verification inputs and downloads, outside the repository. It removes them afterward. The command never builds the verifier. Fixes in the report are advice, not actions for the command or its tests.

## Parent feature

[Self-signed Mac install](feature-self-signed-mac-install.md) ships the app and service together. [Publish releases and update the Mac app from inside the app](enhancement-update-the-installed-mac-app-from-inside-the-app.md) adds the numbered release workflow, signed assets, and release notes. This enhancement adds a check before that workflow; its gates stay in place.

## What

The release operator runs one command with a stable version number. It checks the current tip of GitHub's `main` and reports what can be established before tagging. It keeps checking after a failure. A known blocker or an unanswered check makes it exit with an error.

## Why

The 1.0.1 release stopped for problems that could have been found together: `mac-publish` was missing, and automatic CI had skipped jobs a release needs. The operator should get one list of fixes before starting the release, not discover blockers one at a time during it.

## User stories

- The release operator can see which commit and manual CI attempt the report covers without supplying a run ID.
- The release operator can see independent blockers together and tell what to fix, what to retry, and what needs the owner.
- The release operator can tell whether the current trust pins, notes, and previous published release are usable for the next release.
- The owner can run the command without changing the checkout, GitHub, or the installed app.

## Design changes

*(Added by design specs stage — delta on the release flow.)*

```mermaid
flowchart TD
    A[Run the check before tagging] --> B[Read main and collect independent checks]
    B --> C[Print one report for the checked commit]
    C --> D{Any blocker or unanswered check?}
    D -- Yes --> E[Show fixes or reasons and exit 1]
    D -- No --> F[Exit 0 and leave the release steps to the owner]
```

Print `Ready` or `Not ready` first, with the version and full commit SHA if known. Print one list in three parts: **Ready**, **Blocking**, and **Couldn't check**, in that order. Print every row exactly once for a valid invocation. Within each part, use this fixed order. Print `None` for an empty part.

1. Main snapshot
2. Main protection
3. CI workflow
4. Release workflow
5. Version
6. Remote tag
7. Release record
8. Changelog
9. Full CI
10. mac-release environment
11. mac-publish environment
12. Signing secret names
13. Immutable releases
14. Version tag rules
15. Release trust pins
16. Previous release metadata
17. Previous release verification
18. Release notes history

A blocking line gives a fix; an unanswered line names the missing evidence or prerequisite. Prefix owner-only actions with `Owner:`. Use plain text with no raw GitHub or subprocess output. A successful CI line includes the run ID and attempt. Notes about an ignored local checkout difference or newer CI in progress do not add rows or change the result. Exit `0` only when every row is ready and `1` if any is blocking or couldn't check. Missing, extra, or invalid arguments print usage and exit `2` without requests.

### Example for 1.0.2

The changelog and candidate SHA come from the inspected main ref. The immutable setting and published release metadata come from the operator's 2026-12-31 observations. Lines marked `illustrative` show how the remaining rows can read where those observations do not establish the result. In particular, the example does not claim the 1.0.1 environment blocker persists. The labels are annotations for this example, not extra CLI states.

```text
Not ready: v1.0.2 on main at 0965a00d46afdb583a40c1e4f173b925c6737a80

Ready
- Main snapshot: main still points to the checked commit. (illustrative recheck)
- Main protection: main is protected. (illustrative)
- CI workflow: active. (illustrative)
- Release workflow: active. (illustrative)
- Version: 1.0.2 is newer than 1.0.1. (illustrative release-order check; 1.0.1 is the observed latest)
- Remote tag: v1.0.2 is unused. (illustrative)
- Release record: no conflicting draft or release for v1.0.2. (illustrative)
- mac-release environment: only main can deploy, with owner approval and no bypass. (illustrative)
- Signing secret names: all three required names are present in mac-release. (illustrative full list)
- Immutable releases: enabled.
- Release trust pins: required pins and the helper generation agree. (illustrative validation)
- Previous release metadata: v1.0.1 is immutable and lists Accomplice.dmg and update.json. (illustrative exact asset-set check)

Blocking
- Changelog: no approved 1.0.2 entry on main. Add a dated entry with release notes, get it onto main, and run full manual CI on the new commit.
- mac-publish environment: deployment policy allows more than main. Owner: restrict deployments to the main branch. (illustrative)

Couldn't check
- Full CI: no run evidence was recorded for this example; the check needs a completed manual attempt on the exact commit. (illustrative, not a claim of an API refusal)
- Version tag rules: two active tag rulesets were observed; their ref matches, rules and bypasses were not recorded. (illustrative incomplete evidence)
- Previous release verification: no verified local build of the verifier is available. Prepare the verifier for this SHA and rerun. (illustrative)
- Release notes history: blocked from checking by the missing changelog entry and unverified previous release. (illustrative dependency result)

The release workflow still checks the created tag, rehearses, signs, and verifies publication.
```

A ready report is a snapshot, not permission to publish. The footer describes future workflow gates, not unanswered checklist rows. The command must be able to exit `0` before the tag exists.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `tools/mac/release-check.mjs` — add the command, read-only GitHub client, check scheduling, verifier evidence read, and report.
- `tools/mac/release-check.test.mjs` — add fast offline fixtures. The existing `static-unit` group already runs `tools/mac/*.test.mjs`.
- `tools/mac/release-pipeline.mjs` — share read-only functions and allow injected readers where needed. Keep workflow calls, defaults, checks, and release actions unchanged.
- `tools/mac/release-notes.mjs` and `tools/mac/release-version.mjs` — reuse their exports; change them only if a shared function needs to be split or exported.
- `package.json` — add `release:check` through the existing Node tooling. No new dependency or lockfile change.
- `AGENTS.md` — add one line to run the check before starting a release.
- `context-agent/wiki/commands.md`, `context-agent/wiki/code-map.md`, and `context-agent/wiki/installed-mac.md` — record the command, shared code, read access, separate verifier preparation, and pre-tag release steps.

### Changes

*(Added by tech specs stage — delta on the release workflow.)*

#### Baseline and shared checks

Code facts were checked against local `origin/main` at `0965a00d46afdb583a40c1e4f173b925c6737a80`, which matches the authoring checkout. Its changelog stops at 1.0.1. The operator confirmed `enabled: true` on the immutable releases endpoint, named secrets at the `mac-release` scope, two active tag rulesets, and immutable v1.0.1 with the expected named assets on 2026-12-31. No live requests were made during authoring. Ruleset names and active status do not establish protection.

Keep `qualify`, `basis`, and the release workflow unchanged in behavior. Share the individual checks used by `basis` rather than calling it and stopping at its first failure. Share release ordering, trust validation, `published` and tag binding, signed history and omission checks, and the staged-draft predicate. Reuse `requireCI`, `requireProtectedEnvironment`, and the version and notes helpers. Separate reads from validation where necessary. Preserve workflow errors, local tag checks, attempt rechecks, and fail-closed behavior. Do not invoke workflow phases or write-capable paths from the check.

#### Candidate commit, version, and release record

- Accept one unprefixed canonical stable `MAJOR.MINOR.PATCH` with a positive major. Use `releaseVersion` with an explicit input and the stricter stable parser and numeric comparison in `release-notes.mjs`. The tag is `v` plus the accepted number.
- Read `GET /repos/{repo}/branches/main` for the repository already fixed by the pipeline. Use its full SHA for the entire report. Read the committed changelog, trust file, and helper generation marker through the contents API at that SHA, not from the working tree. Validate their type, encoding, and size. The initial branch read also supplies the separate Main protection row: confirmed unprotected blocks with an owner fix; an unreadable field is couldn't check.
- A behind, ahead, detached, or dirty checkout does not select another commit. Note a different local HEAD or dirty checkout without printing paths. Read local status without optional Git locks or filesystem monitors; a failed local status read only prevents the notice. Do not fetch into the checkout, move branches, refresh the index, or edit files. Re-read remote `main` before reporting. If it moved, Main snapshot is blocking and asks for a rerun. An unreadable recheck is couldn't check. Keep all gathered results labeled with the original SHA.
- Use the shared paginated release order. Exclude drafts and prereleases from stable ordering, reject malformed or duplicate stable versions, and require `/releases/latest` to match the highest stable release. The candidate must be newer. If the complete stable list is empty and corroborates the latest-release 404, only `1.0.0` passes. Do not infer the first-release case from a failed read.
- Check the exact candidate tag in the remote refs. An existing tag is blocking even if it points to this SHA. Use a complete successful matching-refs read to prove absence when a direct ref read returns 404. A longer tag with the same prefix is not an exact match. Ask the owner to review an occupied tag or choose a new version; never suggest moving or deleting it.
- For Release record, look for the candidate tag in the complete releases list with draft visibility. No matching record is ready only when the read includes drafts. A publication, prerelease, unrelated draft, or staging marker for this tag and a different commit is blocking. Next step: `Owner: review the conflicting release record or choose an unused version.` A single draft whose marker exactly matches this tag and SHA makes the Release record row **Ready**: `Matching staged draft; the release workflow can replace it after rechecking.` If the Remote tag row is ready, that draft does not stop the operator from following the normal owner-led steps. If the tag is occupied, Remote tag still blocks and the overall result is not ready. Multiple matching records block as a conflict. If a matching draft cannot be tied to the candidate because the SHA is unreadable, report couldn't check. Public stable version checks do not depend on draft visibility.

#### Find full CI without a run ID

Read `ci.yml` runs filtered by `branch=main`, `event=workflow_dispatch`, and `head_sha=<SHA>`. Follow pagination and check the returned workflow, repository, branch, event, and SHA. Pick the eligible run with the highest run number whose current attempt is completed; do not pick by success. Read that run and its paginated exact-attempt jobs. Call `requireCI`, then re-read the run and apply the same check to rule out an attempt change. Leave the existing job and step rules to `requireCI`: `Common checks`, `macOS native checks`, and the required native steps must actually pass. Push and scheduled runs do not count.

| Evidence | Result and next step |
| --- | --- |
| No completed matching manual run; one is queued or running | Blocking. Wait for full CI on this SHA to finish and rerun the check. |
| No matching manual run, including when only automatic CI ran | Blocking. Ask an operator with Actions access to start full **CI** manually on `main` for this SHA, not the release workflow. |
| Latest finished manual run failed, was canceled, or skipped required work | Blocking. Fix the cause and run full manual CI again on the candidate SHA. If a newer run is already going, wait for it first. Never fall back to an older green run. |
| Latest finished manual run passes; a newer matching run is still going | Ready on the verified finished attempt. Note that the newer run was not used. |
| Failed read, incomplete pages, unreadable fields, or attempt changes during verification | Couldn't check. Say whether to retry or use access that can read Actions runs and jobs. |

#### Repository settings, protection, and signing names

- Check that the configured CI and release workflows are each active, in their own rows. A confirmed disabled workflow blocks and asks the owner to restore the existing configuration.
- Check `mac-release` and `mac-publish` independently. Read each environment and its deployment branch policies, then use `requireProtectedEnvironment`. Require the existing single owner reviewer, no admin bypass, and only the `main` branch, not a tag named `main`. Class a detail 404 as missing only if a successful, complete environment list for the same repo and credential confirms absence. A detail 404 for a listed environment, an uncorroborated 404, or unreadable policies are couldn't check. A confirmed missing environment or readable policy mismatch blocks and gives an owner fix.
- Read the paginated names list at `/repos/{repo}/environments/mac-release/secrets`. Require `MAC_SIGNING_P12`, `MAC_SIGNING_PASSWORD`, and `TAURI_SIGNING_PRIVATE_KEY`; `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is optional. Do not fall back to repo secrets or require any secret in `mac-publish`. Read the names even if the `mac-release` policy is wrong. If the environment is confirmed absent, the Signing secret names row says it couldn't check because the environment is missing. A complete list missing a required name blocks and tells the owner to set that name in `mac-release` outside the command. Never request individual secret resources or read local signing variables.
- Read `GET /repos/{repo}/immutable-releases`. Boolean `enabled: true` passes; `false` blocks and asks the owner to enable it. Unsupported, denied, or unreadable answers are couldn't check. Do not infer this setting from an immutable release. Keep the dispatch checkbox and `requireImmutableSetup` unchanged: the workflow token cannot read the setting directly.
- Read the paginated ruleset list, including inherited rules, then the details of applicable active tag rulesets. Check included and excluded refs against the full proposed `refs/tags/v…`. Require effective creation limited to admins, with a verified admin path to create the tag, and effective update and deletion protection without bypass. Multiple applicable rulesets can supply the requirements. Evaluate the GitHub patterns used by the configured rules, including exclusions. A rule name, active status, branch rule, omitted bypass list, or unrecognized bypass actor is not proof. Report couldn't check when matching, details, or bypass visibility cannot be established. Confirmed weak or missing protection blocks and names the restriction the owner needs to restore.

#### GitHub read access

Use an already-provisioned credential supplied to the process as `GH_TOKEN` through the operator's approved environment injection. Do not ask the operator to print it, paste it into a command, store it in the repo, or obtain it through `gh auth` or a Keychain. An existing `gh` login by itself does not supply a credential to this command. All requests remain GET even when a response requires a principal with higher privileges to see it. Use the following access guidance in the release steps:

| Rows | Access needed for a complete answer |
| --- | --- |
| Main snapshot, main protection, remote tag, committed inputs, stable releases and public assets | Read the public repository, refs, contents and releases. Public reads can normally answer these. |
| CI workflow, release workflow, full CI | Read Actions workflows, runs, and attempt jobs. Use Actions read if GitHub does not return the evidence publicly. |
| Release record | Read repository contents and releases as an authenticated principal with push access and draft visibility. Public release listings do not prove a draft is absent. |
| mac-release and mac-publish environments | Read environment protection settings and deployment branch policies. The credential needs access to both reads; use repository Administration read for the environment and Deployments read for the policies when required. |
| Signing secret names | Read Environment secrets metadata for `mac-release` (Environments read), not secret values. |
| Immutable releases | Repository Administration read. |
| Version tag rules | Read repository and inherited ruleset details with bypass visibility. GitHub only returns bypass actors to callers who can edit the relevant ruleset; a token that merely lists rulesets may not suffice. |

Without `GH_TOKEN`, print `No GitHub credential supplied. Checking public information only. Rerun with GH_TOKEN supplied by your approved environment setup.` Still check public information. Mark Release record, both protected environment rows, Signing secret names, Immutable releases, and Version tag rules couldn't check without authenticated evidence; do not treat a public listing as proof for these rows. Actions rows can pass if public evidence is complete. Exit `1` even if every public check passes. With an insufficient credential, name the missing access on the affected rows. Do not modify permissions or recommend weakening protection.

Use a GET-only transport fixed to the GitHub API host and the pipeline's download allowlists. Keep credentials out of asset downloads, subprocess arguments and environments, output, and logs. Preserve HTTP status and validate each field a check consumes. A 401, 403, rate limit, timeout, malformed reply or ambiguous 404 is couldn't check; prove absence with an authorized complete list or equivalent positive evidence. Never print raw requests, responses, or exception dumps.

#### Changelog, trust, and previous release

- Reuse `changelog` and `section` for the checked commit's dated, approved candidate notes. A confirmed missing or invalid entry blocks even if other reads fail. Use shared `withHistory` for the separate Release notes history row: it checks retained published notes and applies the existing history bounds. Do not let broken candidate notes prevent predecessor verification.
- Use the pipeline's trust loader and new-release Node CDHash requirement on the committed `tools/mac/release-trust.json`. Check the required updater key, signing leaf, bundled Node CDHash, helper HTTPS URL, SHA-256 and helper generation. Compare the generation with the committed marker using the existing generation rules. Missing or invalid committed inputs block; ask the owner to review any pin change. Do not print pins. This check does not prove that the real signing credentials or a future build match them. The verifier exercises the updater key when it checks the signed predecessor.
- Previous release metadata checks latest-release agreement, immutability, and the exact asset set `update.json` and `Accomplice.dmg`, without needing a verifier. Previous release verification reuses `published(..., true)` and the predecessor checks from `basis`. Check the signed manifest, release/tag/commit binding, release body against signed notes, signed version history and omission boundary, and DMG length, hash, and signature. Peel the predecessor tag remotely, including annotated tags, to compare it to the signed commit. The workflow still also checks its local peeled tag. Confirmed mismatches or rejection by a verified local verifier block. An unreadable listed asset is couldn't check unless trusted evidence proves it absent or wrong. Tell the owner to investigate the existing immutable release; do not suggest rewriting it or falling back to the seed.
- If complete release reads confirm a first release, Previous release metadata is ready with `No published predecessor`. In Previous release verification, check the pinned seed instead: reuse the bounded download, same-origin redirects and digest comparison from the pipeline. Unavailable seed bytes are couldn't check unless absence is confirmed; a digest mismatch blocks. Never use the seed because a published predecessor is missing, inaccessible, or mismatched. The seed byte check does not replace hosted signature checks.

#### Verify the verifier before using it

Do not accept a binary just because it exists, runs, or has a recent timestamp. For the previous-release byte check, read the verifier and its build record from a private, operator-prepared directory outside the repository, supplied as `ACCOMPLICE_RELEASE_VERIFIER_DIR`. The fixed relative paths are `target/debug/accomplice-release-feed` and `build.json`. The record is local build evidence, not a public attestation; trust only a directory prepared by the operator, never a downloaded or CI artifact. Reject symlinked files or non-regular files, and keep the directory private to its owner.

Document a separate preparation recipe in `installed-mac.md`. In a trusted, clean development checkout already at the checked SHA, use a fresh private directory and build only the read-only package from `apps/mac/src-tauri` with `CARGO_TARGET_DIR` set to that directory's `target` path and `cargo build --locked -p accomplice-release-feed`. The recipe checks HEAD and cleanliness before and after the build and writes `build.json` only after a successful build with unchanged inputs. It records JSON fields `commit` (the full checkout SHA) and `sha256` (the digest of the resulting executable). It uses the repository's pinned Rust toolchain and the committed lockfile, does not start or build the app, and must not access signing material or a Keychain. The recipe is an operator setup step, not a new script, package command, or part of `release:check`.

Before executing the verifier, require a valid record whose commit exactly equals the checked SHA and whose digest matches the executable. Hash and execute the same bytes: use a private scratch copy and verify its digest before invoking it. A missing directory, stale commit record, replaced binary, bad record, or unusable executable makes Previous release verification couldn't check. Say to prepare a fresh verifier for the checked SHA. Do not execute an unverified binary or start the asset downloads for this row. A changed main SHA needs fresh build evidence even if the verifier source did not change. The release workflow keeps its own build and verifier path unchanged.

#### Dependencies, bounds, and steps that stay in the workflow

Start every independent check. Version, Release record and Previous release metadata use release reads, but Remote tag does not. Changelog and Release trust pins need the main SHA and their own files. Full CI needs the SHA, not the changelog. Environment protection, signing names, immutable releases and tag rules can be checked even if CI or the predecessor fails; tag rules need the requested tag, not the SHA. Previous release verification needs predecessor metadata, trust and a verified local executable, or confirmed first-release status and trust for the seed. Release notes history needs candidate notes and verified predecessor history, or confirmed first-release status. When a row cannot run, list it as couldn't check and name the prerequisite that failed. Where a row has several prerequisites, report each known reason, not just the first one.

Put the trust copy, verifier copy, and downloads in a fresh private temp directory outside the repo. Remove it on success, failure and handled interruption. Do not cache assets. Download at most one manifest (96 KiB) and one DMG (its verified signed length, at most 2 GiB). The first-release path instead downloads at most one seed (16 MiB). Retain the pipeline's redirect rules and 240-second limit per download. Aim for metadata in under 30 seconds on a healthy connection; allow a few minutes for the DMG and verification. Bound requests, pagination and subprocesses, and stop at a ten-minute overall deadline. Mark any unfinished row couldn't check and name the timeout. These are budgets, not measured results. Print the DMG size once the signed length is known.

Keep the release-only checks in the workflow: tag revalidation after creation, same-attempt evidence and approvals, hosted arm64 availability and disposable rehearsal, mounted predecessor app and helper verification, real credentials and signing identity, actual signed Node CDHash, signed candidate verification, draft readback, promotion, and final immutable publication. The command does not mount or open a DMG, run a downloaded helper, or start any workflow. A VM update trial is out of scope.

#### Verification and operator handoff

Use Node fixtures with made-up GitHub responses, injected Git and verifier results, and a controlled clock for timeouts. Cover the entry point and shared checks. Use the existing `static-unit` group; add no live requests, Rust builds, sleeps, or app dependencies. Preserve the existing workflow tests and add parity cases for the shared checks without running workflow phases. During implementation, run `pnpm verify` only in a setup that respects the safety rules. Record any checks that could not run and why. No tests or live repository requests were made during authoring.

The operator alone runs `pnpm release:check 1.0.2` against the real repository. If the changelog entry is still absent, expect `Not ready` and that blocker. Record what else the command actually found, not what used to be wrong. The normal release steps put the command after notes and full manual CI, before tag creation. After a fix lands on main, use fresh verifier evidence, run full manual CI on the new SHA, and rerun the check. Use the reported SHA and CI run ID in the existing owner-led release steps only after reviewing the result.

## Task list

*(Added by task decomposition stage. This is planning output, not authorization to implement or release.)*

- [ ] **Story: Check the right commit and GitHub prerequisites**
  - [ ] **Task: Add the read-only command and select the main snapshot**
    - **Description**: Add the pnpm entry, stable version input, GET-only client, pinned main snapshot, and fixed report rows.
    - **Acceptance criteria**:
      - [ ] Invalid input makes no requests. Ahead, behind, detached, and dirty fixtures still check remote main without changing local refs, files or the index.
      - [ ] Missing and moving main, mixed findings, timed-out dependencies, and an all-ready fixture print every row exactly once in the specified order within its part and produce the specified exits.
      - [ ] Every request is GET. Output and children receive no credential sentinel, raw reply, or secret value. No credential-store lookup or individual secret request occurs.
    - **Dependencies**: None
  - [ ] **Task: Find and verify the full manual CI attempt**
    - **Description**: Read paginated runs and exact-attempt jobs, reuse `requireCI`, and check the attempt again before reporting it.
    - **Acceptance criteria**:
      - [ ] The automatic-only fixture reports missing manual CI and still attempts every independent check.
      - [ ] Pending, absent, failed, skipped, wrong-SHA, and changed-attempt fixtures do not pass. A newer failed completed manual run cannot fall back to an older green run.
    - **Dependencies**: Task: Add the read-only command and select the main snapshot
  - [ ] **Task: Check protections and signing secret names**
    - **Description**: Read workflow status, both environment policies, signing names, the immutable setting, and ruleset details. Preserve the workflow's existing reads and validators.
    - **Acceptance criteria**:
      - [ ] A confirmed missing `mac-publish` is blocking with an owner fix and every other independent check still runs. A masked 404, refusal, timeout or malformed reply is couldn't check and exits nonzero.
      - [ ] Fixtures cover policy mismatch, missing required names, absent optional password, immutable true/false/unreadable, and tag rules with exclusions, inactive rules, bypasses and hidden details.
      - [ ] With no credential and otherwise-ready public evidence, the command prints the specified access notice, still runs the public checks, marks the six named authenticated rows couldn't check, and exits `1`.
    - **Dependencies**: Task: Add the read-only command and select the main snapshot
- [ ] **Story: Check release inputs and the published predecessor**
  - [ ] **Task: Share release order, notes, and trust checks**
    - **Description**: Share the small checks used by `basis` for version order, exact remote tag, release conflicts, notes, and committed trust pins without changing workflow gates.
    - **Acceptance criteria**:
      - [ ] Fixtures cover first release, latest/order disagreement, equal or older version, occupied tag, and missing, draft or invalid notes.
      - [ ] An exact-marker draft with an unused tag is ready on Release record; the same tag with a different-SHA marker blocks. An exact-marker draft with an occupied tag leaves Remote tag blocking. Unrelated records still block.
      - [ ] Bad pins and missing notes get their own blockers without hiding unrelated results. The workflow file, gates, and behavior stay unchanged.
    - **Dependencies**: Task: Add the read-only command and select the main snapshot
  - [ ] **Task: Verify the predecessor or first-release seed**
    - **Description**: Validate local verifier build evidence before calling the shared published checks. Keep metadata, byte verification and candidate history separately reportable.
    - **Acceptance criteria**:
      - [ ] Missing build evidence, a stale binary with an older recorded SHA, and a replaced binary with a mismatched digest all report couldn't check without executing the binary or hiding metadata. A matching build record permits the verification fixture to run.
      - [ ] Fake assets cover tag peeling, immutable status, asset names, manifest and DMG rejection, signed notes and omission boundary, and changed published notes. Only a confirmed first release uses the seed path.
      - [ ] Redirect, size, deadline, and interruption fixtures demonstrate bounded reads and scratch cleanup without invoking signing, mounting, or app tooling.
    - **Dependencies**: Task: Share release order, notes, and trust checks
- [ ] **Story: Make the check part of the release instructions**
  - [ ] **Task: Document the pre-tag step and verify its handoff**
    - **Description**: Add the AGENTS line and update the commands wiki, code map, and installed-Mac release steps. Document access, the separate fresh verifier recipe, transfer size, and the gates that stay in the workflow.
    - **Acceptance criteria**:
      - [ ] Fixtures run in existing `static-unit` discovery without live requests, builds, sleeps, or an installed-app dependency. Verification notes distinguish run checks from unrun checks.
      - [ ] The operator's 1.0.2 check gives concrete reasons for not being ready if the changelog entry remains absent. Neither the check nor its verification creates a tag, changes GitHub, or starts a workflow.
    - **Dependencies**: Task: Find and verify the full manual CI attempt; Task: Check protections and signing secret names; Task: Verify the predecessor or first-release seed
