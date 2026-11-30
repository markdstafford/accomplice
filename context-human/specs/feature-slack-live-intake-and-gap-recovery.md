---
created: 2026-11-30
last_updated: 2026-11-30
status: complete
issue: 10
specced_by: autocatalyst
---
# Slack live intake and gap recovery

## What

Accomplice starts listening to Slack as soon as the user connects. New activity arrives while older history is still loading. Repeated deliveries do not count twice, and older deliveries do not undo newer edits, deletions, or access changes.

After an interruption, Accomplice reports that it is behind and temporarily withholds Slack results while it checks access. It withdraws material the user can no longer see, recovers available history and replies, and reports when continuous live coverage resumed. It shows the periods and kinds of changes it could not recover.

## Why

Priya should not miss today's escalation while yesterday's history loads. Enzo should not have to remember which replies arrived while his Mac was asleep. Neither should mistake a working connection for complete recovery or continue seeing a private discussion after losing access.

## Personas

- **Priya: product manager** — Wants today's changes to arrive while connecting Slack for the first time.
- **Enzo: engineering manager** — Wants to resume work after an interruption without missing recoverable replies or relying on material he can no longer see.

## Narratives

### Priya connects before starting work

Priya connects Slack at 9:02. Sources shows “Live since 9:02” and “History: loading.” A teammate posts in a channel whose membership Accomplice has already confirmed. In the synthetic service test, the message and its change entry commit within a second even though backfill fills the shared worker capacity.

A message arrives in a newly encountered DM. Sources shows a separate “Checking access to new Slack conversations” notice, but still says “Live since 9:02.” Accomplice withholds the DM message until it confirms access. Activity in confirmed channels continues without waiting. The notice clears when the DM check and pending intake settle.

Slack redelivers the channel event. Accomplice keeps one message and one new-message change. When the history import reaches the same message, it retains the same identity and an older copy cannot replace a known edit.

### Enzo returns after an interruption

Enzo's Mac loses its Slack connection for an hour. A teammate posts a message and edits another in a range Accomplice can re-read. Someone replies to a two-month-old thread, and Enzo loses membership in a private channel. When the socket reopens at 10:05, Sources shows “Behind: catching up” and explains that Slack results are temporarily hidden while access is checked. Even previously visible Slack results are withheld from To do, other views, and search. Non-Slack results that do not depend on Slack remain available.

When the check finishes, permitted results return, but the lost channel and its dependent results do not. Accomplice stores the missed message and edit and fetches the entire old thread. Sources shows “Live since 10:05” alongside “Replies to older threads may be missing from this period” and “Some edits and deletions during the gap could not be recovered.” The notices describe the interrupted period, not a continuing socket problem.

## User stories

**Priya connects before starting work**

- Priya can receive new messages and replies in confirmed conversations before history finishes loading.
- Priya can receive a message from a newly discovered conversation once access is checked, without interrupting live coverage for confirmed conversations.
- Priya can see live status and history progress independently.
- Priya can see an update without a second copy of the message and can rely on a delete surviving older deliveries.
- Priya can see what to do if Slack revokes the connection.

**Enzo returns after an interruption**

- Enzo can tell when Accomplice is behind and why Slack results are temporarily unavailable.
- Enzo can continue to use results that do not depend on Slack while the connector checks membership.
- Enzo can resume without seeing any results supported by Slack material he lost access to.
- Enzo can get recoverable messages and edits, including full older threads found during recovery.
- Enzo can see when live coverage resumed and which earlier periods still have limits.
- Enzo can restart recovery without losing committed progress.

## Goals

- Under saturated backfill, commit an authorized message and change entry for an already confirmed place within one second of delivery in the fake Slack test, with the source-wide access gate open. Measure receipt-to-commit, not the Settings refresh delay. A new place has a separate access check, not a one-second provider latency guarantee; that check alone must not change the Live state or its start time.
- Acknowledge accepted envelopes only after durable intake. Test failure immediately before commit and after commit but before ack; retry within the supported horizon must not lose the event or duplicate changes.
- While the source-wide access check is pending, serve no Slack-supported content, including from in-flight work. On release, serve only results whose support is still visible. Withdrawal and identifier-only access notices are not ordinary content publications.
- In both delivery slices, return to current after access and gap work are accounted for, with notices for unverified periods. In the full one-hour test, recover the expected records and full old thread and report both required limits.

## Non-goals

- Send Slack messages or match sent messages to their echoes.
- Receive hosted HTTP Events API callbacks or route events between users.
- Re-request originals for partial conversations on access changes or revive their lifecycle.
- Add client withdrawal presentation or build Slack-backed views, search, or an originals screen. This feature defines service visibility and reuses existing holdback and snapshot replacement; views carry withdrawals in #21.
- Claim Slack search or a re-read reconstructs every event during an interruption.

## Design spec

### Sources flow

