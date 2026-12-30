---
created: 2026-12-29
last_updated: 2026-12-30
status: approved
issue: 72
specced_by: autocatalyst
---
# Enhancement: Publish releases and update the Mac app from inside the app

**Size:** Medium. The narrowed #72 fits one implementation run **after #259 merges** and the handoff is confirmed. Publication and signed notes can be tested before connecting the toolbar. Do not split the issue again.

| Area | Patch or replacement |
| --- | --- |
| Release | Extend the Mac packager and exact helper reuse. Add owner-triggered signing, publication, and a changelog. Keep the existing PR Mac runner. |
| Update UI | Add the approved toolbar button and Popover instead of the shell notice proposed in the earlier draft. No separate Settings offer. |
| Installation | Add verified staging and call #259. Do not replace its installer, recovery paths, or full-window states. |

**Scope:** The rewritten #72 is the contract. #259 owns clean shutdown, checked copies, one-step replacement, running-copy reconciliation, the release floor, versioned health, both ways back, and full-window updating and failure states. This spec adds no service or database migration. A separate Gatekeeper launch prompt on the script-installed public bootstrap is not a Keychain or Login Items prompt and is not part of the in-app acceptance test. No new approval is acceptable on the first in-app update.

## HARD LIMITS, FOR EVERY AGENT IN THIS RUN, IN EVERY STEP

- NEVER touch the owner's installed app or anything it uses: `/Applications/Accomplice.app`, the `com.accomplice.service.installed` job, `~/Library/Application Support/Accomplice*`, `~/Library/Logs/Accomplice`, `~/accomplice-app`, `~/accomplice-installed`, port 43127, the real login Keychain, or login items. Not even to read them. The owner is using this app now.
- Never run `installed.sh`, `spare-account.sh`, `switch.sh`, the signing script, `smoke-keychain.mjs` or the host packaging probe on this Mac outside the fake-Mac tests that already exist.
- Do not create releases, tags, secrets, certificates, signing keys or GitHub environments. Those are the owner's steps. List each one in the spec, with what it's for and roughly how long it takes. Tests use throwaway keys they generate themselves.
- Tests use made-up data, a throwaway Keychain, a throwaway home folder and random ports. No model calls and no Slack calls.

**Review gate:** Stop at `spec.human_review`. The pending live-save fix is a prerequisite for #259's shutdown work, not work for #72. Recheck against merged #259 before implementation and owner rollout. The inspected checkout is `e1226030990e97f457fbb7a2074d926d0207f7fa`; #259's interface below is a dependency to confirm, not an implemented API. No tests ran during authoring.

## Parent feature

