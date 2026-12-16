---
created: 2026-12-16
last_updated: 2026-12-16
status: draft
issue: 121
specced_by: autocatalyst
---
# Enhancement: Recover missed Slack changes even when the socket is healthy

## Parent feature

[Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) durably accepts Socket Mode events and checks access before recovering known interruptions. This enhancement adds recovery when no interruption is known. It builds on [Slack setup and connector health](feature-slack-app-setup-and-connector-health.md) and [Slack history backfill](feature-slack-history-backfill.md), and uses the Sources layout shipped in #119.

## What

Accomplice checks Slack for recent changes on service startup, when the Mac app opens, and hourly while the service runs. A deeper daily check revisits recent history and threads for API-visible replies and edits. In Settings → Sources, users can request a bounded resync and see what Accomplice received, what it checked, and what Slack's responses cannot establish. Checks do not require a known socket gap or delay opening the app. These background reads do not recover deletions; existing live and known-gap handling are unchanged.

## Why

An open socket is not proof that Slack delivered every change. A message sent to oneself was missing even though the socket was healthy and Accomplice had neither a receipt nor pending work for it. Reading what Slack still exposes can recover the message. It cannot establish why delivery was missed or reconstruct changes Slack no longer exposes.

## User stories

- A connected Slack user can reopen Accomplice and recover a recent missed message without reconnecting Slack or waiting for a known gap.
- A connected Slack user can leave Accomplice running and have it check DMs and important channels first, while other eligible channels still get checked.
- A connected Slack user can ask Sources to look for recent messages, including in a DM Accomplice has not seen, without blocking the screen or changing credentials.
- A connected Slack user can distinguish socket status, the last accepted event, known delivery gaps, and the scope and limits of completed checks.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
    A[Open the Mac app] --> B[Use the app as soon as the service is ready]
    A --> C[Request a background catch-up]
    D[Open Settings → Sources] --> E[Read socket, event, gap and check status separately]
    E --> F[Select Resync recent history]
    F --> G[Show queued, joined or try-again feedback]
    C --> H[Check Slack in background]
    G --> H
    H --> I{Did the bounded check finish?}
    I --> J[Show the checked interval and scope]
    I --> K[Show what remains pending or unchecked and why]
```

Extend the existing `Coverage` detail list in the #119 Slack section. Keep initial-import History, access notices, Important channels, and validation guidance in place. Reuse time formatting, shared `Button`, `SettingsActions` and feedback patterns. No new screen, theme tokens, or one-off styling.

| Detail | Behavior and example copy |
| --- | --- |
| Slack socket | “Connected since …”, “Not connected”, or existing repair guidance. A connected socket can coexist with a known gap or an incomplete check. Do not use “up to date” as a synonym for connected. |
| Last event received | “Last accepted event: …” or “No event recorded yet.” This is the local time of a durably accepted Slack event, not a heartbeat, a background read, or a measure of latency. |
| Known delivery gap | Show the start, the end once known, and whether recovery is still pending. Keep current access-hold and historical gap-limit notices. “No known gap” does not mean “no missed events.” |
| Recent history / deeper check | Show the last successfully checked period and scope separately. Keep that period visible while a newer check is queued, delayed, running, partial or unavailable. Show “Not checked yet” if none succeeded. Explain that checks cover member places and data Slack returned. Show reply limits and the standing notice “Background checks can’t verify deleted messages.” A finished check must not imply that deletions were checked. |
| Recovered messages | “New messages found by background checks: N since …” for the current binding. Count newly inserted messages and replies, not edits or confirmed socket losses. |

Add **Resync recent history** beside **Recheck**. Help text: “Looks for channels and DMs, then checks up to the last 24 hours of history. Stops after 20 Slack requests or 10 minutes. Some conversations may not be found or checked.” A discovery limit must produce a partial result with a reason such as “Couldn’t finish looking for conversations; some channels or DMs weren’t checked.” If discovery finishes but history does not, distinguish those outcomes. Recheck still validates saved credentials; it neither starts nor waits for a resync.

Disable Resync when offline, disconnected, in credential repair, or awaiting submission. A source-wide access check, first import or Slack delay may leave an accepted resync waiting within its deadline; show that wait, not success. Show “Resync queued” or “Resync in progress” for an active request; it cannot be extended. During cooldown, show when another request is available. Keep focus on the action and announce submission and terminal feedback through the existing polite status treatment, not on every poll. Keep the existing Sources refresh read-only. Outside Sources, do not add notifications or turn partial reconciliation into a transport warning.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/source-slack/src/catch-up/` — add independent reconciliation handlers alongside `recovery.ts`; share paging and identity helpers, not gap-run semantics.
- `packages/source-slack/src/{read,session,pacing}.ts`, `live/intake.ts`, and `map/index.ts` — reuse validated user-token reads, method gates, positive membership grants, mapping and observation ordering. Add bounded reply ranges, filter non-message and deletion-shaped rows in reconciliation, and record the latest accepted event in the existing receipt transaction.
- `packages/sources/src/{schema,health.ts,records/writer.ts}` and `packages/store/migrations/` — add durable reconciliation state, project authorized health and use the common writer and material-change dispatch. Limit writer changes to reconciliation behavior.
- `apps/service/src/{boot,app,database-client,database-protocol,database-worker}.ts` and `sources/` — register handlers, admit durable requests, use the existing Slack bridge and expose committed status.
- `packages/contract/src/{routes.ts,sources/index.ts}`, generated OpenAPI and SDK coverage, `apps/mac/src/{connection/controller.ts,sources/sources.tsx}` — add typed triggers and status without changing Recheck or making health reads mutating.
- Service worker/HTTP fixtures, `apps/mac/src/app.test.tsx`, Settings browser fixtures and verification parity tests — exercise the shipped entry points with synthetic data.
- `context-human/concepts/sources.md` — with explicit human approval, clarify the difference between a connected Slack socket, known-gap recovery and measured API coverage. Keep the connector's coverage goal; do not redefine socket health as completeness.
- `context-agent/` — update the code map, Slack coverage/history, service storage, job registry and verification notes in the same implementation change. Record approved bounds and evidence rules in a decision note. If shared UI changes, update the design-system notes and Settings lab with it.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Baseline and seams

