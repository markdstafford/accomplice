---
created: 2026-11-29
last_updated: 2026-11-29
status: complete
issue: 4
specced_by: autocatalyst
---
# Typed contract, SDK, and live view stream with safe resume

## What

Accomplice clients use one versioned API to read views, follow changes, and submit actions. A client can retry an action without repeating its effect. It can start from a consistent view snapshot and follow changes without missing updates made between the read and the subscription.

When a client reconnects, it removes content whose access was withdrawn before applying other updates. If the service cannot reconcile the gap safely, the client holds back its cache while it gets a fresh snapshot. This feature proves the behavior on a development-only scratch view; it does not ship a user-facing view.

## Why

A client can lose the response to an action that succeeded. It should not have to guess whether to retry. A client that wakes after a disconnect should not briefly show a private preview the user can no longer open. A shared, checked API contract makes both behaviors consistent across clients and lets the service evolve without breaking earlier releases.

## Personas

- **Priya: product manager** — relies on Accomplice to keep her view current and stop showing previews when her access changes.
- **Enzo: engineering manager** — needs to know that retrying an action after a dropped response won't apply it twice.

## Narratives

### Priya reconnects after a permission change

Priya's client goes offline at position 40. A permitted row changes at 41, and a private preview is withdrawn at 42. The preview is outside the views she is following, but her client still has it cached.

When the client reconnects, it holds back cached content, counts, and search results. It removes the preview first, applies the permitted change, then shows the reconciled view. If it disconnects immediately after removing the preview, it resumes from 40 and removes the preview again harmlessly. If the service cannot replay the gap safely, the client instead replaces its snapshot before showing the view.

### Enzo retries after a dropped response

Enzo submits a change and the connection drops before he sees the result. The client retries with the same action identity. The service returns the original result without applying the change twice.

Enzo then makes a different change. The client assigns it a new identity, and the committed edit reaches the live view without a refresh.

## User stories

**Priya reconnects after a permission change**

- Priya can start from a view whose rows, order, and count agree with one committed point in time.
- Priya can receive permitted changes committed between the snapshot and the stream opening.
- Priya can have a revoked preview removed even if it belongs to none of her subscribed views.
- Priya can reconnect after a partial replay without skipping permitted work.
- Priya can start again from a fresh snapshot when replay is unsafe.

**Enzo retries after a dropped response**

- Enzo can retry a committed action without repeating it.
- Enzo can retry safely when the original request is still running or failed before commit.
- Enzo can make a separate change without the service treating it as a retry.
- Enzo can see a committed edit without refreshing the view.

## Goals

- Generate the API description from the same definitions the service and SDK use. CI rejects generated drift and breaking changes to the released surface.
- Apply each successful action at most once per retained identity, including across restarts when its backend is persistent.
- Pass a fixed-seed concurrency test that matches every snapshot to its marker and verifies no gap or duplicate in uninterrupted delivery of permitted changes.
- Pass the service-plus-SDK reconnect matrix, including partial replay, off-view withdrawal, hide and restore, all five replay rejection reasons, and restart.
- Demonstrate two development scripts: one reads a snapshot and prints `entered`, `moved`, `property`, and `count`; the other edits scratch rows. After a disconnect, hide one item and edit another, then show the withdrawal before the permitted edit on reconnect.

## Non-goals

