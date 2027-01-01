# Code map

> How agents navigate the codebase. Keep this current: whenever you add, move, or significantly
> change a module, update the relevant section in the same change.

## Visual regression checks

- `apps/mac/src/live/scroll-anchor.tsx` captures list occurrence and preview message
  positions before React changes either pane. Restoration uses only opaque IDs
  and offsets, not selection or document caches. `mac-shell.tsx` keeps an admitted
  settings definition through a same-view hold and serializes saves by session and view.
- `apps/mac/src/settings/browser.int.test.ts` mounts the real App with synthetic transports.
  Check Browse with the active chip, overflow, pane controls, pointer and keyboard selection,
  first-run actions and coverage spacing here. The UI gallery's full-size reference uses a plain title.
  Ordered preview cases cover pointer editing, disclosure geometry, keyboard reveal,
  passive notice changes, missing anchors and withdrawal. The companion mocked-rectangle
  tests are in `apps/mac/src/live/scroll-anchor.test.tsx`.
  The divider test holds the PATCH receipt while admitting the fixture's directory
  frame, so it checks focus both during the save and after acknowledgment.
  `view-settings.tsx` keeps the order panel's fieldset enabled during that interval:
  shared `Button` blocks ARIA-disabled moves without blurring the focused control,
  and the order panel blocks its other edits separately.
  The All continuity case locates its selected option by exact title text inside the row:
  its accessible name can start with `Unread:` and change after it is opened.
  It centers the option before clicking to establish a nonzero list offset even if the row
  is already fully visible.
  The Catch up continuity case finds its chip within Conversation views by name prefix
  because the unread badge contributes to its accessible name. The listbox is named
  Conversations, not after the active view.
  Browse checks the message clock's `datetime` inside the Messages list, not the timeline's
  civil date. The Appearance sample compares clock geometry in Settings content coordinates:
  Tab can scroll the clock into view without moving it in the layout.
- `packages/ui/src/components/conversation-timeline.tsx` owns the preview message display. The service
  supplies viewer-scoped author labels in `apps/service/src/view-rest.ts`.
  `components/settings.tsx` exports `SettingsActions` for source and setup button groups.

## Parking and interactive reads

- `packages/jobs/src/queue.ts` and migration `0029_job_parking.sql` enforce a single
  waiting handler (pending or parked) per key, independent of an active lease and of
  reconcile-only work. `job_wakes` records scoped transitions for claim/finalize races.
- Slack history, live access, and recovery wait for the binding/session/gap-drain signals
  from `packages/source-slack/src/{backfill,live/intake,catch-up/recovery}.ts`, not per-page
  polling. AI transport parks unknown Keychain presence; `ai-http.ts` revalidates once for
  the service and publishes readiness through the writer.
- `apps/service/src/live/transport.ts` budgets reader-thread CPU separately from the
  permit's wall-clock wait. The snapshot and its directory share current permissions
  through `attention-live.ts`; clocks do not relax projection or access fences.
  `boot.ts` admits a committed metadata probe for health without waiting for writer
  RPC, but still fails health if the owner is stopped. Settled onboarding queries
  use a committed read, and AI configuration reads enter the publication permit.
- `apps/mac/src/connection/controller.ts` ends startup on authenticated health. The
  view has an independent lifetime and backoff (`live/use-live-view.ts`, SDK `stream.ts`).
  The shell announces catch-up without treating delayed content as a service failure.

## Published Mac updates (#72)

- `tools/mac/release-check.mjs` reports pre-tag readiness for GitHub's current main SHA,
  independent of the local checkout. Its paginated GET-only reads check exact-attempt
  CI and repository policy. Only predecessor verification needs clean matching local
  Mac release trees and a fresh locked build of the verifier. The scoped Git check
  tolerates ignored Tauri generation, packaging output, and Finder metadata, not
  ignored local source or config. It shares the pipeline's
  predecessor checks but peels the previous tag through GitHub, not a local tag.
  `release-check.test.mjs` injects GitHub, Cargo, verifier and download fixtures in
  `static-unit`; no installed app, credentials or workflow are involved.
- `tools/mac/release-pipeline.mjs` qualifies a protected tag against exact-attempt full
  main CI, verifies published history and drafts, and orchestrates signing and draft
  promotion. The owner confirms immutable releases at dispatch; Publish checks the
  promoted release with the normal releases API. `release-notes.mjs` owns stable
  version order, changelog parsing, and the bounded history; `release-hosted.sh`
  owns disposable hosted Keychain setup.
- `tools/mac/release-trust.json` is the reviewed public pin set. The standalone signed
  helper is only the first-release seed; `helper-continuity.mjs` checks the exact signed
  bytes before reuse and from the mounted result. Later releases use the immediately
  preceding verified published DMG. The workflow has no merge, tag-push, or PR trigger.
- `apps/mac/src-tauri/release-feed` authenticates the exact envelope bytes before decoding
  the manifest. Its CLI is the offline verifier; `connection/update.rs` is the installed
  single-flight client and is the only IPC owner of asset downloads and staging.
  `connection/update/flow_tests.rs` supplies a fake host and disposable signed feed
  to the same poll and staging logic. Production still uses only the compiled pins,
  fixed GitHub URLs, and canonical bundle. The poll retires unexplained receipts
  only for a ready pair with no outstanding journal or operation, and makes a
  fresh check due. Failed feed checks retry sooner than successful ones.
- `tools/reingestion/{installed,numbered}.sh` binds in-app attempts before opening its
  existing journal and records fixed outcomes. The private `in-app-update` lease survives
  the window exit; the journal, not a GUI presentation record, owns replacement.
  Native explicitly unlocks an untransferred lease so a concurrent fork cannot
  delay its release until exec. In-app drain/exchange failures share one guarded
  abort path, which reopens the verified old app even if service readiness is
  still unknown. A later attempt-bound `__settle-update` can record readiness
  without starting the service or exchanging either pair. Public numbered
  `check` only observes, even when the pending pair is ready.
  The installed-script suite checks definition loading even on Linux, without running
  any command from the installer.
