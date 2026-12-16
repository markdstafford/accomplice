---
created: 2026-12-16
last_updated: 2026-12-16
status: complete
issue: 121
specced_by: autocatalyst
---
# Enhancement: Recover missed Slack changes even when the socket is healthy

## Parent feature

[Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) durably accepts Socket Mode events and recovers known interruptions. This enhancement adds recovery without a known interruption. It builds on [Slack setup and connector health](feature-slack-app-setup-and-connector-health.md) and [Slack history backfill](feature-slack-history-backfill.md), and keeps the Sources layout shipped in #119.

## What

Service startup, opening the Mac app, the hourly schedule and **Sync now** in Sources all request the same resumable Slack catch-up. It looks for member conversations and reads from the last checked history, even after several days away. A separate daily check looks for older replies and edits that reading forward would miss. Sources shows what was checked, what is still queued or unavailable, and how that differs from socket status. These checks do not recover missed deletions or diagnose why an event was missed.

## Why

An open socket is not proof that Slack delivered every event. A message sent to oneself was missing even though the connection was healthy and Accomplice had neither a receipt nor pending work for it. Slack's read API can recover messages it still exposes. Users should not have to reconnect Slack or guess whether to trust the socket indicator to recover them.

## User stories

- A connected Slack user can reopen the app after several days and resume from the last checked history without losing older unchecked portions.
- A connected Slack user can select **Sync now** to start or join catch-up, including discovery of a DM Accomplice has not seen, without blocking the screen.
- A connected Slack user can have DMs and important channels checked first while other eligible channels continue to make progress.
- A connected Slack user can distinguish the last accepted event and known delivery gaps from checked history, pending work and limits on older changes.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
    A[Open the Mac app] --> B[Use the app when the service is ready]
    A --> C[Request background catch-up]
    D[Settings → Sources → Slack] --> E[Select Sync now]
    E --> F[Show queued or joined]
    C --> G[Shared resumable catch-up]
    F --> G
    G --> H[Show last checked history, current progress and limits separately]
    D --> I[Recheck validates saved access only]
```

Extend the existing Slack `Coverage` detail list in #119. Keep initial-import History, access and validation notices, Important channels and existing action placement. Reuse `Button`, `SettingsActions`, local time formatting and existing polite feedback. No new screen, token or one-off style.

| Detail | Behavior and example copy |
| --- | --- |
| Slack socket and last event | “Connected since …” or “Not connected”; use existing repair guidance where applicable. Separately show “Last accepted event: …” or “No event recorded yet.” This is a local durable receipt time, not a heartbeat, a background read or a claim that Slack is current. |
| Known delivery gap | Show the start, end when known, and whether existing gap recovery is pending. Keep existing access-hold and historical gap notices. “No known gap” does not mean “no missed events.” |
| History catch-up | Keep the last successfully checked interval and scope visible. Separately show “Queued,” “Checking Slack,” or “Waiting until …”; show known conversations with work left and the oldest known unchecked time, when available. Show “Still looking for conversations” independently. If no interval was checked, show “Not checked yet.” Distinguish older history that is unavailable or unknown from history still scheduled. Long catch-ups can take hours; do not promise a completion time. |
| Older replies and edits | Show the last checked selection and whether this cycle is queued, running, delayed, partial or complete for that selection. Explain that older threads and edits outside the selection may be missed. “Background checks can’t verify deleted messages.” |
| Recovered messages | “New messages found by background checks: N since …” for the current binding. Includes newly inserted messages and replies, not edits or confirmed socket losses. |

Place **Sync now** beside **Recheck**. Help text: “Starts or joins the background check for new Slack messages. You can keep using Accomplice while it catches up.” Show “Slack sync queued” or “Joined the current Slack sync” once the request commits. Disable the action while submitting, offline, disconnected or in credential repair, not simply because a check is running. A check can wait for first import, access confirmation or Slack's rate limit. Keep focus on the button; announce the response, not each poll. Sources polling reads committed state and never starts a scan. Do not add a banner or turn partial API coverage into a connection warning.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/source-slack/src/catch-up/` — add `reconciliation.ts` for shared catch-up and older-change selection; reuse safe helpers alongside `recovery.ts`, not its gap-run lifecycle. Use `read.ts`, `session.ts`, `pacing.ts`, `live/intake.ts` and `map/index.ts` for validated read forms, rate gates, positive membership, receipt timing and mapping. Read import evidence from the existing `backfill.ts` records without changing import scheduling.
- `packages/sources/src/schema/{slack-history,slack-live}.ts`, new `packages/sources/src/schema/slack-reconciliation.ts` exported through `schema.ts`, `packages/sources/src/{health.ts,records/writer.ts}` and `packages/store/migrations/` — define durable work and coverage, project authorized status and use the common writer. If future imports need explicit proof provenance, add it without inferring missing provenance for upgraded rows.
- `apps/service/src/{boot,app,database-client,database-protocol,database-worker}.ts` and `sources/{coordinator,state,writer}.ts` — wire startup, routes, receipts and committed Sources state. Reuse `sources/history-transport.ts`; do not serialize Sync now behind Recheck validation.
- `packages/contract/src/{routes.ts,sources/index.ts}`, `packages/contract/openapi/{v1.json,baseline/v1.json}`, `packages/sdk/src/{rest.ts,client.test.ts}`, `apps/mac/src/{connection/controller.ts,sources/sources.tsx}` — define typed triggers and status and add the Sources action.
- New `apps/service/src/sources/source-reconciliation.int.test.ts`; existing `source-live-gap.test-support.ts` and `history-process.test-support.mjs` where fixture support is reusable; `apps/mac/src/app.test.tsx`, `apps/mac/src/settings/{browser.int.test.ts,fixture.test-support.ts}` and `tools/verify/parity.test.mjs` — exercise normal service, Sources and CI entry points.
- `context-human/concepts/sources.md` — land the approved narrow distinction between socket connection, known-gap recovery and measured API coverage. Update `context-agent/wiki/{code-map,slack-live-coverage,slack-history,service-storage,jobs,commands}.md` and add `context-agent/decisions/slack-reconciliation.md` in the implementation change. Update the design-system notes and Settings lab if shared UI changes are needed.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Baseline and existing seams