The authoring checkout and local `origin/main` both resolve to `3cdc224`, the #119 design baseline. Compare with the current integration base again before implementation and before declaring a PR ready; preserve subsequent Sources layout changes. Stay within ADRs [004](../adrs/adr-004-persistence.md), [005](../adrs/adr-005-api-and-live-updates.md), [008](../adrs/adr-008-slack-integration.md), [009](../adrs/adr-009-background-work.md), [011](../adrs/adr-011-keychain-activation.md) and [014](../adrs/adr-014-design-system-enforcement.md).

| Existing path | Reconciliation delta |
| --- | --- |
| `boot.ts` starts `SlackLiveCoordinator` and `SourceCoordinator`; startup validation and `coordinator.ts::recheck` check saved access. `ConnectionController.open()` drives the first authenticated ready probe, then follows the view. Focus, reconnect and health polling also use readiness machinery. | Enqueue from writer startup and send a separate authenticated signal once per client open after readiness. Do not use validation, health GET, or view subscription as a trigger. |
| The live coordinator uses the app `xapp` slot (`connections:write`) for Socket Mode. `database-worker.ts` resolves the active user slot and `history-transport.ts` bridges to the main process to use the saved `xoxp` token. Setup validates the pair and manifest grants. Public/private channels, DMs and group DMs use `channels`, `groups`, `im` and `mpim` `:read`/`:history` user scopes as applicable. | Reuse that user slot for `users.conversations`, `conversations.history` and `conversations.replies`. No bot fallback, credential rotation, new scopes or workspace configuration. History access does not prove replies access for every place or thread. |
| `SlackSession.read` checks the binding and method floor before and at dispatch, reserves a source observation sequence and handles typed outcomes. `read.ts` validates paging and inclusive exact history bounds; replies can use exact `at` for originals. `pacing.ts` shares one in-flight request per method, burst one, and 40/min for the three read methods. | Reuse these gates. Add an optional inclusive reply interval mutually exclusive with exact `at`, without changing originals, first-import or gap request forms. Follow the actual cursor and provider limits; page length is not proof of completion. |
| `SlackIntake` owns receipts, staged events, membership evidence and access gates. `SlackRecovery` handles explicit gaps, setup bridging and thread recovery with a two-minute overlap, seven-day gap thread lookback, capped search pagination, durable steps and explicit limits. Its finish step can close a known gap, and its inferred-deletion path has separate proof rules. | Reconciliation neither opens nor closes a gap, changes a socket opening, acks an event, nor uses inferred deletion. Keep gap limits and first-import checkpoints intact. |
| `mapMessage` and `CommonRecords.message` converge live, history and replies by source/place/exact timestamp. The writer distinguishes observation-only updates from material changes and notifies Properties and projection observers in the same transaction. Service observers feed Conversations, lifecycle, Attention, views and other work through their normal paths. | Use the same writer and observers, not another importer or model producer. Do not emit first-import lifecycle signals. Use background admission for expensive follow-up work and keep existing recipe/input checks and inference configuration. |