- `apps/mac/src/shell/release-update.tsx` presents native results in the shell toolbar.
  Native reports the step and bytes from consent through the coordinator's lease, so
  progress survives a reload and yields to the full-window saving state. The hook
  polls while its own consenting call is pending, but accepts only progress then.
  `Updater.flight` in `connection/update.rs` holds that progress outside the lock the
  attempt keeps, and decides between `cancel_update` and the handoff
  ([decision](../decisions/mac-release-feed.md)). "Update canceled" is known only to
  the window that asked; native just offers the same version again.
  Its overlay observer waits for other overlays to close, then disconnects as soon as
  it auto-opens the failure for that attempt ID.
  In the offer fixture, a hidden panel does not mean focus has returned: Radix's
  FocusScope restores it in a later task. Wait for the focused Update button before
  pressing Enter to reopen, without explicitly focusing it.
  The Settings browser fixture checks that Not now and Escape leave it closed, with focus
  returned to Update failed before the next poll.
  `PopoverBody` and `PopoverFooter` add shared scrolling-body and wrapping-footer
  slots. `tools/verify/mac-qualification.mjs` rejects a green manual native job that
  did not execute the required suites. See [published releases](installed-mac.md#published-releases).

## Numbered startup repair (#270)

- `connection/installed/repair.rs` owns boot-scoped launch evidence, bounded
  SMAppService reconciliation and exact-process approval for numbered `start`.
  Its private `start-repair.json` lives beside the saved transaction. The
  repair state is read before the enabled-registration gates; legacy start
  and pre-swap abort keep their existing path. `repair/effects.rs` adapts
  native calls, clocks and journal/receipt I/O to the same coordinator
  exercised by the fault-injection matrix in `repair/tests.rs`. Installed
  stop, writer PID and repair use one parser for the measured SMAppService
  submission layout; the unmanaged development job has its own status parser.
  Explicit resume can baseline a verified retry before any start record
  exists, then clear stale approval and release the hold without kickstart.
  If the original job is now verified idle, resume discards old refusal
  evidence and starts once from a fresh baseline. Retirement can use a lone
  exit 78 for the reboot guard, not removal.
- `numbered.sh` verifies both app/data identities before the canonical native
  command, and retires a stopped failed pair in intent → pointers → archive
  order. Public `check` observes numbered startup; the separately leased
  `__settle-update` can close a verified ready in-app journal.
- `connection/update.rs` starts `__resume-update` only for the existing bound
  receipt and same pending app. The replacement display drives the existing
  shell fallback and keeps Setup/Start/Remove from becoming alternate routes.
  `replacement-stop.ts` also checks retirement before accepting startup approval.
- `package.mjs` pins the arm64 Node page size and checks the mounted CodeDirectory.
  `release-pipeline.mjs` binds the three candidate file digests to the attempt
  and checks draft asset bytes. The separate `rehearse-mac-update.yml` uses only
  disposable trust; `release-fixture.mjs` serves fixed routes inside a VM.

## Workspace verification

- During #115, `tools/verify/mac-shadow.mjs` reports a PR-only prediction from both
  the Nx and packaging diffs in the Linux comparison summary. Compare it with the
  same commit’s Mac plan and final job result. Missing or conflicting predictions
  or bases are inconclusive. Components include native drag and WebKit behavior,
  so the trial only considers Markdown docs, design lab and token sources.
  Neither report controls job selection. A proposed skip that omits selected work
  needs investigation before rollout.

- `vitest.config.ts` assigns discovered integration files with `tools/verify/shards.mjs`,
  which packs the recorded hosted seconds in `tools/verify/integration-durations.json` and
  keeps the reserved scale cases apart; `shardFor` plans every project's files together.
  `tools/verify/timings.mjs` reads a run's
  `timings-*` artifacts and refreshes that record (`--write`); see
  [CI timings](ci-timings.md). `tools/verify/parity.test.mjs` checks the real partition.
- `.github/workflows/speed.yml` builds two revisions. `tools/speed/compare.mjs` applies
  `import.ts.fixture` to both and compares medians. Only the reporting job can file issues.
- `tools/quarantine/{registry,setup,report}.mjs` validate project-local entries, skip
  matching required cases and replay them separately in `.github/workflows/quarantine.yml`.
  `tools/verify/quarantine.test.mjs` checks registry validation and automatic expiry.
- `tools/verify/runtime-dependencies.mjs` finds runtime imports that a shipped package doesn't
  list in `dependencies`. It starts at `apps/service` and follows declared workspace packages,
  like the bundle does, and reads emitted JavaScript so type-only imports don't count. Its test
  runs in the static group on every PR, because the packaging job usually isn't selected (#218).
  Run it directly, with an optional checkout path, to list problems.

- `tools/verify/verify.mjs` dispatches the stable registry in `groups.mjs`. The same group
  functions serve the public CLI, detached candidate setup/check, and the private CI entry
  point. `comparison.mjs` handles Git comparisons and candidate records; `runtime.mjs` isolates
  tools, installs and logs. `bootstrap.sh` reads optional path settings for local and
  candidate runs. Candidate setup pins the comparison and validates Node/pnpm; check
  installs into the private pnpm store before Nx selection. Host Rust uses direct pinned
  binaries; only CI can provision a toolchain.
- `ci-comparison.mjs` publishes GitHub's comparison; `ci.mjs` checks the workflow context
  before reaching CI signing. Linux runs static, browser and an eight-way Vitest integration
  matrix in parallel with the Mac job. The required Common checks status depends on every
  Linux job. The Mac uses the uncached service `test-native-smoke` target and reserves
  its full service rerun for nightly/manual/explicit full verification. `parity.test.mjs`
  checks dispatch, the matrix and the status gate. The packaging selector stays in
  `tools/mac/package-selected.mjs`, independent of Nx.
- `runtime.mjs` records subcommand times and build/test task totals from Nx profiles, and every
  Vitest file time (with its Nx project) from the default reporter, printing the ten slowest.
  `verify.mjs` records wall time for each requested group, including skips and setup blockers.
  The measurement harness preserves those records; in CI, `ci.mjs` writes them to
  `$RUNNER_TEMP/verify-<phase>-<group>.json` and the job summary, and the workflow keeps
  them as `timings-*` artifacts.
- `baselines.mjs` seeds private migration and prior OpenAPI files. The store migration generator
  accepts a seeded absolute output directory via `ACCOMPLICE_MIGRATIONS_OUT`.
- `measure.mjs` collects disposable-checkout evidence in short or full mode. Statuses and
  selections come from the dispatcher's separate final JSON, never from subcheck logs.
  The Mac host signing probe and its
  worker live under `tools/mac/`; neither is invoked by the verifier. `workspace-payload.mjs`
  separates workspace staging from third-party folder exclusions; the built-payload fixture
  checks the emitted Attention coverage module. The bundle and
  `tools/verify/staged-migrations.test.mjs` share `stageWorkspacePayload`. Static
  verification passes the packaging base to check shipped SQL and journal history.
  The fixture upgrades from that prefix, or from one migration back when the
  journal is unchanged or no base exists. It uses host dependencies, so a passing
  fixture alone cannot verify the signed image. Numbered migration SQL, the journal
  and numbered snapshots no longer trigger that image by themselves. Unknown
  migration assets, mixed migration and `tools/verify/` changes, and other
  packaging inputs still do. This does not suppress
  service tests or Mac allocation. To restore broad selection, remove the
  `checkedMigration` exception in `tools/mac/package-selected.mjs` and update its tests. See [commands](commands.md#verify-a-change).

## Nx projects

| Path | Name | Declared tags | Purpose |
| --- | --- | --- | --- |
| `apps/service` | `@accomplice/service` | `type:app`, `scope:service` | Service entry point and composition root. |
| `apps/mac` | `@accomplice/mac` | `type:app`, `scope:client`, `purpose:client-app` | React web shell and native Tauri window. |
| `packages/ui` | `@accomplice/ui` | `type:lib`, `scope:client`, `purpose:ui` | Shared components, contrast-safe tokens, and two-theme design lab. |
| `packages/contract` | `@accomplice/contract` | `scope:contract` | Shared API schemas and types. |
| `packages/markdown` | `@accomplice/markdown` | `scope:contract` | Shared Markdown dialect, content helpers, and synthetic fixtures. |
| `packages/sdk` | `@accomplice/sdk` | `scope:contract` | Client access through the contract. |
| `packages/store` | `@accomplice/store` | `scope:service`, `layer:platform` | Persistence. |
| `packages/jobs` | `@accomplice/jobs` | `scope:service`, `layer:platform` | Background work. |
| `packages/ai` | `@accomplice/ai` | `scope:service`, `layer:platform` | AI provider configuration and calls. |
| `packages/embeddings` | `@accomplice/embeddings` | `scope:service`, `layer:platform` | Embedding generation. |
| `packages/properties` | `@accomplice/properties` | `scope:service`, `layer:concept`, `concept:properties` | Property definitions and values. |
| `packages/sources` | `@accomplice/sources` | `scope:service`, `layer:concept`, `concept:sources` | Source connector contracts and ingestion. |
| `packages/source-slack` | `@accomplice/source-slack` | `scope:service`, `layer:concept`, `concept:sources` | Slack connector. |
| `packages/participants` | `@accomplice/participants` | `scope:service`, `layer:concept`, `concept:participants` | Participant identity and relationships. |
| `packages/conversations` | `@accomplice/conversations` | `scope:service`, `layer:concept`, `concept:conversations` | Conversation formation and membership. |
| `packages/lifecycle` | `@accomplice/lifecycle` | `scope:service`, `layer:concept`, `concept:lifecycle` | Conversation outcome, state, and fidelity. |
| `packages/topics` | `@accomplice/topics` | `scope:service`, `layer:concept`, `concept:topics` | Topic ownership and assignment. |
| `packages/attention` | `@accomplice/attention` | `scope:service`, `layer:concept`, `concept:attention` | Personal conversation asks, attention and importance policy, why, and To do. |
| `packages/views` | `@accomplice/views` | `scope:service`, `layer:concept`, `concept:views` | View definitions and results. |
| `tools/boundary-check` | `boundary-check` | `type:tool` | Non-shipping lint policy conformance tests. |
| `tools/service` | `service` | `type:tool` | Development launch-agent targets and unsigned arm64 service bundle. |
| `tools/embeddings` | `embeddings` | `type:tool` | Uncached Experiment 9 local gate. |
| `tools/conversations` | `conversations` | `type:tool` | Uncached offline grouping comparison and opt-in stopped-service dispatch. |
| `tools/mac` | `mac` | `type:tool` | Mac dev and bundle aliases, installed packaging and CI smoke. |

Nx discovers the two apps as applications. Nx 24.1.0 also adds `npm:private` to nodes backed
by private workspace manifests. This is inferred package metadata, not a configured boundary tag.

## First run and the attention profile

- `apps/service/src/schema/onboarding.ts` declares the installation-only setup and checklist
  tables; `onboarding.ts` owns reconciliation, receipts, and the finish guard. Sources resets
  the checklist in `sources/writer.ts` only on successful Forget.
- `packages/contract/src/{onboarding,profile}.ts` and the REST catalog define both wire
  surfaces. `apps/service/src/profile-writer.ts` composes Participants, Topics, and important
  places; `profile-suggestions.ts` ranks the full permitted backfill window in seek batches
  and defers metadata-free DM scores until the peer is unambiguous. `profile-http.ts` uses
  [covered reply admission](covered-reply-admission.md). `profile-live.ts` sends only invalidations.
- Attention's `storage/schema.ts` and `judgments.ts` own durable profile scope discovery,
  backlog priority and bounded refresh; `packages/lifecycle/src/profile-rows.ts` looks up
  the activity-actor path. Participants' `projector.ts` resolves user Managers and dormant VIP
  choices through the existing ledger.
- `apps/mac/src/onboarding/first-run.tsx` owns setup navigation, with the existing Sources and
  `ai-step.tsx` mounted in place. The AI step holds navigation while a choice or Turn on AI
  is being saved, and Skip first ends a sign-in under way. `profile/{editors,profile-live}.ts(x)` owns shared
  manager, VIP, and channel editors and their access epoch. `topics/settings.tsx` is reused
  inside Profile and Topics you own. See [first-run wiring](onboarding-profile.md).

## Markdown content contract

- `packages/store/src/preview-content-changes.ts` finalizes scoped hard preview
  markers only after proving same-commit coverage. `apps/service/src/live/replay.ts`
  attaches `purge: true` to the already-covered event, or sends the existing early
  global notice for uncovered inputs. `apps/mac/src/live/{reducer,use-live-view,item-actions}.ts(x)`
  separates immediately observed purges, committed invalidations and display identity.
  See [preview freshness and placement order](../decisions/preview-freshness-and-placement-order.md).
- `apps/mac/src/live/read-only-markdown.tsx` adapts the shared dialect to React:
  exact decoded destinations, safe node projection, document-local boundary and memo.
  Its prose pass recognizes standalone shortcodes without treating times or
  colon-delimited identifiers as emoji. Task wrapping keeps edge whitespace
  outside the strike without removing it from the DOM.
  `item-actions.tsx` shares the list/triage preview and hands the admitted scope to
  `live/conversation-timeline.tsx`. Timeline dispatch checks the exact displayed
  read, selection, and synchronous `LiveView.readPreviewAccess`. The body controls
  travel in context. Holding content unmounts the body and its portal; no
  preview-wide or cross-preview parse cache.
  Settings can cover a still-admitted list preview without enabling its controls
  or discarding it solely for an appearance change.
- `packages/ui/src/components/markdown-body.tsx` owns presentation and overflow
  affordances, shared with the lab's Release rehearsal specimen. It does not parse
  or fetch. Its emoji slot distinguishes size-token glyphs from inherited-size
  shortcode text. The Mac native bridge calls `open_markdown_link`; the generated Tauri
  manifest and `main-window.json` grant it only to `main`. `markdown_link.rs`
  validates independently and dispatches to `/usr/bin/open`. Renderer unit tests,
  the Mac preview/browser cases, and mock native IPC tests exercise the boundaries.

- `packages/markdown` is the private ESM `@accomplice/markdown` library (`scope:contract`).
  The main and `@accomplice/markdown/fixtures` subpath exports point to emitted JavaScript and
  declarations. The fixture export is synthetic data; colocated tests run in `static-unit`.
  The Nx test target builds the package first so the fixture test loads the emitted subpath.
- `dialect.ts` provides `parseMarkdown` and a fresh `contentRemarkPlugins()` list for the shared
  Mac renderer. The pinned GFM secondary transform is wrapped by identity; keep its lockfile
  instance shared with the dialect and rerun the escape alignment tests on upgrades.
- `references.ts` handles grammar, candidate inspection and evidence tokens. `destinations.ts`
  classifies decoded URLs by use, `tree.ts` indexes definitions first-wins, and `validate.ts`
  checks complete generated bodies and inline titles. See the
  [reference and destination policy](../decisions/markdown-reference-and-destination-policy.md).
- `write.ts` handles safe serialization for draft and stored-normalized inputs. `assembly.ts`
  quotes each isolated body, with local definition uses expanded; join the results with an
  unquoted blank line. `plain-text.ts` projects one fallback line with neutral internal labels.
  Slack ingestion uses the draft path. The reader-scoped preview projects the stored normalized pair.
  `generated-references.ts` encodes permitted request-local links and rejects
  invented, misplaced, or pasted destinations before canonical output validation. It is
  reusable by #173; consumers supply occurrence and access proof. No view read is wired yet.
  Emoji targets carry only the record ID; image nodes carry the shortcode alt.
  `read-projection.ts` allows the writer's exact underscore escapes only for local emoji
  admission, passing the unescaped shortcode into occurrence and slot matching.
  Generated text never cites emoji; the helper refuses them even when offered. Excerpts and the plain-text
  extractor keep valid shortcode alts as text rather than exposing emoji destinations.

## Reading timeline (#160)

- `view-rest.ts` retains the paired-body proof and membership order. The
  `view-cohort.ts` input supplies the original timestamp; `reference-resolution.ts`
  retains proved mention places, then resolves distinct containing places in
  batches of 32 before bounded encoding. The attempt owns all proof and bytes.
  The contract is `previewBody` and `previewPlace` in `packages/contract/src/views.ts`.
- `GET /v1/accounts/:accountId/participant` in `participant-http.ts` uses
  `profile-writer.ts` and `profile-http.ts` for a single targeted identity snapshot
  and fenced publication. `Participants.identityForAccount` shares the detail
  identity projection, not its directory or judgment reads.
- The Mac `live/conversation-timeline.tsx` owns activation, the conversation-scoped
  hue registry, and the single abortable participant inspector. `profile/profile-live.ts`
  records feed epochs synchronously; the same subscription serves Settings.
  The native Slack place command is `open_source_place` in `src-tauri/src/main.rs`
  with a separate main-only capability. No production GitHub opener exists.
- The UI timeline owns the flat list, civil-day and clock formatting, turn
  boundaries and inline slots. Each list item has a `message-<encoded message id>`
  anchor for same-preview scroll restoration.
  Settings and the design lab reuse the presentation. See
  [timeline verification](preview-reference-verification.md#reading-timeline-issue-160).

## Workspace wiring

- `nx.json` defines the common targets and named inputs. Project files opt into those targets and
  override web/native commands or test prerequisites where necessary.
- `vitest.config.ts` splits ordinary and `*.int.test.*` discovery into the `unit` and serial
  `integration` projects. Nx's `test:unit` and `test:integration` configurations select one phase;
  the default `test` target still runs both. In CI, only the integration dispatcher sets
  `ACCOMPLICE_VERIFY_SHARD`; Vitest splits discovered files, so new tests automatically run. The separate `local-model` mode keeps
  `*.local.test.*` opt-in. `apps/service/src/wait-for.test-support.ts` owns
  bounded fixture polling and `network.test-support.ts` specializes it for service health.
  The shutdown probe in `main.int.test.ts` succeeds only on TCP refusal after SIGTERM,
  while still holding the migration lock. It retries a reset, broken pipe, or socket close:
  shutdown tears down the probe's pooled connection first. Startup polling does not accept resets.
- `apps/service/src/sources/source-*.int.test.ts` splits emitted Slack setup, import,
  live/gap, directory, formation, generated/lifecycle, attention, and topic behavior by area.
  `sources.test-support.ts` owns per-test processes, protocol fixtures and copies of a closed
  empty migrated database. The legacy migration and fresh import cases opt out. The large
  import test also reports time and enforces zero queued model work without setup.
  Like `boot.ts`, the built-in REST fixtures in `sources.test-support.ts`,
  `history-process.test-support.mjs` and `views.int.test.ts` forward
  `DatabaseWorker`'s committed-change callback to `LiveTransport.wake()`.
  The first probe cannot see commits that happen after it.
  Fixtures that call `buildApp` directly and probe `/health` (including
  `sources.test-support.ts`, `history-process.test-support.mjs` and
  `ai-process.test-support.mjs`) pass the dev version `0.0.0`. The versioned response
  validator rejects labels like `test` or `fixture` and returns `500 internal_error`
  even when the database is ready.
  The opt-in `view-read-import-profile.test-support.mjs` preload samples writer CPU
  for committed import pages without changing admission; see the
  [populated read proof](populated-view-read-proof.md#import-page-budget).
- Composition in `apps/service/src/database-worker.ts` uses AI's `modelConfigured` for
  model job admission (not dispatch). Configuring a missing route restarts a durable seed
  cursor. Boot reads the stored setup before AI recovery, so Jobs recovery keeps pending
  model seed cursors. Formal lifecycle/attention work and the authorization fences still run without AI.
  A building embedding space replays its durable input log when usable; a serving space keeps
  its per-input obligations because it has no rebuild cursor.
- `apps/service/src/main.ts` and `development.ts` select fixed compositions and call `boot.ts`.
  `settings.ts` owns launch settings and private paths; `lock.ts` holds the account and data locks.
  `access.ts` bootstraps and checks the bearer; `app.ts` owns guards, readiness and versioned routes.
- `apps/service/src/database-client.ts` implements the async facade over `database-protocol.ts`.
  `database-worker.ts` opens the writer after listen and loads the static namespace composition
  from `namespaces.ts`. `jobs.ts` composes worker recovery and recurring log retention before
  readiness. After wiring the reader and publishing readiness, `boot.ts` sends
  `startEmbeddings` to begin optional native setup. The writer composes and seals
  `Properties` before starting jobs. `job-fixture.ts` supplies the synthetic
  crash/restart producers and downstream jobs. `properties-crash.int.test.ts`
  uses the emitted worker in a child process and waits for post-commit readiness before SIGKILL;
  it does not use HTTP or add operations to the writer protocol.
- Installed Mac: `tools/mac/bundle-service.mjs` stages the runtime closure for
  `service:bundle`, with the sibling sqlite-vec loadable and llama release metadata
  required by the relocated loaders. `tools/mac/native-payload.mjs` audits symlinks, Mach-O minimums
  and loader bindings. `tools/mac/package.mjs` builds and signs the Tauri `installed`
  feature for `mac:package` and verifies the finished DMG. Its image mount
  uses `ACCOMPLICE_IMAGE_TEMP`, then `RUNNER_TEMP`, then the OS temp directory;
  `signing.test.mjs` checks this choice without mounting or signing. CI runs
  `tools/mac/ci-package.sh` and `smoke-service.mjs` against the relocated app.
  `installed-launch.mjs` parses the source and shipped plist and only substitutes the
  fixture target. `helper-continuity.mjs` validates earlier bundles, reuses a signed
  helper and checks the mounted hash. `keychain-helper.mjs` owns the generation
  ledger; `smoke-keychain.mjs` uses the signing job's throwaway file and a tiny image. See
  [installed Mac](installed-mac.md) for the explicit native minimum gate and owner checks.
- `tools/mac/package-selected.mjs` scopes the packaged smoke to packaging inputs on PRs.
  Nightly and dispatch always select it; main pushes skip it. CI uses a temporary
  Keychain and job-owned mount directory.
- `apps/mac/src-tauri/LaunchAgents/com.accomplice.service.installed.plist` starts
  `Contents/Resources/service/bin/node` and the fixed `app/dist/installed.js` entry.
  `connection/installed.rs` owns SMAppService registration, removal, setup and
  maintenance CLI; `connection/intent.rs` owns the account control lock and v1 record.
  `apps/service/src/background-intent.ts` checks the same record at installed boot only;
  development ignores the intent but shares the account lock. `apps/mac/src/connection/controller.ts` handles the native lifecycle
  before HTTP, and `settings/background-service.tsx` provides the offline controls.
  A maintenance hold shows the Terminal `installed.sh check` action in both the
  window and Settings; only legacy offline preparation shows a start command.
  An observed hold also invalidates a previously healthy connection before the
  controller reads the saving or replacement display.
- `connection/maintenance.rs` supplies the pinned Terminal coordinator's checked
  directory exchange, mount-root volume UUID plus folder inode identity for replay,
  normal window quit, stop receipt and instance-bound start approval.
- `tools/reingestion/numbered.sh` replays the journal under the fixed Terminal lock;
  `numbered-files.mjs` handles durable records, recovery inventory and volume budgets.
  The archived-failure gate receives the source recovery ID, not the image path;
  matching the ID and clearing the boot guard precede opening a new recovery image.
  Its product copy omits Claude sign-in pipes and sockets, and it copies and seals
  symbolic links by their text without following them. The first update in
  `installed.sh` keeps its legacy folder copy; `release-files.mjs` syncs its
  contents without opening pipes. A copy failure before pointer publication
  resumes the unchanged legacy app and confirms readiness.
  `apps/service/src/replacement-stop.ts` gates replacement startup and publishes a receipt
  only after boot's cleanup and writer checkpoint succeed.
- `connection/installed_health.rs` qualifies numbered health against the registered
  process birth time, executable mapping and loopback listener before and after the
  authenticated request. The WebView uses this probe, not fallback SDK health, when
  `connection_info` identifies a numbered release.
- `tools/mac/release-version.mjs` validates the release build input. Bundle metadata,
  the native `--release-version` command and the staged service manifest must agree.
- `apps/service/src/launch-agent/` renders and registers the development job. The separate GUI
  test runs only when enabled in a disposable login account.
- `tools/local-service-settings.json` is the source for the generated TypeScript and Rust
  connection constants. `tools/generate-local-service-settings.mjs --check` rejects drift in CI;
  the generated files stay in their consumer projects and do not create a client/service edge.
- `packages/contract/src/routes.ts` owns catalog metadata, `service.ts` REST wire
  schemas, `sources/` Slack lifecycle and health wire schemas, `live.ts` snapshots/markers/SSE
  unions, and `scratch.ts` dev schemas.
  `motion.ts` defines the strict `ui.motion` preference, style and speed sets, and defaults.
  Config values remain generic JSON in the wire catalog.
  `openapi.ts` derives full and released projections; `compatibility.ts` compares
  resolved schemas. `openapi/v1.json` is generated; `openapi/baseline/v1.json`
  records the first released projection. `tools/contract` exposes the generator.
  `apps/service/src/released-contract.test-support.ts` validates raw REST and
  SSE replies using that committed baseline, not the current Zod catalog.
  `scratch-cache.test-support.ts` is the independent consumer used by loopback
  restart and recovery tests to compare full cache state with a snapshot.
- `packages/sdk/src/rest.ts` implements the catalog-backed client and typed retries;
  `stream.ts` owns stream parsing, callback sequencing, watchdog and holdback.
- `apps/service/src/http-contract.ts` registers guarded operations, and
  `actions.ts` manages in-flight identities and composes worker effects.
  `managed-secrets.ts` coordinates logical reads, staging, activation, and cleanup;
  `secret-process.int.test.ts` tests lost replies and restart against the emitted
  service routes and writer without a GUI or socket.
  `apps/service/src/live/` owns the publication permit, markers, provider registry,
  replay planning and socket lifecycle. `live/transport.ts` owns the elapsed work
  budget and logs why a snapshot could not be published. In `main.int.test.ts`,
  all marker-sensitive SDK tests use `waitForReplayReady` before reading
  baselines because built-in views can publish a change after health is ready.
  The partial-replay test
  and other loopback correctness tests inject a fixed work clock through `boot.ts`
  and `process-launcher.test-support.mjs`, without changing permit timing.
  `apps/service/src/dev/scratch/` supplies
  fixture-only effects and the projection. `tools/service/scratch/` demonstrates
  the SDK. See [live views](live-stream.md).
  `packages/store/src/database.ts` owns the SQLite connection, immediate write transactions, and
  migration runner, including rollback-only transactions for failed multi-step writers.
  `src/schema/`, `drizzle.config.ts`, and `migrations/` hold the schema, discovery
  glob, and migration history. `generate-migrations.mjs` wraps drizzle-kit for the Nx target
  and fails when generation does not finish. `src/change-log.ts` validates kinds, reads ordered positions and
  snapshot heads, signals commits, and prunes retained prefixes. `src/configuration.ts` provides the registry and typed record API;
  `src/actions.ts` owns durable receipts and retention, with its tables and the
  scratch table in `src/schema/actions.ts`.
  `src/secret-metadata.ts` owns slot, binding and cleanup queries and receipt
  scopes; `src/schema/secrets.ts` defines their tables. `src/secrets.ts` and
  `src/keychain-helper.m` own the memory and native adapters and private slot fence.
  `src/installed-keychain-helper.m` is the installed app's separate helper; only
  `tools/mac/bundle-service.mjs` compiles it.
- [Background work and read admission audit](background-work-audit.md) traces #83 across jobs,
  fan-out, publication admission, and Mac reconnect behavior.
- `packages/jobs/src/schema/jobs.ts` defines durable jobs and attempts discovered by the store
  migration glob. `queue.ts` owns registration, SQLite transitions, compatibility, and publication
  guards and exact payload-derived keys. `worker.ts` owns the local key gate, slot/admission scheduling,
  bounded SQLite busy retries, and lifecycle;
  `destinations.ts` owns token buckets and permits. `tuning.ts` holds class ranks and defaults.
  See [job authoring](jobs.md).
- `apps/mac/src/index.ts` exports the React app. The native shell in
  `apps/mac/src-tauri` builds the main WebView after resolving the service origin.
  `src/connection/settings.rs` reads the account's installed launch-agent plist and the optional
  explicit port. `keychain.rs` keeps the development reader and resolves the contained
  installed helper. `installed_bearer.rs` verifies its signature and bounds fixed
  bearer output; `supervisor.rs` handles non-forcing kickstart and coalescing.
  `mod.rs` exposes only one main-window credential lookup.
  `tauri.conf.json` positions the native window buttons against the fixed toolbar height in
  `packages/ui/styles/fixed.css`. See the design system for the native alignment check.
  `src/startup.rs` adds the exact-origin HTTP capability to the local main window (if settings
  resolved) before creating it; it owns the navigation and new-window restrictions.
  `src/main.rs` initializes the HTTP plugin and the native menu; Settings emits `open-settings`.
  `vendor/tauri-plugin-http/src/commands.rs` builds and sanitizes the native request and owns
  cancelable request/body resources. The pinned crate is patched in-tree; its own tests run
  in `rust-check` using the app’s Cargo lock.
  The separate `open_slack_setup` command opens only Slack’s fixed create-app destination.
  `src/power.rs` observes system sleep and wake through `NSWorkspace` and emits
  `service-power` (`will-sleep` or `did-wake`) only to the main WebView; it unregisters on exit.
  `src-tauri/tauri.conf.json` configures the Overlay title bar and native traffic-light inset.
  The main window capability admits Tauri's two title-bar commands without changing HTTP scope.
  Vite and the packaged WebView use the same IPC-only connection policy.
  Native Rust checks build the web assets first because Tauri embeds them at compile time.
- `apps/mac/src/connection/controller.ts` owns health, startup, Retry, credential/session
  identity, shared startup/recovery deadlines, and fixed local diagnostic codes. Only terminal
  `LiveView.follow` failure after a healthy probe marks `unavailable` as a view failure.
  A pending Keychain read pauses the attempt budget and is shared across attempt replacement;
  only the current attempt can accept it. The controller logs only the event code,
  bounded readiness timing, or an approved resnapshot reason, never input data.
  `native.ts` wraps the pinned Tauri
  shell's fixed commands and native events. `app.tsx` passes the injected fetch to the
  controller, subscribes to the native events, and announces the Keychain wait in its status region
  only after a 250 ms grace period managed by the controller.
  `main.tsx` injects
  `connection/native-http.ts`, which adapts the pinned plugin fetch for REST and SSE and
  handles the abort handoff from response headers to body reads. It never falls back to
  browser fetch. See [the transport decision and proof status](../decisions/client-transport.md).
- `apps/mac/src/live/cache.ts` configures the app's TanStack QueryClient for passive
  view and motion entries. `use-live-view.ts` owns the subscription, cache writes,
  and SDK holdback. The render hook reads the committed projection directly from
  the QueryClient. `reducer.ts` stages ordinary frames and purges immediately.
  `scratch-list.tsx` owns item-ref selection and list focus and passes the resolved current title
  alongside its listbox to the shell. It stays mounted for same-session holdback. When a live
  projection empties, the list loses its role and tab stop immediately and the current list's
  focus goes to the toolbar heading. A geometry-only surface stays mounted for the last exit.
  See [live views](live-stream.md) for the cache and checkpoint rules.
- `apps/mac/src/motion/preference.ts` owns the full confirmed object, record format and revision
  in the session QueryClient. It accepts legacy values only on read. An explicit unchanged
  style activation upgrades a legacy value; activating an unchanged object does not write.
  Closing Appearance or reselecting the saved object abandons a definite failure. An uncertain
  save (including a mismatched 2xx) only confirms against the complete stored object; Retry
  reuses the original body and identity. It schedules the existing config reads and supplies separate
  feedback metadata; `motion/appearance.tsx` composes all Appearance fields. `reduced-motion.ts`
  derives effective playback without
  changing the saved preference. `row-motion.ts` supplies the committed view identity, generation,
  row keys, ranks, and withdrawal barriers to the shared effects. No stream metadata was added.
- `apps/mac/src/shell/mac-shell.tsx` composes the toolbar, gated content, preview, and scoped
  overlays. It supplies `live/view-settings.tsx` with the mounted list boundary only while the
  preview pane occupies space. `live/item-actions.tsx` projects authorized list-preview action
  descriptors onto inline icons and More, separately from the unchanged row menu and Triage.
  The inline projection picks shortcut fields explicitly so menu-only props do not reach the DOM.
  `views-column.tsx` owns wide visibility, explicit overlay visibility, and peek
  separately. `actions.ts` names the shipped local actions; `focus.ts` handles valid targets and
  captures focus before removing a surface. `content-state.tsx` maps safe status copy and owns the
  cancellable 200ms skeleton timer, mounted beside the session-keyed list so credentials do not
  restart a continuous wait. `source-health.ts` owns the bounded session-scoped
  source read, warning classification and the `importing` answer, not connection recovery. A failed read
  keeps the last good answer. `problems.ts` puts it together with the connections' `health` (its own
  30-second read, or Settings' newer one) into the toolbar's list, the banner, and the dismissed keys in
  `localStorage`. A key names a provider, a held request or a source, and goes only when a good read
  shows that it works again or is gone. The daily limit is one more line, never a banner; its key is the day. Such a stop is one problem however its reason changes.
  `content-state.tsx` `emptyState` picks an empty view's message from `importing`, `ai/readiness.ts`
  (from `GET /v1/ai/configuration`, read only while To do is empty) and whether the view had items this session.
  Unknown stays blank; a failed read keeps the last answer, or the ordinary message if there was none.
  The shell's own "coming later" notice goes through `useItemActions({ notice })` so one stack draws both. `App` owns the key-by-view
  preview share, the live engine and cache, and the Settings handoff.
- `eslint.config.mjs` owns the import policy. The Mac imports contract-scope libraries and the shared UI only.
  The service app can compose service and contract libraries. Platform code can import other
  platform code. Concepts can import platform and contract libraries, their own concept, and
  listed upstream concepts; lifecycle and topics cannot import each other. SDK can import
  contract, which has no internal dependencies. No project can import an app or the test tool.
- Boundary fixtures live in each importing project's `src/__boundary_fixtures__/`. The tool at
  `tools/boundary-check` resolves them via the locator used by the Nx ESLint plugin and lints
  them with the actual repository config. The files never become real dependencies. The allowed
  platform fixture uses store → AI because jobs → store makes the reverse edge a cycle.
- `tools/hash-boundary-inputs.mjs` hashes cross-project metadata for lint and additionally
  hashes sources and fixtures for boundary tests. This does not introduce project edges.
- `.github/workflows/ci.yml` runs the unit phase before uncached, serial integration checks
  on Linux and macOS. A hosted `native-plan` job runs `ci.mjs native-plan`; the macOS
  job runs only when it outputs `selected=true`, and `Common checks` gates on both. `tools/project-selected.mjs` validates
  Nx's JSON selection. `tools/build-mac-bundle.mjs` checks the native CLI pin before bundling.

See [commands](commands.md), [service storage and local API](service-storage.md), and
[testing](../standards/testing.md).

## Properties core

- `packages/properties/src/definitions.ts` owns item and property registration, key encoding, kind
  schemas, view capabilities, and grouping. `evidence.ts` owns provenance schemas, material
  clocks, access checks, and read sets. Material lookups reuse a prepared statement per
  scoped database, not cached evidence; each lookup still reads current data in that scope.
- `properties.ts` owns guarded effective/computed reads and search in caller-provided snapshots,
  authored and source writes, material reports, one-hop freshness, withdrawal/gain, and atomic
  events and reactions. `storage.ts`
  owns scoped SQLite snapshots, slot replacement, the effective content comparison, indexed
  dependency lookups, cleanup of unregistered snapshots, and cycle detection. Its scoped
  slot-header statements detect absent values without a second lookup for the payload.
- `computers.ts` binds definitions to durable jobs and supplies the scoped read context and
  three publication guards. `tuning.ts` owns model debounce and maximum wait.
  The registered conversation batch owner in `properties.ts` can revalidate
  matching readable slots without rewriting the dispatched manifest or compute time.
  Its outcome observer is publication-only; permission withdrawal still uses reverse support.
- `schema/properties.ts` defines the tables discovered by the store migration glob.
  `packages/store/migrations/0002_properties_core.sql` adds the tables and FTS5 index.
  `search.ts` maintains current projections, name evidence, and guarded FTS matching.
  For the five opted-in generated text slots, accepted private coverage selects Markdown
  plain-text indexing on rebuild. Older results and other text retain literal indexing.
- See [property authoring](properties.md) and the [production registry list](property-schema.md).

## Slack setup and health

- `packages/sources/src/records.ts` owns source projections and the one-way identity lock.
  Call `lockSourceIdentity` in the transaction that first enables ingestion or writes
  source-owned work. `health.ts` owns separate coverage, access issue, validation notice,
  and ingestion/validation delays, plus the transaction-aware writer. `schema.ts` exports
  migration-discovered tables; the store does not import the concept. Migration
  `0005_slack_sources.sql` has no seed.
- `packages/source-slack/src/manifest.ts` loads the manifest and explanations by module URL.
  Keep `manifest/` beside the package's `dist/` when packaging the service. `validation.ts`
  bounds the Slack Web API and Socket Mode checks and returns safe outcomes.
  `lifecycle.ts` classifies attributed callbacks for future intake, not for the probe.
  `test/fake-slack/` serves invented protocol data with no production settings override.
- `apps/service/src/sources/coordinator.ts` serializes mutations and saved checks, owns the
  retry timer, and leaves readiness independent. `sources/state.ts` defines the internal
  protocol and shared transition guards. `sources/writer.ts` runs in the writer
  thread and commits safe receipts with state and change entries. A check carries the
  saved pair's slot version for stale-outcome protection. Neither route nor worker
  responses expose secret references. The internal worker protocol carries metadata,
  never credential bytes.
- `managed-secrets.ts` takes a single turn for both stages and activation; unbound slots
  use the existing fenced collector. Private references are reserved by the API and
  configuration schema. Slack bindings (including tombstones) have installation scope,
  even if the test secret store has boot-local bytes.
- `apps/mac/src/app.tsx` owns the Settings page mode, section selection, connection and return focus.
  Toolbar, native menu and warning entry begin at Sources. The hidden normal shell stays mounted but
  inert, and the scratch list suspends row effects until return. The shared Settings layout puts the
  portal outside its scroller and remounts the active section on navigation.
- `apps/mac/src/settings/preference.ts` owns the session-scoped per-key writes and distributes the
  existing motion config reads. Read serials and committed revisions fence stale results; a bounded
  read or an exact replay resolves an uncertain write without polling. `packages/contract/src/appearance.ts`
  owns the theme/layout and conversation key sets, schemas and defaults; both service compositions
  register them in `namespaces.ts`. The SDK suppresses automatic retries for these keys and shortcuts
  so the controllers can observe uncertainty. Timeline consumers subscribe to `appearance.state` and
  read `getConversationPreferences()`; it requires no Settings mount and excludes unsaved intents.
  `servicePreferenceKeys` in the same contract file holds settings about the local service. They share
  the controller, the SDK rule and the `ui` namespace. `settings/field-feedback.ts` words the save
  state for any of these fields; `sources/rejected-events.tsx` is the Sources toggle.
  `sources/sources.tsx` owns the session-scoped five-second refresh, coverage and setup forms.
  The shell suspends its own source read while Sources is open and takes only the warning
  classification from that screen's accepted read before refreshing on exit. Changing the shell's
  session does not replace the screen's client lifetime or cancel its actions.
  Password drafts stay in the masked inputs; only a retry key survives an uncertain result.
  The SDK does not retry token submissions automatically. The browser command accepts no URL
  from the WebView. See [test and real-workspace checks](slack-setup.md).

## Slack history and originals

- `tools/reingestion/` holds `switch.sh` (old and new profile switching, tested in
  `tools/verify/reingestion-switch.test.mjs`), the counts report, the depth setter, and a rehearsal
  that boots the built service on made-up Slack in its own folder. `show-app.mjs` serves the real
  Mac interface in a browser for that rehearsal. The steps are in
  [clean reingestion](clean-reingestion.md). `installed.sh` installs, updates and goes back for the
  signed app, and `spare-account.sh` tries it in a spare macOS account; both are tested in
  `tools/verify/reingestion-installed.test.mjs`, and the steps are in
  [set up the installed app](installed-setup.md). The fixture's fake remount
  preloads a device-number override; its root `package.json` stops Node's
  cwd-based preload lookup before it reads outside the fixture.
  The fake replacement probe scopes retirement to the pending start's transaction ID,
  not the installed version, which is still the failed version while a new restore drains.
  `set-depth.mjs` uses a read-only
  precheck and verified namespace readback; `service.mjs` adds a fixed authenticated
  installed mode through `tools/mac/read-installed-bearer.mjs`.

- `packages/sources/src/records/` holds common record schemas, ordered common writers,
  references, and evidence. The writer uses the Properties registry and enqueues registered
  followers in the same transaction as the identifier-only changes. `connector.ts` is the
  service-internal connector contract; the older `records.ts` still owns connection metadata.
  `records/identities.ts` exposes transaction-only `ensureSourceIdentity` and
  the loaded/SQL known-place rule. Slack's `map/identities.ts` collects the admitted author,
  containing place, and legacy user or channel selections before the existing record write.
  The deferred normalizer uses the same transaction-local anchor cache (source, kind, native ID)
  for rich selections. The lookup is not authorization. New account anchors coalesce a profile
  continuation in `packages/source-slack/src/directory.ts`, resuming from its cursor when idle
  or when the profile scan has handed off to VIP. `directory-writer.test.ts` inserts an anchor
  between the committed profile scan and the next job to cover that lost-wake window.
  Reference-only places can acquire names through normal positive membership discovery.
  Neither gates reply placement.
- `packages/source-slack/src/read.ts` validates bounded Web API requests and responses.
  `map/` maps markup, records and visible references without fetching any linked target.
  `message-content.ts` retains bounded optional content leaves without changing legacy
  file-name validation. Its schema helpers expose decoded shapes to keep nested Zod
  types out of the emitted history, reply and live envelope declarations.
  `map/translate.ts` exports `translateSlackMessage` through
  `map/index.ts`; `map/mrkdwn.ts` tokenizes Slack syntax before entity decoding.
  The pure translator takes one parsed body and caller-bound lookups, chooses blocks,
  text or standalone cards, and writes a Markdown draft plus evidence. Evidence paths
  are relative to the parsed body; text ranges are UTF-16 offsets in the original field.
  `mapMessage` passes only bounded body leaves and a deferred normalizer to the common
  writer; history, live intake, recovery, reconciliation and exact originals share it.
  `CommonRecords.message` invokes the hook after ordering and omission rules accept a body
  change. For a pre-existing row with no tuple, an accepted legacy body change, a newer
  body-bearing edit, or an authoritative restoration can create the tuple. Rich fields on
  an otherwise unchanged observation do not normalize an old row.
  Migration 0040 adds the private `source_message_bodies` tuple (Markdown, accepted
  body revision, parsed original, translation evidence and context) and nullable place
  sharing evidence. The tuple commits or clears with the legacy original; reaction and
  observation-only changes leave it alone. Explicit and inferred tombstones clear both
  bodies while retaining the message identity; place access withdrawal leaves stored bodies
  intact and revokes access and dependent material. The body context uses the verified binding's
  workspace ID, the accepted permalink, native place ID, and tri-state sharing. No Markdown
  trust tokens are stored and no consumer reads the tuple.
- Migration 0041 adds empty `source_emoji` anchors. Only non-code rich emoji in the selected
  message body can anchor; colon text, cards, usable Unicode and unresolved tone variants
  cannot. The writer binds place scope to the accepted source and native place. Explicit
  non-shared evidence plus the verified team ID uses workspace scope; all other cases use
  place scope. A transaction-local cache shares one returning upsert per scoped shortcode.
  Anchors commit with body evidence, survive edits and deletion, and alone confer no artwork access.
- #216 adds migration 0048's private Slack emoji tables and `source-slack/src/emoji-job.ts`.
  It follows a durable, bounded rowid scan of those existing anchors. `emoji-catalog.ts`,
  `emoji-download.ts`, `emoji-image.ts` and `emoji-ownership.ts` own map validation,
  the pinned download, the bounded format checks, and batched place/account proof.
  The downloader carries a fixed refusal rule from the detailed checker or transport.
  `emoji-job.ts` emits it only after committing an unavailable row; `history-log.ts` logs only
  stage, code and rule. The retained row's daily revalidation still owns retry timing.
  SourceWriter forwards verified scopes and the connector forwards real socket reopens.
  `history-transport.ts` also carries explicitly injected rehearsal image bytes through the
  same detailed checker; the live connector has no fixture path.
- `apps/service/src/preview-emoji.ts` proves canonical selected occurrences against stored
  pair evidence and active local artwork. `view-rest.ts` appends approved descriptors on
  its final fenced turn; POST `/v1/items/:id/preview/emoji` reuses preview membership and
  re-proves only its entries. Neither compact projections nor AI read private artwork.
  `store/src/preview-emoji-changes.ts` coalesces evidence-only losses; hard body/access
  purges still use the existing tracker. All never queries the picture tables.
- `apps/service/src/sources/emoji-ai-isolation.test.ts` samples the real generated
  combined title and summary request at the injected provider transport. It compares
  settled model state, grouping and stored vector bytes before and after private
  artwork commits, then deliberately samples assembly again with identical
  provider settings. `emoji-job.test.ts` uses the fake clock and streamed
  downloader to exercise demand discovery, storage, pacing and restart.
- `apps/mac/src/live/preview-emoji.ts` requests deduplicated native byte batches and owns
  preview-lifetime object URLs. `OpenConversation` calls the hook above its `ScrollAnchor`
  so async shortcode fallback triggers the same pre-commit snapshot as header changes.
  The timeline receives a slot resolver; the read-only Markdown adapter decorates only
  canonical emoji slots from the admitted preview. The shared `MarkdownEmojiPicture` and lab
  demonstrate fixed geometry, exact shortcode fallbacks and reduced-motion stills.
  Replay uses recorded sharing and falls back to the owning message's native place ID for
  pre-0041 evidence. It cannot recover a tone the old parser discarded.
  `session.ts` and `pacing.ts` own user-binding checks, observation ordering and rate floors.
  `backfill.ts` owns window barriers, committed page checkpoints, exact-job reconciliation and
  separate coverage for history windows and discovered threads. `originals.ts` retrieves messages
  or ranges without advancing the initial scan and applies gaps only to the relevant scope.
  Exact recovery fetches outside the write, then checks the current place epoch and Lifecycle's
  `stillNeeded` in the shared write transaction. It reports recovery only after the common
  writer admits the body and the committed winner still has its original. Lifecycle owns the
  attempt, retries, and disposition publication, including independently restored originals.
  When an imported reply projects before its root, background exact recovery yields to the
  pending import thread page instead of issuing a competing exact-time read.
- `apps/service/src/sources/history-transport.ts` bridges the writer to main-thread credential
  access. `database-worker.ts` composes history and properties before starting jobs. The
  common-record and Slack history schemas are migration-discovered in `packages/sources/src/schema/`.
  Migration `0007_slack_history.sql` is additive and does not seed data.
- See [Slack history wiring](slack-history.md).

## Slack live intake and gap recovery

- packages/source-slack/src/live/ validates Slack deliveries, owns the
  manual-ack wire adapter, and applies durable intake, receipt maintenance and
  staged membership checks. catch-up/ owns bounded recovery obligations,
  thread discovery, traversal evidence and interval coverage.
- `catch-up/recovery.ts` parks and resumes a fixed gap scan after same-session
  interruptions. `catch-up/reconciliation-status.ts` combines the oldest pending
  boundary with the newest opening. `catch-up/reconciliation.ts` admits scheduled
  history after gap history and thread seeding finish, reserving replies for
  the gap until recovery completes. See [gap continuation](../decisions/slack-gap-continuation.md).
  Its `sessionReady` also wakes import pages parked by a lapse (see [history](slack-history.md)).
- `live/event.ts` derives the live account projection from `read.ts` without
  directory-only custom fields. Directory snapshots retain their own validation.
- `live/event.ts` extracts the root address from matching unedited message copies.
  `live/intake.ts` atomically records the receipt and schedules the existing
  `catch-up/recovery.ts` live-thread read after access confirmation.
- `live/event.ts` classifies revision-free plain-text locale candidates before
  the shared Slack message parser. It defines the closed gap diagnostic and
  labels rejected known events by decoder family. `live/intake.ts` owns committed baseline
  proof and pending disposition, including terminal no-content receipts fenced
  to the actual gap. Its shared receipt writer checks the insert before advancing
  `lastAcceptedAt` in the same transaction. It registers gap starts through
  `SlackSession.afterCommit` with a fixed writer rejection site where applicable.
- `live/rejection.ts` holds the closed lists and turns schema issues and copy differences into the
  optional rejected-event detail. `live/intake.ts` checks the `ui.logRejectedEvents` setting and
  settles resends of a rejected event. See [the decision](../decisions/slack-rejected-events.md).
- apps/service/src/sources/live.ts owns socket lifetimes, refresh handover,
  and ephemeral ack handles, including receipt-backed staged retries. It passes
  fixed gap causes to the writer rather than logging speculative starts.
  database-worker.ts installs the boot hold and
  registers the live and recovery jobs before lease recovery. It owns the
  opt-in Slack fault fixture's temporary triggers.
  The existing `slack_history_event` callback in `boot.ts` calls
  `apps/service/src/sources/history-log.ts`, which projects the fixed gap fields
  at `info` and leaves other Slack history diagnostics at `debug`.
  `apps/service/src/live/transport.ts` checks the committed Slack gate before
  admitting built-in Browse reads and streams, including replacement snapshots.
  Restart recovery uses the last durable live confirmation as its start anchor;
  the initial history cutoff is only a fallback before any live confirmation.
- packages/sources/src/schema/slack-live.ts defines live and catch-up state.
  Migration 0012_slack_live.sql installs the new tables and binds existing
  source material to source and place visibility without changing property
  versions. Properties checks that evidence at reads, search and publication.
- See [Slack live coverage](slack-live-coverage.md) for clock, access and
  recovery invariants. The fixture's wire frames are in
  packages/source-slack/test/fake-slack/socket.ts.
- Writer-level mapping and receipt maintenance proofs live in
  `apps/service/src/sources/live-mapping.test.ts` and `live-retention.test.ts`.
  `source-live*.int.test.ts` drives the emitted worker through access holds,
  paging failures, absence inference, staged promotion, and restart.
  `source-live-recovery.int.test.ts` counts and checks serialized gap records;
  `live-writer.test.ts` covers rollback after registration and generation fences,
  and `main.int.test.ts` checks the startup record in the real service log.
  Its pre-boot fixture calls `registerSourceChanges(db)` before
  `writeSourceHealth`, which records a change on that fixture's database handle.
  `model-freshness.test.ts` drives the writer and broker in process: the combined generated recipe
  per row, 100 parked jobs per case, and independent Slack and Jobs clocks. Its
  case-local `FixtureClock` drives the real worker through the full 95-second
  virtual release window, and its finish hook joins the body before draining and
  disposing resources. See the [fixture notes](slack-live-coverage.md#model-freshness-fixture).
  An access page held across heartbeat updates must schedule its
  successor using the latest committed confirmation, not the confirmation
  captured when the page was requested.

## Slack background reconciliation

- `packages/source-slack/src/catch-up/reconciliation.ts` owns recent targets, per-place plans,
  durable discovery/history/replies continuations and the separate daily selection. It uses
  `SlackIntake.discover` for positive membership and `CommonRecords.reconcileMessage` for
  positive writes. `reconciliation-status.ts` projects authorized committed summaries.
  The writer uses the existing containing-place anchor read (or one read per place per
  transaction) and lazily preloads possible rich selection IDs in page batches. An unchanged
  page never invokes the deferred normalizer.
  A newer partial pass leaves the last all-known-eligible summary intact; its pending and limited
  spans show the newer work separately.
  The scheduler does not change known-gap lifecycle or run a second importer.
- Migration 0038 adds the reconciliation ledger, import-page proof provenance and last event
  receipt timing. No upgraded import page or live confirmation becomes proof by migration.
- `sources/writer.ts` records both trigger actions with installation receipts. The worker owns
  startup admission. The Mac connection controller sends the independent once-per-open signal;
  Sources polls committed coverage and sends explicit sync actions.
- See [the decision](../decisions/slack-reconciliation.md) and the emitted
  `apps/service/src/sources/source-reconciliation.int.test.ts` fixture. Its admission
  test counts seed writes by the durable seek key and holds the first successor read to
  inspect the original committed frontier. It confirms 101 places (one more than a seed turn)
  but imports three: a trigger records the others' pages as read, with proof. Without the proof,
  every place is reread from the start. Wait for the first import separately
  from the first frozen read; the two have different workloads. The 120-place daily
  fixture imports only the days that hold messages and puts new replies in every third place.
  It steps the clock between reconciliation Jobs claims using committed SQLite
  state and reads Sources once the cycle settles. Polling Sources on every step queues
  projection work on the same writer. The worker's development-only clock can expire a
  reconciliation slice without expiring its Jobs claim.

## Participants

- `packages/participants/src/projector.ts` composes Properties and jobs, seeds existing
  accounts, and owns authorized query/action projections. Source writes coalesce their
  durable follow-ups with `ApplicationDatabase.beforeCommit`. The profile roster batches
  visible views, proof links, directory observations, and choice anchors. The picker applies
  search before loading Properties slots for its returned page. `topology.ts` owns scoped
  split/join ID allocation and keeps shared history separate from visible memberships.
  Public ranking reads candidate actors through the activity index and checks the activity
  scope as well as affected-place access. The visible before/after membership delta drives
  author notifications and reply withdrawal, not the private candidate graph. `trust.ts`
  and `joins.ts` admit and evaluate versioned identity proof bundles. The projector's
  exact-account permit is independent of membership and labels; the existing account-access
  notification withdraws its reverse support. The presentation-only label lookup reads an
  exact account's personal choice (a non-indexed text property) without substituting a
  participant or changing recipe inputs.
- `ledger.ts` persists immutable choices and assignment revisions; `choices.ts` resolves
  eligible anchors. `relationships.ts` maps current bound directory facts and workspace
  evidence; `importance.ts` evaluates eligible Slack message turns and expiry.
  `behavior.ts` updates exact samples for dirty or due places and reads indexed samples
  when an affected view needs publication. Migration 0011 adds the queue and sample tables.
- `packages/source-slack/src/directory.ts` owns the durable manager/profile cycle, the
  distinction between partial directory summaries and dedicated profile clears, and the
  private VIP-reader port. Its existing bounded pass can fill unknown user display facts without
  a manager field; a display-only read does not classify the account or replace an ordered fact.
  `apps/service/src/sources/source-directory.int.test.ts` drives restart, reconnect, and caption
  changes against the emitted writer and can hold a broker reply
  across a settings commit. `packages/sources/src/records/writer.ts` provides normalized
  evidence versions, stream clocks, and synchronous projection change hooks.
- `packages/participants/src/schema.ts` and the directory schema are registered through
  the store migration glob (migration 0010). `apps/service/src/participant-http.ts`
  owns opaque cursors, guarded route dispatch, and ordinary action receipts.
  `packages/contract/src/participants/` defines the wire schemas and SDK projection.
  `apps/service/src/participant-membership.test.ts` composes two bound installations with real
  conversation author resolution and checks that a private join leaves the denied reader's
  responses unchanged.
  Migration 0039 adds source ordering markers, provenance and independent display defaults,
  the private singleton kind marker, and the seed-account binding. It does not rewrite existing
  accounts, places, participants, or messages.
- See [participant projection](participants.md) and [Slack evidence](../decisions/participants-slack-evidence.md).

## Slack conversation formation

- `packages/conversations/src/units/` owns exact Slack-time partitioning, gap-neighborhood
  lookup, cut inheritance and placement. `identity/` owns shared continuation, anchored
  evidence edges, and before/after history. `maintenance.ts` owns seed/reflow checkpoints.
  `units/placement.ts` can extend a current, closed, uncut run/segment without
  reading the cohort; `units/extension.ts` proves owner and unit closure with
  migration 0044's covering-index seeks. `identity/storage.ts` records current
  assignments separately from first-placement/move history. The grouping
  writer uses the proved anchor for the synchronous source wake; dirty-unit
  refresh still handles part replacement, vectors and other dependencies.
- `visibility/replay.ts` owns ordered historical retirement, current structural replay, and
  the resumable prefix phases used only by background refresh. Migration 0033 adds private
  `conversation_replay.work_progress`; `visibility/projection.ts` prepares observer inputs
  and applies changed-only batches at final publication.
  `visibility/properties.ts` owns the five rule projections and diffs their reverse keys.
  `conversations.ts` publishes those rules from the final, indexed readable cohort before
  view observers run; the message metadata read in `visibility/read-port.ts` doesn't load
  bodies. Compact row/collection/place/author/target/witness evidence is backed by exact
  reverse loss routes. Placement itself does not revoke an entire neighborhood.
  `links/` admits direct citations and maintains proof on source changes. The package's
  `schema/` exports tables to the store migration glob. Migration 0013 adds formation;
  0014 adds the durable replay basis so ordinary catch-up reads only the suffix.
- `database-worker.ts` installs the CommonRecords hook before Slack intake and connects
  the Participants read/invalidation ports. Internal log kinds are
  `conversation.membership.changed`, `conversation.merged`, `conversation.split`,
  `conversation.link.changed`, and `conversation.visibility.changed`.
  Durable `conversations.reflow` and `conversations.refresh` jobs use identifier-only work.
  The latter has a separate `:rules` obligation carrying a binding and committed address
  cursor: at most four placements per turn, normal dirty-ref reconciliation, no shared
  readiness hold. Legacy slots can remain pending while a grouping is active.
  Slack liveness updates health without writing conversation history. The source issue hook
  in `live/intake.ts` reports real permission loss separately.
  `sources/source-prefix-rebuild.int.test.ts` uses the emitted development worker's
  private permit-hold trace to check each rebuild turn, the separately measured
  settle commit, and stop/restart. The witness edit dirties the old merged row
  before the terminal publication. The ungated overlap samples after that
  separate reconcile, while the old publication is still current. On later
  samples the snapshot polls first if it has not yet crossed publication.
  A first read at the terminal head can wait for reconciliation and return
  fresh data but cannot prove a crossing. The prefix fixture hold parks
  `views.reconcile` only after a committed pending handoff, not the earlier
  witness-edit work. The separate `view-reconcile` conversation fixture
  command holds the same job for a saved judgment in `sources.int.test.ts`.
  The witness's edit timestamp stays below the separate
  Catch up filter now that the writer publishes Last activity eagerly. The
  shutdown probe takes the canonical Accomplice directory under the fixture
  account home and the fixture's data directory directly (the
  `ACCOMPLICE_DATA_DIR` override).
  See [the #100 proof](live-stream.md#prefix-rebuild-publication-100).
- `apps/service/src/database-client.ts` queues one detail turn at a time in the
  worker mailbox. `database-worker.ts` runs mutable projection, lets commit hooks
  settle, then seals through the Conversations read-only ports and transfers the
  validated UTF-8 bytes. `conversation-reservation.ts` owns the single-use
  shared deadline and claim. `conversation-http.ts` claims under the existing
  publication FIFO and submits synchronously; `boot.ts` revokes unclaimed offers
  before draining HTTP. The contract/SDK wire forms are unchanged.
  See [admission evidence](conversations.md#detail-admission-201) and the
  [admission decision](../decisions/conversation-read-admission.md).

### Attention, Topics, and Profile reply admission

- `apps/service/src/covered-writer.ts` separates action, projection preparation and committed
  sealing. `covered-reply.ts` validates legacy/extended attention and encodes non-page bodies;
  `covered-http.ts` signs pages, checks the sealed account gate and handles lost offers.
- `database-client.ts` shares the queue implementation across independent #201 and #208 slots.
  `conversation-reservation.ts` and `reserved-publication.ts` share handoff allowances and
  synchronous FIFO submission. `database-worker.ts` acknowledges actual release, including
  on abandonment. The action's request-local outcome travels with that acknowledgment.
- `packages/properties/src/{storage,evidence,properties}.ts` batch persisted slots, material
  clocks and grants within a read. `packages/sources/src/records/access-read.ts` checks direct
  committed grants independently of the change log. The conversation proof port also batches
  off-row topology witnesses for topic details.
- In the emitted service tests, `sources.test-support.ts` exposes the prepared offer to the
  abandonment barrier and the unparsed HTTP body to the caller. Use the emitted
  `CoveredHttp` with the emitted app so failures share the app's error classes. Attention
  detail and To do, topic detail and mappings, and the profile picker check the bytes of
  the fresh response after withdrawal rather than inspecting only the worker's reads.
  `source-attention.int.test.ts` withdraws the place behind a manager fact without touching
  the conversation's own place, exercising the raw support check in both attention seals.
  `source-topic-attention.int.test.ts` checks committed state on a separate reader while HTTP
  is still inside a live offer, before letting the reply claim it.
- See [verification and timings](covered-reply-admission.md) and
  [the decision](../decisions/covered-reply-admission.md).

### Grouping by outcome

- `packages/conversations/src/candidates/` finds explicit and serving-vector candidates.
  `guards/` owns hub and recurring/automated start rules. `judge/prompt.ts` owns the
  two versioned prompts, witness budgets, and semantic result checks.
- `grouping/writer.ts` handles discovery, reverse dependencies, pair/split jobs, and
  position-pinned unit input versions. It separates the attempted question and last
  accepted answer from current admission and effect proof. The readiness mode of
  `conversations.grouping.scope` drains genuine vector waits and marked pairs.
  `grouping/inputs.ts` captures authorized support and normalized side contents;
  `grouping/split-scan.ts` fits a complete authorized split prompt or selects unchecked
  messages and bounded overlap in exact source order.
  `identity/grouping.ts` applies anchored edges and model cuts through formation history.
  `visibility/replay.ts` admits cuts with their edge constraints as one effect.
- `conversations.ts` connects CommonRecords changes, including removed citation targets.
  `database-worker.ts` registers the grouping jobs before recovery and registers the unit
  input provider before optional embedding setup. `embeddings-worker.ts` and
  `packages/embeddings/src/embeddings.ts` wire vector publication and serving-space
  promotion as before. The separate usable-serving callback wakes only grouping's
  durable waits, not topics or a grouping seed.
- Migration 0015 and `packages/conversations/src/schema/grouping.ts` add grouping work,
  dependencies, split progress, and effect ownership; migration 0016 updates the
  `packages/ai/src/usage.ts` ledger for maintenance calls with no job ID. Migration
  0017 indexes scoped unit pages, reverse work lookups and recurrence anchors.
- `packages/conversations/scripts/eval-grouping.ts` and `grouping/evaluation.ts` normalize
  and score the archive. `grouping/comparison.ts` uses the evaluation-only `judge/evaluation-baseline.ts`
  for the old prompt/validator and enforces one possible-handoff cap over both versions.
  `apps/service/src/grouping-maintenance.ts` handles the locked
  provider path through the shared broker, with either kind of connection. See [grouping operation and tests](conversations.md#grouping-by-outcome).
- `apps/service/src/sources/source-formation.int.test.ts` and `source-grouping*.int.test.ts` drive the formation walkthroughs over
  the emitted detail route. The development-only writer fixture supplies CommonRecords
  and finished-outcome inputs; `grouping.test-support.ts` scripts language responses and the development-only
  `vector-fixture.ts` gives made-up local vectors by phrase.
  `legacyConversationSeed` uses the current CommonRecords writer on a pre-0013 database:
  its access and place writes read the full `source_places` row, including 0028's
  `dm_peer` and 0039's `ordered`, `reference_only`, and `destination_observation`.
  Add newer columns the seed writer needs to `writerColumns` so the fixture can
  drop them before startup and the emitted writer still runs the real migrations.

## Local, gitignored working areas

- `data/`: the real Slack sample (`data/slack-sample/`) and lab data scripts and outputs
  (`data/lab/`). Never commit.
- `.venv-embed/`: Python environment for local embeddings (Qwen3-Embedding-0.6B via sentence-transformers).
- `context-human/notes/`: roadmapping working notes.

## AI configuration and Settings

- **The path of a model call:** `ai-broker.ts` (order of steps) → `ai-adapters.ts` (one adapter per
  connection kind; the only provider-specific code) → `ai-send-permits.ts` (permits an edit can
  withdraw) → `ai-jobs.ts` (`AiDispatchWriter` inspects, saves the permit and settles). See
  [one sender](../decisions/ai-one-sender.md). `ai-send-target.ts` is what the writer hands to an
  adapter, `ai-send-ledger.ts` the unsettled sends, `ai-input-budget.ts` the paid answers per input.
- `apps/service/src/ai-connection-health.ts` picks how a connection's health works:
  `ai-endpoint-health.ts` for API keys, `ai-session-health.ts` over
  `packages/ai/src/sessions.ts` for accounts.
- `apps/service/src/ai-daily-limit.ts` counts today's checks, refuses the one too many, wakes what waited
  and works out the average per conversation. `ai-daily-limit.test.ts` covers counting, waits and wakes,
  `ai-daily-reads.test.ts` what Settings and Incomplete checks say. See [daily limit](ai.md#daily-limit).
- `apps/service/src/ai-runtime.ts` joins health, ledger and saved waits for the writer. It separately schedules `ai.timeout.diagnostic` for first
  API timeouts. `ai-check-retry.ts` owns saved slots, the scoped batch drain
  and producer-owned rebinding of interrupted AI carriers (migration 0047).
  Slots are kept by connection and follow their step to the one it uses now.
  It also holds back a check that alone keeps meeting a limit; `worksSince` in each health says
  whether the connection worked meanwhile. Tests: `ai-failing-checks.test.ts`.
  `ai-recover-dead.ts` owns the private versioned audit,
  conservative upgrade spending gate and bounded AI retention, including finished
  retry carriers and genuine execution stops.
- `packages/ai/src/outcomes.ts` defines the closed diagnostic fields; the adapter
  transport sanitizes codes and captures stop evidence before the broker crosses IPC.
  API inference uses a 45-second transport deadline and probe requests use ten
  seconds. Jobs' optional destination timing separates FIFO wait from a
  grant-started guard. `claude-deadline.ts` supplies the cutoff shared by the Claude
  child and its parent.
- `apps/service/src/live/transport.ts` returns a typed catch-up response for
  Browse until a safe snapshot exists. Refresh can promote a short ordered prefix
  during import; the legacy whole-prefix eligibility rebuild is still in `visibility/replay.ts`.
- `packages/ai/src/tasks.ts` owns the language steps (`checkSteps`) and `routing.ts` the one
  answer to which model a step uses (`resolveCheck`; tests in `apps/service/src/ai-routing.test.ts`). `connections.ts` owns connections, bindings and
  saved model lists; `claude.ts` the checked Claude account shape; `defaults.ts` the embedding
  seed. Tables are in `schema.ts` and `schema/connections.ts` (migration 0049).
  `configuration.ts` plans an edit against a snapshot, applies it, and records readiness
  changes; `config.ts`, `models.ts` and `readiness.ts` own structural checks,
  model capabilities and readiness, including temporary credential-store failures.
- `embedding-space.ts` owns canonical identity, selection, and active
  membership. `resolution.ts` owns embedding pins and result provenance. `usage.ts` and
  `rates.ts` own call reservations, finalization, aggregation and estimates.
  `provider.ts` and `clients/` adapt provider discovery, transport policy,
  structured generation and embeddings.
- `apps/service/src/ai-http.ts` maps the catalog routes to the writer and
  performs setup probes with `ManagedSecrets`. `ai-writer.ts` commits owner edits with
  receipts, readiness events and unblocks, then lets waiting work follow the new choices.
  `ai-writer.test.ts` interleaves local model checks and a space promotion
  between preparing and committing a remote edit.
  `ai-jobs.ts` owns queue admission, the lease-fenced start and publication checks.
  `ai-setup.test-support.ts` sets AI up in tests with the owner's edits or the API.
  `ai-worker-port.ts` keeps the credential-bearing network call in the Keychain-owning
  process. `ai-fixture.ts` is test-only composition.
- `ai-service.test-support.ts` (`aiService()`) runs the queue, HTTP edits, adapters and writer in one
  process with a fake clock. Use it for anything about connections: `ai-connections.test.ts` covers
  several at once and permits. Its missing-model case uses a separate step that follows the main
  model on the same connection; summary no longer has a separate route from details.
  `ai-connection-stops.test.ts` covers what a stopped one reports, key hints and
  Try now, `ai-account-health.test.ts` one account's health and recovery,
  `ai-upgrade.test.ts` the work that waited in the release before. `ai-sequences.test.ts` runs random
  events, restarts and crashes from fixed seeds, with and without a changing daily limit. After any change to retries, pauses or sends, run a
  few hundred more with `SEQUENCES`, as its header shows, and give each mistake its own named test.
  `ai-process.int.test.ts` uses it to check shared pauses and probe backoff at
  1,000 parked keys and streak recovery after five distinct bare 400s. The
  private fixture clock changes scheduling and when a check counts as sent, not Slack access.
- `packages/contract/src/ai/` defines wire schemas; the SDK projects methods
  from the catalog. Credential writes do not automatically retry a lost
  response; replay requires the original action key and re-entered key.
- `apps/service/src/ai-incomplete-checks.ts` counts waiting work for Settings, and authorizes and
  pages status under
  the publication permit. It reads the separate writer-owned storage gate
  without waiting on credentials. `apps/mac/src/ai/incomplete-checks.tsx`
  lists them in Settings › AI and reopens the standard preview with a fresh
  admission read.
- `apps/mac/src/ai/` owns Settings › AI and first run's AI step. `settings.tsx` is the one page and
  saves its choices. `use-ai.ts` reads what it shows and has the shared save and error helpers;
  `providers.ts` has the words without React: names, stop messages, waiting counts, areas and what a
  disconnect does. `provider-list.tsx` draws the entries, their inline editors and the action a banner
  shares with its entry; `connect-form.tsx` connects a company or an address; `model-field.tsx`
  searches the models of every connection. `choices.tsx` saves the choices and draws the main model,
  for Settings and first run alike. A save waits for the one before it and runs whatever became of that,
  because leaving the limit's field saves it as the next button is pressed. Only turning AI on does not follow a limit that failed. `daily-limit.ts` has the words and
  the number format of the limit, `daily-limit-field.tsx` the field. `readiness.ts` says from the configuration what an empty To do needs:
  a main model, AI turned on, or a model that works.
  `settings/ai.test-support.ts` is the stateful fixture behind both the tests and the screenshots.
  Usage uses the shared data table. Queries share the app TanStack cache; password fields never feed React state or mutation
  cache. The Mac imports only SDK/contract surfaces.
- See [AI integration notes](ai.md) and [rate basis](../decisions/ai-rates.md).

## Keyboard shortcuts

- `packages/contract/src/shortcuts.ts` owns action IDs, labels, defaults, eligibility,
  normalization, reservations, and effective-map validation. `apps/service/src/namespaces.ts`
  registers the schema in both writer compositions.
- `apps/mac/src/keyboard/preference.ts` owns the confirmed override map for a service session,
  one write intent, and recovery. It observes accepted reads from `settings/preference.ts`;
  Motion still schedules the usual config reads. `proposal.ts` computes canonical conflict
  transfers and resets without mutation. The SDK excludes this key from transport-level replay.
- `apps/mac/src/keyboard/dispatch.ts` owns configurable key handling and the 750 ms prefix.
  `app.tsx` registers app commands; `shell/mac-shell.tsx` registers shell and list commands.
  `live/scratch-list.tsx` shares movement with the fixed arrow path. Preview hiding is a layout
  change, not a new list subscription or a row-motion commit.
- `keyboard/hints.ts` projects hints, `shortcut-list.tsx` renders searchable groups, and
  `settings.tsx` holds local drafts and confirmation dialogs. The app sheet's overlay target is
  outside both shell modes; the recorder uses the existing Settings scope.
- `connection/native.ts` queues hint projections; `src-tauri/src/main.rs` owns two mutable menu
  titles with no native accelerators, and emits their clicks to `main` only.
  Edit's separate Undo item action also emits a click; the platform text Undo stays intact.
- **App icon (#271):** `packages/ui/src/app-icons/*.svg` are the only copies of the two drawings.
  `app-icon.tsx` beside them shows them in Settings; `src-tauri/src/app_icon.rs` embeds the same files,
  swaps `#c6a0f6` for the accent and gives AppKit the SVG. Its accent table is tested against
  `tokens/shipped.ts`. `app.tsx` calls `set_app_icon` only with a confirmed icon and accent, so a
  disconnect or failed read leaves the Dock alone. `icons/icon.icns` is mauve Check at every size, and
  `icon.png` stays small because Tauri embeds it uncompressed. Remake both if `check.svg` changes.
- `packages/ui/src/components/keys.tsx` renders mixed branches. `components/shortcuts.tsx` owns
  the grouped rows, binding edge, and reserved editor slots for Reset and feedback. The sheet uses
  stacked `TextField` and full-width read-only rows. The gallery's `keys-binding` and
  `shortcut-rows` specimens are listed in the independent browser inventory. The two side-by-side
  lab previews share the specimen titles, so `ShortcutGroup` labels a group instead of creating
  duplicate landmarks; give nested specimens a level-3 heading.
  In the ordered-header specimen, conversation titles nest under the level-3
  specimen heading (`headingAs="h4"`); dock styling follows the title slot, not
  its heading level. List and reading landmarks are named by mode and theme.

## Local embeddings

- `packages/ai/src/default-embedding-model.ts` owns the immutable Qwen F16 pin.
  Store migration `0009_pin_default_embedding_model.sql` adopts it for the
  untouched default only. The verification script
  `packages/embeddings/scripts/render-default-embedding-adoption.ts` and
  `runtime/default-adoption.ts` verify local bytes against publisher metadata
  and render the guarded migration. Only `runService` opts the writer into
  publisher requests. `publisher-network-guard.test-support.mjs` is a
  tripwire for the emitted service guard test, not a download fixture.
- `packages/embeddings/src/runtime/` owns managed downloads, file evidence, the
  node-llama-cpp adapter and independently leased local batches. `recipes.ts`
  formats authorized fields, and `inputs.ts` defines the position-pinned provider
  registry. `experiment9*.ts` and `scripts/check-experiment9.ts` own the local gate.
- `storage.ts` and `schema/embeddings.ts` own the vector and support ledgers;
  store migration `0008_local_embeddings.sql` installs them.
  `packages/store/src/vector-extension.ts` resolves the installed sqlite-vec
  loadable; the database checks the loaded extension version. `similarity.ts`
  resolves the serving snapshot and ranks only eligible inputs. `rebuild.ts`
  pages the baseline, sweeps extras, replays the log, and fences promotion.
- `embeddings.ts` is the service-only facade for provider registration, producer
  obligations, Jobs publication, retirement and status. It registers job types
  before core recovery but defers reconciliation until optional vector startup.
  `#signalWork` commits usable-serving edges with embedding unblocks;
  `#advance` announces serving-space promotion, not same-space readiness.
  Jobs `ensureDue`
  shortens debounce without changing last-trigger order or retry floors;
  `reserveBackground` admits a replay page and then bounded building work.
- `apps/service/src/embeddings-worker.ts` starts extension loading and model validation
  on a background turn and composes local model work and authoritative
  property clocks.
- `packages/contract/src/ai/index.ts` and `routes.ts` define the typed status
  operation; `apps/mac/src/ai/embedding-status.tsx` renders it as Similar text
  under Supporting models, with session-scoped polling. See [operating notes](embeddings.md).

## Design system

- [The design system](design-system.md) holds the rules for how client screens are drawn, and
  [the UI standard](../standards/ui.md) holds the rules for interface code. ADR-012 to ADR-015 record
  the decisions.
- `packages/ui/src/tokens/` owns private shipped palettes, perceptual color correction and WCAG
  measurement, the required pairing inventory, and the CSS variable mapping. `scripts/generate-theme.ts`
  emits or checks `styles/theme.generated.css`; both hosts use it. Prettier skips that generated CSS.
  `styles/base.css` imports fixed
  tokens, bundled fonts and Tailwind; `public/licenses/` is copied into both web bundles.
- `packages/ui/src/components/` owns the production controls, fields, display components, keys,
  overlay wrappers and `OverlayScope`. `buttons.tsx` uses Radix Toggle for persistent icon presses;
  icon buttons and rows forward injected trigger events and refs for Radix `asChild`.
  `Button` and `IconButton` opt into the pressed-action styling; `Chip` shares the base button
  styles and `aria-pressed`, but its active treatment is tint only.
  `menus.tsx` shares action/separator and radio rendering across dropdown and context menus.
  In a long list, pass `ContextMenu` a function for `items` so closed menus cost nothing.
  `overlays.tsx` tracks menu-surface tooltip suppression per scope and positions the same
  View settings content from either the list boundary or the toolbar trigger.
  `choices.tsx` keeps Radio Group separate from the single-selection Radix Toggle Group that backs
  segments. Their styles are a separate `@accomplice/ui/components.css`
  export. `components/shell.tsx` and `styles/shell.css` own shell sizing, pointer-captured
  separators, the toolbar and pane slots, including the list query container and preview
  border-box observer. `display.tsx` shares row presentation and its summary slot between
  button rows and listbox options. Inside a list pane, `styles/components.css` clamps the
  plain `Tag` label to one line so it cannot increase row height. The clamp keeps the
  label's intrinsic width and does not target `SelectValue` chips.
  `live-view.tsx` keeps list-preview More stable as inline actions overflow and handles
  removal focus. The full-size lab shell exercises these shared controls.
  In `lab.browser.test.ts`, compare the crowded row's summary slot with an 8ch
  probe at a 470px list, a 399px preview, and the splitter limit
  (`shellGeometry.paneMin` for the preview). Only the widest of those stops has
  room for the summary, and row height stays constant at all three. Without
  the tag clamp, the crowded row wraps its tags at the 470px list width and
  shrinks on widening to the 399px preview, before the summary returns.
  Preview action overflow is checked separately at 399/400/401.
  `motion-controls.tsx` shares the choice labels and controls.
  `row-motion.ts` plans duration and keyframes and resolves the scoped easing token for both
  list and triage Web Animations. `row-effects.ts` measures committed slots
  and samples the previous transform before replacing an in-flight move. It owns Web Animations,
  stacking, and content-free effect lifetime. Shell CSS supplies the semantic
  fills and non-interactive layers. View, generation, layout, or playback changes reset without
  motion. A withdrawal cancels a row's tracks without a departure or withdrawal-only reflow.
  `src/index.ts` exposes the shared controls and renderer without importing the lab or service
  contract.
  `@accomplice/ui/lab` exports
  `src/lab/design-lab.tsx`; `index.html`, `src/lab/main.tsx` and the UI Vite config form the
  standalone host. Each preview renders `component-gallery.tsx`, `shell-specimen.tsx`, and
  `motion-specimen.tsx` using the public API. One set of local style and speed choices and
  fixture actions drives both motion previews. The motion lists keep the 8px fill edge and are not
  separate landmarks. Browser keyboard checks wait for Radix Select's deferred option focus before
  pressing Enter. The separate full-size disclosure uses the same shell specimen in a fixed
  1280×800 compact viewport; the browser test measures pane offsets there. `preview-toast.tsx`
  computes its clipped anchor outside the scroller. Its `test-no-toast-expiry=1` query opt-in
  disables the Radix timer only for the lab's toast dismissal checks. The lab reads computed
  token specimens in each preview after density changes. The comparison's focus handler reveals
  the full focused control and its outline when native Tab leaves it partly outside the horizontal
  scrollport; CSS reserves the outline clearance for vertical focus scrolling.
  The read-only Markdown specimen has a scheme-qualified region name because both
  specimens share a page. The contrast check locates the named Contrast pairings
  table and selects the `text on bg` row by name: the Markdown specimen also contains a table,
  and avatar contrast pairings can precede the text pair.
  `src/lab/lab.browser.test.ts` checks an
  independent inventory, live keyboard states, open overlays, axe, and clipped toast placement
  across both theme columns. Its page and poll helpers share the same 12 s
  [hang guard](../decisions/hang-guards-not-speed-limits.md).
  Density changes do not remount the scheme-keyed previews; the live-view
  browser case closes each specimen's Details before the next density pass.
  `required-specimens.test-support.ts` lists expected specimen IDs (including
  `scrolling-popover`) independently of the rendered gallery.
  The browser test scopes the Settings and first-run disclosures by their independent
  specimen IDs and drives the first-run navigation, validation, and Retry controls in both
  densities. The row-motion fixture tests overlap using browser hit testing,
  with later-final foreground processed first. `src/lab/font-bundle.test.ts` inspects built
  WOFF2 assets and the CSS that refers to them without starting a browser or listener.
- `packages/ui/src/components/typeahead.tsx` owns the editable listbox and keyboard paging, and
  `SearchSelect`, which picks from a long local list with it.
  Mac `profile/editors.tsx` supplies suggestions, search results, cursors and save status.
  `packages/ui/src/components/appearance-preview.tsx` plays synthetic commits through
  `useRowEffects` without opening a live view. Mac `motion/appearance.tsx` supplies effective playback
  and adapts confirmed conversation preferences for `conversation-sample.tsx`. The sample owns
  its fixed timestamps, locale/zone formatting, and hover/focus treatment; it does no I/O.
- `packages/ui/src/components/settings.tsx` owns the Settings layout, aligned choices, notes, checklist
  and data tables. `styles/components/settings.css` shares field geometry across section subpanels.
  `tokens/theme-scope.tsx` applies semantic tokens and the existing font/density attributes to the app
  and its overlays. `src/lab/settings-specimen.tsx` illustrates the pieces; the Mac
  `src/settings/browser.int.test.ts` checks the production page with a Vite fixture build.
  `fixture.test-support.ts` supplies the same synthetic transport to that page and the Mac App unit
  suite. Scratch projections must include an integer rank even though the generic snapshot schema
  admits arbitrary fields; a missing rank stops the view and never enables Settings.
- `apps/mac/src/styles.css` imports UI base and components only.
  `apps/mac/src/main.tsx` registers ⌘⇧D only under the `mac:dev` Vite gate and lazy-loads
  `src/dev/lab-host.tsx`. The host mounts a full-window Radix modal without unmounting the app.
  Release guard tests inspect production and development-mode web assets for local WOFF2 files
  and the absence of lab code, assets, and shortcut registration.
- `eslint.config.mjs` gates the UI library by client-app and UI-purpose tags.
  `tools/style-policy/` owns the Mac one-off style and UI semantic-color rules and CSS import
  boundaries. UI and Mac lint each check their stylesheets; `boundary-check` checks repository-wide CSS
  and exercises the same policies on fixtures. `tools/hash-boundary-inputs.mjs` includes the
  policy scripts so policy-only changes cannot reuse cached lint results.

## Generated conversation properties

- `packages/conversations/src/generated/definitions.ts` registers the six model
  slots as one atomic publication group for `conversation-properties`. `recipe.ts` captures authorized
  normalized message pairs and occurrence evidence, bounds the serialized request, and owns
  the versioned prompts and request-local Zod checks. `jobs.ts` owns debounce, seeding and the
  publication fence, compares packed-recipe digests with ordered exact alias bindings, and
  rechecks captured body revisions and bounded evidence before publishing. Lifecycle reads the
  current details obligation and seed cursor. Current publication and proven no-op release that
  row's wait; a real park or terminal failure notifies the dependency in the Jobs writer.
  `projection.ts` explicitly maps
  public provenance; private coverage and fingerprints stay in model details. See the
  [generated reference decision](../decisions/generated-reference-aliases.md).
- `conversations.ts` gathers CommonRecords and author changes before commit.
  `visibility/replay.ts` reports changes to current identities. `generated/inputs.ts`
  shares exact target permits, typed occurrences and body fences with Attention, not the
  title/summary packer. A paired body producer calls `Conversations.messageBodyChanged`
  in the write transaction to refresh the keyed conversation without synthesizing a reply.
  The model-batch
  registration in `packages/properties/src/properties.ts` uses the standard slot,
  support, withdrawal and `search.ts` FTS mechanisms.
- `apps/service/src/database-worker.ts` connects the combined job to `AiJobs.generateStructured`;
  the broker rechecks Slack liveness before dispatch and records provider usage. The
  `conversation-http.ts` permit, contract, and SDK select strict decoders for
  legacy and opt-in readers; both keep last-known permitted content during a hold.
  `conversation-clock.ts` advances emitted-worker job timing, not Slack liveness.
  The development-only `grouping-inputs` fixture accepts explicit `normalizedMarkdown`
  and supplies the paired write through CommonRecords; without it, fixture messages are
  legacy-only. Generation and lifecycle fixtures that need current details release must
  supply pairs on both intake and text edits.
  Live replies by the bound viewer still publish placement in their intake
  transaction during a history import so the reply check can see them.
- `packages/conversations/src/generated/recipe.test.ts` tests wire bounds and
  validation. `conversations.test.ts` covers fake-clock coalescing, staleness, access
  and search. `apps/service/src/sources/source-generated.int.test.ts` checks the emitted
  Slack-to-broker-to-API path. Its metadata-only rename checks guarded
  generated recipe commits and requires the structural row clock and Lifecycle
  evidence commit count to stay unchanged.
  See the [operating notes](conversations.md#generated-properties).

Initial Slack message pages mark their transaction in `CommonRecords`. Placement
records the marker in its history delta; the debounced `conversations.refresh`
job and foreground replay reconcile generated work from that suffix. The separate
`conversations.grouping.refresh` job handles grouping unit discovery and vectors.

## Conversation lifecycle

- `packages/lifecycle/src/lifecycle.ts` owns writer reconciliation and the evidence, inactivity,
  and bounded seed jobs. `source-changes.ts` identifies rows touched by CommonRecords changes.
  `inputs.ts` admits current support; `outcome-job.ts` publishes fenced background model work
  using the bounded `recipe.ts` prompt and saved prior-witness selector.
  The outcome job tests the generated-aim dependency at capture and before send, separately
  from the source-open fence. Migration 0036's old timer column remains unread; 0051 does not
  convert it. The current outcome explanation exposes verdict, witnesses and evidence version.
  For recipe v3, `status.ts` strips an echoed top-level `reason` at provider-answer ingress
  only. The stored/read schema stays strict; witness shape and citation checks still apply.
  `projection.ts` maps readable Properties slots to detail. `status.ts`, `state.ts`, and
  `eligibility.ts` are pure rules; eligibility is not called by production.
- Conversations `visibility/replay.ts` reports visible cohort moves separately from ordinary
  membership changes. `conversations.ts` delivers resulting row keys, not saved aliases. Service
  composition feeds admitted terminal-status messages into grouping and runs inference through
  the AI broker's existing `outcome-evidence` route.
- Properties owns the structured evidence slot, its accepted sequence, and exact rule dependencies.
  The structured kind has no search or view operations. Lifecycle's migration 0019 adds topology
  and event-delivery bookkeeping, the missing-original ledger, scoped work-item support, and
  CommonRecords edit timing. `fidelity/` joins the ledger to current row-local evidence. The Slack
  connector owns exact-identity lookup and accepted source-version precedence.
- The detail selector in `packages/contract/src/conversations.ts` drives the SDK and
  `apps/service/src/conversation-http.ts`; ordinary and generated reads keep their strict shapes.
  See [lifecycle operations and tests](lifecycle.md).

## Conversation asks

- `packages/attention/src/asks/coordinator.ts` registers the personal slots and durable seed,
  generation, and priority check jobs. `inputs.ts` captures permitted messages, profile, and
  prior identities, and the shared whole-conversation normalized-body gate for all three
  Attention model recipes. Missing rows pause inference; empty or textless rows are present
  but make no excerpt or witness. `recipe.ts` admits inline descriptions before either
  broker acceptance or ledger publication.
  `reconcile.ts` applies the accepted ranked snapshot and status transitions.
  `storage.ts` is the private ledger and support read/write layer. `asks/schema.ts`
  owns the tables discovered through `src/schema/attention.ts` in migration 0022.
  Migration 0043 adds the private description format and revision. Only generation writes
  `normalized-v1`; status updates retain the original description proof. Current reads
  keep both formats literal. See [normalized Attention inputs](../decisions/attention-normalized-model-inputs.md).
  `src/tuning.ts` holds the normal 5 s pause, 30 s maximum wait, and seed batch size.
  The same migration includes the generation baseline and semantic witness digests;
  `inputs.ts` compares meaning independently of broad record clocks.
- Conversations owns the viewer row and its topology. `visibility/read-port.ts` exposes
  last-known readable messages and permission capture. `visibility/replay.ts` records
  merge origins and supplies visible transfers by introduction, never by saved alias.
  The view port prepares keyed visibility and title lookups once per database
  scope. Visibility needs a projected row and an authorized non-deleted member;
  title fallback also requires an available original and selects only its text.
  Member lookups alone do not recheck join proofs. The Browse/preview
  reader layers the indexed closure check over them; see [#98 routing and
  activation](browse-routing.md).
  The existing snapshot CPU cap also fails the
  [large All snapshot baseline, tracked in #99](conversations.md#accepted-browse-snapshot-limit-99).
  Origin-only checkpoint hydration does not notify model observers.
  Topic actions reject with `topic_conflict` while the committed projection lags
  the ledger. Once current, `projectedConversationScope` resolves the exact
  address or its latest retirement cohort through indexed, permission-filtered
  membership without replaying or loading the projection. Detail reads still use replay.
- `apps/service/src/database-worker.ts` composes one Conversations observer for Lifecycle
  and Attention, supplies the Participants profile, and calls the AI broker. The `asks`
  recipe in `packages/ai/src/tasks.ts` uses the existing `attention` route. Properties
  calls Attention during withdrawal; Jobs calls it in the terminal-failure transaction.
- `packages/contract/src/conversations.ts` and `packages/sdk/src/rest.ts` add the four
  ordered asks selectors. The worker seals the slot and admitted ledger entries
  together in its post-commit read phase; HTTP submits only a claimed offer.
  The writer tests in `apps/service/src/conversation-asks.int.test.ts` use a controlled Jobs clock.
  Its selective-handling/restoration and merge/split cases cover identity continuity. The
  in-memory writer fixture in `packages/attention/src/model.test-support.ts` drives held
  generate, reply-check and rules calls through edits, body clears, deletion and
  reference-access loss/regain. Place access uses the source writer; the fake exact-account
  lookup uses real Properties withdrawal epochs. Separate races hold the successor so
  an incorrect late publication cannot be hidden by a later valid result.
  The emitted Slack-to-broker walkthrough lives in `apps/service/src/sources/source-asks.int.test.ts`.
  See [fences and scheduling](../decisions/conversation-asks-fences.md).

## Personal topics

- `packages/topics/src/schema/topics.ts` and store migration 0020 add viewer-scoped topic
  metadata, mappings and label lineage, ordered choices with immutable scoped messages, and
  proof, support, previous-publication and embedding indexes.
- `catalog.ts` owns canonical identities and edits, author provenance, merge precedence, and
  the separate metadata, semantic and embedding clocks. `weight.ts` implements the 12-cell rule.
  `mappings.ts` qualifies visible places, resolved work-item references and authoritative
  discussion and account/group links. Typed evidence is defined in Sources' CommonRecords;
  current and previous fact endpoints reach writer observers in the original transaction.
- `assignment/` owns permitted row inputs, strict structured judging, embedding replay,
  and a shared reducer for the REST decisions, Properties read projections, and `Topics.topicsFor`.
  `topics.ts` owns the `topics.assign` viewer-row job and resumable `topics.scan` job.
  `assignment/record-impact.ts` resolves ordinary source changes through old proof support and
  indexed typed fact endpoints; it does not replace the writer's real permission recheck.
  Migration 0021 adds those endpoint indexes and a hash to the evaluation ledger. Discovery
  and dispatch compare the same evaluation identity and validate each selected model basis;
  deferred history discovery walks only rows without an evaluation.
  Conversations supports multiple projection observers; Lifecycle can still enrich detail while
  Topics uses its own read surface. Service composition registers Topics and its embedding
  inputs before job recovery and optional vector startup. `topics-row:` embedding IDs are
  never passed to grouping.
- `apps/service/src/topics-{writer,http,live}.ts` compose idempotent actions, signed cursors,
  publication and a content-free `personal-topics` subscription. Detail pages use
  `assignment/projection.ts` and `mappings.ts` to batch member, choice, mapping and model
  evidence instead of querying it per row. The single-row and publication paths keep the
  same basis reducer. Responses and receipt replays seal against current committed permission.
  `live/replay.ts` skips source-health records for a Topics-only subscription, so a Slack
  gate-only reset for another view does not blank permitted assignment explanations in Settings.
  `packages/contract/src/topics.ts` owns the strict wire data; SDK methods are catalog-derived.
- `apps/mac/src/topics/` renders the Settings list, editor, pickers, assignments, and
  confirmations. The dedicated subscription invalidates permission-sensitive reads rather than
  carrying them. Ordinary draft values and save intent remain separate from remotely loaded
  participant names, mapped channel options, and assignment explanations.
- Focused tests: the Topics package unit suite (including the source/embedding inputs and
  basis reducer), Contract's `topics.test.ts`, Mac's `topics/settings.test.tsx` and
  `app.test.tsx`, and Service's `live/replay.test.ts` and emitted topic walkthroughs in
  `sources/source-topic*.int.test.ts`. The walkthroughs distinguish a liveness-only replay from an
  authoritative source change and use provider barriers for late delete and split results.
  The topic access-loss and disconnect fixture settles lifecycle output before capturing its
  replay marker because Topics can now settle first. The fixture checks that this wider
  withdrawal requires a fresh snapshot and remains withdrawn after restart.
  Run each with its project's normal Nx test target.

## Attention judgments and To do

- `packages/attention/src/policy/` owns the versioned default rule table, pure formal predicates,
  scoped combination and canonical why, and the validated matrix recipe on AI's `attention` route.
  `signals/assemble.ts` joins the authorized message/placement read port, #18 admitted asks, Topics
  membership and Lifecycle activity; `profile/places.ts` owns viewer-local important channels.
  Formal facts stay independent of normalized model excerpts. Model rule decisions must account
  for every expected pair and may cite only text-bearing excerpts. The private rules manifest
  keeps actual reads, prior-description proof, and coverage without storing prompts or aliases.
  Participants resolves effective manager, team and VIP labels. The pure mention filter in
  `signals/assemble.ts` takes only user mentions of accounts on the current source.
- `policy/policy.test.ts` pins the 14 shipped policy rows and the recorded walkthroughs;
  `policy/formal/index.test.ts` checks exact predicate evidence, including activity-only
  introductions and bot notices in placements with passive humans. The roster in
  `test/fixtures/walkthroughs.ts` is fixture metadata, not an item actor signal.
  `policy/combine.test.ts` permutes generated rules, signals, and evidence while keeping the
  canonical policy order fixed for headline and why comparisons.
- `judgments.ts` owns the writer observer, `attention.judge`, the background sweep, and
  `attention.unstructured`. The `.background` variants carry sweep, import, and derived inputs;
  reply-check transitions use the live judge. A topic-view withdrawal is not an Attention
  withdrawal, and edited witnesses scrub stale why without discarding paid decisions.
  Credential probe failures park dispatch without advancing the policy route generation.
  Background judgments do not get a job per row at the trigger: `#queue` records the row in
  `attention_judge_backlog` (migration 0024) and `attention.judge.drain` queues eight at a
  time. A lost input queues background work too, never the live judge. A withdrawal entry
  carries `withdrawal` but not `requiresResnapshot`, which is global to every view.
  Migration 0023 holds viewer policy assignments, judgments, model
  results, their reverse support, and a durable route/version sweep cursor. The judgment row backs
  rule-origin personal Properties reads. `effective.ts` is the future correction/suppression seam;
  `todo.ts` selects effective input and uses the admitted ask rank/oldest date.
- The service worker supplies the upstream ports and broker. `attention-http.ts` uses the
  covered turn. `judgments.ts` separates preparation and committed sealing. `attention-live.ts` projects
  identifier-only detail invalidations, with no additional subscribed view. Contract and SDK own
  the three read routes; there is no policy/profile write endpoint.
- `evaluation.ts` normalizes labels and summarizes disagreement; `evaluation-model.ts` validates
  and caches local recipe decisions by semantic input and route version. The model lane excludes
  legacy-only fixtures from scoring and reports missing normalized bodies separately from failed
  calls. The formal-only lane retains its own denominator. The local script and
  service's read-only evaluation transport are not part of service startup. See
  [attention policy decisions](../decisions/attention-judgment-policy.md).

## Personal Attention choices and action record

- `packages/attention/src/actions/commands.ts` validates the exact current viewer scope, records
  explicit requests and deferred own source replies. Reconciliation and the transaction-end
  fallback batch due replies by current scope and project once per batch.
  Undo resolves surviving parts through Conversations' `currentConversationScopeMember` port;
  authorized tombstones do not contribute parts, and inaccessible members still block undo.
  `record.ts` gates historical values and receipt publication on their evidence; `last-opened.ts`
  reads the maximum occurrence time over action-time membership, not over expanded choice coverage.
  `reply-record.ts` persists and expands half-open spans for member IDs, support, rule matches
  and citations (migration 0045). Old reply and explicit action snapshots remain as written;
  both reply formats use the same historical access checks. The reply unit fixture compares
  the two formats across reshaping, permission changes and restart, and counts storage and
  batch work.
- `choices/coverage.ts` persists per-message continuation and scoped predecessor transitions;
  `choices/merge.ts` resolves full versus partial coverage by writer order. `choices/new-asks.ts`
  checks admitted ask introductions against each active footprint's intake boundary, not
  model detection time or only the winning choice.
- `packages/conversations/src/visibility/replay.ts` reports authorized structural continuation
  through the projection observer. `actions/scopes.ts` keeps a separate monotonic command
  generation that does not advance for ordinary growth.
- `judgments.ts` owns the writer projection (including a reverse evidence index), and
  `effective.ts` applies choices after the normal judgment. Properties, detail and To do use
  this projection. Migration 0025 leaves prior computed judgments intact and adds no actions on upgrade.
- `apps/service/src/attention-http.ts` admits projected and replayed values under the publication
  permit. The worker rechecks the action proof, using the existing installation receipt
  namespace with retained per-action identities;
  the SDK's unflagged attention method decodes the original strict shape.
- The in-process writer fixture in `apps/service/src/conversation-asks.int.test.ts` checks
  Done, Mute, Undo and the saved All pin after a run grows at both ends and then splits.
  A stale neighborhood revision forces full placement without changing the messages or gaps;
  the grouping wake's known part ID distinguishes indexed extensions. The old ask's source
  time is ahead of the choice clock so the test exercises the first-placement boundary.

## Built-in live views

- `packages/views/src/model.ts` validates a definition against per-kind catalog
  capabilities. `catalog.ts` names the owner-provided properties and declares
  To do, Catch up, and All. `membership.ts` gates by visibility and effective
  suppression before applying usable values; `order.ts` supplies deterministic
  ordering and tie-breaks. `grouping.ts` handles stable group IDs, published-value buckets,
  authorized reference-name ordering, and local calendar boundaries. None of these modules
  runs a model or fetches Slack.
- `packages/views/src/projection.ts` seeds the saved definitions and owns the
  zero-debounce writer job, dirty refs, readiness fence and predecessor edit
  script. Ordinary distinct reconciliation removes all dirty rows and reinserts
  admitted changes by binary search over committed placements; a denied probe
  triggers a fenced rebuild. `schema/views.ts` owns distinct membership (migration 0026)
  and derived group/occurrence placement (0027). The writer commits both placements and
  identifier-only obligations against current owner inputs. The dirty queue has disjoint keys for item
  refs, broad group work, and individual heading IDs. Revisions describe unsettled work,
  not the number of distinct inputs. Same-bucket moves use the distinct script and the
  Mac reorders admitted group refs at the marker. The writer
  schedules one keyed calendar boundary for
  date-grouped views. `grouping.test.ts` and `projection.test.ts` exercise grouping,
  decision/arrival reconciliation, and daylight-saving, zone and restart behavior.
  `readViewLag` reports which views are behind and the recent change kinds, for the transport's
  refusal log only ([fields](browse-routing.md)).
- `apps/service/src/live/transport.ts` keeps replay synchronous and runs built-in
  REST reads in short fenced turns. Cold proof, preview projection and assembly
  pack bounded steps to the 12 ms CPU soft target, without a step-count cap.
  It takes ownership of a waiting Fastify
  stream before the handler returns and defers headers until the first batch.
  `view-rest.ts` pages authorized memberships,
  presence proofs and group placements. `live/rest-body.ts` stages valid JSON
  fragments and fills one response buffer in bounded copies.
  For #100, the view writer adds narrowly scoped private provenance at the
  successful terminal rebuild publication and when its existing job settles
  the dirty views. `live/providers.ts` selects the same REST provider for
  readiness and the built-state check. `transport.ts` shares one coalesced
  committed wake probe across directory, snapshot, preview and emoji REST
  waiters, without taking the publication permit. A first park can use
  prefix proof; later parks need ordinary built-state eligibility. One
  cutoff survives fallback and restarts. Only fresh, fenced turns can
  prepare and admit responses.
  `RestReadFixture.clock` controls elapsed time and both REST expiry timers.
  The saved-judgment cases in `sources.int.test.ts` pass a frozen clock
  through `sources.test-support.ts` so import and reconciliation gates
  can progress independently of wall time. The reader CPU clock, permit,
  writer and stream clocks stay real.
  When shutdown cancels an active REST preparation, the refusal disables
  keep-alive so its connection cannot stall the HTTP drain.
- `apps/service/src/reference-resolution.ts` resolves normalized preview bodies newest first
  in rolling windows, using exact Participants accounts, Properties user labels,
  Conversations places and Sources emoji. `view-cohort.ts` proves each slot and reads
  a bounded UTF-8 prefix only for paired bodies. `packages/markdown/src/read-projection.ts`
  rebuilds safe wording and display Markdown; neither becomes stored Markdown.
  `view-rest.ts` emits all staged slots in the original order, including the missing-pair,
  empty and deadline states. #153 shares lead presentation across preview, live/REST
  rows (including reconstructed cohorts), and authorized topic assignments.
  `conversation-presentation.ts` batches proved lead identities and normalized prefixes;
  `display-names.ts` owns exact-account, admitted place, and source-local group handle
  matching. The prefix-rebuild, Conversation decision, and Browse scale fixtures
  expect exactly one `#` on admitted Slack channel labels, including private channels.
  Revocation assertions still search for the bare name so either spelling would fail.
  `packages/markdown/src/excerpt.ts` owns grapheme-safe title and Summary cuts;
  each shortcode is a separate atomic token even when adjacent to prose or another shortcode.
  Compact wording shares the reference/destination walk without Markdown serialization.
  The same read-attempt name cache serves preview headings, pins and the timeline.
  For #159, `view-rest.ts` also stages ordered pins and the fixed Details defaults.
  `asks/view-read.ts` keeps unproved/withdrawn asks null and hands only checked ledger
  descriptions and their private formats to the projector. `headerProjection` projects
  normalized wording or resolves literal mentions against paced cohort account witnesses.
  Named facts pass only permitted names and remainder counts, not reference payloads.
  Stored generated text pins use `generatedWording` for plain display text; preview
  message bodies keep their separate Markdown projection.
- Migration 0042 extends the existing fence; Store's `preview-content-changes.ts`
  uses TEMP triggers with transaction-local keys and compares former and current
  rows for changed pairs against recorded item invalidations. Unplaced bodies
  do not notify. Both trigger sets ignore continuous source gate renewals.
  `live/replay.ts` can send the single ID-free invalidation
  before reconciliation without acknowledging a checkpoint. Mac holds just the selected
  preview until `caught-up`, then refetches behind the latest notice or withdrawal.
  See [viewer-scoped reference resolution](../decisions/viewer-scoped-reference-resolution.md).
- Store migration 0033 adds the private view-read revision, dependency triggers,
  and grouped occurrence ordinals. `store/src/view-read-fence.ts` reads the
  revision alongside the log head; `view-read-json.ts` decodes large persisted
  JSON values in steps. See [the populated fixture](populated-view-read-proof.md).
  Its emitted-service and writer fixtures in `apps/service/src/sources/` trace
  reader admission and distinguish nonterminal rebuild turns from final publication.
  `source-prefix-rebuild.int.test.ts` requires an ungated HTTP snapshot crossing.
  `live/transport.test.ts` parks only the prepared reader to prove directory
  admission across publication without relying on polling.
- `apps/service/src/view-writer.ts` wires transactional ref invalidations and
  authorized conversation transfers. Sources and Participants expose owner pre-write
  hooks. Sources also takes the pre-write account name basis on a grant so direct
  publication can restore mentions, peer labels, group labels and assignment wording.
  Denial still takes the immediate withdrawal path. The view writer compares the same
  authorized heading read after derived writes and queues only changed heading IDs.
  `view-label-writes.ts` uses one SQL read to narrow small name commits by the first
  eligible body prefix, changed DM member places, and configured row-property kinds.
  Above 32 account and place keys it keeps the full candidate pass. The same reader
  proof and wording comparisons record identity-only field events without dirtying
  placement. Replay stages rows for the same bounded presenter before encoding.
  Names stay out of the log. Topic invalidation and actual denial retain their broad
  proof or fence.
  Pure place metadata doesn't reflow placement or advance the structural row clock.
  The Places rule refreshes exact proof without an item display notice when its
  authorized IDs and access haven't changed.
  `view-reads.ts` proves current group records and reads the saved zone and supported
  Properties, Attention and Lifecycle values and builds viewer-safe rows.
  Its catalog uses shared owner definitions, normalized without starting a
  Properties writer or any computers. Group selection never fills rule slots synchronously.
  `views.groups-changed` carries private affected refs and group IDs, and explicitly
  marks heading-only replacements. `live/replay.ts` coalesces
  the range before `attention-live.ts` proves final replacements via `view-reads.ts`.
  The read-only worker batches affected property slots/support, checks all transmitted refs
  against current visibility, and re-derives reference headings from authorized witnesses.
  Broad changes and REST keep their full derivation; a missing private record fails closed.
  `attention-live.ts` is also the built-in view provider; it resolves directory,
  row, group and transition payloads under the existing live permit. `views-http.ts`
  admits the worker's preview only if the read head still matches. The worker
  also saves settings through installation-scoped receipts.
- `packages/contract/src/views.ts` owns saved settings, catalog, directory and
  preview schemas; `live.ts` owns built-in frames alongside the dev fixture
  frames. `packages/sdk/src/stream.ts` recovers when the reducer reports an unsafe
  anchor and checks preview read markers without exposing marker internals to UI.
  An Undo return can wait for a post-receipt read's checkpoint; the SDK compares
  markers, and only the committed view can supply the row. The SDK delegates retries
  for Done, Mute and Undo to the client action controller so it can recheck access.
- `apps/mac/src/live/use-live-view.ts` follows a selected view and keeps withdrawal and
  retirement barriers across same-session view switches and resnapshots. `reducer.ts`
  stages distinct edits, directory settings and group replacements and validates their
  agreement at the marker in the in-memory Query cache. `occurrences.ts` expands grouped
  placements and reconciles selection by occurrence and then distinct item. `scratch-list.tsx`
  controls list selection, Catch up linger and focus, including the hidden list during triage.
  Through a hold it keeps opaque selection intent, not old rows; `item-actions.tsx` re-admits
  an off-view preview. Only a previously opened Catch up item can add a local, uncounted
  occurrence after that authorized read.
  A selection version resets the first visible occurrence on triage exit.
  The toolbar’s More menu hands off to settings after the dropdown releases focus.
  At launch the first populated built-in view takes focus only if the document body still
  has it. The one-time check expires on the first settled state, including an empty list.
  During a view switch the heading holds focus until the next list is live. Moving focus
  elsewhere cancels the handoff. Shell focus restoration uses the UI tooltip suppression helper.
  `connection/controller.ts` owns one `live/attention-actions.ts` controller per service session.
  It serializes choice writes and Undo, checks receipt access, and delivers typed results to
  the active surface without owning its cursor. `item-actions.tsx` owns fenced preview reads,
  dwell, the receipt-to-read handoff for pressed state, and temporary markers and notices.
  `triage-session.ts` applies receipt outcomes to its fixed queue, with title capture and withdrawal;
  `triage-mode.tsx` refreshes session-local titles from authorized rows and previews and owns
  revalidation, item entry focus and dispatch. It counts visits, so the dwell records one open per
  visit however often the view reloads. The UI package’s `triage.tsx` measures rail capacity
  from the available height and circle pitch. The shared conversation opening and thread
  scroll between progress and decisions. The synthetic live-view stream mirrors service
  heartbeats so idle previews stay connected. `view-settings.tsx` saves Group, Hide empty
  groups, Pin and the ordered Shown when open split. `conversation-header.tsx` assembles
  admitted fields in confirmed order, while `scroll-anchor.tsx` handles the disclosure,
  compact viewport, focus and the opaque position across an ordinary hold.
  The shared `conversationViewport` measures the compact dock's actual bottom for
  anchoring, disclosure reveal and focus; the same edge sets the port's scroll padding.
  `shell/mac-shell.tsx` owns focus return, navigation
  origin and splitters; `shell/views-column.tsx` uses the live directory for pin shortcuts.
  `settings/time-zone.ts` reports an absent or changed OS zone and exposes the effective zone
  from accepted config reads and confirmed reports. It falls back to the OS zone until configured
  and ignores stale revisions and replaced connections. `motion/row-motion.ts` passes committed
  placements, structural transitions and withdrawals to shared row effects.
- `packages/ui/src/components/live-view.tsx` owns chips, preview property
  layout, settings rows and feedback placement. `display.tsx` carries a separate DM
  metadata label in existing row geometry, and Topics uses it beside assignment titles.
  Its lab samples are in
  `lab/shell-specimen.tsx`. `components/triage.tsx` owns named listbox groups, the animated
  rail, actions layout, and completion; `lab/grouped-views-specimen.tsx` uses the same components.
  The library takes content and commands as props;
  it never loads service data.
- `apps/mac/src/settings/browser.test-support.html` mounts the normal Mac app
  with synthetic Settings and view feeds. `live-views.test-support.ts` serves
  snapshots, previews, choice receipts and SSE edits in memory.
  `browser.int.test.ts` checks geometry and accessibility, including the grouped list before
  triage entry, and runs a 12-item queue through all three non-calm styles in Chromium.
  The fake service also runs in the Mac unit suite.

## Browse join-proof withdrawal and offline activation

- `packages/conversations/src/identity/routing.ts` owns route format, append,
  coverage and certification; migration 0035 adds its place, lifetime and
  proof-key indexes and the projected join-candidate index.
  With a Slack binding, certification checks that viewer's generation by key.
  A previous viewer's retained generation must not block publication and
  strand topic scans after an identity transition.
- `packages/conversations/src/visibility/browse-routing.ts` finds withdrawn
  proof, closes the component at committed publication, and validates cached
  cohort IDs. `visibility/replay.ts` applies the shared serving rules to that
  slice in bounded steps; `units/steps.ts` provides stable stepped sorts and
  the synchronous driver used by the writer. `apps/service/src/live/transport.ts`
  uses one admission fence for directory, snapshot and exact preview.
- `apps/service/src/browse-preparation.ts` owns the boot refusal, backup,
  resumable offline batches, finished-marker and whole-directory backup rotation,
  certification and guarded restore from the current pair only. Preparation
  and restore accept explicit prior migrations (`priorBrowseSchemas`); installed
  boot requires the expected migration and its certificate. Restore
  compares a verified scratch copy at the live migration index so newly recorded
  lifecycle gates and Team evidence cannot be lost. The bundled `prepare-browse-routing.ts`
  entry point is separate from service startup. Its `prepare-numbered-offline.ts`
  commands take both ownership locks, require the v1 hold and check the storage
  floor before saving a snapshot or turning AI off in a staged restore.
  Native installed control checks the hold and stopped job before dispatch;
  `connection/intent.rs` reads the private status record without taking that
  control lock. The existing offline Background Service surface gives
  ordered commands. See [current verification limits](browse-routing.md).
- `packages/store/src/storage-release.ts` owns the narrow installed writer transaction
  for migration 0053 and later floor raises. Enrollment carries the verified Browse
  certificate to the new schema hash in the same commit: 0053 does not change Browse
  inputs. `prepareNumberedStorage` reuses the Browse restore check for a startup
  snapshot before authorizing the floor.
- `apps/service/src/sources/browse-scale-{seed,process,probe}.test-support.mjs`
  builds offline templates and separate full replay oracles, then launches
  fresh authenticated HTTP probes. The two integration files keep the cold
  join-heavy/recovery and large-closure cases separate. The large template
  writes normalized pairs; both preview probes require the exact title, text
  and display Markdown with zero placeholders. The exact pin array contains
  just the proved Places fact with a display label, without a raw ref or an
  unproved State placeholder. The probes share the bounded retry for temporary
  refusals and separately allow one retry for partial content
  after a witnessed optional-work cutoff. `tools/verify/parity.test.mjs`
  checks their shard ownership. `browse-preparation.test.ts` models the shipped
  supervisor exit/load policy. Its rotation fixtures pin the older build's
  schema, but assert the newer build reaches the last checked-in journal
  index so additive migrations don't stale the expectation. Native
  `installed.rs` tests the refusal path without starting a launch agent.

### Claude accounts

- `packages/ai/src/sign-ins.ts` holds the rules for an attempt to sign in: start, cancel, finish,
  confirm, and which private sign-ins may exist. `apps/service/src/ai-sign-ins.ts` runs attempts
  and removes sign-ins that the database no longer names, for any adapter with `logins`.
  `claude-folders.ts` owns the private folders, and `claude-login.ts` is the helper process that
  runs Claude's own sign-in. See
  [the decision](../decisions/claude-private-sign-ins.md). Tests: `ai-sign-ins.test.ts` (the whole
  flow over `aiService()`), `claude-folders.test.ts`, and `claude-login.int.test.ts` (the real helper
  over a fake `claude` in `claude-login.test-fixture.sh`).
- `apps/service/src/claude-inspect.ts` runs the pinned SDK in a private process and validates the
  CLI account, exact model selection, options and terminal result. `claude-installation.ts`
  resolves the ordered installed launchers, retries one absence gap, and binds each operation
  to the same real executable and identity. The worker compares init's version to its own probe.
  It turns off extra built-in plugins, in one new session if their names are new, and checks the
  built-in Team guard and empty skill list before prompt handoff and again on init. Preflight shares one isolated
  launch descriptor with OS-derived `USER` across both installed child-launch methods
  (`execFile` and the SDK spawn callback). `claude-runtime.ts` forks and
  talks to it. The worker's private submit reply can carry a
  four-field rejection record, plus a fixed list of init checks only for `invalid-init`.
  `claude-inspect.ts` maps paths from the original init parse and sends the original completion
  even if diagnostic projection fails. `claude-diagnostics.ts` owns the allowlist, exact-shape
  validation shared by worker and parent, and private file projection.
- `claude-inspect.test.ts` composes installed version, account and spawn methods with a fake
  SDK and disposable `claude-inspect.test-fixture.sh` reached through a temporary home's
  launcher. The shell fixture checks child environments without invoking Claude or passing a
  prompt. `claude-installation.test.ts` checks the single recheck with a fake clock.
  `claude-runtime.test.ts` redirects the fork to `claude-private-worker.test-support.mjs` to
  exercise the real private IPC handler with a synthetic seat. `ai-process.int.test.ts`
  exercises emitted adapter and writer settlement with the production appender; the separate
  `claude-diagnostics-boot.int.test.ts` talks over loopback to a fixture launching emitted
  `boot()` to prove destination ownership. It uses the development-only conversation fixture
  and its worker clock, not prefix-rebuild tracing, which parks generated work. Both emitted
  tests share invented events and setup
  through `claude-events.test-support.mjs` and `claude-service.test-support.ts`. The broker race
  fixtures and staged migration tests cover the wider admission and storage boundaries.
  See [integration notes](ai.md#claude-accounts).

### Normalized formation inputs (#151)

- `packages/markdown/src/model-body.ts` shares one parse between alias-free excerpt
  encoding and vector prose. Its bounded cache contains only pure Markdown projections.
  `packages/sources/src/records/model-bodies.ts` selects admitted Markdown by message ID
  without loading translation evidence. CommonRecords emits `message-body` only when
  the accepted pair write would not otherwise announce a source row change.
- Grouping has separate prompt and vector captures in `grouping/inputs.ts`; indexed
  recurrence uses plain text. Split scans reject by structural size first. Pair judgment
  manifests reserve private signal records, which are stripped on proof withdrawal.
- Topics captures different row inputs for vector and judge. Evaluation fingerprints and
  private model provenance carry `topic-assignment:v2`. Topic definition vectors have
  no roster proof. Lifecycle's v2 outcome recipe rechecks selected excerpt and actor
  evidence separately from qualifying activity.
- Migration 0046 replaces current v1 embedding revisions and retires their spaces.
  `embeddings.ts` can start coverage with unavailable vectors if there are targets;
  `rebuild.ts` still waits for vector readiness to publish a serving space.
  The emitted outcome/topic fixture in `source-outcome.test-support.ts` supplies
  paired Markdown explicitly. The shared broker fake accepts the v2 topic prompt
  and allocates its scripted vector revision after the migrated history.
  Experiment 9's parser and recipe live under `packages/embeddings/src/archive/experiment9/`.
  The rehearsal's `compare-structure.mjs` compares ordered source membership, not local IDs.

## Ready AI scheduling (#88)

- `apps/service/src/ai-order.ts` composes the rank/settlement overlay and uses
  the same hold mask for Settings. It reads the saved latest message time; the
  structural-unit place is the member message's place. Settings checks authorized
  wait addresses without loading ranks. Grouping carriers use existing key
  indexes; a waiting grouping retry contributes only when due within the grace
  window. No hold verdict is cached.
- `packages/jobs/src/ready-model-work.ts` is the narrow worker hook.
  `worker.ts` retains lane arbitration and replay turns. A send recheck reads
  slim due candidates plus ask debounce from `queue.ts` and sees unsent
  preparations across all connections to honor dependencies, without giving
  another destination a place in the current connection's queue. On a
  conversation send the overlay can omit owners with strictly lower rank even
  after borrowing; a grouping judge can still borrow from any applicable owner.
- `apps/service/src/ai-check-retry.ts` ranks due retries. On a healthy
  destination, unclaimed releases may queue behind other work without
  owning the batch. The destination limiter bounds concurrent sends and
  session health still guards a one-send recovery trial in the writer.
- `packages/conversations/src/ai-order.ts` owns live-trigger transfers and persisted
  message times with projected membership. `grouping/writer.ts` owns channel
  coverage, restart seed, and progress resets via judgment and serving-vector publication.
  `schema/ai-order.ts` declares the three ordering tables in migration 0051.
- `packages/conversations/src/generated/jobs.ts` wakes the outcome dependency
  when a details commit terminates with access rejection or supersession; a
  stale result with a successor still cannot satisfy the current aim.
- `packages/attention/src/policy/unstructured/recipe.ts` sends an empty list
  when there are no admitted topic memberships, even if assignment is pending.
  It recognizes saved results that used the old null form without relaxing
  checks on real memberships, asks, access, or the route. #88 can admit
  attention before topic assignment settles; null-to-empty was causing a
  second question for unchanged content.
- `packages/conversations/src/grouping/evaluation.ts` normalizes the private
  archive's timestamped, attributed excerpt objects (as well as legacy strings)
  for both prompt versions and ignores underscore-prefixed label metadata.

### Browse input reuse and publication turns (#258)

- Store migration 0052 owns the private `browse_input_revision` and `browse_input_changes`
  ring. `packages/store/src/browse-inputs.ts` verifies consecutive typed keys; the REST
  `view_read_fence` is unchanged. Offline Browse preparation recognizes migration 51.
- `packages/conversations/src/visibility/browse-routing.ts` shares the complete and
  keyed placement predicate. `identity/proof.ts` and `packages/properties/src/evidence.ts`
  observe lookups at metadata and visibility-parent boundaries. `visibility/read-port.ts`
  shares one existential message predicate for live visibility and directory witnesses.
- `apps/service/src/browse-proof-basis.ts` owns reverse dependencies, deferred work and
  keyed count contributions for the `attention-live.ts` provider; `live/transport.ts`
  owns the single-flight proof turns, Slack expiry wake and same-marker holdback.
  A shared proof flight is not an opening stream's deadline. Temporary refusals
  yield; a later stream can join another flight within its own limit.
  `view-rest.ts` checks the current turn budget inside proof pages, keeps exact
  fenced bytes, and independently counts corrected cohorts.
  Scoped replacement groups use `view_group_member_order` via Views' `projection.ts`.
- `live/permit.ts` implements ownership and the writer-side hold watch. The companion
  `permit-telemetry.ts` publishes numeric samples without waiting for the main isolate
  and selects the log fields explicitly.
  `database-worker.ts` maps typed pre-transaction contention to storage unavailable;
  `packages/jobs/src/worker.ts` keeps a locally tracked key until deferred bookkeeping
  succeeds or the worker drains. It may retry an unstarted publication under the
  original lease, not the handler. `packages/jobs/src/queue.ts` marks domain-rejected
  attempts done and runs `DomainGuards.onRejected` in that same transaction. Reply checks,
  generated aims, outcome evidence and original recovery reconcile current obligations there.
  `ai-jobs.ts` retains the returned answer while
  retrying its unstarted settlement within the original call lifetime.
  `packages/embeddings/src/embeddings.ts` coalesces a new wake after contention
  without consuming its pending readiness and recovery state.

See [#258 verification evidence](cheap-live-updates-verification.md) for the local checks and unverified release gates.