The checked-out spec commit `cce4cb6` is based on local `origin/main` at `3cdc224`, which includes #119. Verify the integration base again before implementation and PR readiness; preserve later Sources changes. Use existing SQLite, contract, Slack, Jobs, Keychain and UI boundaries ([ADRs 004, 005, 008, 009, 011 and 014](../adrs/index.md)).

| Existing path | Reconciliation delta |
| --- | --- |
| `boot.ts` starts the live and source coordinators. Startup validation and `coordinator.ts::recheck` check saved access. `ConnectionController.open()` reaches authenticated readiness before following the view. | Startup contributes a durable target. Mac sends a separate once-per-open signal after first authenticated readiness, off the ready path. Focus, reconnect, polling and view subscription do not trigger checks. |
| Socket Mode uses the app `xapp` slot with `connections:write`. `database-worker.ts` resolves the active `xoxp` user slot; `history-transport.ts` uses it in the main process. Setup validates the saved pair and relevant `channels`, `groups`, `im` and `mpim` `:read`/`:history` user grants. | Reuse the user slot for `users.conversations`, `conversations.history` and `conversations.replies`. No bot fallback, new scope, token rotation or Slack settings change. History access does not prove replies access. |
| `SlackSession.read` checks binding and rate floor at dispatch and assigns an observation sequence. `read.ts` validates pages with exact inclusive history bounds and an exact-timestamp replies form. `pacing.ts` applies one in-flight call per method, burst one, at 40/min for these methods. | Preserve the gates and caller defaults. Add a single-member-type discovery form and a bounded replies interval mutually exclusive with exact `at`. Follow the provider cursor, not the requested page size. |
| `SlackIntake` owns receipts, staged events, membership evidence and access. `SlackRecovery` handles known gaps with durable steps, two-minute overlap, a seven-day gap thread lookback, capped search and separate inferred-deletion rules. | API reconciliation neither opens nor closes gaps, changes socket openings, uses inferred deletion, nor acks socket events. Gap recovery and first-import checkpoints keep their own semantics. |
| `mapMessage` and `CommonRecords.message` converge live, history and replies by source/place/exact timestamp. The common writer distinguishes observation-only updates from material changes and notifies Properties and existing projection observers. | Use the same transaction and observers for effective changes. No first-import lifecycle signal, second importer or new model producer. Background follow-up uses existing recipe/input checks and configuration. |