#### Triggers, fairness and bounds

Use the injected service clock. Freeze each round's upper bound at `U = max(0, now − 2 minutes)` at admission to avoid reading up to the current moment. Never move an automatic checkpoint backward or create an inverted range on clock rollback; defer until the clock catches up. Missed ticks collapse to one obligation per lane, not a replay of every tick.

| Lane | Trigger and interval | Work bound |
| --- | --- | --- |
| Recent history | Service startup, first ready connection per Mac `open()`, and every 60 minutes. For each place start at `max(0, U − 24h, lastSuccessfulThrough − 2m)`; without a checkpoint start at `max(0, U − 24h)`. | One active round. At most 20 member discovery attempts per round and 20 history page attempts per place/window. |
| Deep | First due 24 hours after initial import reaches its durable terminal state, including terminal limited. For an upgraded source whose import is already terminal, set the first due time 24 hours after the writer first initializes reconciliation state. No seven-day re-read immediately after import or upgrade. Thereafter admit every 24 hours. Re-read history in `[max(0, U − 7d), U]`. Page replies for roots found there, including roots with zero or omitted reply count, known reply-bearing roots from that interval, and older known roots with recorded reply activity in it. | One active round. At most 20 history page attempts per place/window and 20 replies page attempts per root/window. Select roots in indexed batches; no job per root, search sweep or guarantee for older undiscovered threads. |
| Manual | Fix `[max(0, U − 24h), U]` at acceptance. Discover member places and check recent history in confirmed places, including newly confirmed ones. No replies sweep. | One active request per binding. At most 20 combined Slack page attempts, at most four of them for `users.conversations`, or 10 minutes from acceptance, whichever ends the request first. Join active work; otherwise refuse a new request within 15 minutes of the last acceptance. Retries, repeated clicks and restart do not reset any bound. |

Persist the first deep due time once using the existing import-terminal transition, in the same writer transaction, or the upgrade initialization described above. Do not change the import's own scheduling or timestamp semantics. A restart or app-open signal must not move this due time. On a replacement binding for which import is already terminal, initialize a new first-deep due time 24 hours after the binding becomes eligible. After admitting an hourly or daily round, set its next due to admission time plus its interval; if still active when due, latch one successor.

Startup and client-open join the same pending/running recent round. If none is active, a client open within five minutes of the last admission is satisfied by that admission. Startup is not suppressed by that rule; if restart joins an unfinished round whose last admission is more than five minutes old, latch one successor for a fresh upper bound. Other open signals never multiply that successor. The Mac sends off the readiness path, with attempt cancellation; retry a transient local failure once within the same open. Do not trigger on focus, Settings refresh, power polling or stream reconnect. A later app open gets a new signal.

Require a bound user slot, terminal initial import and open committed source/place access before content reads. Queue early and park until eligible; use existing binding, history-finished and source-gate wakes. True gap access checks and recovery keep their existing priority. Reconciliation never uses reserved live capacity.

Recent and manual discovery page `users.conversations` for all four member types. Reuse the intake owner's positive grant operation and membership ordering. A validated positive membership page can admit a previously unknown self-DM to the same round without a staged event. Never revoke access because a discovery page omitted a place. Add confirmed places as discovery pages commit and freeze each unit's tier and window when selected. A membership change fences affected work; places not seen in the bounded traversal can enter a later round. Route actual access loss through the existing access owner.

