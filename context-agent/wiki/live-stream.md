# Live views and safe resume

- `packages/contract/src/routes.ts` declares the REST and SSE operations. It is used
  by the Fastify binder, the SDK, and the generator. Raw Fastify route handlers
  should not bypass it. The existing bearer and peer checks run before input
  validation, including on unknown or disabled routes.
- `apps/service/src/live/providers.ts` binds views to projections and item kinds
  to visibility. Providers read the supplied synchronous committed scope.
  The transport gates rows and item-bearing events against current visibility.
  Withdrawal references must be vetted by their kind's provider and are not
  scoped to a subscription. A revocation must log a withdrawal or a resnapshot
  flag in the same transaction. Never put provider field values in the log.
- The worker takes its class's SharedArrayBuffer permit before every outer write
  transaction. The HTTP FIFO takes the other class's permit before opening the
  read-only WAL snapshot. Replay still validates, encodes and sends inside one
  acquisition. Built-in REST uses multiple acquisitions and releases the permit
  between turns; final synchronous submission is still under the permit.
  See [the permit decision](../decisions/publication-permit.md).
  Heartbeat head reads alone need no permit. Head messages are advisory, and a
  heartbeat catches missed notifications. Never send log payloads over IPC.
- Initial replay checks database ID, retention floor, ahead-of-head,
  resnapshot flag, and reconnect size in that order. The service then checks
  full continuity. Initial withdrawals are deduplicated across the log range
  and current denial set, including off-view refs. A no-marker raw initial
  subscription only reconciles current denials. Tails only use withdrawals in
  the unread range and use the independent hard work/position/byte bounds.
  A tail withdrawal sets `early` if it precedes a lower ordinary position
  actually emitted in that batch. Counts and rows represent current visibility.
- The marker is the opaque versioned (database ID, committed position) token.
  `caught-up` alone advances the stream checkpoint after callback acknowledgment.
  The SDK applies events serially, reports holdback on setup/backoff, and
  invalidates all unreconciled caches on resnapshot before installing a new
  snapshot. Only a new applied `caught-up` clears holdback. Heartbeats at 15s
  reset the SDK's 45s active-wait watchdog but never save a marker.