#### One recent catch-up obligation

Use the injected service clock. All four triggers request `U = max(0, now − 2 minutes)`. Persist the hourly due time; one due tick requests one target and advances past missed hourly boundaries rather than creating a job per missed hour. In the writer, for the active binding:

1. When idle, record an intent. Before dispatch, requests raise its target to the maximum requested `U`. Freeze the target when work starts.
2. A request at or below the frozen target joins it. A newer request sets or raises one durable successor target. There is never a second active recent pass or a queue entry per press. Multiple newer requests take the maximum, not the sum, of their requested targets.
3. Hand off when discovery is complete or explicitly deferred and work through the target is checked or has a durable wait/limit disposition. Deferred work survives handoff. Admit the successor only after handoff, from committed intervals and existing deferred units; extend the pending range, never reset it. Without a successor, deferred work still wakes on its due time or fresh access evidence.

Delay admission on backward clock movement rather than moving a checkpoint backward or inverting a range. Park reads until the binding is usable, first import is durably terminal (including limited), and source/place access is open. Reuse binding, import-finished and source-gate wakes. True gaps keep their priority and existing holds. Sync now returns on committing its intent and receipt: `queued` when it creates an idle intent or first successor, `joined` when it joins existing work, including raising a pending target. Replaying an accepted receipt cannot raise the target later. The client-open signal reuses its action identity for one retry within that open. No trigger changes page budgets, bypasses a delay or imposes a separate history cap.

#### Coverage, slices and cursor recovery

**Established place.** A trusted checkpoint comes from a completely traversed, validated per-place history interval. Continue from the end of contiguous checked coverage minus two minutes, clipped to the established lower boundary. Split work oldest-first into adjacent windows of at most six hours, starting at that exact lower bound and leaving a final shorter window if necessary. Overlap only at the established frontier, not every internal seam. Use exact Slack decimal timestamps and half-open logical intervals at internal seams, translated to inclusive provider bounds with local filtering. Include the frozen upper endpoint in the final window. Keep all outstanding days scheduled. A restricted interval never becomes checked because a later interval succeeds. Alternate between the oldest due retry window and the next unchecked forward window when both exist for a place. Do not promote later success into a contiguous frontier across a hole.

**Place without a checkpoint.** Freeze a seven-day bootstrap `[max(0, U − 7 days), U]` at first eligibility. Prefer an import interval only when recorded evidence proves a terminal import, the same binding/access lineage, and the exact place/range with completed history pagination for every constituent window, without intersecting restriction, truncation, missing proof or initial exclusion. Check `slack_history_run`, per-place `oldest`/`contiguous` state, page records and limits together. If upgraded rows lack proof, bootstrap rather than assuming that import succeeded for that range. Disclose older history as unknown. Partial bootstrap does not move its floor forward on restart or subsequent triggers. Wall time, socket status, receipts and latest message rows are never checkpoints.

**Discovery.** Traverse `users.conversations` for IM, MPIM, private and public member types with independent persisted cursors. The intake owner's fenced positive grant can add a late-discovered DM or channel to the current target without a socket event. Confirmed content work continues while discovery waits. A terminal cursor shows that traversal ended, not exhaustive visibility. Omission and partial/restricted discovery never revoke access; confirmed loss uses the existing access owner.

Use one keyed background pump per method, at most one provider page attempt per claim, and no job per place or root. A discovery type or history window gets at most four page attempts or 90 seconds of elapsed time per slice, whichever comes first. Persist the cursor, budget and absolute slice deadline. On yield or expiry a new slice continues the traversal; it does not skip an outstanding window or impose a total attempt limit on catch-up. Release the slot on rate or retry waits; open a fresh slice when work becomes runnable again without clearing the cursor. Each call has the existing 15-second timeout, shortened to remaining slice time. No publication after the deadline or loss of ownership. Rotate discovery types after every page. For content, classify DMs, group DMs and `listImportantPlaceIds` as preferred, serve a preferred turn first, then use a persisted three-preferred/one-ordinary cycle. Rotate by stable place key within each tier after each page and lend unused turns. A busy preferred place cannot monopolize its tier. Seed or settle at most 100 ledger rows per writer turn.