[Self-signed Mac install](feature-self-signed-mac-install.md) and [installed Mac start, credentials, and repeat updates](enhancement-installed-mac-start-credentials-and-repeat-updates.md) package the app and service together and preserve credentials across script updates. [#259](https://github.com/markdstafford/accomplice/issues/259) is the blocking safe-update dependency. The existing wrong-copy check (#255) is prior art for that dependency.

## What

The owner publishes a numbered release when it is ready. The installed app shows **Update** when it finds a newer release. The panel tells the user what changed since the installed version, even when they skipped a release. **Restart to update** hands the verified update to #259 and reopens Accomplice from Applications. If nothing changed after a failed attempt, the user can keep working and retry later.

## Why

Updating should not require Terminal or another round of approvals. Release notes should tell the user what's new before they choose to restart, without making them look up versions they skipped.

## User stories

- The owner can approve user-facing notes and publish a tested version by tag without publishing every merge.
- The user can see what changed since their installed version and defer without losing the offer.
- The user can restart into the new version with views, connections, and settings intact.
- The user can keep working and retry if an update failed without changing the installation.

**Out of scope:** Unattended installation or release-on-merge; #259 internals or recovery UI; Developer ID, notarization and first-install Gatekeeper (#73); shared installs and automatic reconciliation after Finder replacement. Support one user's Apple silicon Mac, with Accomplice in Applications and the existing minimum macOS version.

## Design changes

```mermaid
flowchart TD
    A[Open installed Accomplice] --> B{Verified newer release?}
    B -- No or check failed --> C[Keep working]
    B -- Yes --> D[Update in toolbar]
    D --> E[Open release notes panel]
    E -- Not now --> D
    E -- Restart to update --> F[Download and verify while app stays usable]
    F -- Verified and staged --> G[Hand off to 259]
    F -- Nothing changed --> H[Update failed panel]
    G -- Confirmed unchanged and usable --> H
    G -- Any other outcome --> I[259 owns window state or reopens app]
    H -- Try again --> F
    H -- Not now --> J[Keep Update failed in toolbar]
```

- **Toolbar:** Place the labeled **Update** button immediately left of Triage in the shell actions slot. Use calm accent text and a download icon. Do not show it without a verified newer offer. Do not change Triage or remount the list. Discovering an offer does not open the panel or move focus.
- **Panel:** Use the existing nonmodal `Popover`. Title: “Accomplice {version} is available”. Then the notes, then “Accomplice will close and reopen. It saves a copy of your data first.” Footer: **Full changelog** with an external-link icon on the left, **Not now** and **Restart to update** on the right. Full changelog opens the fixed GitHub releases page in the default browser. Notes are plain text, never HTML or links. Not now closes the panel; the button stays. Restart to update is consent; no second confirmation for the same offer.
- **Notes and sizing:** Compare with the version actually installed, not the last offer. Show the included newer releases newest first, under version and date. With only one, omit the version heading. If older notes are missing, say “Some earlier release notes aren’t included here.” Scroll only the notes region. Keep the title, restart explanation, and controls visible. Align text, dates and buttons to shared edges; wrap the footer groups at minimum width instead of clipping. Use shared spacing and styles. If a new shared Popover layout option is needed, add it in `@accomplice/ui`, the design lab, and `design-system.md` together.
- **Preparing:** Keep the list and other app actions usable. Show “Preparing update…” in the open panel and announce it accessibly. Do not start a second installation. Closing the panel does not cancel consent already given. When #259 accepts the stage, its full-window updating state takes over.
- **Unchanged failure:** Keep the list and its selection. The toolbar reads **Update failed**, in the error color with an alert icon. Open the panel once for the attempt, deferring until any other menu or dialog closes rather than taking focus from it. Title: “Accomplice wasn’t updated”. Explain the reason and next step, for example, “There isn’t enough space to save a copy of your data. Free up 4 GB, then try again.” End with “Nothing was changed. You’re still using {version}.” Actions: **Not now** and **Try again**. Closing does not clear the failure. Clear it when a retry starts, an update succeeds, or a newer verified offer replaces it. Retry cannot silently consent to a different release. Never use this panel when the old service is unusable, the result is unknown, or replacement changed the installation.
- Use plain US English and registered actions with no new default shortcut. Check keyboard navigation, announcements, focus return, light and dark, both densities, narrow windows, and reduced motion.

## Technical changes

### Affected files

| File or area | Purpose |
| --- | --- |
| New `CHANGELOG.md` | One reviewed source prevents GitHub and app notes drifting. |
| New `.github/workflows/release-mac.yml` and release helpers under `tools/mac/` | Put qualification, disposable rehearsal, protected signing and publication behind one manual entry point. Reuse `package.mjs`, `bundle-service.mjs` and `helper-continuity.mjs`. Provide a read-only local asset verifier so the owner cannot mistake a local image for the published bootstrap. |
| Reviewed release trust configuration | Pin updater public key, signing identity, and first helper URL/digest. Prevent a replaced seed or runtime-supplied trust root. These are public values, not secrets. |
| `.github/workflows/ci.yml`, Mac verify selection and fixtures | Require relevant fake-Mac tests to execute on macOS. Do not change `MACOS_RUNNER` or add a PR job. |
| Installed Tauri config and native updater under `apps/mac/src-tauri/` | Keep signature checks, asset URLs and privileged handoff out of the webview. Do not expose general file, opener, or shell capabilities. |
| `apps/mac/src/shell/mac-shell.tsx`, adjacent update panel/controller, and shared UI if needed | Insert the existing Popover before Triage without changing the list. |
| `context-agent/wiki/{installed-mac,installed-setup,code-map}.md` and implementation decisions | Document the release, notes, verified public bootstrap, normal in-app path and script fallback. Link to #259 for recovery. |

### Changes

#### Baseline and handoff to #259

The checkout has no changelog. App and service versions are `0.0.0` scaffolding. The packager takes `--installed-app`, copies the signed helper, and checks its code hash. The existing Mac job uses `MACOS_RUNNER` with a hosted default; the installed-script test selected on Linux skips there. The shell already has a toolbar actions slot immediately before Triage and the shared `Popover` is nonmodal. The installed script's `update` takes an optional image path and otherwise falls back to a local build. Its wiki distinguishes Gatekeeper launch approval from background approval. Follow [ADR-003](../adrs/adr-003-service-topology.md), [ADR-004](../adrs/adr-004-persistence.md), [ADR-010](../adrs/adr-010-client-stack.md) and [ADR-011](../adrs/adr-011-keychain-activation.md). Propose documenting the release trust boundary under ADR-010 after human approval; do not edit ADRs here.

**Required native interface from #259:** Pass a complete verified app as an opaque staging handle, expected currently installed identity, target version, and verified staged identity or digest. Use a private stage on the replacement volume accepted by #259. It rechecks stage and current identity at acceptance, takes ownership of the stage, and returns one attempt ID and typed outcomes with fixed reasons. Adapt the names to merged #259. Its lifecycle and full-window states are authoritative; #72 never issues service stop/start itself.

| Outcome | #72 behavior |
| --- | --- |
| Accepted or recovering | #259 owns staging and restart reconciliation. Do not clean up accepted staging or start another attempt. |
| Ready on expected new version | #259 confirms the running copy. Clear offer and failure using the new installed version. |
| Failed with `unchanged_and_usable` and fixed reason | #259 confirms original app/data and working old service. Show Update failed without resetting the list. Use typed details such as `requiredFreeBytes` for local copy. |
| Recovery needed, incomplete, or unknown | #259 owns status and next steps. No unchanged claim or retry while unresolved; loss of communication alone is not a result. |

Before the owner trial, confirm that merged #259 preserves the ability to pass the exact published disk image to the script and covers the legacy wrong-copy case in which the old job exits leaving a browse-preparation refusal file. Check interruption coverage and link to the documented recovery. Do not add file detection, clearing or another recovery path here. If the image argument changes, record its exact supported equivalent in the runbook; if no such entry exists, block the trial rather than falling back to a local image.

```mermaid
sequenceDiagram
    participant Owner
    participant CI as Release workflow
    participant Feed as GitHub release assets
    participant Mac as Native updater
    participant Safe as 259 handoff
    Owner->>CI: Dispatch qualified version tag
    CI->>CI: Rehearse on hosted Mac with disposable keys
    Owner->>CI: Approve protected signing after rehearsal
    CI->>Feed: Publish signed assets and reviewed notes
    Mac->>Feed: Read one signed manifest with note history
    Mac->>Mac: Offer newer version and await choice
    Mac->>Feed: Fetch archive for confirmed version
    Mac->>Safe: Hand over complete verified stage
    Safe-->>Mac: Typed outcome with fixed reason
```

#### Rechecked after #259 merged (main `a660f07`)

These points settle the "confirm against merged #259" conditions. **Where they differ from the rest of this spec, they win.** Build on the merged main.

**What #259 provides.** It has no native staging handle. Its safe path is `installed.sh update <image>`, driven by a coordinator that ships inside every signed app at `Contents/Resources/service/maintenance/tools/reingestion/`. The coordinator already takes an explicit disk image, verifies and stages the app, saves the data, exchanges the apps, reopens Accomplice and confirms the running copy. #72 starts that same coordinator. Do not write a second installer, and do not move its steps into the window.

**One download.** The signed disk image is also the update archive. Do not publish a separate archive. This removes archive extraction, its limits and its tests. The manifest binds the image's name, length and SHA-256, and carries its detached updater signature. Later releases take the predecessor's helper from its verified image.

**The adapter #72 adds:**

- **Start:** After consent, download the image into a private directory and verify it. Then start the coordinator from the canonical installed bundle as a detached process in its own session. Give it no terminal input, a fixed system `PATH` and private log output. It must survive the app quitting. Only the native process builds this command. The webview passes an offer ID.
- **Binding:** Pass the expected installed and candidate code hashes and the attempt ID. The coordinator refuses before its journal if either app differs. Existing Terminal use, without these values, keeps working.
- **Result:** The coordinator writes one small private result record per attempt: attempt ID, version, fixed reason, byte counts when space is short, and whether the old app and data are unchanged and ready. Write it atomically. Never parse printed text. Record `unchanged_and_usable` only for a refusal before the journal, or after an abort has confirmed that the old service is ready. If there is no record and the coordinator is gone, the result is unknown.

**Cases that Terminal handles by asking the owner to run a command.** A click must handle these without one:

1. **The exchange fails while the old app is still in Applications,** for example because macOS refuses it. Take the existing abort path in the same run. Do not leave the service stopped.
2. **An abort after the window has quit.** Reopen Accomplice, so that the user sees Update failed and not a closed app.
3. **A slow first start.** The coordinator stops waiting after 120 seconds and leaves the journal at `start`. When the new version is running and healthy, run the coordinator's existing `check` once to record completion. `check` never starts a job or exchanges anything.
4. **A pending journal from any earlier attempt.** Offer no update or retry until it is resolved. #259's window states own that case.

A crash or power loss part way through still uses #259's documented Terminal command.

**Building without the owner's setup.** The updater public key, the helper seed and the release environment do not exist yet. This change must build, pass CI and merge without them:

- With any trust value missing, the app makes no feed request and shows no Update button, and the release workflow stops in Qualify and says what is missing. Never put a placeholder or test key in shipped configuration.
- Tests supply disposable values through test-only configuration. A shipped build cannot take a trust value or feed address from the environment.
- `CHANGELOG.md` may hold a draft 1.0.0 section, marked as not approved. Qualify refuses a draft.

**Tests and time.** Extend #259's contained made-up-Mac suite. Do not build another one. Record times that depend on the runner, and don't assert them. Cover the four cases above, a coordinator that outlives its parent, a mismatched code hash, and Terminal use without the new values.

**Database:** no migration. If one proves necessary, stop and ask. The next free number is 0054.

**Only the owner's real update can prove** that macOS lets Accomplice, and not Terminal, replace the app without an App Management prompt. Say so in the runbook. Case 1 makes a refusal safe.

**Prerequisite:** the pause at `spec.human_review` is over. The owner approved the button, panel, notes, changelog link and failure design, and delegated this approval to the operator.

#### Versions, changelog and signed metadata

- **Versions:** Publish stable SemVer as `vMAJOR.MINOR.PATCH`, compared by numeric components. No prereleases or build metadata in the update stream. Reject noncanonical versions, duplicates and versions not higher than the latest published release. First GitHub release is **1.0.0** when #72 ships. Stamp one version into app, service and manifest from the exact tag and verify the DMG and archive agree. Confirm the published 1.0.0 can be installed above the real installation's authorized floor using #259. A conflict blocks rollout; do not silently raise the first public version or bypass the floor.
- **Changelog:** Use one `## <version> — YYYY-MM-DD` section per release, newest first, with short plain-text bullets in priority order. The drafting step lists PRs merged into main from the previous **published** commit to the candidate (from repository start for 1.0.0). Use their titles and descriptions, not raw commit titles or git-cliff. Omit internal-only changes. The owner edits and approves the section on main before qualifying and tagging. Reject missing, duplicate, invalid, empty or oversized sections. Generate both GitHub notes and signed current notes from this text. Escape GitHub Markdown so display matches, never interpret notes as markup or links in the app.
- **One signed feed asset:** Publish `update.json` at the repository's latest stable release asset endpoint. Its envelope holds encoded exact manifest bytes and detached Tauri signature. Verify the signature with the installed pin before parsing manifest fields. Use established Tauri signing and verification, not custom signing or the stock installer. The payload binds format, release version/tag and commit, `darwin-arm64`, minimum OS, helper digest, archive asset name/length/SHA-256/signature, expanded-size limit, notes, and **DMG asset name, byte length and SHA-256**. Compute the DMG digest after the final signed image is finished; sign it in the manifest before publication. The bootstrap verifier uses the same public pin and verified manifest, not a checksum pasted from unsigned release notes. Derive the archive URL from the fixed repo and signed tag and asset name; restrict redirects to expected GitHub release and asset hosts over HTTPS. No per-version metadata fetch or network key discovery.
- **History:** Include candidate notes and the contiguous tail of older **published** release sections, newest first, checked against authenticated predecessor history and the tagged changelog. Do not include failed tags or rewrite published notes. Limit each section to 4 KiB, history to 20 releases, decoded payload to 64 KiB and envelope to 96 KiB. Drop whole oldest sections rather than cut text. Sign `omittedThrough`, the highest omitted version, or null when complete; carry any prior omission boundary forward as needed. Show the missing-notes message when `installedVersion < omittedThrough`. Missing evidence inside the retained published range blocks publication. Test a jump from 1.0.0 to 1.0.2 that still shows published 1.0.1, and a failed unpublished tag that adds no notes.

#### Qualify, rehearse, sign and publish deliberately

Use `.github/workflows/release-mac.yml` with owner `workflow_dispatch` **on protected main**, taking an existing protected version tag and CI run ID. No merge, tag push, PR, `pull_request_target` or `workflow_run` trigger. Protect version tags against unauthorized creation, movement and deletion. Leave the existing PR Mac runner and configuration alone. The release workflow runs these jobs in order:

| Job | Gate and failure it prevents |
| --- | --- |
| **Qualify** — read-only | Resolve the peeled tag SHA, prove it reachable from protected main, and inspect the trusted `.github/workflows/ci.yml` manual run on `main`, in this repo, for that exact SHA. Require latest completed successful attempt with full Mac service, Rust, disposable package and required fixture tests actually executed. Reject PR SHA, skipped or zero-test groups, cached replacements for full integration, and static-only green. Validate version, notes and predecessor. Explain each failed gate. This existing CI evidence is separate from hosted release rehearsal. |
| **Hosted preflight** — clean GitHub-hosted arm64 Mac, no protected environment | Triggered by a successful Qualify job on **each** release dispatch for the exact tag SHA. Assert native arm64; use pinned tools, fixture bundles, a throwaway Mac signing identity and Tauri keypair generated on the runner, a temporary Keychain/home and fake feed. Exercise the same packaging and verification path for archive, manifest, DMG (including its signed digest), and seed and previous-release helper reuse. Verify final bytes independently. Use fake job/publisher state to exercise queued, canceled, failed and retried cases: missing success cannot unlock signing or publication, retry with current evidence is safe, a partial draft never becomes visible. These fixtures check gating, not actual GitHub capacity. No release secrets, protected environment, `contents: write`, or publishing calls. |
| **Build and sign** — separate clean GitHub-hosted arm64 Mac, protected environment | Cannot start or request approval unless Qualify and Hosted preflight succeeded for the **same tag, peeled SHA and workflow attempt**. Recheck these inputs. Build the exact qualified commit using locked dependencies and pinned tools; expose secrets only to reviewed signing steps, not dependency setup. Use the stable self-signed identity in a temporary Keychain and no PR inputs or caches. Clean up temporary private material on failure. No publishing permission. |
| **Publish** — only job with `contents: write` | Verify same-attempt qualification, preflight and build artifacts, recheck tag/SHA, ordering and predecessor, and independently check signatures, DMG digest and notes against the qualified inputs. Upload to a draft, redownload and verify, then publish atomically from the feed's perspective as the latest immutable stable release. Never publish incomplete assets or overwrite a published release. |

Pin action revisions and grant minimum permissions per job. The protected environment allows **the `main` branch only**, not tags or wildcards. Its secrets hold only the identity export/password and Tauri private key/optional passphrase. Require owner's separate approval, with no bypass; a one-owner repo may allow that owner to approve their own separate deployment. Approve only the named release workflow on protected main after checking run URL, tag, tested SHA and hosted preflight result. Review workflow edits on main. A PR editing workflows to name the environment uses a disallowed ref and cannot replace a workflow dispatched from main. GitHub's ref rule is not a filename allowlist; do not add another privileged trigger or execute PR-selected code in protected jobs. Keep private keys, exports and passwords out of logs, caches, artifacts and the repository; back up both keys offline.

Serialize publication without canceling a run in progress. If either hosted job has no runner, Actions shows it queued, or canceled if the queue expires. Wait, cancel, or rerun **all jobs** for the same tag once capacity returns; never fall back to `MACOS_RUNNER`, or reuse preflight evidence from an older attempt on a partial rerun. A failed release can also be skipped by choosing a higher version. No abandonment file or consecutive tag rule. A retry may replace only its own unpublished draft after revalidation. If the tag is already published with verified matching assets, report success without changing them; otherwise fail on a mismatch. Earlier failed drafts are neither feed entries nor published predecessors.

#### Keychain helper continuity

For 1.0.0, only the owner exports the exact signed `Contents/Resources/service/bin/keychain-helper` from the app already installed. Provide just that file at an owner-controlled HTTPS artifact URL. Pin URL, full SHA-256, signing leaf certificate identity and expected helper identifier/generation in reviewed configuration. Host packing cannot see the installed app; extend the existing reuse path to accept this verified standalone helper. Verify arm64, signature, certificate, generation and full digest. Do not rebuild or re-sign the helper. Upload no private keys, credential exports or data.

Later releases fetch the immediate **published** predecessor, not the preceding tag. Verify its signed manifest and archive, tag and commit. Extract the expected helper and compare full bytes to its signed digest and the original continuity pin; recheck the identifier, arm64 and signing identity. Independently compare the helper in the final archive and mounted image to the verified source. If a published predecessor or its assets are missing, inaccessible or altered, stop; do not fall back to the seed, skip that published predecessor, or reset credentials. Retain immutable published releases and assets. Also check the candidate helper against the installed helper before native handoff.

#### Discovery, staging and client state

Check on launch and every six hours while running. After sleep make one overdue check. Use bounded requests and one native single-flight operation. Validate pinned signature, strict shape, target and OS support, and strictly newer version before offering. Background check errors are quiet and do not remove a still-valid offer or interrupt the list. On consent or retry, revalidate the exact offer and current app identity. Refuse a changed asset under the same version. If the offer changed to a newer valid version, show that version and await consent; do not ask twice for the same offer.

Only after **Restart to update**, stream the bounded archive into private staging. Verify exact length, digest and signature before extracting. Reject unexpected roots, entries and escaping links, and enforce signed and local expansion limits. Verify the complete bundle signature and identity, app/service versions, arm64, required payload and helper. Hand off only once the app is completely staged at a location #259 accepts. #72 cleans up incomplete or rejected staging; #259 owns accepted staging. Pre-handoff download, signature, space and unsupported-bundle failures map fixed codes to plain next steps and keep the list usable. Never display raw errors. The webview uses a native offer ID and a distinct fixed action for the GitHub releases page, not arbitrary paths or URLs.

Keep one offer and one in-flight attempt. Distinguish **no offer** (no toolbar clutter), **available** (needs consent), **preparing** (no duplicate starts), **handed off** (#259 owns result), and **failed unchanged** (explain failure without resetting the list). To keep the failure label without repeating auto-open on reopening a window, store at most one versioned shell-local presentation record keyed by installed identity and exact offer, with fixed code, bounded numeric detail and whether the panel opened. It cannot authorize install or prove an outcome: show only when the corresponding offer and unchanged usable installation are reestablished with no unresolved handoff. Discard invalid or stale records. No new database table, background daemon, release cache or telemetry. Local logs use version, phase and fixed code, not release body, secrets or real paths.

#### Verification

**L** = existing Linux unit/browser CI; **M** = safe fake-Mac fixtures in the existing selected Mac CI job; **Q** = exact main full Mac qualification **plus** mandatory disposable Hosted preflight in the release workflow; **O** = owner in the normal account. Integration tests run only in CI. Select the fake-Mac script/handoff cases for relevant changes and manual full qualification on macOS; the Linux skip does not count. Fail qualification if required native tests were skipped or ran zero cases. Target less than one added minute on Linux and two minutes in an already selected Mac job, excluding setup. Rehearsal, real signing and publication never run on a PR; keep runner selection unchanged. No automated run touches the owner's installation, data, identity, Keychain or fixed resources.

| Issue acceptance criterion | Evidence |
| --- | --- |
| Deliberate version-tag release; no merge publication | Trigger policy fixtures and real owner approval. L/Q/O. |
| Higher SemVer; first release 1.0.0 | First-version gate, numeric comparison, retries and higher version after unpublished failure. L/Q/O. |
| Exact main commit passed full Mac tests | Reject wrong workflow/repo/ref/SHA/attempt and static-only, skipped or zero-test groups. L/Q. |
| Stable signed image, archive and manifest | Hosted preflight signs/reads back all three with disposable keys, verifies signed DMG digest, and proves via fake job/publish state that queue, cancellation and retries cannot publish partial assets or bypass the exact-attempt gate. Q. Actual publication O. |
| Protected keys, no PR access, offline backup | PR workflow-edit and ref fixtures; preflight has no secret environment or write grant. Owner audits protected setup and backups. L/Q/O. |
| Exact helper from installed seed or previous release | Verify seed and successor with disposable identities and reject wrong signer, changed helper, missing predecessor or tampered archive. Compare final archive/image bytes. M/Q; actual continuity O. |
| Dated plain-text section per release; missing section blocks | Changelog parser rejects missing, duplicate, oversized and invalid sections. L/Q. |
| Draft from merged PRs, edit and approve | Fixture uses last published commit rather than previous attempted tag; owner approves text. L/O. |
| Same notes in app and GitHub | Compare rendered text/order with signed text, including markup-like strings displayed as text. L/Q. |
| Launch and six-hour checks, no overlap, signatures and quiet failure | Fake clock/feed checks wake, concurrency, platform/OS, stale manifest, signatures and network errors. L/M. |
| Labeled Update before Triage only for newer release | Browser checks shell placement, old/equal/missing cases and no change to Triage. L. |
| Small panel, restart explanation, actions, no second confirmation | Browser copy and keyboard/focus checks; one attempt for explicit consent. L. |
| Notes since installed version, with single-release heading rule | Skip published 1.0.1; see it in 1.0.2 notes, exclude installed/older notes, and test single section. L. |
| Long notes scroll; title/actions stay; missing history stated | Narrow viewport and both sides of signed omission boundary. L. |
| Full changelog external-link icon and browser destination | Verify fixed URL and icon; hostile note content cannot open links. L/M. |
| Not now closes, leaves offer and changes nothing | No handoff on discover/defer; changed retry offer needs consent. L/M. |
| Whole verified candidate staged before #259 | Fake-Mac handoff receives only complete verified stages; none on bad download/signature. Check one typed accepted outcome. M/Q. |
| No new Keychain or Login Items approval | Disposable continuity is supporting evidence; real prompts and service provenance only O. |
| Unchanged failure retains list, failure label and once-open panel | Download and typed failure fixtures preserve selection and scroll, show icon/copy, and test dismissal, retry/success/newer-offer clear rules. Unknown/post-exchange outcomes make no unchanged claim. L/M. |
| Automated discovery, consent, successful install and failure without owner resources | Fake feed, throwaway home/Keychain, random ports and synthetic handoff; confirm native tests really execute. L/M/Q. |
| Normal-account script bootstrap and first migration-free in-app update | In fixtures, explicit verified image path wins over a local default; changed image fails before handoff. Owner installs the published 1.0.0 image and confirms the running version before offering the schema-identical successor. M/Q/O. |
| Release, notes, fallback and code map docs | Review exact qualification gates, image verification, script invocation and #259 recovery links against executed checks. Q/review. |

#### Owner setup and normal-account proof

These are owner actions, not permission for agents to perform them. Times are hands-on unless noted.

| Step | Purpose and estimate |
| --- | --- |
| Export the **existing** self-signed certificate and private key with a password; keep and verify an offline backup | Preserve the approved signing identity. 10–15 minutes once. Do not create a replacement certificate; stop if the original identity is unavailable. |
| Generate a Tauri updater keypair, back up private key/passphrase offline, and approve the public pin | Let the installed updater and bootstrap verifier authenticate assets. 5–10 minutes once. |
| Export just the exact installed signed helper; supply its artifact URL and approve the digest, generation and certificate pin | Let hosted signing carry existing approvals forward. 10–15 minutes once. |
| Protect main and version tags, create the main-only release environment, and configure named owner approval and immutable publication | Control when release signing can occur. 15–25 minutes once. |
| Create environment secrets for signing identity export/password and Tauri private key/optional passphrase | Provide keys only to the protected hosted signing job. 5–10 minutes once. |
| Draft notes, approve the changelog, run full main CI, create the tag, and dispatch release | Publish 1.0.0 first; repeat for a schema-identical successor. Review successful hosted preflight before approving signing. 10–20 minutes hands-on per release, plus full CI, hosted queue, rehearsal and build. Rerun all jobs or stop if capacity expires; do not sign on the PR Mac. |
| Review #259's way back; download **the published 1.0.0 disk image and its signed `update.json`** | This is the bootstrap, not a local rebuild. Use the reviewed offline verifier with the pinned public key: verify manifest signature, require `v1.0.0`, then match the real DMG file name, length and SHA-256 to the signed values. Stop on mismatch. Run `tools/reingestion/installed.sh update "/path/to/downloaded/Accomplice.dmg"` with the actual verified path (or the exact equivalent confirmed in merged #259). Do not omit the path or use the checkout's default image. Confirm Accomplice in Applications and the ready service both report 1.0.0. 15–30 minutes plus download/copy. |
| If Gatekeeper blocks the verified downloaded 1.0.0 copy from launching | Treat it as a distinct bootstrap launch check, not approval for credentials or background service. Only after verifying the asset and the exact app in Applications, the owner may choose the existing documented per-app **Open Anyway** path in System Settings → Privacy & Security. If provenance is unclear, the prompt differs, or Keychain/Login Items asks for approval, stop and follow #259 recovery. Do not disable Gatekeeper or remove quarantine. About 5 minutes if needed. |
| Choose **Restart to update** to the qualified schema-identical successor from the normal account | Prove the first in-app update of the actual published bootstrap. Check new version, correct app and running service from Applications, unchanged views/settings/connections, and no approval prompt. 10–15 minutes plus transfer/copy. An unexpected prompt on this in-app step is a failed acceptance check, not a workaround step. |

Only the normal-account trial can prove the owner's Keychain items and Login Items grants carry over, macOS permits the actual in-app replacement and launch without a prompt, the right installed copy runs, and real data and connections survive. Record sanitized outcomes and OS version. Fake-Mac tests and hosted rehearsal prove behavior with disposable resources, not real approval persistence or the owner's protected settings.

#### Alternatives and risks

The stock installer would bypass #259. Fetching every release's notes separately adds requests and makes omissions harder to explain; one signed bounded history is enough. Signing on the owner's PR runner makes helper access easier but shares a machine with PR code; use a clean hosted signer and pinned helper seed. Keep the hosted rehearsal mandatory for every release so the first use of real credentials is never also the first hosted packaging check for that commit. Keep real approval and installed-copy checks mandatory even when every fixture passes.

## Task list

- [ ] **Story: Publish a tested release with approved notes and the same signing identity**
  - [ ] **Task: Define versions, changelog and signed metadata**
    - **Description**: Stamp tag versions, parse `CHANGELOG.md`, render the same GitHub/app notes, and sign bounded history and both artifact identities.
    - **Acceptance criteria**:
      - [ ] Tests enforce first version 1.0.0, increasing numeric SemVer, required version/date/notes, matched release text, and the signed omission boundary.
      - [ ] The manifest binds the finished DMG name, size and SHA-256 as well as the update archive.
    - **Dependencies**: None.
  - [ ] **Task: Package signed assets with exact helper continuity**
    - **Description**: Add reviewed public trust inputs, verified seed/predecessor reuse, signing and independent asset verification, including the read-only published image verifier for the owner.
    - **Acceptance criteria**:
      - [ ] Disposable tests verify image/archive/manifest and exact helper bytes; missing or altered published predecessor fails closed.
      - [ ] The bootstrap verifier refuses a wrong tag, unsigned manifest or changed DMG and accepts only the signed matching image.
    - **Dependencies**: Task: Define versions, changelog and signed metadata.
  - [ ] **Task: Gate hosted release on qualification and rehearsal**
    - **Description**: Wire main-only manual Qualify, unprivileged Hosted preflight, protected Build and sign, and Publish. Keep the existing PR Mac runner.
    - **Acceptance criteria**:
      - [ ] Hosted preflight uses its own disposable keys with no protected environment or publication grant; signs and verifies the DMG, archive, manifest, and seed/successor helper continuity for the exact tag SHA.
      - [ ] PR and skipped/wrong CI cannot reach signing. Missing, queued, canceled, failed or previous-attempt preflight cannot unlock signing or publishing; a full same-tag retry is safe. No partial public assets.
    - **Dependencies**: Task: Package signed assets with exact helper continuity.
- [ ] **Story: Let the user review and choose an update**
  - [ ] **Task: Discover verified releases and stage after consent**
    - **Description**: Add the check timer and verifier, stage the complete app only after consent, and hand it to #259 with typed outcomes.
    - **Acceptance criteria**:
      - [ ] Fake feed and Mac tests prove nonoverlap, bad download/signature without stop, strict target checks, and exactly one accepted complete stage after consent.
      - [ ] Confirm merged #259's staging contract, explicit image-path bootstrap and known legacy wrong-copy recovery coverage. Do not add recovery logic here.
    - **Dependencies**: #259 merged with the verified-stage and typed-outcome contract; Task: Package signed assets with exact helper continuity.
  - [ ] **Task: Add the toolbar Update button and notes panel**
    - **Description**: Use the approved Popover before Triage with plain-text history, fixed external link and the confirmed unchanged-failure state.
    - **Acceptance criteria**:
      - [ ] Browser fixtures cover skipped-release notes, bounded scrolling, missing notes, keyboard use, consent and deferral.
      - [ ] Failure retains the list and opens once; retry, success and newer offer clear the label as specified. Unresolved handoff stays with #259.
    - **Dependencies**: Task: Discover verified releases and stage after consent.
  - [ ] **Task: Document setup and record normal-account acceptance**
    - **Description**: Document notes, release gates, keys and helper seed, queue/retry, published 1.0.0 image verification and explicit script install, Gatekeeper distinction, and #259 fallback. Update the wiki and code map.
    - **Acceptance criteria**:
      - [ ] Runbook requires matching signed DMG digest and explicit image path, confirms running 1.0.0, and distinguishes bootstrap-only launch approval from failed in-app acceptance.
      - [ ] Owner records a migration-free upgrade, correct Applications copy, no new prompts, and unchanged views, settings and connections. Report `pnpm verify` and CI results separately, with any unrun checks and reasons.
    - **Dependencies**: Task: Gate hosted release on qualification and rehearsal; Task: Add the toolbar Update button and notes panel.
