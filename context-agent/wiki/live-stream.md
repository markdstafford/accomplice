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
  read-only WAL snapshot; validation, encoding and synchronous socket admission
  finish before release. See [the permit decision](../decisions/publication-permit.md).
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
- Only development composition with `ACCOMPLICE_DEV_FIXTURES=1` has the scratch
  provider and its mutations. Tests can inject an independent generic provider
  into emitted boot without exposing any production registration path.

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