Follow nonempty cursors even on empty or short pages. Clean traversal requires matching identity and window, no accumulated `is_limited`, consistent `has_more`, and no cursor on the terminal page. Valid positive rows on an incomplete page may apply under writer guards, but cannot advance checked coverage. On invalid, expired or looping cursor, restart the affected frozen traversal once with a new evidence generation, retaining positives, coverage, fair positions and spent attempts. On a second failure, bisect a history window only if both resulting intervals can be at least five minutes; otherwise retain a visible limit. Park a repeatedly invalid discovery type independently; retain other cursors and positive grants. Slack cursors are opaque: do not invent a seek position. Healthy cursors advance across slice boundaries; repeated invalidation does not let one type repeatedly monopolize the first pages. Retry limited spans or a parked discovery type after 24 hours, or sooner on matching fresh access evidence. Use existing 15-second to five-minute exponential backoff for transient failures; after three consecutive failures defer just that unit on the same 24-hour/access-wake rule. Never convert restriction, retention limits or partial pagination into success.

#### Older replies and edits

Persist the first daily due time at terminal import plus 24 hours, including terminal limited; for an upgrade with already-terminal import use reconciliation initialization plus 24 hours, and for a replacement binding use first eligible initialization plus 24 hours. Restart and app open do not change that time. Thereafter request a cycle every 24 hours, with a frozen `U`, one active cycle and one coalesced later due flag. Cadence is not a completion guarantee.

- **Edits:** Select at most one UTC-aligned six-hour bucket per eligible place inside `[U − 7 days, U − 6 hours)`, clipping edge buckets. Rotate by durable bucket position and use at most four history attempts per selection. Recent and deep share interval evidence and ownership. Subtract matching-access portions from clean traversals dispatched no earlier than one hour before cycle admission. Attach deep as an evidence consumer to overlapping ranges pending or owned by recent instead of fetching them again. Partial or delayed recent work leaves a deep limit; it is not evidence. If a deep read already owns a range, recent waits for matching completed proof rather than starting a duplicate read. Recheck ownership and coverage at dispatch. Compare edits by provider revision, not original message time.
- **Replies:** Select at most two older roots per place using indexed durable hints: a positive reply count, a known reply or observed thread activity. Require a root older than `U − 6 hours` whose original timestamp or recorded reply activity lies within seven days. Rotate by stable root key; zero or omitted reply count alone does not qualify. Read up to two pages per selected root over `[U − 7 days, U]`. A returned root outside that interval can establish thread identity but not message coverage. Do not add a search sweep or exhaustive zero-reply probe.

Record selected work and rotation before dispatch. If a deep attempt cap stops a unit with a cursor, record the unchecked portion and retain the matching cursor for a later eligible selection, rotating to other candidates first. Resume only with matching fences; restart an expired cursor under the recovery rules or record that the selection aged out. Report restricted replies, unsampled edit intervals and unsignaled or undiscovered threads as limitations even when a selection completes.

#### Pacing and workload budgets

Reuse shared rate and in-flight gates. Reconciliation adds at least six seconds between attempts for a method and binding (10/min maximum per method). With both history lanes runnable, use four recent turns to one deep turn, and enforce at least 30 seconds between deep history attempts. Recent can borrow unused deep turns. Background work yields to live, import and known-gap work and never takes reserved live capacity. Persist rate floors and reserve each attempt at dispatch. A 429 spends an attempt, not coverage; persist the workspace/app/method `Retry-After` across restart and honor it for other callers of that method. Use the existing fallback without a valid header. Other methods, live events and local foreground reads can progress during the wait.

Cost the following 120-place synthetic cases with one clean history page per window. History-slot estimates exclude discovery, retries and other consumers. The recent-only column assumes all 10/min reconciliation history slots are available; the shared column assumes about 8/min for recent while deep is runnable.

