---
created: 2026-12-16
last_updated: 2026-12-16
status: approved
issue: 133
specced_by: autocatalyst
---
# Enhancement: Show where Slack rejects known events when a gap opens

## Parent feature

[Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) accepts Slack deliveries durably, withholds Slack-supported results when coverage breaks, and rechecks access before restoring permitted results. Preserve the locale handling and withdrawal behavior from [Keep Slack metadata changes from resetting the conversation list](enhancement-keep-slack-metadata-changes-from-resetting-the-conversation-list.md).

## What

The default local service log shows one structured record each time Slack intake commits a new source-wide access hold. The record keeps the existing gap reason. When a rejected known event opens the hold, it also names the check that rejected it. For decoder rejections, it distinguishes changed messages from other known events without exposing the delivery.

## Why

Repeated interruptions can withdraw access, reload the conversation list, and delay catch-up. The short debug sample in #133 recorded seven `rejected-known-event` starts and one `unknown` startup start; the other four reasons did not appear. Those counts show how often holds started, not which checks failed or why #121 reconciliation remained at round zero. The new records let operators distinguish those checks without inspecting private Slack data or turning on debug logging.

## User stories

- An operator can count newly committed Slack holds by reason in the default local log without counting retries or repeated breaks within a hold.
- An operator can tell which of the five checks rejected a known event and, for decoder rejections, whether it was a changed message.
- An operator can share the diagnostic fields without sharing Slack content, identifiers, or credentials.

## Design changes

*Not applicable to the client. This enhancement changes the existing local service log only.*

Count records with `stage: slack-history` and `code: live-gap-opened`. A record describes the check that opened the hold, not all deliveries rejected during it, Slack's underlying cause, or an explanation of recovery progress. Keep the existing Sources, access withdrawal, view reload, and replay behavior. Add no UI, notification, metric, or remote reporting.

## Technical changes

### Affected files

*(Populated during the technical specification stage.)*

- `packages/source-slack/src/live/event.ts` and `event.test.ts` — classify existing decoder rejections and test that malformed or ignored deliveries retain their current outcomes.
- `apps/service/src/sources/live.ts` — forward decoder details on the existing gap command without changing callback fences, disconnects, retries, or acknowledgements.
- `packages/source-slack/src/live/intake.ts` and `session.ts` — label the four writer-side rejection sites and extend the existing post-commit diagnostic payload.
- `apps/service/src/boot.ts` and a service-private Slack history logging helper — route committed gap records through the existing local logger at `info`; keep the other Slack history records at `debug`.
- `apps/service/src/sources/sources.test-support.ts`, `source-live-recovery.int.test.ts`, and `live-writer.test.ts` — exercise the synthetic wire, emitted writer, log boundary, and rollback controls. Add a boot integration check for the actual local log and reuse existing access-loss coverage.
- `context-agent/wiki/slack-live-coverage.md`, `context-agent/wiki/code-map.md`, and an agent decision record — document the log fields, commit boundary, and wiring with the implementation.

### Changes

*(Added during the technical specification stage as a delta on the parent feature.)*

#### Scope and boundaries

Keep the [Sources contract](../concepts/sources.md) and the existing per-user service, SQLite writer, and Slack Socket Mode boundaries from ADRs [003](../adrs/adr-003-service-topology.md), [004](../adrs/adr-004-persistence.md), and [008](../adrs/adr-008-slack-integration.md). A **gap** is a break in trusted live coverage; the countable event is a newly committed source-wide hold, not a gap callback or a recovery run. An access check limited to a new place is not itself a source-wide hold.

Change only diagnostic classification, transport, and logging. Do not change validation predicates or their order, access gates, acknowledgements, receipts, staging, time bounds, retry or recovery decisions, #121 reconciliation scheduling, replay, or client behavior. Add no migration, public API, runtime setting, dependency, provider call, or log backfill.

#### Classify the existing rejection branches

All five checks retain `reason: rejected-known-event`. Each supplies exactly one `rejectionSite`:

| `rejectionSite` | Existing rejection |
| --- | --- |
| `decoder` | `decodeDelivery` returns the known-event rejection after envelope validation and attribution. This includes failures in decoder-side normalization; it does not include a malformed envelope or an ignored event. |
| `normalized-validation` | `SlackIntake.execute` rejects an internal `event` command because `liveEvent.safeParse(cmd.event)` fails after the existing source, binding, and connection checks. |
| `future-time` | `SlackIntake.#accept` rejects an event beyond the existing future-time bound, after the current receipt, staging, and age checks. |
| `immediate-locale-corroboration` | `SlackIntake.#accept` rejects a locale candidate at the existing immediate corroboration check. |
| `staged-locale-corroboration` | The access job's staged drain rejects a locale candidate at the existing corroboration check when neither a denial nor the current gap-owned exception allows settlement. Preserve the pending removal and access job lease handling in that transaction. |