- Mac client integration and TanStack Query cache updates (#5), or hosted sign-in.
- Real view membership, ordering, or shipped views (#21). Only the scratch provider computes those here.
- Computing withdrawals of property values or source material (#6 and #10). This feature supplies the transport and its visibility hook.
- Binding send identities to approved content, dispatching sends, or implementing the send ledger.

## High-level requirements

- Preserve Fastify, local-secret authorization, and one SQLite writer. Publish only committed data visible at publication time.
- Log identifiers, not historical content. Deliver withdrawals independently of view subscriptions.
- Keep the resume marker behind unapplied changes, even if a withdrawal arrives early. Require a snapshot when safe replay cannot be established.
- Keep scratch out of normal service operation and out of the released compatibility promise.

## Design spec

No visual design is needed. The client-facing design is the stream state and cache contract; #5 decides how to show it.

```mermaid
flowchart TD
    A[Read and install a snapshot] --> B[Connect and hold back cached data]
    B --> C{Can replay safely?}
    C -->|Yes| D[Apply withdrawals before other changes]
    D --> E[Apply caught-up and show reconciled data]
    E -->|Disconnect| B
    C -->|No| F[Discard old marker and invalidate unreconciled caches]
    F --> A
```

The SDK reports `connecting`, `reconciling`, `live`, and `snapshot-required`. Consumers hide held-back rows, counts, and search results. They remove withdrawals by reference from all caches, not just displayed rows. Installing a replacement view snapshot does not make old off-view previews or search results safe to show; those caches need invalidation and, when needed, a new read.

## Tech spec

### Introduction and overview

Depends on [the per-user service (#2)](feature-boot-per-user-service.md) and [the change log and jobs worker (#3)](feature-change-log-durable-jobs-worker.md). Blocks #5 and #21. Implements [ADR-005](../adrs/adr-005-api-and-live-updates.md), uses the writer and log from [ADR-004](../adrs/adr-004-persistence.md) and maintenance work from [ADR-009](../adrs/adr-009-background-work.md), and follows [the technical overview](../spec.md) and [the views concept](../concepts/views.md).

A **position** is a committed log sequence number; the latest is the **head**, initially zero. A **marker** identifies a database and position. A **withdrawal** carries references to remove, not the content removed. **SSE** is server-sent events over HTTP.

### System design and architecture

```mermaid
flowchart LR
    Contract[Zod route and event definitions] --> API[Fastify service]
    Contract --> SDK[SDK and scripts]
    Contract --> Doc[OpenAPI and release checks]
    SDK --> API
    API --> Worker[Database writer and jobs worker]
    Worker --> DB[(SQLite)]
    Worker -->|Commit wake signals| Live[Live transport]
    API --> Live
    Live -->|Read-only WAL connection| DB
    Live --> Providers[View and visibility providers]
    API --> Keychain[Keychain adapter]
```

- `packages/contract` owns the route catalog and event union. Fastify registers handlers from the catalog; `packages/sdk` binds typed REST methods to it and uses platform fetch, streams, and crypto. Boundary lint allows the SDK to depend only on `@accomplice/contract`.
- The existing database worker remains the sole SQLite writer and runs migrations and jobs. Extend typed IPC for actions, secret metadata, and coalescible head notifications. Notifications wake readers; they do not carry event content or set cursors.
- `apps/service/src/live/` owns marker handling, snapshots, visibility registration, replay, and socket lifetime. `apps/service/src/dev/scratch/` owns the fixture actions, projection, and gate. The development composition enables it only with `ACCOMPLICE_DEV_FIXTURES=1` (default `0`); the normal composition never enables it.

```mermaid
sequenceDiagram
    participant C as SDK
    participant S as Live transport
    participant D as SQLite
    C->>S: Read view snapshot
    S->>D: Read visible snapshot and head M together
    S-->>C: Snapshot with marker M
    C->>S: Open authorized stream after M
    S->>D: Read range and current projection at H
    S-->>C: Global withdrawals first
    S-->>C: Permitted changes in position order
    S-->>C: Caught-up with marker H
    Note over C,S: Save H only after applying prior frames
```

### Detailed design

#### Route declarations and compatibility

Each catalog entry declares operation ID, method, path, Zod schemas for applicable params, query, headers and body, status-keyed responses, allowed error codes, and action and availability metadata. Register each operation once. Validate requests and outgoing responses, including SSE frames and the absence of a body on `204`. Preserve the existing peer, Host, bearer, Origin, and readiness guard order, including for unknown routes; disable implicit HEAD routes. An invalid internal result becomes a fixed `500 internal_error` before headers or a closed stream after headers.

| Operation | Input and success | Operation-specific failures |
| --- | --- | --- |
| `GET /health` | No input; existing `200` or `503` health object `{status, version, database}`. Sole unversioned diagnostic route; works during startup. | A failed probe returns the existing `503` health body. |
| `GET /v1/config/:namespace` | Existing params; `200` namespace with configuration records. | `404 unknown_namespace`. |
| `PUT /v1/config/:namespace/:key` | Existing `{value: JSON}`; `200 {namespace, key, value, revision, updatedAtMs}`. | `400 invalid_config`, `404 unknown_namespace`. |
| `GET /v1/secrets/:name` | Existing name param; `200 {name, present}`. | `403 reserved_secret`. |
| `PUT /v1/secrets/:name` | `{value: nonempty string}`; `200 {name, present: true}`. | `403 reserved_secret`. |
| `DELETE /v1/secrets/:name` | No body; `204`, including when already absent. | `403 reserved_secret`. |
| `GET /v1/views/:viewId/snapshot` | View ID; `200 {viewId, items, count, marker}`. Each ordered visible row is `{itemRef, fields}`. | `404 not_found` for unavailable views. |
| `GET /v1/stream` | Required comma-separated unique `views`; optional `after`. `200 text/event-stream` with the catalog event union. | `400 invalid_request` for malformed query or marker, `404 not_found` for unavailable views. |
| `POST /v1/dev/scratch/items` | `{id, title, rank}`; `201 {itemRef}`. | `409 scratch_item_exists` or `409 scratch_capacity`. |
| `PATCH /v1/dev/scratch/items/:id/title`, `PATCH /v1/dev/scratch/items/:id/rank` | `{title}` or `{rank}`; `200 {itemRef}`. | `404 not_found` for a missing item. |
| `POST /v1/dev/scratch/items/:id/hide`, `POST /v1/dev/scratch/items/:id/restore` | No body; `200 {itemRef}`; an already-effective visibility change adds no log entry. | `404 not_found` for a missing item. |

All actions require exactly one `Idempotency-Key` header, 1–128 ASCII letters, digits, underscores, or hyphens. They declare `409 idempotency_key_reused` and `409 idempotency_in_progress`. Applicable common errors use `{error: {code, message}}`: `400 invalid_request`, `401 unauthorized`, `403 forbidden`, `413 payload_too_large`, `503 starting`, `503 storage_unavailable`, and `500 internal_error`. Keep existing identifier limits; scratch titles are 1–200 characters and ranks are safe integers. Scratch caps at 1,000 rows including hidden rows. Disabled scratch routes and unavailable scratch views return `404` after the ready service's guards.

Generate deterministic OpenAPI 3.1 at `packages/contract/openapi/v1.json` with `pnpm nx run contract:openapi`. Include every catalog entry, the SSE media type and event schema, and mark fixture-only operations and schema extensions as development-only. Commit the artifact and fail CI if regeneration changes it.

**Released baseline.** `packages/contract/openapi/baseline/v1.json` contains only the released projection of the same catalog. Exclude `/v1/dev/scratch/*`, dev-only error codes, scratch examples, and scratch-only row and event field constraints. Retain the generic snapshot and stream paths, the common envelopes, and the common event union even while their only non-test provider is scratch. `viewId`, `itemRef.kind`, and provider-owned `fields` are not enums or required property lists tied to scratch: `fields` is a map of string keys to JSON values. The catalog supplies separately validated scratch field schemas for development; do not reference those schemas from the released projection. Project by explicit availability metadata and omit unreferenced dev-only components. Removing scratch must not require editing the released baseline. Removing or relabeling a previously released operation as dev-only still fails the comparison.

Seed the baseline at the first release boundary after migrating existing action callers to send the header. No released description exists on the source branch. Update the baseline only in a deliberate release step after comparing against the previous one; normal generation never writes it. Compare resolved schemas by operation, request location, response status/media type, and field path. Reject removed paths, methods, variants or response fields, newly required request fields or headers, narrowed enums, changed types, and making a previously required response field optional. Additive fields are allowed. Consumer schemas tolerate extra object fields but validate known fields and discriminants. A new enum value or discriminator must not be emitted in a way that breaks baseline clients.

Boot the emitted service with fixtures off for baseline REST and unavailable-view cases. Use a test provider to exercise successful generic snapshot and stream replies, including `left`, against earlier-client schemas without relying on scratch field names. Test dev routes and scratch-specific payloads against the current full catalog, not the baseline. Include a fixture that removes or reshapes all scratch-only operations and schemas and still passes the released check; the corresponding removal of a generic snapshot field, stream variant, or released operation must fail.

#### Action identity and storage

Add a forward Drizzle migration in `packages/store`. `action_requests` stores non-null `scope TEXT`, `identity TEXT`, `route TEXT`, `request_hash TEXT`, `response_status INTEGER`, and `recorded_at_ms INTEGER`, plus nullable `response_body_json TEXT`. Use `(scope, identity)` as primary key and index `recorded_at_ms`. SQL `NULL` represents no response body. Scope identities to the installation database, not each route; a key reused on a different route is a mismatch.

1. Validate auth, the header, and inputs. Hash operation ID and canonical validated params, query, and body. Sort object keys recursively, preserve array order, and distinguish absent values from `null`. Exclude the bearer header, the idempotency key, and server-assigned timestamps. Use a separate, domain-derived HMAC key from the stable installation bearer for secret request hashes so the receipt is not a plain digest of a secret value.
2. Reserve `(scope, identity)` in an in-flight map before asynchronous work. An equal hash returns `409 idempotency_in_progress`; a different hash returns `409 idempotency_key_reused`. Release only when the operation settles, even if the client disconnects. The service lock protects ownership, and the worker checks the durable key in the effect transaction.
3. Equal retained receipts replay exactly the status and validated body. A mismatched receipt returns `idempotency_key_reused`. Otherwise commit the validated result, effect, and any change-log entries together. Refactor config writes to use the provided transaction. A pre-commit failure records no successful result; a lost response after commit does not cause a second effect. Replays still require authorization.
4. Extend #3's durable maintenance to delete records strictly older than an independent configurable window, default 30 days, in bounded batches. Expired identities may execute again.

**Architecture decision for review: activate Keychain values in the receipt transaction.** Keep secret `PUT` and `DELETE` in #4 and in the first increment. Exempting them would violate the requirement for every state-changing route; writing a receipt after a Keychain call creates a crash window where a retry can overwrite a newer value. Keep bytes in Keychain and change only how service-managed names select the active value. The native `local-access` item and #5's direct access to that item remain unchanged. This spec proposes the decision for human review. Record the approved design in a dedicated ADR, linked from ADR-004/005, before implementing the secret-route change; do not treat this draft as approval to change human docs.

Use `secret_slots(slot TEXT PRIMARY KEY, created_at_ms INTEGER NOT NULL)` for reserved random private slots, and `secret_bindings(scope TEXT, name TEXT, slot TEXT NULL REFERENCES secret_slots, PRIMARY KEY(scope,name))` for active pointers and deletion tombstones. Reserve a slot before staging secret bytes in an internal Keychain namespace, inaccessible by public name. The staged value is not yet effective. Switch the pointer and commit the receipt in one worker transaction; a delete commits a tombstone and receipt together. A missing binding may read the legacy name; a tombstone or missing active slot never falls back. A pre-activation crash leaves an unbound slot, not an applied action. Coordinate logical reads, staging, and collection; bounded recoverable cleanup removes unbound slots and superseded legacy items, never an active or in-flight slot. Record legacy cleanup obligations in the activation transaction and retain them until deletion succeeds, including when the item is already absent. No values enter SQLite, DB worker IPC, or logs. In memory-secret mode, secret values and their receipt scope are boot-local; config and scratch receipts remain durable. Restoring an old SQLite backup without its Keychain values can require re-entering affected credentials; fail closed.

**REST SDK.** `createClient({baseUrl, secret, fetch?})` binds typed methods to the catalog, validates replies, and surfaces a typed `ApiError` with status and contract code. Distinguish transport and invalid-reply failures. Generate one random identity per logical action, preserve it and request content through bounded retries of ambiguous transport failures, temporary storage unavailability, and `idempotency_in_progress`. Do not retry `idempotency_key_reused` automatically. Allow an explicit identity for a caller retrying an unresolved logical action later.

#### Scratch projection and visibility gate

Create `scratch_items(id TEXT PRIMARY KEY, title TEXT NOT NULL, rank INTEGER NOT NULL, visible INTEGER NOT NULL CHECK(visible IN (0,1)))` with index `(visible, rank, id)` through the common migration history, with no backfill. Only the enabled development composition registers the provider or exposes its actions. Create items visible, sort by ascending rank then ID, and project `fields: {title, rank}`.

The registry in `apps/service/src/live/` evaluates synchronous `isVisible(itemRef)` on the current read scope. It can enumerate safe withdrawal references in a log range and currently denied references that may have been published. Both lists are global, not view-filtered. Unregistered kinds are denied; do not expose unvetted refs. If the service knows previously published content may be unsafe and the provider cannot reconcile it, demand a snapshot. Each provider must commit revocations with a withdrawal log entry, or log `requires_resnapshot` when it cannot represent them as withdrawals. Scratch enumerates currently denied refs from its hidden rows; every row started visible.

Each effective scratch action and its log entries share the receipt transaction. Create and restore log `entered` and `count`; rename logs `property`; a changed rank logs `moved` even if the resulting index is unchanged so clients can update their sort key; hide logs a global withdrawal and `count`. Store only references and closed change kinds, never titles, ranks, previews, or count values. Counts are current visible totals. Ordinary `left` is for removal from a view without losing access; hide uses `withdrawn` instead.

#### Snapshot, publication, and stream protocol

A marker is a branded opaque string encoding a version, `database_id`, and a nonnegative safe-integer position. Only the service decodes it; it is not authorization. A malformed marker is a `400` before streaming. The snapshot reads database ID, head, order, count, and visible row content in one committed WAL read transaction. Use UTF-8 SSE, `Content-Type: text/event-stream`, `Cache-Control: no-store`, and JSON `data` frames. Use `after`, not `Last-Event-ID`, as the checkpoint.

| Event `type` | Fields besides `type` and `position` |
| --- | --- |
| `withdrawn` | `itemRefs`, `early`; remove globally by `{kind, id}`. Initial reconciliation uses `early: true`. The live rule below also produces `false`. |
| `entered` | `viewId`, `itemRef`, current `row`, current placement; upsert. |
| `left` | `viewId`, `itemRef`; remove from this view. |
| `moved` | `viewId`, `itemRef`, current index or neighbors; optional provider `fields`. Scratch sends current rank so partial application can sort deterministically. |
| `property` | `itemRef`, current changed `fields`, including preview values when a provider supplies them. |
| `count` | `viewId`, current absolute visible count. |
| `caught-up` | Service-issued `marker`; position is the head through which all relevant work has been sent. |
| `snapshot-required` | `reason`; position is the observed head. No data changes in this terminal batch. |
| `heartbeat` | Position is the committed head observed at the tick; no marker. Send every 15 seconds. |

**Publication ordering.** Use normal WAL reads for the HTTP process, never `BEGIN IMMEDIATE` on a reader. A read followed by an unfenced head check still races a revocation between that check and socket admission. Use a service-local shared permit between the HTTP thread and the single writer worker. Every outer worker write transaction, including a job write, takes the writer turn before opening SQLite and releases it after commit or rollback, before calling notification hooks. To publish, take a publication turn, open the read transaction, read current access and content together, prepare and validate the response, and synchronously admit it to the HTTP socket before releasing the permit. The permit covers no asynchronous IPC, callback, or socket drain. Do not queue rendered content for a later write. A revocation committed before admission wins; bytes already admitted while authorized cannot be recalled.

Alternate one writer transaction and one publication turn whenever both classes are waiting; either side may proceed when the other has no waiter. The HTTP side waits asynchronously and takes oldest ready work first, with one pending read per stream and at most 64 queued publications. The worker waits before opening SQLite, never inside a transaction; a waiting writer gets the next turn after at most one publication. A ready publication gets a turn after at most one additional writer transaction once at the front of the queue. Check an elapsed 25 ms work budget throughout rendering and immediately before admission. Cap stream work at 10,000 positions and 4 MiB encoded, and bound scratch snapshots by the fixture limit. Abort instead of admitting content if a budget is exceeded; use `not-replayable` for stream work or `503 storage_unavailable` for a snapshot. A backed-up socket closes without another content write. Heartbeat-only reads need no publication permit and do not enumerate denied refs.

A one-second wait at the gate without taking a turn is a liveness fault, not permission to steal the permit. Cancel queued HTTP work (`503` before headers, disconnect after). If the worker is blocked that long at the gate, fail before opening SQLite and stop the unhealthy service for supervision; do not retry a possibly committed effect under a new identity. Retain the existing SQLite busy timeout for genuine database contention; publication uses no SQLite writer lock and introduces no reader-originated `SQLITE_BUSY` retry path. Under the supported loopback load, a fence must not make a write fail or wait more than 250 ms for admission; test this separately from time spent waiting on other writes or actual storage I/O. A turn is a bound on work, not a claim that a descheduled process can meet a wall-clock deadline.

#### Initial reconciliation and live tail

Subscribe to head notifications before the initial read. Wakeups are coalescible hints. Recheck committed head at heartbeat ticks to recover missed wakes. A single pump per stream serializes publication. A range uses input checkpoint `M` and committed head `H` from its read scope.

For an initial subscription with `after`, check these conditions in order. On failure send one `snapshot-required` and close without data frames:

1. The marker's database differs → `unknown-database`.
2. `M < oldestRetained - 1` → `too-old`. Use the stored retention floor even when the log is empty.
3. `M > H` → `ahead-of-head`.
4. Any row in `(M, H]` has `requires_resnapshot` → `not-replayable`. Use an indexed flag probe without materializing the gap. A missing range or unsafe projection also uses `not-replayable`.
5. `H - M` exceeds `ACCOMPLICE_STREAM_REPLAY_LIMIT` (default 1,000; accepted range 1–10,000) → `gap-too-large`. Equality is allowed.

An accepted initial replay sends the union of logged withdrawals in `(M, H]` and refs already denied at `H`, including off-view refs. Deduplicate these refs in the initial prefix; use a logged withdrawal's position or `H` for a ref found only by current-denial reconciliation. Use `early: true` throughout the initial prefix. Then walk non-withdrawal entries by position, recheck access on the same read scope, and render only allowed current-state content. Drop item-bearing frames for now-invisible items. If an item was hidden and restored during the gap, still withdraw it first, then upsert its current visible row at the eligible restore entry. Never send old titles or preview values. Counts reveal only the current visible total. Finish with `caught-up(H)` even if no ordinary frame survives.

A raw initial subscription without `after` starts live-only at the observed head. Send the currently denied prefix and then `caught-up`; this path neither reconstructs a snapshot nor certifies an existing cache. Normal SDK startup without a marker installs a snapshot first. This feature registers one actual view ID, `scratch`; do not treat independently timed snapshots as one checkpoint when #21 adds multiple-view recovery.

**Steady live tail.** Read `(M, H]` after the last fully admitted `caught-up`, on a notification or a heartbeat recheck that sees progress. At unchanged head send no change batch. For a nonempty range, send every logged withdrawal in position order within the prefix, independent of subscriptions. Do not re-enumerate the full denied set; current visibility still gates every content-bearing projection. A live withdrawal has `early: true` if it moves ahead of a lower-position ordinary frame that will actually be emitted, and `false` otherwise. It is applied immediately either way and never sets the marker. Then send permitted ordinary frames in position order and `caught-up(H)`. The reconnect-size setting does not apply to an already caught-up stream: a larger coalesced burst can be delivered if it fits the independent publication bounds. Check retained continuity and `requires_resnapshot` for the full range. If the range was pruned, send `too-old`; if it is unsafe or exceeds a hard publication bound, send `not-replayable`. Do not split such a range and emit earlier content before a later withdrawal in the same unread range.

#### SDK stream application and recovery

`client.openViewStream({views, marker?, onEvent, onState})` uses injected or platform fetch with the bearer header. Return a closeable handle exposing the last applied marker and completion. Hold the subscription set fixed. A caller-supplied marker must belong to an already applied snapshot or checkpoint for that set. Parse SSE across UTF-8 chunk boundaries, validate each event, and await callbacks in wire order. Use idempotent application operations: remove by ref, upsert the row, set absolute fields and counts, and sort by current placement. Reconnect may redeliver a partial batch; uninterrupted delivery does not duplicate a relevant log entry. Advance the checkpoint only after applying `caught-up`, not from a withdrawal, heartbeat, or largest observed position.

The callback contracts are `onEvent(event: StreamEvent): void | Promise<void>` and `onState(state: ViewStreamState): void | Promise<void>`, where:

```ts
type ViewStreamState =
  | { status: 'connecting'; heldBack: true }
  | { status: 'reconciling'; heldBack: true; replacementSnapshot?: ViewSnapshot }
  | { status: 'live'; heldBack: false }
  | { status: 'snapshot-required'; heldBack: true; reason: SnapshotRequiredReason };
```

`ViewSnapshot` and `SnapshotRequiredReason` are contract types. `replacementSnapshot`, when present, is the full validated snapshot including its marker. Returning normally or resolving acknowledges that the consumer has installed it; throwing or rejecting terminates the handle and leaves it held back. Use this handoff at startup without a marker and after recovery. On `snapshot-required`, clear the current marker and stored snapshot, then await the `snapshot-required` callback acknowledging invalidation of the old view and unreconciled off-view caches. Fetch the replacement, await `reconciling` with `replacementSnapshot`, and only then accept its marker and open SSE. Keep `heldBack: true` until the new stream's applied `caught-up`. Report `connecting` during setup/backoff and `reconciling` on a successful stream until `caught-up`; a live tail does not return to `reconciling` on routine wakes.

The silence watchdog starts on successful SSE headers and aborts after **45 seconds of active wait** without a complete, valid frame, equivalent to three missed 15-second heartbeat intervals. Each complete valid frame, including an ordinary event, resets it. Pause the clock during awaited application callbacks so a slow consumer does not masquerade as a dead network; partial or malformed frames do not reset it. On timeout report held back and reconnect with capped backoff from the last applied marker. Use the same retry policy for transient disconnects and service unavailability, and back off repeated snapshot-required loops. Invalid input, failed authorization, or callback rejection is terminal and does not certify more data. Closing aborts reads and backoff, stops the timer, and starts no further callbacks.

For Priya's case the SDK gets withdrawal 42 first with `early: true`, then the permitted change at 41 and `caught-up(42)`. The marker stays at 40 until `caught-up` is applied. A drop between 42's withdrawal and 41's change repeats the withdrawal harmlessly when resuming from 40.

### Security, privacy, and compliance

Retain the IPv4 loopback, exact Host, bearer, Origin, and no-store rules. A request from a valid local peer without the secret gets `401`; item visibility is a separate gate. Use parameterized store queries. Do not log credentials, hashes, markers, titles, previews, configuration values, or withdrawal refs. Keep credential bytes out of SQLite and database-worker messages. Use synthetic fixtures only; this feature introduces no hosted identity or data sharing.

### Observability

Use private structured logs with fixed codes for replay rejection, gate timeout, storage failure, backpressure, and idempotency conflicts. Record safe timings and counts for publication work, writer wait, catch-up, retry conflicts and disconnected streams. Do not log request URLs or payloads. No external alerting is in scope; repeated gate timeouts, oversized batches, or excessive writer waits are local troubleshooting signals.

### Testing plan

- **Contract:** Check registration and request/response validation, schema generation drift, and baseline compatibility with required headers, nested fields, resolved references, enums, changed types, and additive fields. Verify scratch removal or reshaping passes while an equivalent released-surface removal fails. Live tests validate the stable REST and generic SSE shapes independently of the scratch provider; dev integration tests validate current fixture schemas.
- **Actions:** Use temporary SQLite databases and process barriers for same-content repeats, canonical key ordering, mismatches, concurrent `409`, crash before commit, and lost response after commit. Assert one effect, one receipt, and one set of log entries. Test retention cutoffs and secret `204` replay, staging failure, orphan recovery, tombstones, and cleanup. Use the disposable native Mac test for real Keychain activation and bearer restart. Verify credentials never reach SQLite or logs.
- **Publication and consistency:** Use a fixed-seed independent state model to verify each snapshot at its marker and uninterrupted delivery without gaps or duplicate log entries. Race a revocation against socket admission and assert permitted data only. With 16 live streams, repeated snapshots, a deliberately slow socket, and sustained writes, assert no gate-induced write failure or `SQLITE_BUSY`, a writer gate wait of at most 250 ms per action, and stream progress at the next eligible alternating turn. Use deterministic admission barriers to assert one turn per class under contention; also test gate timeout without unsafe takeover.
- **Tail:** Test unchanged-head heartbeats, no repeated denied-set scan or prefix, off-view withdrawals, both values of `early`, and ordinary event ordering. Force a burst above the reconnect limit but below hard bounds and assert the live stream catches up while an initial resume across the same range gets `gap-too-large`. Exercise pruned, non-replayable, and oversized tail ranges and verify no unsafe partial publication.
- **Service plus SDK:** Test the 40/41/42 example with a drop after the early withdrawal, off-view withdrawal, a permitted change at 41 suppressed by a hide at 43, hide–restore without stale values, all five rejection reasons and boundary equality, raw no-marker visibility, snapshot replacement with holdback and off-view invalidation, and restart mid-stream. With a fake clock, verify no timeout before 45 seconds, valid frames reset the timer, partial frames do not, and timeout reconnects from the last applied marker. Defer snapshot installation and assert no SSE opens until acknowledgment; reject installation and assert the SDK remains held back and opens no stream. Test custom fetch, error typing, chunk boundaries, cancellation, and backoff.
- **Demonstration:** Run the SDK subscriber and mutator scripts with development fixtures on. Show `entered`, `moved`, `property`, and `count`; stop the subscriber, hide an item and edit another, then resume with the saved checkpoint and show withdrawal before edit. Verify scratch routes are absent with fixtures off and cannot be enabled in normal composition.

### Alternatives considered

- **Replay stored event bodies.** Simpler delivery, but creates historical sensitive copies and can re-expose them after revocation. Read current permitted data from the same snapshot as the visibility check.
- **Use WAL snapshots alone, or reserve SQLite's writer lock from the HTTP thread.** WAL alone leaves a check-to-admission race. A writer reservation would block the job worker at the SQLite layer. Use a bounded, fair publication permit with read-only WAL access and keep the worker as the only SQLite writer.
- **Call Keychain and then record the receipt, or exempt the secret routes.** The first leaves an unsafe crash window; the second breaks the every-action requirement. Stage bytes privately and make the logical binding the atomic effect.

### Risks

- **Publication work delays mutations or vice versa.** Bound work and queue depth, alternate turns, and test the wait budget under continuous traffic. On a liveness fault, stop safely rather than publish unchecked data.
- **Replayed effects collapse to current values.** Preserve permitted position order, not obsolete payloads. Exercise repeated moves and hide–restore against a current-state model.
- **Keychain and SQLite cannot share a transaction.** Review and record the activation decision before implementation. Exercise native recovery and prevent both staged-slot exposure and legacy fallback after deletion.
- **Temporary fixtures become public promises.** Generate full and released projections from the catalog; test the removal rule and keep the baseline a deliberate release artifact.

## Task list

Planning only; these tasks do not authorize implementation. If the issue needs to split, land the route catalog, OpenAPI and baseline checks, REST SDK, and all action idempotency first. Land snapshots, SSE, safe resume, SDK streaming, scratch, and reconnect tests second. Establish the released baseline at the first actual release boundary.

- [ ] **Story: One versioned API contract**
  - [ ] **Task: Bind the existing service routes to catalog entries**
    - **Description**: Define the catalog and register Fastify handlers and validation through it without changing #2's guard, health, or reply behavior.
    - **Acceptance criteria**:
      - [ ] All existing routes have one entry with status-specific schemas and named errors; catalog and guard tests detect missing or extra handlers.
    - **Dependencies**: #2 per-user service.
  - [ ] **Task: Generate OpenAPI and check the released projection**
    - **Description**: Generate the full artifact, derive the released projection, and add CI drift and baseline compatibility checks.
    - **Acceptance criteria**:
      - [ ] `pnpm nx run contract:openapi` writes `packages/contract/openapi/v1.json`; CI detects drift and generation never rewrites the baseline.
      - [ ] Scratch-only removal or reshaping passes; released operation or field removal, new required request input, narrowing, and type changes fail.
      - [ ] Live baseline tests validate stable REST and generic stream responses independently of scratch; fixture routes validate against the current catalog.
    - **Dependencies**: Task: Bind the existing service routes to catalog entries.
  - [ ] **Task: Bind typed REST methods to the catalog**
    - **Description**: Implement injected fetch, response validation, `ApiError`, and retries with one key per logical action.
    - **Acceptance criteria**:
      - [ ] Custom fetch and typed errors work; retries retain the key and content and do not retry reuse conflicts.
      - [ ] Boundary lint permits only `@accomplice/contract` as an SDK dependency.
    - **Dependencies**: Task: Bind the existing service routes to catalog entries.
- [ ] **Story: Retry-safe actions**
  - [ ] **Task: Add receipt transactions and maintenance**
    - **Description**: Migrate `action_requests`, add worker transaction support, and prune on the existing durable maintenance path.
    - **Acceptance criteria**:
      - [ ] Effect and receipt commit or roll back together; old records expire on the independent 30-day default without deleting records at the cutoff.
    - **Dependencies**: #3 change log and jobs worker.
  - [ ] **Task: Enforce action identities on configuration writes**
    - **Description**: Require the action header, enforce in-flight conflicts, and compose configuration effects in the receipt transaction.
    - **Acceptance criteria**:
      - [ ] Requests with missing or repeated headers fail; repeats preserve revision; content mismatch and concurrent duplicates return the specified distinct `409` codes.
      - [ ] A retry after a pre-commit crash applies once; a retry after a lost committed response replays it.
    - **Dependencies**: Task: Bind the existing service routes to catalog entries; Task: Add receipt transactions and maintenance.
  - [ ] **Task: Record the Keychain activation decision**
    - **Description**: Prepare the ADR for human approval, covering the atomic effect, legacy reads, cleanup and restore, and the unchanged bearer binding.
    - **Acceptance criteria**:
      - [ ] The approved decision records why secret-route exemption and post-effect receipts were rejected and cross-references ADR-004 and ADR-005.
    - **Dependencies**: Human approval of the feature spec.
  - [ ] **Task: Activate secret values atomically with receipts**
    - **Description**: Stage private slots; activate or tombstone them in the receipt transaction; recover unused slots without changing the native bearer item.
    - **Acceptance criteria**:
      - [ ] Set and delete replay exactly, including `204`; a pre-activation crash leaves no published secret, and a tombstone never falls back.
      - [ ] Cleanup never deletes an active slot; native restart preserves the bearer; SQLite, DB IPC, and logs hold no secret bytes.
    - **Dependencies**: Task: Record the Keychain activation decision; Task: Enforce action identities on configuration writes.
- [ ] **Story: Consistent snapshots and safe stream publication**
  - [ ] **Task: Add the scratch producer and visibility provider**
    - **Description**: Add the table and development-only actions, rank/ID projection, and global visibility gate.
    - **Acceptance criteria**:
      - [ ] Actions write effects, receipts, and identifier-only logs together; hide writes a withdrawal.
      - [ ] Disabled fixtures return `404`; normal composition cannot enable them.
    - **Dependencies**: Task: Enforce action identities on configuration writes.
  - [ ] **Task: Order publication against the writer and serve snapshots**
    - **Description**: Add the shared fair permit, bounded read-only publication, marker codec, and snapshot handler.
    - **Acceptance criteria**:
      - [ ] A content response is admitted only under the permit with one consistent read; a revocation committed first wins.
      - [ ] Competing writers and 16 streams make progress, with no gate-induced write failure or writer admission wait over 250 ms in the load test.
    - **Dependencies**: Task: Add the scratch producer and visibility provider.
  - [ ] **Task: Build initial replay and steady tail batches**
    - **Description**: Define the event union, replay checks, withdrawal prefixes, and projection at current head.
    - **Acceptance criteria**:
      - [ ] All five initial rejection reasons pass; accepted initial replay withdraws logged and currently denied refs globally before ordinary frames.
      - [ ] Tail emits only range withdrawals, exercises both early flags, and catches up above the reconnect limit when within hard bounds.
      - [ ] Hidden content is suppressed, restored content is current, and an unsafe range sends no partial data batch.
    - **Dependencies**: Task: Order publication against the writer and serve snapshots.
  - [ ] **Task: Deliver authorized SSE and wire head wakeups**
    - **Description**: Frame validated events, use persisted cursor reads on wakes, and bound socket buffering. Send 15-second heartbeats.
    - **Acceptance criteria**:
      - [ ] Unauthorized requests return `401`; raw first subscriptions run the permission check; missed wakes and writes during setup do not lose changes.
      - [ ] Slow sockets disconnect without holding the writer or saving rendered content for later.
    - **Dependencies**: Task: Build initial replay and steady tail batches.
- [ ] **Story: SDK recovery and end-to-end proof**
  - [ ] **Task: Apply SDK frames and acknowledge checkpoints**
    - **Description**: Implement authorized fetch streaming, serial callback application, the 45-second watchdog, backoff, and cancellation.
    - **Acceptance criteria**:
      - [ ] Timeout and cancellation tests pass; partial frames do not reset the watchdog and heartbeats do not advance the marker.
      - [ ] Priya's sequence leaves the marker at 40 until `caught-up(42)` and safely redelivers the early withdrawal on retry.
    - **Dependencies**: Task: Bind typed REST methods to the catalog; Task: Deliver authorized SSE and wire head wakeups.
  - [ ] **Task: Hand off replacement snapshots with holdback**
    - **Description**: Implement the state callback contract and await invalidation and replacement installation before reopening.
    - **Acceptance criteria**:
      - [ ] Deferred installation prevents opening SSE; rejected installation terminates held back; acknowledged replacement reopens with its marker.
      - [ ] The held-back flag clears only after the new stream catches up, and stale off-view caches remain invalidated.
    - **Dependencies**: Task: Apply SDK frames and acknowledge checkpoints.
  - [ ] **Task: Verify recovery and demonstrate scratch**
    - **Description**: Run the loopback reconnect matrix, fixed-seed concurrency test, and the subscriber and mutator scripts.
    - **Acceptance criteria**:
      - [ ] The full matrix passes, including off-view withdrawal, hide–restore, all five rejections, partial replay, restart, and no gap or duplicate on uninterrupted delivery.
      - [ ] The demonstration shows all four ordinary event types and a withdrawal before the permitted edit on reconnect.
    - **Dependencies**: Task: Hand off replacement snapshots with holdback; Task: Generate OpenAPI and check the released projection.
  - [ ] **Task: Document the contract, store, and live extension points**
    - **Description**: Update the code map and commands notes, add `context-agent/wiki/live-stream.md`, and record durable implementation decisions in agent context.
    - **Acceptance criteria**:
      - [ ] The code map locates contract entries, both OpenAPI projections, the SDK, action receipts, live transport, and scratch.
      - [ ] The live wiki explains gate registration, log obligations, publication ordering, initial and tail rules, markers, and SDK recovery.
      - [ ] Storage notes cover logical secret bindings, cleanup, and restart behavior, and link to the approved ADR.
    - **Dependencies**: Task: Verify recovery and demonstrate scratch; Task: Activate secret values atomically with receipts.
