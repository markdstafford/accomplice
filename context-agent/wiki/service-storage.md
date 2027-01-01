# Service storage and local API

- The listener binds IPv4 loopback only. `app.ts` checks the raw socket,
  exact Host and port, bearer bytes, and absence of Origin before readiness
  gating, including for unknown paths. It does not use forwarded headers.
- `GET /health` reports the release and `contractVersion: 1`. A committed
  probe returns 200 `ready/ok`; preparation and failure are 503 with
  `database: unavailable`. A failed probe does not permanently demote an
  otherwise ready worker. Unexpected worker exit ends the service with exit 1.
- The worker owns the SQLite writer, migrations, and live namespace registry.
  The IPC protocol carries the composition ID, operation values, and results
  or fixed error codes; it never carries keychain contents or Zod schemas.
- `ApplicationDatabase.transaction(fn)` is synchronous. Do not use an
  `async` callback, return a thenable, or schedule database work after returning
  from the callback. Writes made before a thenable is detected roll back. Use `tx.db` for
  synchronous Drizzle access. Commit signals run outside the transaction in writer order.
  Writes use `BEGIN IMMEDIATE` after acquiring the publication permit. Reads outside a
  write still use a deferred snapshot; domain guards inside a write read that same
  transaction. See [writer contention](../decisions/sqlite-writer-contention.md).
- The first migration creates `meta` and `config_records`; the second adds the
  change log and jobs. `0002` adds the properties core tables; `0003` adds receipts
  and scratch; `0004` adds secret slot, binding, and legacy cleanup metadata.
  The pending SQL batch and migration bookkeeping share
  one transaction. The migration directory sits beside `dist/` in the store
  package, not relative to the launch directory.
- Namespace owners supply strict schemas for objects with credential slots.
  Mark the slots with `secretRef` and persist only `{ secretRef: "<name>" }`,
  without resolving references or requiring the named secret to exist.
  Only development composition registers `dev.test`.
- Both compositions register `ui.motion`, the five theme/layout keys, and the five conversation keys.
  For motion, the writer validates the strict
  `{ style, speeds: { slide, lift, crossfade } }` contract; it rejects strings and extra fields,
  including a Calm speed. There is no schema migration or seed record. The Mac resolves a missing
  record to Slide with Normal speeds. It reads legacy `slide`, `crossfade`, and `calm` as stored,
  and `spring` and `highlight-then-move` as Slide, all with Normal speeds. This fallback never
  writes until an explicit choice. Other malformed values make the setting unavailable.
  The existing action receipt covers the value and revision. Retrying the same identity does
  not bump the revision. This key-specific break is owner-approved on 2026-12-01; the config
  OpenAPI projection still describes generic JSON.
- The appearance keys `themeMode`, `accent`, `typeface`, and `density` are strict strings.
  Defaults live in the contract and apply on the client for missing records. No seed, backfill, or
  migration: the namespace list returns only present rows and the ordinary writer/receipt path
  changes one key at a time. The accent enum is tested against the library's private shipped palettes.
- Conversation preferences are five independent `ui` records. `conversationAvatars` takes a strict
  boolean; dates, time format, place alignment, and follow-up times take strict enum strings.
  Defaults are client-side, not seeded. Clients share choices on an accepted read of the same
  service; another reader's service/database is separate.
- A new config `PUT` identity bumps the revision even for identical values. The service supplies
  the timestamp from its injected clock. Invalid writes leave the record
  unchanged. `GET /v1/config/:namespace` sorts by key.
- Secret routes return names and presence only. The reserved bearer item is
  inaccessible from those routes. See [keychain binding](../decisions/keychain-binding.md)
  for the identity clients use.

- Config and scratch actions reserve the installation-scoped identity in the
  HTTP process, then validate their successful reply before committing it
  with the effect and any change entries in the database worker.
  `action_requests` uses SQL NULL for no body. The durable maintenance job
  deletes receipts independently of log retention; the default is 30 days.
  Reused keys select the old result only when the route and canonical input
  digest match. An uncommitted operation leaves no receipt; retry after lost
  response or worker restart with the same identity.
- [ADR-011](../../context-human/adrs/adr-011-keychain-activation.md) governs
  secret mutations. Fastify hashes secret requests with a key derived for action
  receipts from the local bearer. The SQLite worker receives identifiers and
  keyed digests, never values. The shared in-flight map and the worker enforce
  conflicts with config and scratch.
- The HTTP process stages bytes in the private slot backend. The writer
  commits the pointer (or deletion tombstone), receipt, and any first-takeover
  legacy cleanup obligation together. Missing bindings alone can read the
  legacy name. Tombstones and missing active slots never fall back. The
  direct `local-access` item is unchanged.
- The coordinator serializes logical reads, stage/activation, and collection.
  Collection runs at startup and periodically, with small batches and cursors
  so a failed deletion cannot starve other keys. A private native guard also
  fences orphan cleanup against a stage helper from a killed process.
  See [slot helper guard](../decisions/keychain-slot-guard.md).