Only `decoder` carries `eventFamily`. Emit `changed-message` when the attributed event has exact `type: message` and `subtype: message_changed`; emit `other-known-event` for every other existing known-event decoder rejection. Classify even when the nested message cannot be parsed. Do not use the family check to admit a delivery or turn an ignored event into a rejection. Other sites omit `eventFamily`, including the two locale sites.

#### Carry the details to the existing commit boundary

1. Carry the decoder's fixed labels on the rejected `Delivery`, through `SlackLiveCoordinator` and the existing `slack_live` gap command to the writer. Label the four writer-side branches where they already call `#reject`. Model the diagnostic as a closed union that requires a site for `rejected-known-event`, requires the family only for `decoder`, and forbids either field for unrelated reasons. Keep diagnostic labels separate from the strings used for health and recovery.
2. In `SlackIntake.#gap`, keep the current `!state.held` check and the existing `SlackSession.afterCommit` registration. Build the diagnostic from the transition that creates the hold. No new record if a break replaces recovery work during an existing hold, if a stale command is fenced out, or if the transaction rolls back. A later break can count only after the hold has cleared. Do not defer access withdrawal to logging.
3. Reuse the existing worker `slack_history_event` response and the database client's history callback, without adding a message or callback. At service boot, use one callback path for the local logger: `live-gap-opened` at `info`, all other Slack history events at `debug`. A debug-level run sees the same `info` gap record, not a second copy. Leave the separate Slack live coordinator diagnostics unchanged. Diagnostic failures remain best-effort and cannot affect ingestion or recovery.

#### Log fields and privacy

Keep `stage: slack-history`, `code: live-gap-opened`, and the fixed log message `Slack history`. Preserve all six `reason` values: `malformed-envelope`, `rejected-known-event`, `writer-failure`, `queue-overflow`, `transport-loss`, and `unknown`. Keep the existing `unknown` attribution for startup and other paths that currently use it. Aside from standard logger metadata and the fixed message, the only fields are `stage`, `code`, `reason`, and the site and family where required above. For example:

```json
{"stage":"slack-history","code":"live-gap-opened","reason":"rejected-known-event","rejectionSite":"decoder","eventFamily":"changed-message"}
```

Construct the gap payload from fixed values at the rejection site and project the allowed fields explicitly at the log sink. Never spread a delivery, writer command, or error into the diagnostic. Do not pass through arbitrary type or subtype names, IDs, strings, timestamps from Slack, content, credentials, raw values, or error text. Do not add per-delivery logging or rely on logger redaction to make this record safe.

#### Verification

Use invented payloads, a temporary database and log destination, and the existing synthetic Slack wire and emitted-worker fixtures. Route the fixture's worker history callback through the same logging helper as `boot.ts` and capture serialized service logger output at the configured level; assertions on the raw history callback alone do not prove logging behavior. Add a boot smoke test that verifies a newly committed startup hold reaches the actual local log with the log level unset. Do not use live Slack data, real credentials, model calls, or an installed service. Use acknowledgements, committed reads, worker replies, and fixture barriers to settle each case before asserting counts.

| Case | Expected gap records and behavior |
| --- | --- |
| Decoder rejects a changed-message pair; decoder rejects another known event such as a malformed membership event | One record per newly committed hold, with `decoder` and the respective family. Include a changed wrapper whose nested body cannot be parsed. |
| Writer rejects a malformed normalized command delivered directly through worker IPC with a current generation | One `normalized-validation` record with no family. A malformed wire event cannot exercise this second validation boundary. |
| Valid decoded event has an outer event time strictly beyond the existing future bound | One `future-time` record with no family. |
| Well-formed locale candidate fails immediate proof in a confirmed place; separately, a candidate for a new place fails proof when the staged drain confirms access | One record per newly committed hold, with the respective locale site and no family. The staged event emits nothing while awaiting access. Both preserve existing no-receipt and no-ack rejection behavior. |
| Malformed envelope, transport loss, queue overflow, writer failure, and startup hold | Exactly one record per independent committed hold with the corresponding reason and neither label. At default `info` and at `debug`, check exact gap counts and fields; a synthetic non-gap Slack history event remains absent at `info` and appears once at `debug`. |
| Repeated break within a hold, obsolete binding or connection, expired delivery, ignored or unattributed callback, committed duplicate, staged duplicate, and valid immediate or staged locale update | Zero additional gap records. Verify valid locale updates and their retries retain the existing receipt, ack, and no-content-change behavior. |
| Hold transaction aborts after diagnostic registration | Zero records for the aborted transition. Also check that an intake rollback followed by a separately committed fallback hold yields exactly one `writer-failure` record, not one for each attempt. |
| Genuine access loss, such as a confirmed leave in a previously visible place | Once the loss commits, reads no longer expose the affected material, without waiting for recovery or logging; a place-only loss does not invent a source-wide hold. For a genuine gap, pause recovery and verify source-wide holdback is already in effect. |