```mermaid
flowchart TD
    A[Connect or repair Slack in Settings] --> B[Open live intake and establish access]
    B --> C[Live since opening; history can still load]
    C -->|New place awaiting access| N[Same Live since time; show a separate notice]
    N -->|Place check and pending intake settle| C
    C -->|Disconnect, restart, or wake| D[Behind; hide Slack results while checking access]
    N -->|True gap| D
    D -->|Access checked; losses withdrawn| F[Behind: catching up; show permitted results]
    F -->|Gap recovery accounted for| C
    B -->|Credentials need repair| E[Needs your attention with repair action]
    D -->|Credentials need repair| E
    E -->|Replace credentials using existing form| B
```

### Sources coverage

Extend the existing Slack coverage component in Settings → Sources. Reuse the local time formatter and show dates when needed. The five-second Sources refresh remains unchanged; it is not a visibility check.

| Condition | Live row | History and access notices |
| --- | --- | --- |
| First trusted connection and initial access ready | Live since 9:02 | History: loading, with existing progress |
| Newly encountered place awaiting confirmation during healthy intake | Live since 9:02, unchanged | “Checking access to new Slack conversations.” Only the unconfirmed places are withheld. Do not show their names or IDs. |
| Socket lost or service resuming | Behind: connection interrupted, service restarted, or Mac woke | “Slack results are temporarily hidden while we check access.” Keep committed history status and limits. |
| Socket reopened, source-wide membership still unconfirmed | Behind: catching up | Keep the source-wide access notice and show any Slack rate-limit delay. |
| Access checked, history recovery in progress | Behind: catching up | Remove the source-wide notice. Verified content is available before gap recovery finishes. |
| Recovery settled with missing evidence | Live since 10:05 | Show limits with their periods even while initial history loads. Slice 1 uses a provisional notice; slice 2 shows specific limits. |
| Slack revokes access or uninstalls the app | Needs your attention: access expired | Reuse guidance to reinstall the Slack app and replace credentials. |

The new-conversation notice does not override Live, Behind, or Needs your attention. When a source-wide hold applies, show its notice instead. Clear the new-conversation notice when no checks or resulting staged dispositions remain. A healthy overlapping refresh does not flash Behind or reset the start time. User-initiated disconnect does not show a stale Live claim. The initial import remains scoped to initial places; its completion does not imply later memberships were covered.

### Results during the source-wide access check

After a true gap, even a brief drop or routine restart, treat all Slack membership as unconfirmed until the complete check and withdrawal finish. Public channels are not exempt: this connector covers member places, not everything readable in Slack. Previously readable Slack content is temporarily unavailable, not merely stale. Large workspaces can remain in this state across several pages or rate-limit waits; a timeout never bypasses access.

To do and other Slack-backed snapshots omit rows and values supported by Slack. Mixed views may briefly reload via existing snapshot replacement. The new snapshot contains independently supported non-Slack results, with counts based only on visible rows. A connected view cannot treat its pre-check snapshot as current. Search omits Slack-backed matches and snippets; originals return unavailable without content. This is service-backed behavior, not a new screen or per-row withdrawal treatment. Once the check finishes, still-permitted material returns and confirmed losses stay withdrawn. A check limited to a newly encountered place does not trigger this source-wide behavior.

## Tech spec

### Introduction and overview