- Memory secret scopes are unique per boot. The active boot and installation
  scopes both participate in reuse checks, but a past boot's secret receipts
  cannot replay. Maintenance prunes obsolete memory bindings; it never
  removes a durable Keychain binding. A restored database without its slots
  needs credentials re-entered.
- Once a secret's receipt is pruned, a retry with the same key applies the action again as a new request.
  Resetting the local access secret changes the hashing key, so retrying a retained secret receipt returns
  `409 idempotency_key_reused` and doesn't replay it.
- Never log keyed digests of a request or a secret.

## First-run and profile storage

Migration `0028_onboarding_and_profile` adds the installation setup and Slack checklist
singletons, the profile-discovery scope table, its durable backlog flag, and supporting indexes.
It also keeps Slack's typed DM peer on the source place, tapering to admitted author evidence
for older places without that field. It does not copy settings or bootstrap any profile choice.

Setup reads and writes use the installation key, even without a Conversations viewer.
Profile choices and their exact replays require current authorization inside the writer.
The profile and picker REST replies use the publication permit; the live profile view carries
only invalidations. See [first-run wiring](onboarding-profile.md).

## Live view storage

Migration 0026 stores three owner-scoped definitions in `views`, distinct row
placements and unread bits in `view_membership`, and view readiness and revisions
in `view_projection_state`. `view_dirty_refs` stores the durable coalescing input
and whether the change included an open. These tables contain no source text or
evidence. The production owner ID identifies the local installation.

Migration 0027 adds `view_groups` and `view_group_membership` and invalidates derived view
projections while preserving saved settings and distinct membership. Placement rows contain only
opaque identities and ordinals; the provider proves group names and item refs at publication.
`ui.timeZone` lives in ordinary configuration, not in a view or a triage table. A keyed
`views.calendar` job schedules local date boundaries for date-grouped views. On recovery, the
projection uses the current zone and local day, not the previous deadline.

View settings use the installation-scoped action receipt. A sort or property
edit makes the affected view unready until reconciliation writes the new
projection. An edit of preview width alone changes only the definition, receipt
and a settings log entry. The value is a fraction of usable side-by-side width,
not a clamped pixel width. Seed inserts never replace a prior definition.

## Shortcut preferences

Both writer compositions register the same strict `ui.shortcuts` value. The existing config route
writes one complete override map and receipt in the same transaction. There is no seed, new table,
or migration. An absent key and `{}` both use the shipped map; `[]` under an editable action
suppresses only that action's optional branches. A transfer writes both sides in one revision.
Malformed values, overlaps, no-longer-assignable strokes, and noncanonical overrides fail validation;
they do not replace the stored record. Replaying a successful identity returns its original
receipt. Separate clients write whole maps without live merge.

## Secret verification

Test pre-activation failure, lost responses after commit, exact `204` replay,
same-key conflicts, tombstones, missing slots, cleanup during reads or staging,
and orphan recovery after restart. Verify that the stage deadline returns
`503` without killing a fenced helper or activating its slot. Verify that
SQLite, worker messages, and logs never contain the synthetic credential.
Use the disposable macOS GUI suite to verify native activation and bearer reuse.

Migrations 0030–0032 add private model outcomes, endpoint runtime and input budgets,
indexed running-claim wake watermarks, Slack scan retry deadlines, and the versioned
dead-work audit. The Slack data migration retires legacy nonce access jobs without
erasing scans or attempts. It releases old freshness-only model waits before
workers start and preserves waits on a recorded gap.

Migration 0038 adds source-cascading reconciliation targets, place plans, traversals and cursor
digests. Last-accepted receipt time and import proof are nullable on upgrade. A reconciliation
binding change retires the old ledger; the read projection does not update it.
## Installed release floor

Migration 0053 records `storage_release.minimum_writer_version`. For a
numbered installed writer, the narrow connection does not switch journal mode
and uses FULL synchronous and fullfsync. First enrollment publishes the floor
and the exact migration hash in one transaction, so the unchanged 0052 boot
guard cannot accept a store with a floor it does not know to check. Later
versions first commit a monotonic raise, separate from future migrations.

The installed `0.0.0` path remains at 0052. Development stores may have
the 0053 table without a floor; numbered installation boot refuses an enrolled
schema without a valid numbered floor. A startup SQLite backup includes
committed WAL contents and is published with a manifest only after the Browse
restore check. This snapshot is not a substitute for a verified whole-product
recovery pair.

## Moving to a host (not built)

ADR-003 and ADR-004 plan to move a user's database from the Mac to a host. Do it in this order, so two
services never run from the same data and no send is missing from the copy:

1. Stop accepting changes and starting sends.
2. Let outstanding sends settle, or record them as unknown.
3. Take the final snapshot with SQLite's backup. Copying the main file of a running database can lose
   committed data.
4. Disable the Mac's supervisor, so the old service can't restart.
5. Start the host. It needs its own copies of the secrets and its own builds of the native modules.
