# Installed Mac app

## Packaging and the OS gate

Target: native Apple silicon, macOS 14.0 (Sonoma). The owner approved this floor because
the locked native payloads require it. See [installed Mac minimum](../decisions/installed-macos-minimum.md).
The unsigned bundle audit found these Mach-O deployment minimums on arm64:

| Payload | Locked input | Actual minimum |
| --- | --- | --- |
| Node.js | `.node-version` 26.13.1, upstream darwin-arm64 binary | 13.5 |
| sqlite-vec | 0.1.6 darwin-arm64 loadable | 14.0 |
| node-llama-cpp Metal | 3.22.3 darwin-arm64 addon and libraries | 14.0 |

The gate also checks the Tauri executable, better-sqlite3, and the Keychain helper.
Better-sqlite3 and the helper are built at 14.0. The audit accepts an arm64 fixture
linked for 14.0 and rejects one linked for 15.0. Do not rewrite Mach-O headers to
lower the claim.

Use the official arm64 Node distribution with its matching headers and npm-managed node-gyp; a
version match alone is not verification. Verify the upstream archive against Node's signed
release checksums before updating the binary digest in `tools/mac/node-darwin-arm64.json`.
Install frozen pnpm dependencies and the pinned Tauri CLI as in [commands](commands.md).

```sh
pnpm install --frozen-lockfile
pnpm nx run service:bundle
pnpm nx run mac:package
```