Use synthetic sentinel values in Slack names, content, identifiers, credentials, raw timestamps, and errors. Assert the complete diagnostic field set and exact values after parsing the logged JSON, excluding only standard logger metadata; also check the serialized records for sentinel leaks. Use an independent healthy interval for each positive hold case, or verify the prior hold cleared before resetting the count baseline.

#### Alternatives and risks

- Logging at the rejection sites would show attempts, including stale or rolled-back work. The writer's existing post-commit boundary counts only transitions that took effect.
- Logging arbitrary event names or validation errors would expose untrusted data. Closed labels identify the check without copying Slack values. Promoting the full Slack history feed to `info` would add unrelated noise; promote only the existing gap event.
- A process crash after commit can still lose a best-effort log record. Do not add persistence or replay to close that window; the local log is a diagnostic, not an audit ledger.

## Task list

- [ ] **Story: Identify the check that opened a committed Slack hold**
  - [ ] **Task: Classify and carry decoder rejections**
    - **Description**: Add the closed diagnostic types and classify existing known-event decoder rejections. Pass those labels through the coordinator's existing gap command without changing delivery outcomes.
    - **Acceptance criteria**:
      - [ ] Decoder tests cover both families, including a malformed nested changed message, and preserve malformed-envelope, unattributed, and ignored outcomes.
      - [ ] The decoder path forwards fixed labels without forwarding raw event names, validation values, or errors in the gap command.
    - **Dependencies**: None
  - [ ] **Task: Label writer rejections at the committed hold boundary**
    - **Description**: Label the four writer rejection branches and extend the existing post-commit Slack history event. Leave fences, access writes, receipts, staged disposition, and recovery work unchanged.
    - **Acceptance criteria**:
      - [ ] The four writer checks produce their exact site labels without a decoder family; unrelated reasons carry neither label.
      - [ ] A transaction aborted after registration emits nothing; an existing hold and an obsolete command do not add records.
    - **Dependencies**: Task: Classify and carry decoder rejections
- [ ] **Story: Count committed holds safely in the default local log**
  - [ ] **Task: Route committed hold records through service logging**
    - **Description**: Use one Slack history logging helper in service boot and synthetic fixtures. Explicitly project the gap fields and keep the non-gap path at its existing level.
    - **Acceptance criteria**:
      - [ ] The boot smoke test finds one startup `unknown` record in the local log with the log level unset.
      - [ ] `info` and `debug` each emit one copy of a committed gap record; non-gap Slack history still appears only at `debug` or more verbose levels.
    - **Dependencies**: Task: Label writer rejections at the committed hold boundary
  - [ ] **Task: Verify synthetic rejection and access scenarios**
    - **Description**: Run the verification matrix against serialized log output using the synthetic wire, emitted worker, and existing access and fault fixtures.
    - **Acceptance criteria**:
      - [ ] Exact logged counts and allowed fields match the matrix for all five sites, both decoder families, and every other reason. Synthetic sentinel values do not leak.
      - [ ] Suppression and rollback cases add no records except for separately committed holds. Genuine access loss still withdraws access without waiting for recovery or logging.
    - **Dependencies**: Task: Route committed hold records through service logging
  - [ ] **Task: Record the diagnostic contract and verify the change**
    - **Description**: Update the Slack live coverage notes and code map, and record the diagnostic boundary in `context-agent/decisions/` using the repository format. Run the repository verification command before reporting implementation complete.
    - **Acceptance criteria**:
      - [ ] Agent records name the fixed fields, default level, post-commit count rule, and relevant module and test entry points.
      - [ ] Run `pnpm verify`, fix failures, and report any groups that could not run and why without marking them passed.
    - **Dependencies**: Task: Verify synthetic rejection and access scenarios