| Recent workload at a single frozen target | History calls | Recent-only slots | Shared slots |
| --- | ---: | ---: | ---: |
| Routine catch-up, one window per place | 120 | 12 min | 15 min |
| Established frontier exactly 72 hours behind `U`, with the full two-minute overlap | 1,560: 12 full windows and one short window per place | 156 min | 195 min |
| Upgrade with no reusable proof, full seven-day bootstrap for every place | 3,360: 28 windows per place | 336 min | 420 min |

Even an empty terminal history page costs a call. Discovery is separate; for example, 90 public and ten each of private, IM and MPIM across 20-result pages take eight nonempty pages, five for public. Dense windows, cursor replays, rate limits, live/import/gap traffic and later successor targets can add cost or delay. The first deep cycle may overlap an unfinished bootstrap after 24 hours; keep the shared pacing, reuse proof and pending reads, and do not drop bootstrap windows to make room. These figures are explicit gate trade-offs, not whole-run time limits or completion promises.

For the daily 120-place case, assume ten roots per place of which two carry eligible older reply hints, one page per selected bucket/root and 30 edit buckets already checked by suitable recent reads. Expect 90 deep history calls (about 45 minutes of deep history slots) and 240 replies calls (about 24 minutes of reply slots), not 1,200 reply probes. Methods can overlap. The per-cycle maxima for that scope are 480 deep history and 480 replies attempts before evidence reuse, using the four-/two-attempt caps. Missed due ticks coalesce rather than multiplying that work.

#### Durable state and safe publication

Use additive SQLite migrations and source-keyed cascade on Forget. Store active binding, requested/frozen/successor targets, due times, admission floors, recovery count and rotation positions in the binding row. Key units by discovery type, history `(place, from, through)` or replies `(place, root, from, through)`; record lane/cycle consumers, cursors and generations/digests, exact job ownership, fences, retry/deadline times, attempt counts and dispositions. Store per-place interval evidence with provenance, observation time and access lineage. Merge only adjacent compatible completed intervals; keep unresolved, limited and older unknown coverage separate. Retain the last successful summary independently of the active queue and sampled outcomes. Index ready units by due time/method/rotation and intervals by place/range. Prune settled work in batches of 100 only after summaries commit. No raw Slack pages or credential bytes in the ledger.

Commit positive records, counters, cursor/coverage and the successor job together. Use `commitIfCurrent`, exact attempt ownership and safe reclaim. Resume the same target and cursor on restart only with freshly confirmed matching fences; otherwise restart that unit with new evidence, retaining attempt counts, prior positives and uncovered spans. Restore a stale job pointer with one keyed continuation, not a fresh round. Disconnect or replacement retires active work and prevents late publication. A replacement starts without a recovery count from its predecessor and without inherited checked coverage unless it meets the same proof and lineage rules.

Check `SlackSession.contentCurrent`, viewer, binding/slot, access and membership generations, place epoch and unit ownership at dispatch and commit; Slack I/O stays outside the writer. Existing access code handles credential failures. A restricted read limits the unit and is not by itself a revocation. Use exact provider revisions and pre-dispatch observations: insert a missing message, accept a strictly newer edit or fill a verified omission when fenced. Do not replace conflicting populated fields at equal revision, undo newer live state, replay reaction or membership snapshots or synthesize replies from hints. Correction of an inferred tombstone requires the existing authorized newer-positive path; explicit tombstones are not resurrected.

