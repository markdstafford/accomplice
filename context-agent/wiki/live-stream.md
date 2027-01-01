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
  The SDK applies events serially. Neighboring `withdrawn` events from one read
  run in the same turn unless the callback returns a promise, so a channel's rows
  leave in one redraw. Each keeps its own position. The SDK reports holdback on
  setup/backoff, and invalidates all unreconciled caches on resnapshot before
  installing a new snapshot. Only a new applied `caught-up` clears holdback. Heartbeats at 15s
  reset the SDK's 45s active-wait watchdog but never save a marker.
- When debugging the partial-replay subprocess test (#33), record the SSE
  event types and the SDK's replacement-snapshot state, not just positions.
  The 25 ms limit in `live/transport.ts` can reject a replay as `not-replayable`.
  The SDK can then install a snapshot and receive an initial withdrawal at the
  new head from the current denial set. This is recovery, not successful replay
  of the original withdrawal and ordinary rows. The rejection log alone does
  not distinguish deadline expiry from other `not-replayable` causes.
- The Slack locale continuity fixture uses the real transport clock. On failure,
  inspect warnings (including CPU work), changes since the snapshot, first frame and
  state sequence before attributing a replacement to a Slack event. The first
  append waits for live, so an earlier rejection belongs to initial replay.
- An opening stream that finds built-in views built but behind their input waits
  for the next committed wake instead of rejecting, until the first heartbeat tick
  ([decision](../decisions/stream-opening-waits-for-views.md)). A rebuilding view
  (`ready = false`) is still refused at once. `stream_waiting_for_views` is logged at
  debug; a refusal's warning carries `views: rebuilding` or `reconcile-wait-expired`. Before #180, a `not-replayable` first frame with low `workMs`
  and only replayable rows after the marker meant this window (deferred property or
  embedding commits landing after the snapshot).
- While waiting, `reply.sent` is true because Fastify has relinquished the reply.
  Use `reply.raw.headersSent` for first-batch semantics. An empty 200 without
  SSE headers terminates SDK recovery. With no frames and no warnings, check
  stream completion even if the last state is connecting or reconciling.
- A directory change normally reaches an open stream as a `view-directory` frame.
  If that batch overruns the 25 ms CPU budget, the reader gets it in the SDK's
  replacement snapshot instead. Tests must accept either delivery. The
  prefix-rebuild fixture can force the second with the one-shot
  `overrun-next-stream` command (an injected `liveWorkNow`). On the Mac that batch
  costs about 8 ms for the 1,500-row fixture, close to the limit on CI runners.
- The loopback integration tests freeze only the transport work clock through the
  emitted test launcher, including the 16-stream test. They still use real sockets
  and a real publication permit, and log the longest writer wait (target 250 ms).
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

The successful, lease-checked terminal prefix step calls the Views observer
before writing. If the built-ins were settled, Views can record a private
handoff entry after its ordinary invalidations flush. The entry is not a
live frame. It binds the publication's log position and database to the
serving conversation position, built-in input revisions, and private read
revision. Check only the committed head. An unrelated log entry, same-head
serving write, or newer terminal publication breaks the proof. The ordinary
`views.reconcile` job still writes placements and records settlement.

The bounded REST reader discards work that crossed publication. Only the
first park can use a pending prefix proof, and only outside history import.
Otherwise all built-in views must be built but behind. Loss of the prefix
proof or an import start switches to that ordinary rule, not to a new
prefix proof. An unready All snapshot during import refuses at once;
a settled All snapshot still says `catchingUp: true`.

Directory, snapshot, preview and preview emoji waiters share the 16 REST
preparation slots. They register before rechecking and share one scheduled
metadata-only committed read per coalesced wake, with no permit or open
read scope while parked. The cutoff is the earlier of 1,300 ms after the
first park and the unchanged 2 s request deadline. After settlement,
prepare from scratch under the original deadline and submit only after
the normal read-fence and access checks. An invalidated preparation spends
one of the two restarts; a wake alone does not. Disconnect and shutdown
cancel waiters and queued turns. A shutdown refusal disables keep-alive
so its connection cannot stall the HTTP drain.

`view_handoff_timeout` and `view_reconciliation_timeout` name prefix and
ordinary wait expiry. Ordinary expiry records one shared lag sample per
provider batch, observed at or after expiry. It does not hold up the
error response. `view_request_timeout` still names the original request
deadline. See [REST wait decision](../decisions/rest-view-reconciliation-wait.md).

The operator's unchanged-main probe at `f278c01` measured three authenticated
loopback captures per platform. The handoff was 156–172 ms on macOS arm64
and 325–350 ms on Ubuntu x64 ([baseline CI](https://github.com/markdstafford/accomplice/actions/runs/49054637942)).
Both scoped routes returned unsafe-projection 503s and recovered after the
ordinary reconcile. All was 1,500 before and 1,501 after; Catch up was one
row and its ref did not change across publication in any trial. The
candidate tests identify that row by the address of the seed's newest C029
conversation, not by the response or row count.

Run the emitted candidate fixture on a host with real IPv4 loopback:

```sh
NX_DAEMON=false pnpm nx run @accomplice/service:test:integration --parallel=1 --skip-nx-cache -- src/sources/source-prefix-rebuild.int.test.ts
```

The timed test no longer parks final publication. Its fixture-only header
records each response's first committed scope and final admitted head; compare
the latter with both writer boundaries. Separate tests hold only reconcile
admission for the grouped wait, timeout, revocation, and shutdown/restart
cases. The writer trace reports standalone settle duration separately from
the tagged prefix steps. Keep the populated All and 45 s Linux import checks.
Do not substitute injection or the unchanged-main measurements for the
candidate's loopback or Ubuntu evidence.

#### Evidence for the shutdown-fixed candidate

Initial tested revision: `63dfe10174d3dd40e9c35035c0e835a7903e0b10`, Node 26.13.1.
The follow-up commits through `03c3fc2c405be9dd1d73a2bdf8b608da27077546`
change only `context-agent/wiki/live-stream.md` and
`context-agent/wiki/code-map.md` relative to that revision. Production code,
test fixtures, dependencies, and CI configuration are identical. The logs
name the tested SHA, not the later documentation commits.

The operator ran the seven emitted rebuild cases on macOS arm64 and Ubuntu
x64 with authenticated loopback. All seven passed on the Mac and in
[CI 49060282868, shard 4/4](https://github.com/markdstafford/accomplice/actions/runs/49060282868).
In [CI 49061206911, shard 4/4](https://github.com/markdstafford/accomplice/actions/runs/49061206911)
six passed; the ordinary checkpoint restart missed the writer budget.

| Ungated overlap | Mac | Ubuntu | Ubuntu rerun |
| --- | ---: | ---: | ---: |
| Terminal → settled head | 25672 → 25679 | 25672 → 25679 | 25674 → 25681 |
| Maximum rebuild hold (wall ms) | 35.114 | 79.697 | 89.798 |
| Terminal publish hold (wall ms) | 35.114 | 62.467 | 88.509 |
| Separate reconcile hold (wall ms) | 77.694 | 198.279 | 271.709 |
| Publish-to-settled gap (wall ms) | 81.653 | 206.329 | 281.345 |
| Wait for directory / Catch up (ms) | 81.381 / 81.136 | 235.111 / 204.379 | 307.416 / 280.331 |
| Slowest full read, including waits (ms) | 335.761 | 628.133 | 919.403 |

In all three runs, both Browse routes had a first scope before terminal
publication and admitted at the settled head. The per-admission assertions
passed: All was exactly 1,500 before publication and 1,501 after settlement,
including the snapshot's embedded directory; Catch up kept the one ref pinned
from the seed. The separate populated 1,500-row All fixture passed in both
Ubuntu runs, with at most 13.885 ms reader CPU per turn in its logged samples.
Lock release on SIGTERM with waiting requests took 19.343 ms on the Mac and
58.752 / 57.437 ms on Ubuntu, below 5 s. The separate ordinary checkpoint case
released locks in 17.483 ms on Mac and 16.365 ms on the first Ubuntu run.

The first two Ubuntu CI runs each missed one existing timing assertion.
The third passed both in the same run:

| Ubuntu CI run | Shard 2/4: 12-place import (≤45,000 ms) | Shard 4/4: ordinary restart writer hold (≤250 ms) |
| --- | --- | --- |
| [49060282868](https://github.com/markdstafford/accomplice/actions/runs/49060282868) | **Failed**, 45,337 ms | Passed, 71.557 ms |
| [49061206911](https://github.com/markdstafford/accomplice/actions/runs/49061206911) | Passed, 39,110 ms | **Failed**, 251.789 ms |
| [49062373237](https://github.com/markdstafford/accomplice/actions/runs/49062373237) | Passed, 38,269 ms | Passed, 106.661 ms |

In run 49062373237, Common checks passed on Ubuntu x64, including static,
unit, browser, and all four integration shards. CI tested exactly
`03c3fc2c405be9dd1d73a2bdf8b608da27077546`. The implementation candidate
`2009b572ccefcc6c8c589e075983dca40e2aba46` differs only in this wiki page;
source, tests, dependencies, and workflows are identical.

[Shard 2/4](https://github.com/markdstafford/accomplice/actions/runs/49062373237/job/150916791763)
passed the import. [Shard 4/4](https://github.com/markdstafford/accomplice/actions/runs/49062373237/job/150916791722)
passed all seven emitted rebuild cases. The ungated rebuild's peak writer
hold was 106.980 ms. The separate reconcile held the writer for 332.152 ms;
the gap from publication to settlement was 344.741 ms. The directory and
Catch up snapshot each had one crossing read: both first read at head 25651,
before terminal head 25676, and admitted at settled head 25683 after waiting
370.034 ms and 343.316 ms respectively. The slowest full read took
1,169.227 ms, including its wait. Waiting shutdown and ordinary restart
released locks in 63.235 ms and 16.259 ms respectively.

On the project build host, earlier focused lint and type checks passed for
Service, Conversations, Views, Store, and Mac. The transport, view projection,
and Mac app unit suites passed again at `2009b57` (24, 3, and 76 tests).
Local `pnpm verify` still could not run static-unit, browser, integration,
or native-mac because the frozen install could not open the pnpm store lock.
Packaging was not selected. The builder did not retry denied loopback. The
Mac loopback results are operator evidence, not a pass of the separate macOS
native CI job, which was queued at handoff. Autocatalyst host verification
still needs to run on the final candidate.

#### Earlier checkpoint budget miss

The Ubuntu rerun measured **251.789 ms** against the **250 ms** wall limit
after the ordinary restart: `serving`, ordinal 6, cursor 32, advancing to
`publish` at cursor 34. This was neither the waiter's shutdown nor the
terminal publication or standalone reconciliation. The case passed earlier
with a maximum resumed hold of 39.069 ms on Mac and 71.557 ms on Ubuntu.

The `serving` scan, input checks for preparation, and JSON encoding of the
checkpoint run before the writer reservation. Under the permit, the
unchanged #94 path opens an immediate transaction, checks the Jobs lease
and import state, rechecks the rebuild base, binding, and committed head,
writes the encoded `conversation_replay.work_progress`, and records the
successor and completed attempt. The wall trace includes SQLite commit;
notifications and fixture head observations occur after release. This step
never calls #100's terminal observer or writes view placements. The
checkpoint case issues no Browse reads during the resumed rebuild. The
trace measures the whole hold, not the cost of its individual operations.

The matching Ubuntu workflow on unchanged main (`f278c01`) measured a
75.380 ms resumed hold in
[run 49061803040, shard 4/4](https://github.com/markdstafford/accomplice/actions/runs/49061803040/job/150914980784).
The candidate measured 71.557 ms in the first run and 106.661 ms in the
green run. The 251.789 ms overrun did not repeat, and these samples do not
establish its cause. The passing candidate run resolves the acceptance
evidence blocker without a budget or scope change.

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
