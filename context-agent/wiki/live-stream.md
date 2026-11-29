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
- Only development composition with `ACCOMPLICE_DEV_FIXTURES=1` has the scratch
  provider and its mutations. Tests can inject an independent generic provider
  into emitted boot without exposing any production registration path.