Extend [Slack setup and health (#8)](feature-slack-app-setup-and-connector-health.md), [common records, backfill, pacing and originals (#9)](feature-slack-history-backfill.md), [durable jobs and change log (#3)](feature-change-log-durable-jobs-worker.md), and [Properties withdrawal (#6)](feature-properties-core.md). Follow [Sources](../concepts/sources.md), [Properties](../concepts/properties.md), [the technical overview](../spec.md), and ADRs [003](../adrs/adr-003-service-topology.md), [004](../adrs/adr-004-persistence.md), [005](../adrs/adr-005-api-and-live-updates.md), [008](../adrs/adr-008-slack-integration.md), [009](../adrs/adr-009-background-work.md), and [011](../adrs/adr-011-keychain-activation.md). The service storage, jobs, Slack history, and live-stream notes in `context-agent/wiki/` document the relevant boundaries.

An **envelope** is a Socket Mode delivery with an acknowledgement ID. An **event** has a Slack `event_id` shared by redeliveries. A **gap** is a period without trusted intake, including an inferred interruption. An **overlap** widens the recovery read on both sides without changing the outage or Live start time. A **history limit** describes missing evidence for a period. Live describes continuous intake for conversations with established access; a separate notice reports conversations newly awaiting permission. A pending access decision alone is not an intake gap.

### System design and architecture

```mermaid
flowchart LR
    S[Slack Socket Mode] --> C[Service coordinator and live adapter]
    C --> W[SQLite writer: reserved intake and access writes]
    W --> D[(Records, receipts, jobs, coverage and change log)]
    D --> J[Bounded recovery and backfill jobs]
    J --> H[Existing user-token Web API bridge]
    H --> A[Slack Web API]
    J --> W
    D --> P[Authorized service reads and publication]
    P --> M[Mac Sources health]
```

Place protocol and mapping code in `packages/source-slack/src/live/` and recovery in `packages/source-slack/src/catch-up/`. The coordinator owns sockets, timers and Keychain reads. The worker owns intake, recovery state and writes. Extend binding checks and the existing user-token history transport. Register schemas and handlers before worker recovery. Reuse `CommonRecords`, Properties, and `writeSourceHealth`.

```mermaid
sequenceDiagram
    participant S as Slack
    participant A as Live adapter
    participant W as SQLite writer
    S->>A: Envelope with event_id
    A->>W: Validated event and active binding generation
    alt New event with access established
        W->>W: Commit receipt, records, changes and jobs
        W-->>A: Committed
        A-->>S: Ack this envelope
    else Receipt already committed
        W-->>A: Already committed
        A-->>S: Ack this envelope
    else Store failed or access still pending
        W-->>A: Intake not committed
        Note over A,S: No ack; resume staged work or wait for retry
    end
```

### Detailed design

#### Socket lifecycle, intake and receipt retention

- ~~Start `@slack/socket-mode` with the active app token when the saved connection commits.~~ Superseded by the implementation note below. Disable automatic event acknowledgement; prove the selected adapter path with the wire test. Do not treat the #8 setup probe as live. On Slack's refresh and disconnect controls, open a replacement before closing the old socket when Slack allows it. Count the replacement only after `hello`; both sockets remain eligible during handover on the same binding. Use bounded transport retries. Fence callbacks and cancel obsolete sockets and jobs on disconnect, Forget, or credential replacement. For attributed revocation or uninstall, commit needs-attention, attempt post-commit ack, then close and stop reconnecting with those credentials.
- Validate bounded envelope and event shape. Require matching `api_app_id` and an authorization containing the saved workspace and user, not a bot-only match. The actor, author, or top-level team is not authorization. Use the lifecycle classifier after attribution; another user's revocation does not stop intake. Log drops with safe reason codes and no content. A terminally rejected or deliberately ignored envelope may be acknowledged without an accepted-event receipt. A malformed in-scope delivery that prevents coverage opens a gap rather than counting as covered.
- In one synchronous writer transaction, recheck the binding and access, insert the unique `(source_id, event_id)` receipt, apply record and Properties changes, append identifier-only changes, and enqueue follow-ups. Ack that `envelope_id` only after commit. An authorized duplicate with a committed receipt acks without another write. A stale event or one for a confirmed lost place can settle with a receipt and no content change. Store failure rolls the transaction back and sends no ack. A known intake discontinuity or staging overflow opens or keeps a gap; do not rely on indefinite Slack retries.
- Use #3 reserved live capacity for intake and withdrawals, not a FIFO behind history. Keep writes short. Confirmed-place intake performs no Slack Web API call or model work before ack. While awaiting access, stage only authorized normalized payloads in a bounded durable queue; staging is neither acceptance nor acknowledgement. Distinguish rows held by a source-wide gap from rows waiting only for a new-place decision. Recheck binding and current visibility at disposition; remove staging in the disposition transaction and ack any still-open accepted delivery only after commit. Discard denied content without publishing it.
- Keep receipts for 30 days, beyond the supported Slack retry horizon; verify that horizon for the shipped app before release. Set `expires_at` to 30 days after the later of commit time and validated outer Slack event time. Prune in bounded restart-safe background batches using the expiry index, independently of change-log pruning. Use the same validated clock for admission and expiry and pause expiry across suspect jumps until the clock is re-established. After checking for a receipt or durable stage, terminate an unseen delivery outside the 30-day event age without applying it. Keep unexpired receipts across restart and same-source repair. Ordering evidence and delete markers outlive receipts.

**Implementation note (operator-approved, 2026-11-29).** Start Socket Mode with the active app token when the saved connection commits, using the pinned `ws` 8.21.0 adapter directly. The adapter calls `apps.connections.open`, checks `hello`, handles disconnect and refresh, detects staleness with ping and pong, sends manual acknowledgements for accepted deliveries only after durable storage, and treats unknown frames as gaps.

#### Event mapping and ordering

| Event | Writer behavior |
| --- | --- |
| `message`, reply, `thread_broadcast` | Upsert by source, place and exact original timestamp. A broadcast is the same reply. Preserve the root identity. |
| `message_changed`, `message_deleted` | Use the affected identity and `edited.ts` or deletion evidence, not arrival time. Keep explicit delete-first tombstones and clear text, references and derived content. |
| `message_replied` | Update independently versioned parent metadata; fetch replies as follow-up if missing. Do not store the embedded parent as a new message. |
| `reaction_added`, `reaction_removed` | Order by exact event time per `(message, reaction, user)`; removal wins exact ties. Keep removal evidence if the message has not arrived. Never resurrect reactions on a deleted message. |
| `member_joined_channel`, `member_left_channel` | Record an event-keyed activity. For the connected user, a winning leave hides the place, records lost access and withdraws #6 values in the same transaction. A winning join grants access and seeds a separate #9-style import. |
| Public and private channel rename, archive, unarchive, delete | Update place state and record an activity. Archive need not revoke access; confirmed deletion withdraws it and is terminal for that identity. Use authenticated channel/group variants Slack delivers. |
| `user_change`, `team_join` | Update the account by source revision and provided fields. Partial events do not clear absent fields. |
| `tokens_revoked`, `app_uninstalled` | Persist the access issue and hold access; stop intake and offer repair guidance. |

Keep exact Slack decimal revisions. Order reaction, thread metadata and membership independently of text and place metadata. Use #9's pre-dispatch observation sequence for equal-revision snapshots. A snapshot admitted before an applicable live delta cannot undo it. Later authorized reaction snapshots reconcile available state without treating truncated user lists as complete or deriving users from counts. Retain newer removal markers. Emit common record changes and jobs for effective changes; distinct activities keep their event identities. Partial parents do not erase metadata. Backfill discovery does not override authoritative leaves or regrant access from a stale page.

For a place not yet confirmed, coalesce pending deliveries into a high-priority paced `users.conversations` check independent of backfill. A positive page can confirm that place while binding and membership fences still match; absence requires a complete traversal. An event actor, snippet or place ID does not prove membership. Hold that place's content and ack until the decision. Confirmation drains staged events and seeds a separate import for a new place or DM. Transient failures keep the check pending; a verified denial settles without publishing content. A pending check alone does not change `live.status`, `live.since`, or access to other places, and cannot create a gap. Losing trusted intake, including failure to retain required deliveries, still opens a true gap.

#### Coverage and access barrier

1. Persist the trusted socket opening and periodic confirmed live points. Detect gaps on loss of the last socket, at boot since the last durable point, on suspend, and on known intake discontinuity. Compare elapsed wall time with an injected monotonic timer and detect a missed tick when both clocks advance across sleep. Clamp backwards wall time so intervals cannot invert; conservatively hold on ambiguous jumps. Install the boot hold before Slack-backed reads. After a timer lapse, detect the hold before the next callback, job completion, or publication. First setup cannot claim Live before the first confirmed opening; bridge an uncovered interval from the initial history high-water if needed. On upgrade with no prior live point, check access and use the durable import boundary where available, without inventing older Live coverage.
2. A true gap commits `behind`, closes the source-wide access gate and advances the access generation. Deny Slack-backed reads and normal publication during the hold, including public-channel content, derived properties, search, originals and stream replay. Enforce it at committed read/publication boundaries before content is loaded or serialized. Capture the binding, generation and place evidence for asynchronous work; recheck in the writer or publication permit. Obsolete results cannot publish even after regain. Commit a resnapshot flag with each gate transition so the stream replaces pre-hold snapshots. During the hold omit Slack-backed rows, values and counts without fabricating permanent withdrawals for the temporary hold.
3. On reconnect, page `users.conversations` with the saved user token through all four member place types, including archived members where supported. Stage deduplicated access evidence and require complete enumeration before using absence. An own-membership fence change invalidates the traversal; apply known losses immediately while gated. Reconcile in bounded batches with the gate closed: write losses via the common access writer and #6, record gains and queue separate backfills. Release only after those writes are durable with the binding and fences still current. Failed or partial listings never open the gate. No gap history or in-flight #9 content publication passes before release. New-place checks on a trusted connection do not trigger a source-wide resnapshot.
4. Scan `[gap start − overlap, reconnect opening + overlap]`, clamped to available time. Freeze bounds and tuning per run; default overlap is two minutes per side. Do not finalize before the trailing overlap elapses and is accounted for. A later loss opens or extends unresolved coverage and fences obsolete jobs; reuse committed reads only where bounds and access evidence still hold. Promote to `current` with an open trusted socket, the source-wide gate released, and all gap obligations accounted for by the shipped recovery phases or explicit limits. Settle staged deliveries held by the gap barrier for that run before finalizing; do not use the total staging queue as a predicate. A delivery held solely for new-place confirmation with trusted intake is not a gap obligation, even when it arrives during history recovery after the gate opens. Gap-held work cannot be relabeled to skip settlement. `since` is the trusted socket opening, not the recovery finish time. An uninterrupted refresh or isolated new-place check does not reset it.

#### Recovery order and scope by slice

1. **History (slice 1):** Page `conversations.history` for each still-visible place in the fixed range. Fetch full replies for threads with new activity surfaced by history, including broadcasts. Apply #9 writers and deduplicate boundaries by native identity. Fence places revoked mid-run without interpreting lost visibility as deletion.
2. **Recently active threads (slice 2):** Re-fetch full replies for every known visible thread active in the tunable lookback, default seven days before gap start through recovery end. Use known root or reply activity, including activity found in history reads, not root creation time alone.
3. **Older threads (slice 2):** Page `search.messages` with the saved user token using date modifiers for whole dates covering the fixed range. Filter exact match times and authorized places locally. Confirm modifier, timezone, paging and reply attribution behavior against Slack and record the results in `context-agent/decisions/slack-thread-discovery.md`. For replies to roots older than the period or unknown locally, deduplicate by place and root and fetch every `conversations.replies` page, including the parent. If the result cannot identify the root reliably, use only verified user-authorized lookup or record a limit. Snippets are not record or membership evidence. Page all available results without assuming completeness. Run steps 2 and 3 once for first connection over the fixed backfill period after the import supplies its known-thread set. That initial work is a history obligation, not a blocker to Live; ordinary reconnect does not restart it.
4. **Deletions (slice 2):** Compare known candidates only in authorized ranges and message classes the endpoint enumerates. Capture IDs and versions before reading and persist seen IDs across pages. Infer absence only after a fully paginated, unrestricted scan with valid access and read generations. Ordinary channel history cannot prove absence of unlisted replies. Partial, truncated, rate-limited, reset or access-denied results and known retention restrictions are not evidence. Recheck candidate versions before tombstoning. Only later authoritative positive read evidence can correct an inferred tombstone, not old events or older in-flight snapshots. Explicit deletes are terminal. Do not infer deletion from originals misses or ordinary backfill absence.

Use bounded provider pages or local batches ahead of eligible backfill, with #9's method-specific pacing and durable Retry-After floors. Reserve live capacity for intake and access work; history, thread and search use shared slots. `commitIfCurrent` checks exact job ownership, generation, binding and access. Commit page effects, evidence, checkpoint and successor together. Resume from committed checkpoints after restart. Bound invalid-cursor resets and reject cyclic cursors. Transient errors retry; credential errors require attention. Exhausted non-access reads settle with an interval limit, not a successful empty page.

**Slice 1 finalization:** After the access gate opens and all shipped gap obligations settle, commit `current` with the trusted opening time and the provisional `gap-history-scan-only` limit for the actual outage: “Slack history was re-read, but older replies, edits and deletions may be missing from this period.” Disclose any restricted or exhausted history read separately. Do not let missing slice 2 jobs leave the connector Behind. Opening the gate alone is not enough to promote.

**Slice 2 finalization:** Require the added phases and deletion reconciliation for new gaps. Publish specific limit kinds instead of a new provisional notice. Keep old provisional limits unless independent evidence supports replacing them for the same period; upgrading is not evidence and does not trigger a rescan of every previous gap. Commit gap finalization and limit publication together. A stale job cannot mark the newer run current.

#### Storage, migration and health contract

Add migration-discovered Drizzle tables in `packages/sources/src/schema/`. Use `TEXT` IDs and UTC millisecond `INTEGER` times except exact Slack decimal revisions. Scope rows to the source; enforce unique obligations, non-inverted intervals and applicable source/run foreign keys.

| Data | Keys, columns and constraints |
| --- | --- |
| `slack_event_receipt` | PK `(source_id, event_id)`; commit time, indexed expiry. Retain independently across repair and restart until expiry. |
| `slack_live_state` | PK `source_id`; access generation, connection generation, membership fence, gate state, nullable socket opening and last confirmed point. Cannot project Live without a trusted current-boot socket. |
| `slack_live_pending_event` | PK `(source_id, event_id)`; binding generation, place, normalized payload, received time and hold scope: gap-run reference or new-place-only. Bound rows and bytes; remove on final disposition or obsolete binding. No ack handles or URLs. |
| `slack_catch_up_run` | Run ID PK; source, kind (`gap` or `initial-thread-discovery`), reason, actual/scan bounds, overlap/lookback, stage, access generation and outcome. Index outstanding stages per source; store opening separately from finish. |
| `slack_catch_up_step` and scan evidence | Step ID PK, run FK, kind, place, root or range key, cursor/page, traversal generation, exact job ID, state and reset count. Unique obligation per run. Child evidence keyed by `(step_id, generation, native_id)` stores members or candidate versions and seen status until reconciliation. |
| Common record extensions | Place state and access order; message thread metadata and revision; explicit versus inferred tombstone evidence; reaction order/presence keyed by `(source_id, message_native_id, reaction, user_id)`. Index history and thread lookups by place and activity. Preserve existing identities and material versions. |
| `slack_coverage_limit` | PK `(source_id, kind, from_ms)`, `to_ms` and source/period lookup. Merge same-kind overlapping intervals in a writer transaction. Preserve disjoint intervals and different kinds. Slice 1 uses the same storage for provisional and failed-read limits. |

Migrate additively. Do not seed old receipts or infer old coverage or delete timestamps. Preserve #9's fixed initial import scope, checkpoints and limits. Key added-place imports to the place access generation. Forget and binding invalidation clean up staging and incompatible work under the existing lifecycle. No coverage carries into a different source identity.

Record `older-thread-replies` whenever search is the only evidence for a period, even if pagination succeeds or returns no matches: “Replies to older threads may be missing from this period.” Clear or shrink only with independent proof of complete coverage of the same interval. Record `gap-edits-deletions` for unchecked ranges: “Some edits and deletions during the gap could not be recovered.” A re-read recovers observable final state, not intermediate edits. Use distinct safe kinds and descriptions for other material limits, including exhausted reads or unavailable transient activities. Persist affected periods, not job completion times.

No new HTTP routes. Extend the typed `GET /v1/sources` and other `SourceHealth` responses with optional `accessCheckPending: boolean` for the temporary source-wide check, `conversationCheckPending: boolean` for outstanding new-place checks or their pending dispositions, and `coverageLimits: Array<{ kind, period: { from, to }, description }>` for interval notices. Omit inactive flags and empty limits. Compute the conversation flag from current-binding durable obligations, not from socket state; no place identity appears in the projection. Emit a source health change when a flag or limit changes, without rewriting `live` just to show or clear the conversation notice. Ship service, strict Zod contract, SDK and Mac consumer together in slice 1; add specific limit kinds in slice 2. Keep validation and pacing notices independent. Avoid duplicating #9 history notices. Initial History can remain Loading while limits are shown; it cannot finish as Complete while a required initial history obligation remains unresolved or limited.

### Security, privacy, and compliance

Keep credentials and Socket Mode URLs in the service process, out of writer IPC and logs. Keep setup validation separate from live ingestion. Use Slack's fixed TLS APIs and validated Slack-issued Socket Mode endpoints. Recover with the saved user token, never bot privileges. Validate timestamps, IDs, sizes and arrays; use typed writes. Keep normalized staging in the per-user database, inaccessible to ordinary reads; do not retain raw envelopes or search snippets. Withdrawal does not erase WAL or backups. Use synthetic data in fixtures and commits.

### Observability

Log safe reason codes for sockets, access gates, per-place check outcomes, receipt maintenance and recovery. Measure receive-to-commit latency, ack failures, duplicate counts, staged age, gap age, access-check age, paced waits and outstanding steps. Do not log private names, terms, content, tokens, URLs or raw provider errors. Use existing supervision and Sources health, not new alerting.

### Testing plan

- **Unit:** Test every mapping and attribution branch with synthetic payloads. Permute event and snapshot order. Test bounded receipt expiry with an injected clock, including restart and expired replay. Test interval merging, clock jumps, refresh overlap, generation fences and deletion evidence.
- **Service integration:** Script hello, envelopes, ack, retries, disconnect and refresh. Under saturated backfill, assert one-second commit for a confirmed place. Delay an unknown DM's check: assert the identical `current.since` throughout, the separate notice, no early content or ack, timely confirmed-place intake, and one DM commit after confirmation. Test promotion after an actual gap while a new-place-only check remains pending, and separately prove that an unresolved gap-held delivery blocks promotion. Test both crash orders and restart mid-recovery.
- **Access hold:** Pause a multi-page recheck after reconnect. Test mixed view and search reads, originals and stream resume against formerly visible public and private content and dependent values. Assert Slack rows and their counts are withheld, non-Slack results remain, and obsolete jobs cannot publish. On release, permitted content returns while the lost place and dependent values do not.
- **Recovery scenarios:** In slice 1, assert Live since reconnect with the provisional limit after recovery, but Behind when access fails. With both slices, simulate an hour offline, a missed message, edit and re-readable deletion, lost and gained membership, and a two-month-old thread receiving a reply. Assert access withdrawal first, full thread fetch, and Live since 10:05 with both specific limits. With a search omission, the reply is not claimed and the limit remains. Test wake without an immediate socket disconnect. Verify real manifest, events and search behavior separately in an approved disposable Slack workspace; fake results do not establish compatibility.

### Alternatives considered

- **Ack first, enqueue later:** Can lose an accepted event on a crash before storage. Use a short atomic intake transaction.
- **Recover only from history:** Misses hidden replies and changes to old messages. Use it only for explicitly limited slice 1 recovery, then add thread search and qualified deletion inference.
- **Show cached Slack material during the source-wide check:** Avoids a brief hold but can expose revoked material. Gate service reads and reuse snapshot replacement instead.
- **Mark Behind for every new-place check:** Conflates a scoped permission decision with a gap. Keep Live unchanged and expose the pending access notice separately.

### Risks

- Slack authorization shapes, subscriptions, refresh behavior and search pagination can differ from fixtures. Verify without relaxing attribution or gaining bot privileges. Disclose missing coverage or provide repair guidance.
- Large workspaces, repeated failures or limits may prolong an access hold. Explain it in Sources and never treat incomplete absence as loss. A delayed new-place check does not hold other places while intake remains trusted.
- Paging races can cause false deletion. Limit inference to complete authorized traversals, recheck candidate versions, and allow only later authoritative correction of an inference.
- Bulk work competes for the single writer. Reserve live admission, bound work and retention batches, and measure confirmed-place latency under load.

## Task list

These tasks are planning output, not authorization to implement. Land the first two stories together as slice 1: live intake, mappings, access-first recovery and return to Live with a provisional limit. Slice 2 adds recent and older thread discovery, inferred deletions and specific limits.

- [ ] **Story: Take in Slack events during initial history loading (slice 1)**
  - [ ] **Task: Script Socket Mode in the fake Slack server**
    - **Description**: Add synthetic hello, envelopes, ack observation, retries, refresh and disconnect, plus hooks at both crash points.
    - **Acceptance criteria**:
      - [ ] The fixture retries unacknowledged envelopes with the same event ID and can use a different envelope ID. It stops retrying after ack.
      - [ ] It can overlap sockets for refresh or force a gap. No production fixture controls exist.
    - **Dependencies**: #8; #9.
  - [ ] **Task: Add durable intake and the live socket coordinator**
    - **Description**: Add manual ack, receipts, binding fences and bounded reserved writer admission independently of backfill.
    - **Acceptance criteria**:
      - [ ] Invalid attribution or obsolete binding writes no content, and rejection logs contain no payloads or secrets.
      - [ ] Receipt, records, changes and jobs commit together before ack. A crash before commit retries writes; a crash after commit retries only the ack. Failed commits do not ack.
      - [ ] Overlapping refresh preserves coverage, true drops open gaps, and attributed lifecycle revocation commits repair guidance and stops sockets.
    - **Dependencies**: Task: Script Socket Mode in the fake Slack server; #3; #8; #9.
  - [ ] **Task: Bound intake receipt retention**
    - **Description**: Index expiry, add bounded maintenance independent of log pruning, and reject expired unseen deliveries before effects.
    - **Acceptance criteria**:
      - [ ] Unexpired retries deduplicate across restart, same-source repair and log pruning. Expiry runs after the 30-day window in bounded restart-safe batches without removing ordering evidence.
      - [ ] An expired replay yields no activity, record, job or lifecycle effect. Suspect clock jumps do not collect receipts early.
    - **Dependencies**: Task: Add durable intake and the live socket coordinator.
  - [ ] **Task: Map live message and thread events**
    - **Description**: Map messages, replies, broadcasts, edits, deletes and parent metadata through common writers.
    - **Acceptance criteria**:
      - [ ] Each subtype has a synthetic test. Broadcast and normal replies share an identity; parent metadata updates independently of text.
      - [ ] Duplicate and out-of-order creates, edits, deletes and snapshots converge. Explicit tombstones scrub content and derived fields.
    - **Dependencies**: Task: Add durable intake and the live socket coordinator.
  - [ ] **Task: Map reaction, account and place events**
    - **Description**: Add ordered reaction deltas, place and membership activities, account updates and transactional access effects.
    - **Acceptance criteria**:
      - [ ] Synthetic tests cover both reaction and membership directions, public/private rename/archive/unarchive/delete, account changes and attributed revocation/uninstall.
      - [ ] Late adds and stale snapshots cannot overwrite newer removals; late joins cannot overwrite newer losses. A winning gain queues a per-place import; a winning loss withdraws #6 values in the same transaction.
    - **Dependencies**: Task: Add durable intake and the live socket coordinator; #6; #9.
- [ ] **Story: Recheck access and recover recent history (slice 1)**
  - [ ] **Task: Track continuous coverage and gate Slack publication**
    - **Description**: Persist bounds, detect boot and wake, enforce access generations, and reuse snapshot replacement at source-wide gate transitions.
    - **Acceptance criteria**:
      - [ ] Drop, restart and sleep set Behind with a reason. Refresh with continuity preserves coverage; actual gap and tunable overlap defaulting to two minutes are distinct.
      - [ ] A held membership page removes Slack-backed rows and counts from fixture views and To do, hides matches and originals, and replaces stale stream snapshots. Non-Slack results remain. Formerly visible public/private content and derived values are both gated.
    - **Dependencies**: Task: Add durable intake and the live socket coordinator; #6.
  - [ ] **Task: Reconcile membership before releasing recovery**
    - **Description**: Page member places, fence membership races, withdraw losses and seed gains. Reuse independent paced checks for newly encountered places.
    - **Acceptance criteria**:
      - [ ] Partial results and own-membership races cannot release the gate or prove loss. After complete reconciliation, permitted content returns while lost content and obsolete jobs cannot publish. A gain has its own import.
      - [ ] An unknown-place delivery waits without ack or publication; its check does not hold confirmed places or trigger a source-wide resnapshot. Positive and denied checks both settle pending work without leaking identities in health.
    - **Dependencies**: Task: Track continuous coverage and gate Slack publication; Task: Map reaction, account and place events.
  - [ ] **Task: Checkpoint gap history and active reply reads**
    - **Description**: Add bounded, paced, high-priority visible-place history and discovered-thread jobs; use the common record writers.
    - **Acceptance criteria**:
      - [ ] History applies only after access release. Missed visible messages and edits are recovered. Results, checkpoints and successors commit together.
      - [ ] Restart resumes committed progress. Obsolete jobs cannot publish or finalize a newer gap. Exhausted reads do not count as empty successes.
    - **Dependencies**: Task: Reconcile membership before releasing recovery; Task: Map live message and thread events; #9.
  - [ ] **Task: Resume Live with a provisional gap limit**
    - **Description**: Add slice 1 finalization, interval storage, the additive health fields and separate Sources access and history notices.
    - **Acceptance criteria**:
      - [ ] Slice 1 stays Behind through access and gap work, then reports Live since reconnect with the provisional outage interval, even during History: loading. Incomplete access cannot promote; exhausted history adds a failed-read limit.
      - [ ] Sources shows and clears the source-wide hold notice as access changes. A new-place-only check pending after gate release does not prevent promotion once gap work is settled. A pending delivery held by that gap still prevents promotion until settled.
    - **Dependencies**: Task: Checkpoint gap history and active reply reads.
  - [ ] **Task: Verify live intake under backfill load**
    - **Description**: Saturate shared backfill capacity and test confirmed-place intake separately from delayed new-place confirmation.
    - **Acceptance criteria**:
      - [ ] An already confirmed message and one change commit within a second while history loads; repeat delivery adds no record or change. Sources shows Live since 9:02 and History: loading.
      - [ ] While an unknown DM is delayed, health remains `current` with the same `since` and the separate conversation notice. The DM has no publication or ack; another confirmed place still meets the one-second target. After confirmation, the DM commits and acks once, the notice clears, and `since` is unchanged.
    - **Dependencies**: Task: Map live message and thread events; Task: Resume Live with a provisional gap limit; Task: Script Socket Mode in the fake Slack server.
- [ ] **Story: Discover older replies and report specific recovery limits (slice 2)**
  - [ ] **Task: Re-read recently active threads**
    - **Description**: Schedule full replies in the tunable seven-day lookback and reuse the phase once for initial history.
    - **Acceptance criteria**:
      - [ ] A reply or edit in a recently active thread with a pre-window root is recovered. Retries do not move bounds or duplicate work; initial discovery does not repeat on reconnect.
    - **Dependencies**: Task: Checkpoint gap history and active reply reads.
  - [ ] **Task: Discover older threads with Slack search**
    - **Description**: Add paced paged search, exact filtering, root deduplication and fake-server omissions; verify actual Slack query behavior.
    - **Acceptance criteria**:
      - [ ] A search-only reply on a two-month-old thread causes a full thread fetch. Duplicate, out-of-range and inaccessible results do not produce duplicate or unauthorized writes.
      - [ ] Successful paging and omitted matches both retain the search-only limit; the omitted reply is not claimed. The decision records date handling, paging and root attribution or confirmed provider constraints.
    - **Dependencies**: Task: Re-read recently active threads.
  - [ ] **Task: Detect deletions in complete re-reads**
    - **Description**: Store candidates and seen evidence per traversal and reconcile absence only on complete valid paging.
    - **Acceptance criteria**:
      - [ ] Missing eligible messages become scrubbed inferred tombstones. Partial, stale and permission-denied scans do not tombstone. Ordinary history cannot infer the deletion of an unlisted reply.
      - [ ] A newer live write survives stale absence. Later authoritative positive evidence can correct inference, never explicit deletes. Unchecked ranges produce the edit/deletion limit.
    - **Dependencies**: Task: Checkpoint gap history and active reply reads; Task: Re-read recently active threads.
  - [ ] **Task: Publish specific interval limits and finish full recovery**
    - **Description**: Extend gap finalization to the added phases and specific notices; preserve prior provisional limits unless replaced by evidence.
    - **Acceptance criteria**:
      - [ ] Finalization requires shipped gap phases to settle with current access; Live since remains the socket opening. Obsolete jobs cannot finalize newer gaps, and new-place-only checks remain non-blocking.
      - [ ] Both required notices show periods while history loads. Same-kind overlaps merge; distinct kinds stay separate. Search-only notices survive repeat search, and old provisional limits survive upgrades without new evidence.
    - **Dependencies**: Task: Resume Live with a provisional gap limit; Task: Discover older threads with Slack search; Task: Detect deletions in complete re-reads.
  - [ ] **Task: Verify the simulated gap and document recovery**
    - **Description**: Run gap, omission, wake and restart scenarios; update the code map, coverage wiki and schema/contract notes.
    - **Acceptance criteria**:
      - [ ] The one-hour service test observes Behind, withdrawal before publication, missed message and edit, eligible deletion, gain, the full old thread, and Live since 10:05 with both specific limits. The omission variant does not claim a missing reply.
      - [ ] `context-agent/wiki/code-map.md` locates the new modules. `context-agent/wiki/slack-live-coverage.md` explains scoped checks versus gaps, clocks, overlap, checkpoints, retention, and provisional and specific limits.
    - **Dependencies**: Task: Publish specific interval limits and finish full recovery; Task: Verify live intake under backfill load; Task: Bound intake receipt retention.