Manual discovery gets its first available turn before manual history and reserves up to four of the 20 attempts while discovery is pending. If discovery is delayed, confirmed-place history may proceed using the unreserved attempts. Release any unused reserve on discovery settlement. An ended discovery traversal with a continuation, restriction or retry failure leaves discovery partial, even if every confirmed history unit then succeeds. Fetch history for newly confirmed places within the remaining budget; if it runs out, show unchecked history as well. Discovery never extends the manual deadline. These rules also let automatic discovery delays coexist with runnable confirmed-place history.

Within each lane classify DMs (including self-DMs and group DMs) and viewer-local important channels (`listImportantPlaceIds`) as preferred. Start with a preferred turn, then use a persisted three-preferred/one-ordinary cycle, lending unused turns. Rotate by stable place key and, for replies, by root key within place; yield after each page. Preserve positions across restart and rounds. Use one keyed background pump per method, with a persisted recent/recent/deep/manual cycle for history and recent/manual alternation for discovery. A delayed or empty lane lends its turn. Persist round membership and seed/finish at most 100 ledger rows per writer turn; dispatch at most one provider page per claim. Selection does not create one job per place or thread.

Atomically reserve a reconciliation attempt immediately before dispatch, including its next admission time. Require at least six seconds between reconciliation attempts for the same method/source, a ceiling of 10/min per method in addition to the shared destination gate. Persist and honor the workspace/app/method `Retry-After` floor across restart; use the existing fallback without a valid header. A dispatched 429 counts toward the attempt cap but changes neither cursor nor coverage. Release the worker slot while waiting. Other methods, live intake and local foreground reads remain available; other callers of the same throttled method honor its floor. A manual deadline may end the run while the floor remains in force. Transient failures retain the page and use the shared 15s exponential retry capped at five minutes; three consecutive transient failures settle that unit partial for the round. Preserve the existing 15s request timeout; manual calls are additionally capped by remaining run time. Discard a response that arrives after expiry or loss of ownership.

#### Coverage ledger and restart behavior

Use additive SQLite migrations and source foreign keys with cascade on Forget. Store times, counters, epochs and job IDs as integers; keys, cursors, digests and safe reason enums as text. Do not store credential bytes or provider response bodies in this ledger.

| Record | Key and fields |
| --- | --- |
| Reconciliation source state | Source PK; binding incarnation, recent/deep due times and successor flags, last recent admission, last manual acceptance, method admission floors and rotation positions, recovered insert count and count start time. Keep last accepted event separately in `slack_live_state` under its live binding. |
| Round | One active row per `(source, lane)` with unique round key, binding incarnation, frozen upper bound, admission time, manual lower bound/deadline, discovery cursor/outcome, discovery and total attempts, scheduler positions and phase. Store the latest settled summary and the last successful interval separately from the active round. |
| Scan unit | `(round, method, place-or-empty, root-or-empty)`; frozen window, binding/access/membership fences, place epoch, cursor, cursor-reset flag, page attempts, retry count/due time, exact job ownership, phase and reason. Index runnable units by method, due time and rotation key. Deduplicate cursor digests per unit/reset. |
| Coverage | `(source, binding incarnation, lane, method, place, root-or-empty)`; last successful interval, current unfinished interval and reason, and older skipped/limited interval when applicable. Index by round/completion and place epoch. Keep current scoped rows, not a row per hourly check. Label conservatively merged skipped ranges as uncertain. |

Follow a nonempty cursor even on an empty or short page. Completion requires a valid terminal page with no continuation, no accumulated `is_limited`, no inconsistent `has_more`, and matching identity and bounds. Accept only in-range message data; if replies includes the requested root outside the range, use it only to validate thread identity, not as checked message data. Repeated cursors or malformed/mismatched responses cannot certify coverage. After `invalid_cursor`, restart the same frozen unit once from its first page; clear cursor history but not attempts or previously committed positive observations. A second invalidation, cursor loop, access/retention limit, deadline, page cap or exhausted retry budget leaves a partial interval. Apply independently valid positive records under the publication guards, including from a limited page; do not advance incomplete coverage. Use stable reasons for access/import wait, provider delay, restriction, incomplete discovery/paging, exhausted retry, and bounded window or budget. Expose no Slack error strings or hidden places.