`service:bundle` caches only `tools/service/dist/service`: it stages the locked runtime
closure with relative internal symlinks and builds the helper and better-sqlite3 against the
pinned toolchain. The cache key includes platform/architecture, actual runtime and ABI,
binary digest, lockfile, emitted inputs, compiler, SDK and deployment target. The independent
Mach-O inventory checks arm64, deployment versions and library paths before assembly.
`mac:package` builds the Tauri `installed` feature, inserts the service and plist, signs
inside out, and verifies the mounted image. Signing and the disk image are never cached.
`mac:bundle` still builds the development transport, not the installed supervisor.
For a workspace package the bundle takes `dist/` plus whatever else its `package.json`
lists in `files` (the Slack package's `manifest/`). A runtime asset beside `dist/` that is
not listed there is not shipped, and the packaged service fails at startup with `ENOENT`.
The bundle trims tests, fixtures, examples and coverage folders by name from third-party
packages only. Our own compiled files are trimmed by suffix alone, so a source file may be
called `coverage.ts` or `fixtures.ts`.
The packaging tools must not discard a command's stderr: `ci-package.sh`, `signCode` and the
smoke test each failed silently on first run (a 66-character certificate CN; a
`--requirements` value without the `=` that marks inline text; the missing manifest). Helper
continuity checks are the exception: they report fixed messages without paths or identities.
The Linux fixtures cover selection, staging and policy but not real signing or mounting.

### Bundled Node signature and publication gate

The self-signed identity binds the login item to Node's CodeDirectory hash,
not just to the leaf certificate. The release pin is the reviewed 1.0.0
arm64 CDHash in `tools/mac/release-trust.json`. Package Node with 4096-byte
pages everywhere except the disposable changed-pair trial. Inspect the mounted
image under the existing strict signature checks; preflight checks 4096 too,
but only protected signing compares the real pin.

For a deliberate pin change, first reproduce the old one on an isolated Mac:
use the reviewed upstream arm64 Node bytes, Node entitlements, exact executable
identifier and designated requirement, leaf certificate, hardened-runtime
flags, timestamp policy and the same Mach-O signature reservation. Record the
Node binary digest, CodeDirectory page size and hash, signing inputs and
reservation from the Mach-O load command before and after signing. Compare
the mounted candidate to the reviewed predecessor, then repeat with only the
intended change. Never learn a pin from a build. A leaf rotation also requires
independent app, updater and signed-helper trust review; changing the pin
does not authorize rotation.

The owner maintains `mac-release` and `mac-publish`: only main, owner review,
no bypass. Keep immutable releases and the existing P12/password and Tauri
signing key/password secrets; no new production secret or certificate is
needed. The owner approves the notes, protects the candidate tag, dispatches
the exact qualified commit and reviews the disposable VM results before
approving signing. The operator then downloads the seven-day artifact and
matches the SHA-256 of each file to the signing summary's run, attempt, tag
and commit. The owner approves **Publish** only on the report for those bytes.
Expired files or a fresh attempt require a new trial and approval.

### Verification

- On arm64 macOS 27.2, `service:bundle` staged Node 26.13.1 (ABI 147) and passed the
  14.0 audit. The next identical run reported `service:bundle [local cache]`.
  A second verified runtime distribution was not available for a runtime-pin rebuild test.
- A relocated copy of the stage, using its Node with no system Node on `PATH` and
  networking disabled by the smoke fixture, migrated SQLite, loaded sqlite-vec, and
  initialized the Metal backend without weights or runtime compilation. The sqlite-vec
  adapter requires a sibling platform package. The llama loader needs its release JSON
  even when source, build tooling, and downloads are excluded.
- This sandbox cannot produce disk images (`Device not configured` even with a
  synthetic input) or bind IPv4 loopback (`EPERM`). Do not retry packaging here
  or use checks on the staged app as evidence of a mounted signed image.
- Run the workflow's packaging group on the native arm64 runner with working Metal,
  disk-image mounts and IPv4 loopback. The workflow uses `macos-15` unless
  `MACOS_RUNNER` overrides it; it is set to the owner's Mac (see [commands](commands.md)). For the implementation PR, the selected
  **macOS native checks** job must pass before merge; its disposable signing,
  mounted-image signature verification, and authenticated service smoke are the
  packaging evidence. The operator reported the pre-#228 CI smoke passed on 2026-12-25.
  The changed signing lane has not been run in the implementation workspace. A pass on 15
  does not establish runtime support on Sonoma; check the oldest supported OS separately.

### #270 implementation verification

- On this isolated workspace, the focused release/signing suite passed (18
  tests, under one second on the measured run), as did the portable installed
  script load test, shell syntax checks, default Clippy, 42 native connection
  tests and 3 release-feed tests. The focused native rerun excluded the
  listener and disposable image tests after loopback and disk-image permission
  failures. No signed image was built.
- `pnpm verify --all` could not run static-unit or native-mac as groups:
  pnpm 12.23.0 could not open its store operation lock (`EPERM`). Browser and
  integration could not bind a disposable loopback port. The local runner does
  not run the protected packaging group. Focused fake-Mac transactions hit
  `sandbox-exec: sandbox_apply: Operation not permitted`; do not drop that
  confinement to run them. UI and service Vitest cases still need the
  workspace dependency setup.
- Hosted CI cost and the changed-pair, guarded restore, and exact signed
  candidate VM results are not measured yet. There is no extra PR job or
  test sleep; mounted Node inspection runs only in existing packaging.
- Human overview follow-up for approval: update the installed-service and
  release sections of `context-human/spec.md` to cover bounded post-swap
  registration repair, a recovery-only reboot guard, and the separate
  artifact-bound Publish gate. No human-owned document changed in this step.

**Build round 2:** The pinned offline Rust run passed 55 connection tests,
including 17 repair tests (0.46 s total test time, excluding compilation).
The repair fixture cuts each start and retirement effect before and after
delivery. It models RunAtLoad, the delayed retry after exit 78, approval
expiry and reboot, without invoking macOS registration. The existing
listener and disposable image tests were excluded. Rustfmt, default
Clippy (including tests), the installed-feature compile check, fixture
format and syntax checks, and the portable script-load test passed.
The optional installed-feature Clippy run with warnings denied stops on the
unchanged unused Keychain constants in `local_service_settings.rs`.

`pnpm verify --all` still could not run static-unit (including UI and service
Vitest) or native-mac because of the pnpm store-lock `EPERM`. Browser and
integration could not bind loopback. Packaging is gated to protected CI.
The focused fake-Mac transactions, including the new retirement archive
cut, were blocked at fixture setup by `sandbox-exec: sandbox_apply:
Operation not permitted`. Keep the sandbox; run these cases on CI.

**Launchd layout follow-up:** The pinned offline Rust run passed 57 connection
tests, including 19 repair tests (0.39 s excluding compilation), with the
macOS 27.2 observations as fixture input. The initial installed-component run
hit loopback `EPERM` in the real-listener test; the passing subset excludes
that test and the disposable image test. Rustfmt, test Clippy, the
installed-feature compile check, fixture syntax/format, and the portable
script-load test passed. The guarded restore fixture still could not enter
its sandbox. `pnpm verify --all` hit the same store-lock, loopback, and
protected-host limits above. No live registration or owner install was tested.

**Resume before the first baseline:** All three new regression tests failed
before the fix and passed after it. The pinned offline Rust run passed 60
connection tests, including all 22 repair tests (0.39 s total test time).
The subset still omits the loopback listener and disposable disk image.
The portable script-load test passed; the guarded restore fixture could not
start because `sandbox-exec` failed to apply its profile.
`pnpm verify --all` with the pinned tools remains blocked by the same store
lock (static-unit and native-mac), loopback (browser and integration), and
protected CI packaging prerequisites.

### #228 isolated verification

The old source plist flags broke the file-backed Worker fixture, and the old
package selector skipped the installed entry. With the new source plist, the
relocatable eval starts the file-backed fixture. Main's status mapping for
SMAppService result 3 did not reach its registration branch; the native fake
suite covers both unregistered results without calling SMAppService.

The `pnpm verify --only static-unit` group passed. The focused Node cases for
launch arguments, selection, continuity and import passed, as did the 32 Browse
preparation cases and the 15 connection tests in each Rust feature configuration.
The source-plist arguments also reached emitted installed boot in a relocated
scratch fixture, where a held boot exited before creating data or logs.
Objective-C production and disposable probe sources passed syntax checks only;
they were not executed here. Browser
verification could not bind IPv4 loopback in this workspace. Do not run the
combined integration or native-Mac groups here: the existing native smoke
includes a development invocation configured with the reserved installed port.
The changed packaging lane and real login-Keychain or GUI checks were not run.
The signing job logs probe duration for CI measurement; no Mac CI duration
for the changes is claimed here.

### Reviewer-only host probe (#79)

Do not run this in the owner's normal Mac account or where another verification is using
the same account. Prepare a disposable arm64 Mac account with no owner credentials or signing
identities, a writable private scratch directory, and the pinned Node. In one session of
up to 60 minutes, run:

```sh
node tools/mac/probe-host-packaging.mjs --disposable-account "$ABSOLUTE_PRIVATE_SCRATCH"
```

The probe uses a new certificate, keychain, fixture image and mount. It records changes to the
login and default keychains, search list and trust settings. It stops if creating the keychain
changes protected state. It sends hard kill only after confirming both probe-owned resources
are live and protected state is unchanged. The final JSON records leftovers before any
teardown. It does not enable host packaging.

Record a leftover, state change or safe-execution blocker on #79 and stop the experiment.
Only after recording it, confirm the reported mount belongs to the reported fixture image
with `hdiutil info`, detach that exact mount and delete the exact probe keychain if it remains:

```sh
/usr/bin/hdiutil detach "$PROBE_MOUNT"
/usr/bin/security delete-keychain "$PROBE_KEYCHAIN"
```

Use the paths from that invocation's evidence. Never detach another image or recursively
delete a live mount. Cleanup performed after the worker dies is not proof. If hard kill
unexpectedly leaves no resources, record the supporting mechanism before attempting the
remaining cases in the approved spec. Do not activate an unreviewed signing path.

## Owner signing and installation

In Keychain Access, use Certificate Assistant → Create a Certificate with a unique name,
**Self Signed Root** as the identity type and **Code Signing** as the certificate type. Keep
the private key with its certificate in the login Keychain. Trust it for Code Signing
on the build Mac if required. Export the identity as an encrypted `.p12` for offline
backup. Import that same identity (certificate **and** key) into the new build Mac's
login Keychain if moving build machines. Never commit the backup or use the owner's key in
PR CI.

For signed packaging, the app to preserve is an explicit, read-only `--installed-app <path>`
input. `--no-earlier-install` declares there is no earlier install; it is never an
implicit fallback. These options go to the package runner, not to the app.

A dedicated trusted build Keychain can be selected with `ACCOMPLICE_SIGN_KEYCHAIN`.
A configured invalid or ambiguous identity fails the build. With no identity, the output is
`tools/mac/dist/package/Accomplice-unsigned-for-distribution.dmg`, ad hoc only.
The owner-signed image is `tools/mac/dist/package/Accomplice.dmg`.
The CI-only signing step uses a one-run identity in a disposable Keychain instead. It creates
`$HOME/Library/Preferences` first: with the empty `HOME` that verification supplies, macOS 15.8
reports success for `security list-keychains -s` but saves nothing, and `codesign` then fails with
"The specified item could not be found in the keychain."
It rewrites and restores the runner's search list and detaches job-owned mounts on catchable
exit. A private `HOME` does not isolate that search-list change on a developer Mac.
The image smoke uses only the app's Node, relocates the app, and uses synthetic account paths
and credentials. It parses the shipped plist, substitutes only a scratch import target, checks
authenticated startup after a forced crash, and verifies a held exit before
opening resources. It checks the loader without model weights and never installs
an agent. The relocatable launch eval uses CommonJS and dynamic import; the
installed file-backed database worker gets its own explicit Node flags.
It also re-signs Node without each entitlement and expects macOS to block it. GitHub's Mac runners
disable System Integrity Protection, so macOS enforces neither limit there and the smoke logs that
it skipped this part. CI therefore no longer proves the entitlements are needed. Use a Mac with
protection enabled when changing them.

Stop the development agent first with `pnpm nx run service:uninstall-agent` from its
checkout. Drag Accomplice from the mounted image to Applications and open it there.
If macOS blocks the unnotarized app, use System Settings → Privacy & Security → Open Anyway.
This isn't background approval. If Accomplice asks separately, use **Open Login Items**
and enable the Accomplice background service. The app reconnects once it can authenticate.
A newly quarantined copy may need a separate launch approval even with the same signing
identity.

The installed app uses `com.accomplice.mac` and the GUI launch job
`com.accomplice.service.installed`. After login it uses the fixed IPv4 loopback origin
and the effective account's `~/Library/Application Support/Accomplice/`. The database,
account lock and model files are outside the app. Find private structured logs at
`~/Library/Logs/Accomplice/service.log`. Closing the window doesn't stop the service.

### Keychain

The installed helper has its own source, `packages/store/src/installed-keychain-helper.m`.
The development helper, `keychain-helper.m`, must keep compiling to the same program: saved
development items trust that exact program, so a code change locks the development app out of
its password and tokens. A fixture pins its source.

The installed helper maps logical names to `com.accomplice.service.installed.v<N>`
(bearer account `local-access`) and its `.slots` companion. It leaves development and
previous generations untouched. The only trusted application for installed items is
the helper. Reads disable interaction and explicitly open the effective account's
login Keychain. Only item absence permits creation; a concurrent creator is not
overwritten. Activation and retirement still use the private pipes and slot fence in
[keychain slot guard](../decisions/keychain-slot-guard.md).

The one signed executable is at `Contents/Resources/service/bin/keychain-helper`.
The store's staged helper entry is a relative link to that file. The window's
`connection_info` and maintenance readiness probe validate the contained helper
and read only its fixed bearer over a bounded private pipe. The Terminal script
uses the same fixed operation. The WebView has no generic helper command, managed
credential access or persistent bearer storage; another native program running as
the owner can still invoke the helper.

A matching valid earlier app supplies the exact signed helper bytes, even if a newer
compiler or SDK has already produced different bytes in staging. Packaging skips
re-signing those bytes and compares the CodeDirectory hash in the mounted image
before publication. The generation number and append-only source digest ledger live
in `tools/mac/`; PR verification compares that ledger against main. A different helper
policy, source or signing identity requires a fresh generation. An unverified or
incompatible earlier app stops packaging with a credential reset warning.
`--accept-credential-reset` allows a new helper only with a later known generation;
if the earlier generation is unknown, `--unused-helper-generation` must match the
checked-in generation that the owner declares unused. Do not fall back to or delete
old items to simulate continuity.

Only the workflow's existing disposable signing job may run `smoke-keychain.mjs`.
It compiles probes with its throwaway file embedded, exercises two window builds and
checks ACLs, and mounts a tiny fabricated image for exact-helper continuity. It
reports any negative ACL case the throwaway file did not enforce as an evidence gap.
Actual login-Keychain behavior is a spare-account check, not simulated by private
`HOME`. Never run the signing script or host packaging probe for #228 in this workspace.

## Manual replacement

The owner's daily steps, with a full data copy and a way back, are in
[set up the installed app](installed-setup.md). This section is what they are built on.

Run the exact stop command while the old app is still installed. The service stops without
unregistering. If the command fails, don't replace an app with an unverified stop; the
maintenance intent might already be held. Retry the stop command after correcting the issue.

```sh
"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service stop-for-replacement
```

Quit the old app and replace it at the same path with a build signed by the same identity.
The hold survives reboot. On an open client, **Background service paused for app replacement**
links to offline Settings, which copies the exact resume command below. Connection Retry
doesn't resume or register the held service.

```sh
"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service start-after-replacement
```

The command checks preparation and development conflict while held. If unregistered
it registers and rechecks before releasing the hold; failure or pending approval
leaves the hold in place. Enabled registration permits release, non-forcing start,
and an authenticated readiness wait. A start failure after release does not restore
the hold. The open app notices when the hold clears and reconnects.

## Remove or restore

In Settings → Background Service, choose **Remove background service** and confirm. If
removal is incomplete, retry it before deleting the app. After confirmed removal, quit
Accomplice and move `/Applications/Accomplice.app` to Trash. In Terminal, this fixed job
should be absent from your GUI domain:

```sh
launchctl print "gui/$(id -u)/com.accomplice.service.installed"
```

Removal keeps the database, model, logs, and Keychain items. Relaunch or reinstall stays
off. Use **Set up background service** in offline Settings to re-register, or **Retry setup**
after an incomplete setup. Keychain and Login Items approvals are separate.

Optional data deletion: after confirmed removal, quit and delete the app. In Finder
remove `~/Library/Application Support/Accomplice/` (database, model, and off intent)
and `~/Library/Logs/Accomplice/` if you no longer need them. In Keychain Access delete
only the retained installed Accomplice items with the generation-scoped
`com.accomplice.service.installed.v` prefix, not development items. Deleting
Application Support alone resets the local removal choice.

## Acceptance still required

Verify from a clean GUI login with synthetic data: separate
launch and background approvals; readiness across logout/reboot with the window closed;
verified first model transfer; exact ACL and direct-client denial for a managed item;
same-identity old-to-new replacement with no new Keychain or Login Items prompts; held
startup and reboot before issuing the resume command; verified model reuse with zero model
network traffic; and cancel, remove, reinstall, explicit setup, and final uninstall.

The existing product only wires the live shell to the development scratch view;
ordinary conversation views are not implemented at this revision. Do not enable
scratch fixtures in the installed app to fake an owner acceptance result.

Record the OS version and sanitized outcomes. CI can prove binary and core readiness checks,
not the owner's Gatekeeper, GUI login supervision, Keychain or Login Items experience.

## Claude Code

Accomplice uses the current service user's installed Claude Code, not a bundled copy. It checks
`~/.local/bin/claude` first and `/opt/homebrew/bin/claude` only if the first is missing or dangling.
The minimum is 2.1.328; there is no maximum or promise that later releases work. Normal Claude
Code use or standalone sign-in/out can update it. Checked AI sessions restrict nonessential
traffic; don't rely on them to update. An unsafe launcher can require repairing the installation.

Before enabling AI, the operator runs one owner-approved, signed-in **Check connection** outside
automation. It sends no prompt and checks the real SDK handshake and current isolation evidence.
If sign-in predates the CLI update, it can also check account reuse. It does not prove a live send
will work or qualify future releases. If it stops, leave AI off and report the stop. Updating
Accomplice may not help if managed settings deny the check or no compatibility fix exists yet.
## Numbered release plumbing (#259)

- Packaging accepts `ACCOMPLICE_RELEASE_VERSION` (defaults to `0.0.0`).
  The service payload cache includes it. The package check compares the
  native executable, signed Info.plist and bundled service manifest.
- Numbered startup checks that the Node executable and service entry are
  canonical before it opens the product database. Native health independently
  checks the launch job, process start identity, executable mapping and port
  owner across the authenticated request. A 503 can still prove this is the
  correct process; only strict versioned 200 health means ready.
- Numbered control and writer ownership use the private maintenance sibling.
  The pending marker is a stop sign for GUI starts; the GUI does not perform
  replay or release a maintenance hold.
- Terminal serializes mutations with a kernel lock on the fixed
  Accomplice-maintenance inode. Its numbered journal records the canonical
  and staged identities before calling the verified pinned bundle for
  same-volume exchange. The displaced bundle remains in a private
  Applications-volume directory without an app suffix.
- The v1 hold still stops legacy services. A numbered writable job also
  needs a synced nonce-bound stop receipt, a proved exit and both ownership
  locks free before it is safe to copy. Restore keeps the entire displaced
  folder intact and completes both swaps under the hold. Native start approval
  names the specific launched PID and start time; RunAtLoad is not a grant.
- The SMAppService stand-in on **macOS 27.2** printed `type = Submitted`
  and `path = (submitted by smd.92)`, not a plist path. Examine only
  top-level fields for the fixed GUI job. Require
  `managed_by = com.apple.xpc.ServiceManagement`,
  `program identifier = Contents/Resources/service/bin/node (mode: 2)`,
  and `parent bundle identifier = com.accomplice.mac` for repair proof.
  The boot-scoped loaded-job identity is `asid` plus `BTM uuid`; the UUID
  changes on re-registration, while `runs` increases on subsequent tries.
  Ignore the smd process number and refuse removal if any proof field is
  missing. Measured states:

  | Moment | `state` | `job state` | Other evidence |
  | --- | --- | --- | --- |
  | Clean stop | `not running` | `exited` | Exit 0, no PID |
  | Signing refusal | `spawn scheduled` | `spawn failed` | `OS_REASON_CODESIGNING`, no PID |
  | Later refusal | `spawn scheduled` | `spawn failed` | `78: EX_CONFIG`, no PID, advancing runs |
  | Just launched | `xpcproxy` | `uninitialized` | PID present; not yet a verified writer |
  | Running | `running` | `running` | PID present; still needs exact-process and health checks |

  A verified scheduled spawn failure has no writer even while KeepAlive
  retries it. Repair, retirement and checked restore use the same stopped
  classification and still recheck ownership. Resume does not treat it as
  idle. When no baseline survived, resume records the current boot and job
  and watches the retry without a kickstart. A lone exit 78 can guard
  recovery at retirement even without a saved baseline, but never permits
  removal. A scheduled launch after an ordinary exit is still transitioning.
- See [numbered updates and recovery](installed-setup.md#numbered-updates-and-recovery)
  for the commands and interruption outcomes. Real launch rebinding,
  approval continuity and Keychain continuity remain owner acceptance checks.


## Published releases

This is an owner-only rollout. Do not run release signing or probes from an
agent workspace or from the PR Mac. A checkout with missing public trust pins
builds normally: installed discovery is disabled and Qualify reports the
missing values. Never put fixture pins in the reviewed trust file.

| Owner action | Purpose and hands-on time |
| --- | --- |
| Export the existing self-signed identity and private key as a password-protected PKCS#12; verify an offline backup. | Keep the existing macOS identity. 10–15 minutes once. Stop if the original is unavailable. |
| Generate a Tauri updater keypair with the pinned Tauri CLI and back up the private key and passphrase offline. | Authenticate the manifest and DMG. 5–10 minutes once. |
| Export only the exact installed signed helper and put it at an owner-controlled HTTPS URL. Approve that URL, full SHA-256, helper generation, signing leaf fingerprint and Tauri public key in `tools/mac/release-trust.json`. | Keep the existing credential authorization. 10–15 minutes once. No credentials or data belong with the helper. The first release uses the copy at `tools/mac/keychain-helper-v1` on main. |
| Protect main and stable version tags against unauthorized creation, movement, and deletion; enable immutable releases; configure `mac-release` and `mac-publish` for main only, with named owner approval and no admin bypass. | Keep PRs and tag refs away from signing and publication. 15–25 minutes once. |
| Set `MAC_SIGNING_P12` (base64 export), `MAC_SIGNING_PASSWORD`, `TAURI_SIGNING_PRIVATE_KEY`, and optionally `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as environment secrets. | Expose them only to the protected signing step. 5–10 minutes once. |
| Draft notes from merged PR titles and descriptions, edit and approve the section on main, and run CI manually on that SHA. | Review the same text that goes in the signed offer. 10–20 minutes per release, plus CI and hosted queues/builds. |
| From up-to-date main, run `pnpm release:check MAJOR.MINOR.PATCH`. Resolve blockers or missing evidence, then create the protected `vMAJOR.MINOR.PATCH` tag on the reported SHA. | Check the GitHub settings, CI attempt, and last published release before tagging. Use the normal `gh` login and allow a few minutes for the locked verifier build and downloads. |

Use the last **published** release as the notes boundary, not the last attempted
tag. `node tools/mac/release-pipeline.mjs draft HEAD` lists relevant
merged PRs through the candidate commit (from repository start for the first release); it prints
rather than modifying the changelog or GitHub. Remove internal-only entries and
the draft marker after approving the dated section. For a successor, do not edit
published entries. The native offer uses plain text; GitHub receives the same
bullets escaped for Markdown.

The readiness check is read-only and does not use the installed app or signing
material. It covers successors of an already-published stable release, not the
first-release seed. A ready report is only a snapshot; it does not replace
Qualify, hosted rehearsal, signing approvals, or publication checks.

Dispatch **Release Accomplice for Mac** on protected main with the tag and
successful manual CI run ID. Confirm the immutable releases setting at dispatch
after checking it in repository settings. The workflow token has no repository
administration access. Qualify checks the latest completed attempt for
the exact ref/SHA and confirms nonzero native service, Rust, fake-Mac, and
disposable packaging execution. Hosted preflight then uses throwaway credentials
and builds and verifies seed and successor images. Review the run URL, workflow,
tag, SHA, and that run attempt’s preflight before approving signing. Final publish
rechecks the assets and notes and reads back the draft before making it the
latest stable release. It then reads the public release and requires
`immutable: true`. If that check fails, stop rollout and have the owner review
the release and repository settings. The workflow does not edit or delete a
published release. Retain published assets. An altered or missing
published predecessor blocks the next release; don't fall back to the seed.

Hosted jobs can queue or expire. Rerun **all jobs** for the same protected tag
once capacity is available, or choose a higher version after an unsuccessful
unpublished attempt. The first release can't do that: it must be 1.0.0. Don't rerun only failed jobs or move signing to the PR Mac.
An exact, already-published match is read back and left alone.

After publishing, follow the [verified public bootstrap and owner trial](installed-setup.md#first-public-release-and-in-app-updates).
The checks are separate: local focused tests, CI qualification, hosted rehearsal,
and actual owner proof. None of the first three proves normal-account permissions.

The first release downloads the signed Keychain helper, so the file arrives with no permission to run.
Packaging adds it, and `verifyApp` refuses an app whose main program, Node or helper can't run. The
rehearsal copies its helper the same way. Keep the rehearsal's inputs like the real ones (dates, file
permissions, passwords): on Dec 29, 2026 two problems were hidden because they differed.

### Whole-update trial in a virtual Mac (Dec 30, 2026)

The compiled 1.0.0 could never recognize its own service: the readiness probe compared
`lsof -Fp` output with one line, and macOS always adds an `f` line. Every update would have reported
failure and the app would have stopped at "Accomplice service is unavailable". Unit tests with stub
output could not show it. `listeners()` now uses `lsof -t`, and its test reads a real listener.

Before a release that changes updating, packaging or startup, run the real apps through install,
update, undo and the Update button in a disposable virtual Mac (Tart, a macOS version near the
owner's). What that needed:

- Sign inside the virtual Mac with a throwaway certificate. Sign the oldest app first, put its helper's
  hash, the certificate's hash and a throwaway updater key in `release-trust.json` for the build only,
  and reuse those exact helper bytes in the later apps.
- Run `installed.sh` from Terminal on its desktop. Over SSH the Keychain is locked, and the service
  looks unready.
- For the Update button, point `github.com` at a local HTTPS server in its `/etc/hosts` and add the
  throwaway CA to its `/etc/ssl/cert.pem`. Nothing needs publishing.
- `rehearse.mjs` makes the data with the older build. Without a Slack login in the Keychain, All is empty
  even though the data is intact, so compare lists with two rehearsals.
- macOS reopens Accomplice after a restart if it was open, so quit it again before `update` or `undo-update`.
- Turn on `spctl` assessments, which ready-made images turn off.
- Tart's `--vnc-experimental` listens on every network interface. Use Screen Sharing through an SSH tunnel.