**Missed deletions are unsupported by these reads.** The documented [history](https://docs.slack.dev/reference/methods/conversations.history/) and [replies](https://docs.slack.dev/reference/methods/conversations.replies/) contracts do not establish a versioned deletion for an exact message. Omission, search, generic tombstones, event-shaped read rows and access/retention errors are not proof. Ignore deletion-shaped rows here; keep live and known-gap deletion handling unchanged. A future API deletion path needs a supported contract for authoritative identity and a newer revision, current access, and no superseding live change at commit. A synthetic response cannot establish that contract.

Count only newly inserted nondeleted rows first found by reconciliation. Edits, replays, live-first rows and restoration are not new recoveries. Do not create socket receipts from reads; subsequent live deliveries have real receipts and acks. Advance `slack_live_state`'s binding-scoped last accepted local time in the new-receipt transaction only, not on staging, duplicate receipt, rollback or API reads. Never fabricate a pre-upgrade time. An unchanged replay must not bump `materialVersion`, publish a message change, enqueue downstream work or cause a model call. Genuine changes use existing background processing.

#### Local contract and status

Use strict catalog parsing, SDK actions, existing local peer/Host/bearer/Origin guards and `Cache-Control: no-store`. Neither trigger accepts a Slack ID, secret, range or cursor. Preserve standard 400, 401/403, 503 and 500 errors; do not return Slack error text.

| Route | Contract |
| --- | --- |
| `POST /v1/sources/slack/client-open` · `notifySlackClientOpen` | Empty body and stable action identity for retry. `204` after recording/joining durable intent or finding no connected Slack source. Never waits for Slack. |
| `POST /v1/sources/:id/sync` · `syncSource` | Empty body and validated local source ID. `202` with `outcome` equal to `queued` or `joined` after atomic action receipt and intent update. Use the existing idempotency conflict, `404 not_found` for unknown source and `409 source_state_conflict` for disconnected/repair-required. Accepted work may be rate-delayed; no provider wait on the response. Recheck is unchanged. |
| `GET /v1/sources` · `listSources` | Optional strict reconciliation status in Slack health: socket state and nullable opening; nullable last accepted event and known-gap interval (end nullable); recent phase (`not-started`, `queued`, `running`, `delayed`, `checked`, `partial`, `unavailable`); successor pending; last successful interval/scope; discovery phase; known outstanding place count and oldest pending time when measurable; bounded pending/limited interval summaries, safe reasons and optional retry time. Include separate older-edit and sampled-reply outcomes, standing deletion limitation, recovered insert count and count start time. Use ordered nonnegative epoch times. Missing block on an older service means unavailable. |

Project a single authorized committed state. Keep the last successful interval and scope even while work is pending. Only report all-known-eligible-place success for a nonempty scope after a clean discovery traversal and complete common content coverage; otherwise label any completed portion as partial scope. Label compacted outstanding ranges as uncertain. Derive socket state from trusted opening/freshness rather than a successful read or `live.status = current`. Keep existing health notifications; polling can reflect counter and receipt-time changes without a stream event per record. Log aggregate calls, age, delays and applied changes, never provider identifiers, raw errors, payloads, cursors or secrets.

#### Testing, alternatives and review decisions

Use synthetic Slack HTTP and Socket Mode fixtures through the emitted worker, real routes, writer and Slack bridge. Fake clocks control deadlines and floors; provider barriers order races; disposable SQLite covers restart. Use recording downstream fixtures, not product inference. Drive the real Mac controller and Sources against a fake service.

| Acceptance test | Required assertions |
| --- | --- |
| Service `multi_day_catch_up_coalesces_triggers_across_restart` | Obtain a trusted checkpoint by completing a fixture history traversal with evidence extending more than two minutes before the frontier. Set a target 72 hours after that frontier. Hold a page while startup, app-open, hourly and Sync now requests arrive, then restart after a page commit. Keep the older windows and report success only after full traversal. For the 120-place quiet case, assert 13 planned windows per place and 1,560 successful one-page history calls for that frozen target; exclude initial checkpoint reads, later targets and any explicit failed or replayed attempt from this count and assert those separately. |
| Service `upgrade_bootstrap_has_budgeted_history_call_count` | Use 120 confirmed places with a terminal import lacking usable per-place proof. Freeze all bootstrap windows at admission; one terminal page per window gives 28 windows/place and 3,360 history calls, not 3,360 independent jobs. Assert no fabricated checkpoint, older history explicitly unknown, persisted backlog, recent rate floors and live/foreground progress. Measure this target separately from any hourly successor or daily scan. |
| Service `sync_now_burst_keeps_one_successor` | Freeze an active pass behind a Slack barrier. At the same target, Sync now joins without creating a successor. Advance fake time and submit repeated distinct accepted presses and receipt replays, including after restart and across an hourly tick: only the first newer request queues a successor, later ones join and raise the same target to the maximum, and receipt replay at a later time cannot raise it. Assert prompt responses, no second active pass, no extra traversal at the frozen target, one post-handoff continuation from committed coverage, and unchanged four-attempt/90-second slice limits, writer bounds and rate floors. |
| Service `large_workspace_resumes_discovery_and_rotates_busy_places` | Use 120 places with one member type spanning more than four pages, a late self-DM and ordinary place, and a busy preferred place. Cross slice boundaries and restart with a saved cursor. Both tiers progress, membership omission does not revoke, and cursor expiry beyond the first slice or repeated expiry in one type does not stall unrelated work. |
| Service `deep_targets_older_threads_and_reuses_recent_history` | Start at terminal import or upgrade plus 24h, including restart. Use the 120-place daily case above; assert 90 deep history and 240 reply calls, no duplicate pending/reusable recent ranges, no zero-reply-only probes, recent priority and sampling rotation. Recover an older reply and an edit; show unsampled limits. |
| Service `limits_rate_floors_and_permission_changes_preserve_coverage` | Exercise 429, empty page with cursor, malformed terminal page, expired deadline, restricted/retention results and access/credential change during a held read. Restart during a rate delay. Assert exact floors, progress in another method, durable partial spans, no unauthorized publication, no false all-scope success or deletion. |
| Service `healthy_socket_and_exact_replay_do_not_duplicate_work` | Omit a self-DM from healthy live delivery with no gap. Live-first and API-first variants converge with real receipt/ack and one publication. A held stale page cannot undo a newer edit or explicit deletion. Reject deletion-shaped read rows; exact replays produce zero material revisions, publications, enqueues or model calls. Last accepted event time advances only on new durable live acceptance. |
| Mac `client_open_joins_background_sync_without_waiting`; Mac/browser `sources_sync_now_shows_coverage_separately` | Ready without waiting for Slack, no focus/reconnect/poll trigger. Exercise queued and joined, independent Recheck, persisted delay and successor, incomplete discovery, unreadable older history, last-event vs checked times, older-service/offline fallback, and #119 layout, keyboard focus and feedback. |

Run cases through normal service integration and Mac unit/browser targets; prove each new integration case runs once across shards. Preserve registration parity and existing live, known-gap, import, access and model-freshness regression checks. Test discovery alone is not evidence of execution.

A separate manual scan would compete for quota and split coverage. A fake transport gap would hide permitted content and invoke the wrong recovery rules. Exhaustive thread probing is costly and cannot establish completeness. Keep one catch-up, deliberate older-change sampling and explicit unsupported deletion recovery.

**Decisions at `spec.human_review`:** Record the interpretation of #121's “bounded manual resync”: **Sync now has one frozen target and at most one coalesced successor per binding, plus bounded slices, writer batches, request rate and concurrency. It has no separate per-click history window, total request budget or completion deadline.** This keeps established backlog from being dropped. Review `sync_now_burst_keeps_one_successor` as the acceptance test for that interpretation. Also review the explicit 120-place bootstrap and 72-hour costs, even when the first daily cycle overlaps, along with proof reuse, cursor recovery and publication fences. The approved positive-recovery scope and narrow Sources concept change require no separate prerequisite. If authoritative deletion recovery is required later, sequence a linked evidence/capability issue before adding a deletion path; do not expand #121 into live diagnosis or workspace experiments.

**Verification and stop:** Spec revision only. No implementation or tests ran; `pnpm verify` groups `static-unit`, `browser`, `integration`, `native-mac` and `packaging` are unrun. No Mac work was dispatched or reserved. Coordinate the local/native Mac window after foreground cutover and confirm the reservation before the next approval that would authorize Mac work. For implementation, use independent review and `pnpm verify` evidence by group tied to the candidate SHA. Record failed, blocked or unrun groups and corresponding normal CI evidence, including staged install/upgrade and packaging when selected. Use disposable synthetic fixtures only; do not use real Slack accounts, identifiers, data or settings, restart trial services, or enable product inference. Hold at a reviewed, green PR before merge. Stop now at the spec review gate.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Catch up on recent history through one durable queue**
  - [ ] **Task: Add shared target admission and coverage storage**
    - **Description**: Persist the per-binding queue, frozen target, single successor, proof intervals, retry state and daily due time using existing Jobs and receipts.
    - **Acceptance criteria**:
      - [ ] `sync_now_burst_keeps_one_successor` proves bounded admission, receipt replay, coalescing across restart and checkpoint-based handoff.
      - [ ] Only validated proofs seed checked history; deferred ranges and absolute due times survive restart.
    - **Dependencies**: None
  - [ ] **Task: Resume discovery and history in fair slices**
    - **Description**: Use positive membership discovery, the finite bootstrap, established history windows and durable continuations on shared rate gates.
    - **Acceptance criteria**:
      - [ ] Quiet 120-place fixtures assert 1,560 calls for the frozen 72-hour catch-up with overlap and 3,360 for an unproven seven-day upgrade bootstrap.
      - [ ] Late discovery, busy preferred places, cursor expiry and Retry-After prove independent progress and no false coverage or revocation.
    - **Dependencies**: Task: Add shared target admission and coverage storage
  - [ ] **Task: Publish only effective reconciled changes**
    - **Description**: Use the fenced common writer and track durable receipt time and first recovered insertions without introducing deletion writes.
    - **Acceptance criteria**:
      - [ ] Concurrent live and read delivery converges; stale pages cannot overwrite newer live state and exact replay adds no downstream or model work.
      - [ ] Existing live ack/deletion, known-gap and first-import behavior remains unchanged.
    - **Dependencies**: Task: Resume discovery and history in fair slices
- [ ] **Story: Revisit older changes without crowding out catch-up**
  - [ ] **Task: Schedule sampled edits and hinted replies**
    - **Description**: Select older buckets and eligible roots on the delayed daily cycle, share history evidence and enforce per-selection limits and deep pacing.
    - **Acceptance criteria**:
      - [ ] The older-change fixture pins first dispatch, request counts, no zero-reply-only probes or duplicate reads, and continued recent progress.
      - [ ] Recover the synthetic older reply and edit while exposing unsampled, restricted and unsupported deletion scope.
    - **Dependencies**: Task: Resume discovery and history in fair slices; Task: Publish only effective reconciled changes
- [ ] **Story: Start and understand sync in Sources**
  - [ ] **Task: Wire typed triggers and committed health**
    - **Description**: Connect startup and authenticated open, add receipt-backed Sync now, and project separate socket, event, checked and pending status.
    - **Acceptance criteria**:
      - [ ] Normal routes respond before Slack completes; queued/joined outcomes and unchanged Recheck are exercised.
      - [ ] SDK, catalog and OpenAPI match; last event and last checked history advance independently.
    - **Dependencies**: Task: Add shared target admission and coverage storage; Task: Schedule sampled edits and hinted replies
  - [ ] **Task: Extend the #119 Sources section**
    - **Description**: Add Sync now and independent coverage, limits and progress using existing design-system controls.
    - **Acceptance criteria**:
      - [ ] Mac and browser tests prove one open signal, action feedback, accessible focus, delayed/partial states and the #119 layout.
      - [ ] Polling starts no scans, and socket connection never implies complete API coverage.
    - **Dependencies**: Task: Wire typed triggers and committed health
- [ ] **Story: Document and verify the shipped scope**
  - [ ] **Task: Record coverage wording and implementation decisions**
    - **Description**: Land the approved Sources concept distinction and update agent notes with backlog cost, bounded trigger semantics, scheduling, evidence and limits.
    - **Acceptance criteria**:
      - [ ] The concept distinguishes socket, gap and measured coverage and states the deletion limitation.
      - [ ] The agent code map, job inventory, decision and coverage notes match the shipped paths.
    - **Dependencies**: Task: Extend the #119 Sources section
  - [ ] **Task: Verify normal entry points and hold for review**
    - **Description**: Check fixture discovery, shard parity and regression suites, obtain independent review, and collect verification without unreserved Mac dispatch.
    - **Acceptance criteria**:
      - [ ] New synthetic cases execute through normal service and Sources targets; existing regression suites pass.
      - [ ] Verification evidence identifies the candidate SHA, group outcomes, reasons for unrun checks and matching CI evidence. The PR remains held for review and green checks before merge.
    - **Dependencies**: Task: Record coverage wording and implementation decisions