Advance a unit's successful interval only when its complete traversal commits. Recent per-place checkpoints are independent of manual and deep outcomes. The next recent round starts from the last successful point with overlap, not the newest observed message. If the 24-hour ceiling skips an unchecked span, record it as outside the recovery window before checking newer history. Manual cannot clear that limit or advance an automatic checkpoint. Deep history and reply outcomes remain separate; undiscovered or unsupported replies and unchecked deletions remain limitations even if the bounded read finishes.

Summarize an all-scope successful read only when the round's eligible scope is nonempty, its required discovery finished and every eligible unit completed. The successful interval is the intersection of the completed intervals (latest lower bound through frozen upper bound). Manual with partial discovery cannot show all-scope success. Do not overwrite a previous successful summary with a newer partial round. Show current unfinished and older skipped intervals separately. “Checked” means the completed read of the specified API-visible scope, not complete Slack activity, proof of retention coverage, or closure of a known gap.

Commit records, counter changes, checkpoints and successor obligations in the same writer transaction. Use `commitIfCurrent`, exact ownership, safe lease reclaim and durable due times. Resume a saved cursor only when fresh access evidence and the saved fences match; if they do not, restart its fixed unit after access confirmation, keeping the spent budget, deadline and applied positives. This fence reset is distinct from the single provider cursor reset and cannot restore attempts. Replace a dead or missing job pointer once if budget permits, or settle partial rather than stranding the round. Disconnect or credential replacement retires active work, invalidates evidence and hides obsolete status. A replacement binding starts with no successful coverage or recovery count from its predecessor. Reopening the same service state after restart preserves both. Prune settled work and cursor digests in bounded batches after their summary commits; keep only active work and current scoped coverage.

#### Safe publication and deletion policy

Carry source, viewer, active binding/slot, access generation, membership fence, place epoch and exact step ownership through dispatch and commit. Check `SlackSession.contentCurrent` and place access at both points. Never hold a write transaction across Slack I/O. A fence change discards the obsolete response without cursor, counter or coverage advancement. An explicit credential failure uses the existing credential/access path; a restricted read limits that unit and does not by itself revoke access or delete records.

Use exact Slack decimal timestamps and pre-dispatch observation sequence. Positive snapshots may insert missing messages and replies or apply a strictly newer edit. At equal revision, do not replace conflicting populated text, author or thread identity; fill verified omissions only when the observation fence permits. A stale page cannot undo a newer live edit, explicit deletion or access change. Use thread hints to schedule reads, not to synthesize replies. Do not replay membership/activity rows or reaction snapshots, and do not erase existing fields because a payload is partial. Reuse authorized correction of a prior inferred deletion only when a newer positive observation supports it; never resurrect an explicit tombstone.

**No deletion writes from reconciliation in #121.** The documented [`conversations.history`](https://docs.slack.dev/reference/methods/conversations.history/) and [`conversations.replies`](https://docs.slack.dev/reference/methods/conversations.replies/) read contracts do not establish a versioned deletion record for an exact message. A parser shared with live events accepting `message_deleted` is not evidence that either read method supplies such a record. Ignore deletion-shaped rows on this path, including generic tombstones and event-shaped rows. Never use omission, even after repeated complete pagination, `thread_not_found`, permission errors or retention limits to delete content. Do not add a candidate ledger or ship a dormant delete rule that only synthetic payloads can exercise. Preserve existing live deletion and known-gap handling and continue to withdraw access through the access owner.

Any future API deletion path requires a supported provider contract establishing an authoritative deletion for the exact source/place/message identity, a comparable provider revision newer than the stored revision, current binding and access, and no superseding live change at publication. Keep that path disabled until the contract and its interaction with pagination, retention and access have been reviewed. Use synthetic fixtures derived from established evidence, not to establish the evidence itself.

Publish each material change once. The read path creates no socket receipts; subsequent live delivery still has its real receipt and ack. Increment the recovered count only when reconciliation first inserts a nondeleted message row, in that transaction. Do not count edits, live-first merges, replays or restoration of existing rows. Observation-only replays must not bump `materialVersion`, publish a message change or schedule downstream work. Genuine changes may produce the normal background obligations; reconciliation introduces no model calls or inference setting changes of its own.

#### Local API and status contract