- When debugging the partial-replay subprocess test (#33), record the SSE
  event types and the SDK's replacement-snapshot state, not just positions.
  The 25 ms limit in `live/transport.ts` can reject a replay as `not-replayable`.
  The SDK can then install a snapshot and receive an initial withdrawal at the
  new head from the current denial set. This is recovery, not successful replay
  of the original withdrawal and ordinary rows. The rejection log alone does
  not distinguish deadline expiry from other `not-replayable` causes.
- The loopback integration tests freeze only the transport work clock through the
  emitted test launcher, including the 16-stream test. They still use real sockets
  and a real publication permit, including the 250 ms writer wait assertion.
  The partial-replay test derives frame positions from the
  retained log, not the SSE events, and rejects snapshot recovery outright.
  `live/transport.test.ts` separately drives the clock to the deadline after
  rendering and checks that the socket gets only the rejection; a snapshot that
  reaches the same deadline emits no bytes. A subsequent
  subscription at the replacement snapshot's marker shows the recovery shape.
  This forced outcome does not establish what caused the original CI failure.
- For snapshot 503s, check the preceding `snapshot_work_budget_exceeded` or
  `snapshot_unsafe_projection` diagnostic. Both fail closed under the existing
  contract and differ from permit admission failure or SQLite unavailability.
  The cold Browse prefix during held history can spend most of its 25 ms CPU budget
  rendering rows. `view-reads.ts` validates JSON payloads with the existing view property
  schema. Properties and the conversation view port reuse scoped statements.
  The visibility query returns only existence, not the row's explanations or any
  message body. The title query reads only the first authorized available body.
  Do not relax evidence checks or retry a 503 as catch-up.
- Only development composition with `ACCOMPLICE_DEV_FIXTURES=1` has the scratch
  provider and its mutations. Tests can inject an independent generic provider
  into emitted boot without exposing any production registration path.

## Built-in REST continuation

- Capture the database ID, change-log head, private view-read revision and
  readiness/import basis. Use only request-local scalar state and proofs between
  turns. A fresh committed scope rechecks the fence; final admission also checks
  the socket and the local grouping date. At most two restarts are allowed.
- Membership, candidates, property support and grouped occurrences are read by
  indexed keysets. Counts prove presence without rendering unrelated rows.
  Group records must match derived order and each occurrence sequence. Valueless
  finite buckets still follow the saved empty-bucket preference.
- Turn CPU includes validation and JSON fragment encoding, buffer copies, and
  final synchronous submission. `directory_work_budget_exceeded` and
  `snapshot_work_budget_exceeded` are genuine overruns, not permit wait expiry,
  revision churn or unsafe projection. No partially encoded payload is sent.
- See [the fence decision](../decisions/view-read-fence.md) for the invariant and
  [populated read proof](populated-view-read-proof.md) for reproducible synthetic
  runs and evidence limits. The private revision is not a client checkpoint.

## Mac client

- `apps/mac/src/live/reducer.ts` is pure. `installViewSnapshot` builds the base and
  working projections. `applyViewEvent` stages ordinary frames but purges matching
  refs, their pending event identities, and any count that may include them immediately
  from both projections. Withdrawal positions are per-ref barriers, never an ordinary
  event watermark. Keep the barriers across `resetViewBatch` so retry cannot resurrect
  a purged item. Replacement and view/session disposal discard the old state.
- `LiveView` stores reducer state in the app's in-memory TanStack QueryClient at
  `['view', session.id, viewId]`.
  It commits `commitViewBatch` on `caught-up` before returning from the SDK callback.
  Scratch sorts by the service's rank and ID tie-break at this boundary; generic views
  retain placement order and counts are never inferred. The render hook subscribes
  to synchronous QueryCache notifications and reads only the committed projection
  and withdrawal positions. It does not keep a second published copy of rows or
  counts in the connection state. Only render when both health and the SDK say
  the view is current. Remove held-back DOM, counts and effects altogether;
  the reducer alone is not a rendering or SDK holdback gate.
- The controller holds back immediately on `will-sleep` and reopens the subscription
  at the acknowledged marker on `did-wake`. The SDK owns its own ordinary stream
  retry/backoff, and now announces holdback before backing off after a clean EOF.
- `live/cache.ts` configures TanStack Query 5.107.1. The `view` and `motion` keys
  use `skipToken` and disable independent refetches, retry and automatic GC.
  Structural sharing is off for reducer maps. `MotionPreference` uses the same
  client at `['motion', session.id]` for confirmed values and revisions; its
  controller owns deliberate reads, writes and pending intents. Disposal removes
  session keys explicitly. Do not persist these entries or put bearers in their keys.

## Built-in conversation views

- To do, Catch up, and All share the existing conversation provider. The
  snapshot carries a directory from the same read as its rows and marker.
  A directory frame supplies owned settings and authoritative counts together;
  width-only and pin-only changes need no row or group frame. Do not use a directory HTTP response
  to patch an unrelated stream checkpoint.
- A subscription that names a built-in opts into the extended frame union.
  Generic subscriptions still emit the generic frame schema. OpenAPI publishes
  the extended shape in `x-built-in-view-response`; the released baseline
  check compares the generic shape for existing subscriptions.
- The writer marks inputs dirty in the transaction that changed them. It
  drains coalesced refs using the latest committed values and publishes an
  edit script in predecessor order. Changes to access fence immediately.
  `views.fenced` applies only to subscriptions that include a built-in view;
  it does not set the global `requiresResnapshot` flag or replace a Topics
  withdrawal. Reconciliation appends a content-free `views.changed: settled`
  wake even after an empty restart rebuild. It advances the shared log head
  without an ordinary frame for Scratch or other unrelated views.
  Group placements commit with distinct membership. Group edit obligations log IDs only;
  publication uses the permitted head and coalesces replacement records and final order before
  `caught-up`. Group rows reference the distinct snapshot items. The reducer fails closed on
  missing references or inconsistent order/counts. A withdrawn proof purges group content;
  an oversized or unsafe replay uses the existing snapshot handoff.
  A visible topology change can replace exact property-withdrawal positions
  only after the provider rechecks every transfer witness and its destination.
  Any separate access withdrawal wins; ambiguous replay requires a snapshot. Confirmed
  item access losses can prefix a built-in snapshot rejection; a proven retired merge ref
  invalidates its preview without purging the list's structural transition. Neither signal
  is an ordinary filter leave or advances the marker. The Mac keeps a content-free access
  ledger through replacement snapshots for triage, and rechecks off-view queue refs after a hold.
- `GET /v1/items/:id/preview?view=…` admits an authorized item even off
  membership. The worker returns a preview and read head; the HTTP process
  compares the head under the publication permit before synchronous admission.
  A changed head triggers a bounded retry. The Mac fences async responses by
  session, view, selection, and committed invalidation or withdrawal. Marker
  comparisons stay in the SDK. Off-view state is discarded when switching views.
- A Catch up leave marked `opened` may keep a single selected local row, with
  its unread dot cleared. It is excluded from counts. Holds and withdrawals
  remove the lingering row, item feedback and any pending preview presentation.
  The Undo marker lifetime is independent of the local choice stack.

### Prefix rebuild publication (#100)

The pre-change baseline is still required. On `f278c01c8c081c4dcfa71770d1f964abf36f8f24`,
the terminal rebuild commits the conversation diff and the view invalidations;
a separate `views.reconcile` transaction applies the placements. The shipped
overlap test parks final publication, so its successful requests only prove
the prepublication state. It does not measure the gap.

Use the unchanged seed and witness edit in
`apps/service/src/sources/source-prefix-rebuild.int.test.ts` (10,507 messages,
All 1,500 before and 1,501 after). Start on runners that can install the pinned
dependencies and bind authenticated IPv4 loopback, on both macOS and Ubuntu.
Run the opt-in settled baseline capture on unchanged production code with the
test-only probe. Repeat it in three fresh invocations per platform and record
the source SHA, OS version, and runner alongside the output:

```sh
ACCOMPLICE_PROBE_PREFIX_BASELINE=1 NX_DAEMON=false \
  pnpm nx run @accomplice/service:test:integration --parallel=1 --skip-nx-cache -- \
  src/sources/source-prefix-rebuild.int.test.ts -t 'captures the unchanged prefix rebuild Catch up baseline'
```

The probe records both settled HTTP states with the exact counts, ordered
refs, stable source-message keys, snapshot markers, and terminal permit
hold. It brackets the paired reads with the same read fence. It does not
exercise either route during the gap or time the standalone reconcile.
It does not replace the following fixture-only observations:

- Run at least three fresh fixtures per platform **without** the existing
  final-publication hold. Trace the terminal commit and the standalone
  reconcile commit that actually settles the views. Capture their individual
  permit holds and commit times, not Jobs wall time or IPC receipt times.
- Poll directory, Catch up, and Settings through publication. Correlate each
  Browse response with its actual admission or refusal attempt, with a shared
  monotonic clock or a measured mapping. Record the admitted log head for the
  markerless directory under the permit; use the snapshot marker for Catch up.
  The prepublication Catch up count is one; the postpublication count and
  ordered refs are **unmeasured**. Pin both states from unchanged-main
  outputs before changing production.
- In a separate deterministic probe, block only the separate reconcile job's
  admission. Request both Browse routes after the committed split and before
  releasing the barrier, then verify recovery. The expected readiness codes
  are `directory_unsafe_projection` and `snapshot_unsafe_projection`. These
  are not observations from this run. Distinguish them from
  `view_read_invalidated` (exhausted restarts), work-budget failures, and
  permit/storage failures. All can look like `storage_unavailable` on the wire.

The capture has not run on an eligible host. On macOS 27.2.1 (26B131), arm64,
Node 26.13.1 and pnpm 12.23.0, the focused target could not start because Nx
was not installed. The frozen install failed with
`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK` even with a writable workspace store.
`pnpm verify --all` confirmed that static-unit and native-mac were blocked by
the store lock, browser and integration by loopback `listen EPERM`, and
packaging is CI-only. No group passed and no Ubuntu run was available. Do not
substitute the older Fastify injection or CPU samples from #94 or #99 for the
required loopback measurements or their writer-reservation (wall-time) limits.

### Verification

The focused service suites include the emitted worker's restart and width receipt,
formal manager DM intake with policy generation unavailable, Catch up's two Undo
outcomes, and viewer-scoped replay. The Mac fake-stream suite exercises dwell from
service settings, lingering, and late preview withdrawal. The shared lab's browser
suite needs permission to bind IPv4 loopback; this managed sandbox returned
`listen EPERM`. The Mac browser fixture does not bind loopback, but Chromium
launch in the managed sandbox fails at macOS Mach-port registration. Run its
1280px and 680px light/dark cases on a desktop runner to verify offsets, selection
versus focus, preview stacking and pin width, feedback placement, and open-overlay
axe checks. The native Rust app tests and the canonical Slack link test
passed; two native HTTP transport tests could not bind loopback. Browser geometry
and accessibility, the native menu, actual WebView key delivery, and packaged-app
behavior still need verification on a desktop runner.