Extend the typed route catalog, SDK and generated OpenAPI. Use existing local peer/Host/bearer/Origin guards, strict parsing and `Cache-Control: no-store`. No provider IDs, secrets, range or pagination inputs. Use standard contract errors for malformed requests (400), unauthorized/forbidden requests (401/403), unavailable writer/service (503) and unexpected internal errors. Do not return provider error text.

| Route | Contract |
| --- | --- |
| `POST /v1/sources/slack/client-open` · `notifySlackClientOpen` | Empty request. `204` after recording, joining or coalescing a durable recent intent, or when no Slack source is connected. Return without waiting for Slack I/O. Do not serialize behind `SourceCoordinator` validation. |
| `POST /v1/sources/:id/resync` · `resyncSource` | Empty body, validated local source ID and existing action receipt/idempotency pattern. `202` with outcome `queued` or `already-queued`; receipt and enqueue commit together. `409 source_state_conflict` for disconnected or repair-required sources, catalog conflict for idempotency key reuse, `404 not_found` for an unknown source. Return `429` with `Retry-After` and a typed cooldown error when no active request can be joined and cooldown is in force. An accepted receipt replay never starts another run. |
| `GET /v1/sources` · `listSources` | Add an optional strict reconciliation status block: socket state (`connected`, `not-connected`, `needs-attention`) and nullable trusted opening; nullable last accepted event time and outstanding known-gap interval (end nullable); per-lane phase (`not-started`, `queued`, `running`, `delayed`, `checked`, `partial`, `unavailable`), nullable last checked and unfinished intervals, safe reasons, optional retry/manual availability times, and recovery count/start time. Give deep history and replies distinct outcomes and a standing deletion-unsupported flag or reason. Carry a discovery-partial reason separately from history completion. Times are nonnegative epoch milliseconds and intervals are ordered. Missing block on an older service means unavailable, not zero or current. |

Project from the same committed snapshot as existing health. Derive socket state from the live owner's trusted opening and freshness, not `live.status = current` or a Web API response. Advance the binding-scoped last accepted local timestamp monotonically in the new-receipt transaction, not on duplicate receipt, staging alone, rollback, or a read. Do not fabricate pre-upgrade timestamps. Keep existing access notices and health publication for meaningful transitions; polling reflects counter/timestamp changes without a new view-stream event per message. Diagnostics are sanitized aggregate trigger/join, duration, pending/checked work, inserts, cap/retry outcomes and method delay. Do not include Slack identifiers, account names, credentials, payloads, cursors, workspace screenshots or new external telemetry.

#### Testing, alternatives and review decisions

Use synthetic Slack HTTP and Socket Mode fixtures, injected clocks and barriers for races. Use disposable SQLite for restart. The service suite drives the emitted worker, real routes, writer and Slack bridge. The Mac tests drive the real controller and Sources against a fake local service. Record downstream obligations with inert fixtures; do not run real inference.

| Proposed acceptance test | Proof |
| --- | --- |
| Service `healthy_socket_recovers_silent_self_dm_once` | Omit a self-DM from a healthy socket with no gap or staged event. Run with known membership and with new positive membership discovery. Race live delivery before and after the read in separate cases; verify one message, one material publication, correct real receipt/ack and no duplicate downstream obligations. |
| Service `stale_page_cannot_replace_live_edit_or_delete` | Hold a page across a newer live edit, explicit live deletion and access epoch change in separate cases. Check no stale overwrite, resurrection, unauthorized publication or downstream work for an unchanged overlap replay. |
| Service `startup_open_hourly_and_daily_share_bounded_work` | Fake clock covers startup/open coalescing, a later open against an already-running service, restart with pending work, hourly preferred ordering and ordinary progress. Foreground reads and trigger responses finish while Slack reads are held. |
| Service `first_deep_round_waits_a_day_after_import` | With a fake clock, assert no deep read during import or before terminal time plus 24h; assert due at that boundary for both complete and terminal limited import. Restart and app open do not move it. Repeat for upgrade of an already-terminal source using initialization as the anchor. Verify the next daily due time and seven-day upper/lower bounds. |
| Service `manual_resync_discovers_new_dm_within_combined_budget` | With no recent round and no local DM record, trigger Resync; fake member discovery finds the DM, history recovers its message once, and the response returns before provider reads finish. On incomplete discovery, confirmed-place history may finish but the manual result is partial. Assert reserve release on clean discovery, at most four discovery attempts and at most 20 combined attempts after delays, retries and restart. |
| Service `manual_resync_joins_expires_and_cools_down` | Receipt replay and active joins do not change the window, caps, 10-minute deadline or 15-minute cooldown. Restart retains them. A throttled request past deadline cannot publish. Validate auth, body, unknown/disconnected source and storage errors; Recheck still only validates. |
| Service `partial_paging_restart_and_retry_after_preserve_coverage` | Exercise empty page with continuation, missing/looping/invalid cursor, cap, restricted read, failed commit and restart. Assert prior coverage remains, cursor resumes only with matching fences, and a 429 holds the same method across restart without blocking another method or local foreground intake. Clipped or expired work remains visible. |
| Service `deep_recovers_replies_and_edits_without_inferring_deletions` | Recover a reply from a known older root and a revisioned edit. Verify distinct history/reply outcomes. Omission in complete scans, generic tombstone, an unexpected event-shaped row, `thread_not_found`, retention limits, partial pages or permission loss never delete a message through reconciliation. Existing explicit live deletion continues to withdraw content once. |
| Mac `client_open_signals_without_waiting_for_slack` | Hold the trigger response while the controller becomes ready and follows the view. Focus, reconnect, repeat probes and Settings polling send no extra trigger. Close invalidates late results, and reopen sends a new signal. |
| Mac `sources_shows_socket_gap_and_reconciliation_independently` and browser `sources_resync_preserves_settings_layout_and_focus` | Show open socket with outstanding gap, previous successful coverage, partial discovery despite completed known-place history, deletion limitation, unknown last event, cooldown and offline/older-service fallbacks. Distinct Recheck/Resync calls, keyboard focus, polite feedback and narrow #119 layout hold. |

Keep existing live receipt, access/withdrawal, gap, import and model-freshness fixtures green. Run new emitted-service cases through the normal integration matrix, once per case across shards; run client checks through normal Mac unit and browser targets. Update registration inventory and verification parity checks. Inventory alone is not execution evidence.

A fake transport gap would hide permitted content, disturb live coverage and invoke a recovery policy that assumes a known interruption. A reimport would repeat old work and compete with normal activity. Searching cannot establish complete recovery, and repeated absence cannot distinguish deletion from provider limits. The proposed design chooses bounded positive recovery and reports the remainder. Busy or restricted places may stay partial, and silently missed deletions are not recoverable through these reads.

**Decisions at `spec.human_review`:** approve the cadence, overlap, budgets and fairness, including the one-day first-deep delay and bounded manual discovery; approve the split between socket health and measured API coverage and the associated Sources concept wording; accept limited reply coverage and no reconciliation deletion writes under current evidence; and approve the additive routes and independent ledger on Jobs. No distinct prerequisite is needed for the proposed positive-recovery scope. If missed-deletion recovery is required for #121 acceptance, sequence a linked prerequisite, **Establish authoritative Slack API deletion evidence**, before implementing a partial solution. Its exit criterion is an approved, supported evidence contract meeting the identity, revision and access rules above, or an explicit decision that the capability is unavailable. Do not assume new Slack grants, open that issue in this authoring turn, or test against a live workspace. Root-cause diagnosis of missed delivery remains outside #121.

**Verification and stop:** This is planning only. `pnpm verify` groups `static-unit`, `browser`, `integration`, `native-mac` and `packaging` were not run at this read-only authoring gate; no Mac reservation was made. For implementation, obtain independent whole-change review and `pnpm verify` evidence by group tied to the candidate SHA. Record skipped or blocked groups and why, with matching normal CI evidence, including staged install/upgrade checks and packaging when selected. Reserve local or self-hosted Mac capacity before dispatch. Use only disposable synthetic fixtures; do not touch trial services, real accounts or data, Slack settings, or inference settings. Hold at a reviewed, green PR before merge. The task list does not authorize implementation.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Recover recent messages without a known delivery gap**
  - [ ] **Task: Add the reconciliation ledger and scheduler**
    - **Description**: Register method pumps, durable due clocks, budgets, work units and restart handling; cover fresh and upgraded stores.
    - **Acceptance criteria**:
      - [ ] Fake clock proves startup/open coalescing, hourly fairness and the first-deep delay for import and upgrade without duplicate obligations.
      - [ ] Restart, lease reclaim, invalid job pointer and clock rollback preserve caps, checkpoints and unresolved coverage.
    - **Dependencies**: None
  - [ ] **Task: Discover eligible places and page recent history**
    - **Description**: Use the existing access owner for positive discovery and read history through the existing user-token bridge and pacing gates. Apply the manual discovery reserve and combined cap.
    - **Acceptance criteria**:
      - [ ] Synthetic unknown self-DM enters an automatic or manual round without a socket event; omitted membership does not revoke access.
      - [ ] Partial discovery cannot certify a manual run, and the cursor, retry and restart cases preserve coverage and quotas.
    - **Dependencies**: Task: Add the reconciliation ledger and scheduler
  - [ ] **Task: Publish effective changes through common records**
    - **Description**: Map positive messages in a fenced writer transaction, count first insertions, filter deletion-shaped rows and keep observation-only replay silent.
    - **Acceptance criteria**:
      - [ ] Healthy-socket and stale-page tests prove convergence, access fencing and no duplicate downstream or model work.
      - [ ] Existing live ack, explicit live deletion, first-import and known-gap behavior remain unchanged.
    - **Dependencies**: Task: Discover eligible places and page recent history
- [ ] **Story: Revisit replies and edits with honest limits**
  - [ ] **Task: Read bounded deep history and reply windows**
    - **Description**: Select roots in bounded turns, add validated reply ranges and record separate history/reply outcomes and the standing deletion limitation.
    - **Acceptance criteria**:
      - [ ] The delayed daily round recovers API-visible replies and edits without blocking recent history on a replies delay.
      - [ ] `deep_recovers_replies_and_edits_without_inferring_deletions` passes, and unsupported or undiscovered replies remain visible after successful history reads.
    - **Dependencies**: Task: Publish effective changes through common records
- [ ] **Story: Request and understand reconciliation in Sources**
  - [ ] **Task: Wire typed triggers and committed health**
    - **Description**: Connect boot and the first-ready Mac hook to durable admission, add receipt-backed manual resync, and project separate socket, event, gap and reconciliation status.
    - **Acceptance criteria**:
      - [ ] Real service routes respond with provider reads held; tests cover unknown-DM manual discovery, joins, expiry, cooldown and unchanged Recheck.
      - [ ] Contract and SDK tests pin strict shapes, safe errors and optional older-service fallback; the OpenAPI baseline matches.
    - **Dependencies**: Task: Discover eligible places and page recent history; Task: Read bounded deep history and reply windows
  - [ ] **Task: Extend the #119 Sources section**
    - **Description**: Add Resync and show separate status, partial discovery and unsupported deletion coverage without altering Settings navigation or shared layout.
    - **Acceptance criteria**:
      - [ ] Mac controller, Sources and Settings browser fixtures prove one open signal, distinct actions, offline and partial states, accessible feedback and narrow layout.
      - [ ] Polling never starts work or announces every status change; an open socket with unfinished coverage never appears fully caught up.
    - **Dependencies**: Task: Wire typed triggers and committed health
- [ ] **Story: Document and verify the shipped behavior**
  - [ ] **Task: Record coverage semantics**
    - **Description**: Land the explicitly approved Slack wording in `context-human/concepts/sources.md`, and update the agent code map, job inventory, coverage/storage notes and accepted decision record.
    - **Acceptance criteria**:
      - [ ] The approved concept distinguishes connection, known-gap handling and measured read coverage without claiming deleted messages are checked.
      - [ ] Agent notes match the shipped scheduling, evidence and API boundaries; shared UI changes, if any, include the lab and design-system notes.
    - **Dependencies**: Task: Extend the #119 Sources section
  - [ ] **Task: Verify through normal entry points**
    - **Description**: Check service and Sources test discovery and shard parity, obtain independent review, and collect grouped verification on the candidate without unreserved Mac dispatch.
    - **Acceptance criteria**:
      - [ ] New cases run through the normal service and Sources targets, and existing live intake, gap and first-import checks pass.
      - [ ] Verification evidence names the SHA, group outcomes and reasons for unrun groups, with corresponding selected CI evidence. No real Slack or inference artifacts enter the change.
      - [ ] The implementation remains held at a reviewed, green PR before merge.
    - **Dependencies**: Task: Record coverage semantics
