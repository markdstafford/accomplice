---
created: 2026-12-28
last_updated: 2026-12-28
status: approved
issue: 108
specced_by: autocatalyst
---
# Enhancement: Limit how many AI checks run each day

**Scope.** This fits in the existing AI sender, job waits, and Settings. It does not require a new job system or a change to check order, pricing, Usage, or upgrade compatibility.

- **What counts as local:** Built-in search does not count. A model server on this Mac that the owner adds as a provider does count. A model list, key validation, or subscription account look does not ask a model and does not count, even if the button says “Check connection” or “Try now.” A model test that follows does count.
- **Which day gets the check:** The send belongs to the day on which Accomplice saves permission to send it. The existing short-lived permit can be used across midnight; it is not counted again on the new day. Changing the time zone changes which saved start times fall in today's window, not the start times themselves.
- **What the field accepts:** The prototype's range is **1–999,999,999**, with no unlimited setting.
- **Where the example wording varies:** Use the actual local date and time if the reset isn't tomorrow at 12:00 AM. Use “About 1 conversation a day” or “Less than 1 conversation a day” as appropriate, and replace 7 with the owner's measured average when available. Use singular grammar for one waiting conversation and omit an unavailable count rather than saying zero. When none are waiting, show no count, as the page does today. The daily status describes the daily pause, not recovery from a provider stop. A raise only resumes work if it makes room.
- **Grouping maintenance:** The standalone evaluation command reports held cases and exits. It does not keep the installation locked until reset or create background jobs. A later invocation can ask again. Queued grouping checks in the service resume automatically like other checks.

## Parent feature

[Configure AI providers, profiles, and task routing](feature-ai-provider-configuration.md), with [per-check choices](enhancement-let-each-type-of-check-use-any-provider.md) and the current [AI Settings and provider stops](enhancement-make-ai-settings-one-page-and-show-when-a-provider-stops.md). Keep the existing model choices, setup and repair flows, and publication rules.

## What

Accomplice shares one daily limit across all providers. It starts at 1,000 checks and the owner can change it without restarting. One request to a model is one check, whether it answers or not, unless Accomplice knows it never left. At the limit, new checks wait without using an attempt. Work continues when there is room again, without the owner having to turn AI back on.

## Why

An overnight import made 17,596 calls before the provider stopped it (#88). The owner needs a ceiling they can set ahead of time and a way to tell a normal daily pause from a provider that needs attention.

## User stories

- The owner can set one limit during first run or later in Settings › AI and see roughly how many conversations it covers.
- The owner can see how much of today's allowance is used, when it resets, and how many conversations are waiting.
- The owner can tell why a check is waiting without mistaking the daily pause for a provider failure.
- The owner can leave work waiting through a restart or overnight and have it continue automatically, or raise the limit to let it continue sooner.

**Out of scope:** Prices, spending limits, estimated costs and Usage (#247); ordering or sharing places across connections (#88); 5-hour or weekly limits, reserved shares, and changes to provider backoff policy. `attention:evaluate` remains outside the limit. No settings upgrade flow, backfill, or compatibility branch.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
  First[First run: connect a provider] --> Model[Model choice and AI status]
  Model --> Limit[Daily limit]
  Settings[Settings AI: after model exceptions] --> Limit
  Toolbar[Toolbar warning: Open AI settings] --> Settings
  Limit --> Connected{Provider connected?}
  Connected -->|No, in Settings| Disabled[Show disabled field]
  Connected -->|Yes| Draft[Edit and preview estimate]
  Draft --> Commit{Blur or Enter}
  Commit -->|Invalid or unchanged| Restore[Show last saved number]
  Commit -->|Valid change| Save[Save with existing feedback]
```

In `apps/mac/src/ai/settings.tsx`, put **Daily limit** after the model exceptions and before **Providers**. In `apps/mac/src/onboarding/ai-step.tsx`, show it only after a provider is connected, after the model choice and “Nothing is sent until you turn on AI.” It does not enable AI, change a model, or advance onboarding. Reuse one field in both places. Extend `SettingsTextField` with help lines, children and Enter support, using the existing feedback slot and help styles. Associate help with the input for assistive technology. Add the states to the design lab and document the shared component; no new styles. Keep the settled prototype layout.

Accept digits alone or correctly grouped US thousands separators, with outer whitespace trimmed. Reject empty input, zero, negatives, fractions, letters, malformed grouping, and values over the maximum. On blur or Enter, invalid text quietly reverts to the last confirmed value. Unchanged input makes no request. While typing, a valid draft updates the estimate locally; an invalid draft leaves the estimate at the saved value. A valid change makes one versioned save even if Enter is followed by blur. Show “Saved” on success and the page's usual save-failure or conflict message on failure. Refresh the confirmed value on conflict; do not silently overwrite another change. Keep saved usage and limit status separate from the draft estimate.

| Where | Wording |
| --- | --- |
| Heading | Daily limit |
| Field | Checks per day |
| Below the field | About 140 conversations a day |
| Explanation | A check is one question Accomplice asks AI, such as whether a message needs your reply. A conversation takes about 7 on average. |
| AI on | 312 of 1,000 checks used today. Resets tomorrow at 12:00 AM. |
| Limit reached | AI reached today's limit. Waiting checks can continue tomorrow at 12:00 AM, or when you raise the limit. |
| Model section, limit not reached | AI is on. 1,250 conversations are waiting to be checked. |
| Model section, limit reached | AI is paused until the daily limit resets. 1,250 conversations are waiting to be checked. |
| Toolbar list | AI reached today's limit. It continues tomorrow at 12:00 AM. |
| Incomplete checks | Accomplice will try again after the daily limit resets or you raise it. |

Only Settings shows the field's used, reset, and reached lines, and only while AI is on. At the limit, the reached sentence **replaces** the used and reset lines, and the paused line **replaces** the running Model line. Use the existing distinct conversation count, not a new count of quota-held requests. Keep existing Off and provider copy. No Save button, unlimited option, suggestion, or banner. Use the toolbar's existing AI navigation and focus behavior.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/store/migrations/`, `packages/ai/src/schema/connections.ts`, `packages/ai/src/{connections,configuration}.ts`, and `apps/service/src/browse-preparation.ts` — save and validate the limit and recognize browse schema 49.
- `apps/service/src/{ai-jobs,ai-runtime,ai-send-ledger,ai-broker,ai-send-permits,ai-check-retry,ai-endpoint-health,database-worker}.ts` and the local-date helpers in `packages/views/src/grouping.ts` — add quota admission, blocking, and wake reconciliation. Keep quota policy in one small service module.
- `apps/service/src/{ai-writer,ai-http,ai-incomplete-checks}.ts` and `packages/contract/src/ai/index.ts` — extend existing replies and project daily waits from existing rows.
- `apps/service/src/grouping-maintenance.ts`, `packages/conversations/src/grouping/evaluation.ts`, and `packages/conversations/scripts/eval-grouping.ts` — stop the standalone run at the limit and report held cases separately.
- `apps/mac/src/ai/{settings.tsx,use-ai.ts,incomplete-checks.tsx}`, `apps/mac/src/onboarding/ai-step.tsx`, `apps/mac/src/shell/problems.ts` and its toolbar list, `packages/ui/src/components/settings.tsx`, and the Settings and first-run lab specimens — render, save, and show the daily wait.
- Update affected tests and `context-agent/wiki/{ai,code-map,design-system}.md`. Record the decision in `context-agent/decisions/ai-daily-limit.md`. Do not edit other `context-human/` documents.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Storage, calendar, and count

Use the SQLite writer and durable job waits from ADR-004 and ADR-009, the model dispatch boundary from ADR-006, and the authorized typed routes from ADR-005. Migration `0050` adds `daily_check_limit INTEGER NOT NULL DEFAULT 1000 CHECK (daily_check_limit BETWEEN 1 AND 999999999)` to `ai_language_settings`; keep its singleton and version. Use the normal migration metadata, no time or random value in the migration, and add 49 to `priorBrowseSchemas`. Do not change or reconstruct historical usage.

One function, `dailyCheckStatus(db, now)`, reads the saved limit and `ui.timeZone` via `viewTimeZone` (UTC when unset). It returns the day bounds, used count, limit, reached (`used >= limit`), and reset instant. Use the same injected wall clock for `begin`, retry eligibility, and wake reconciliation. Capture one `now` per decision. Extend the existing `nextLocalDay` approach with the start of the current date. Use the first real instant of each date: a 23- or 25-hour day has its actual length, a date that starts after midnight resets at its first valid time, and an entirely skipped date supplies no separate allowance. Do not add or subtract 24 hours to find a local date boundary.

`AiDispatchWriter.begin` saves the immutable start instant. Count starts in the current zone's half-open day window, including starts later than the new clock reading if the clock goes back within that window. If the clock moves back to a prior date, use that date's existing usage; moving forward again restores the later date's usage. Travel in either direction re-buckets the same saved instants under the new zone. A reply, timeout, restart, or permit use on another date does not restamp a send. `SendPermits` keeps its existing expiry, with no day or zone data on the grant and no cancellation on a date or zone change. This deliberately assigns the few grants in flight at a boundary to their admission day rather than adding a second accounting decision at send time.

Count `ai_usage` rows in the day range with a matching `ai_subscription_calls.id` and `handoff IS NOT 'not-sent'`. Possible, held, confirmed and indeterminate sends count, including a possible send with null handoff. Use `ai_usage_time_task` to drive the time range, filter `task <> 'embedding'` from that index before joining, and look up send rows by primary key. Verify with `EXPLAIN QUERY PLAN`. The work per count is bounded by the current day's usage entries, including cheap index visits to local search entries, with ledger lookups only for non-embedding candidates. No scan of older days, new index, or stored quota counter. Read both sides of the existing ledger; local search and older rows without send evidence cannot take places. A crash after admission and before transport counts unless later evidence proves `not-sent`.

#### Admission and waiting paths

```mermaid
sequenceDiagram
  participant J as Job or maintenance
  participant W as Dispatch writer
  participant D as SQLite
  participant P as Provider
  J->>W: begin with observed target
  W->>D: Check existing guards, then daily usage in writer transaction
  alt No room
    W-->>J: ai-daily-limit; no admission
  else Room
    W->>D: Reserve and save send plus usage under one ID
    W-->>J: Committed send grant
    J->>P: Use the existing one-use permit and send
  end
```

In `begin`, check the limit after authority, freshness, route, provider, input, capacity, key and size gates and a read-only check that a probe is current and due. Check **before** `beginProbe`, `reserve`, `openSend`, and `startCall`. This is the only quota debit. Stamp `startCall` with `workNow`. Two providers cannot take the same last place. A read-only preflight using the same function may skip destination queue entry and adapter preparation when full, after any other wait already known to preflight. It grants nothing. Do not move the authoritative gate into `dispatchBlock`. Recheck all original conditions on wake.

`ai-daily-limit` is the only new job block reason. Parking uses the existing non-spending blocked disposition, not failure, `defer`, or `ai-failed-input:`. **Daily wake** below means the common reconciliation described later; normal continuations still check their original eligibility.

| Path | Counts? | Refusal, wait, and continuation |
| --- | --- | --- |
| Grouping pair, split, and cut recheck | Yes, each | `begin`; job parks on `ai-daily-limit`; daily wake. |
| Details/properties, summary, and outcome evidence | Yes, each | `begin`; same job wait and daily wake. |
| Topic assignment | Yes | `begin`; same job wait and daily wake, including ownerless work. |
| New requests, answered requests, and attention rules | Yes, each | `begin`; same job wait and daily wake, in either existing lane. |
| Invalid-output repair, inline or resumed | Yes | `begin`; keep saved repair mode and basis; daily wake resumes the repair, not the initial prompt. |
| Unanswered recovery, prompt retry and every later saved phase; provider retry and `next-day` retry mode | Yes, each new request | Drain releases none while full. A released retry refused at `begin` drops its batch slot, keeps its due time, phase and mode, and parks on the daily reason. Daily wake restores normal due and batch admission. The retry mode named `next-day` keeps its own schedule. |
| Scheduled API endpoint model test | Yes | `begin` before `beginProbe`; park without changing saved state, generation or next-check time. Daily wake runs it once if still current and due. |
| Timeout diagnostic model test | Yes | Same gate; keep the diagnostic pending and its dependent retry waiting. Daily wake runs it once if still current and due. The limit never makes the diagnostic `interrupted`. |
| Subscription recovery trial | Yes, the real check | `begin` before `reserve` takes the trial. Keep it available while full. Daily wake and the retry drain use the existing one-trial gate. An account look takes no place. |
| Standalone grouping maintenance, including a repair | Yes | Same `begin` against the installed database. On the first daily refusal, return `held_daily_limit` for that case and remaining unprocessed inputs, preserving order and earlier results. Report held separately and exclude those cases from failure and scoring. Release the lock on exit; a later invocation checks the budget again. |
| Try now / Check connection, explicit endpoint test route, model-list refresh, connect or replace key, account look or sign-in | No for metadata/authentication; yes for any resulting model probe or real trial | `checkProvider` lists models and subscription inspection looks at the account. Keep those paths available and preserve existing owner-action and backoff rules. A resulting model send follows its row above. The daily limit does not retime or repeatedly schedule a provider check. |
| Built-in local search; hand-run `attention:evaluate` | No | No quota gate, daily wait, or quota wake. |

`#runProbe` passes `ai-daily-limit` through to both handlers before their fallback paths. Retry drains still reconcile interrupted sends and clean up batch bookkeeping when full, but release no rows or schedule retries just to check quota. Keep scheduling genuinely active work. If a released retry loses the last place, clear its batch and restore `waiting` without changing its deadline, phase, or mode. On wake, if it needs a batch, it parks on its normal input reason. Make the drain see the carrier after re-parking using the existing due wake and wake fence, even if the first drain ran before the job. An inline repair retains its repair mode. A job parked for another reason does not hold up a batch.

#### Lowering the limit

A lower limit governs new sends as soon as the write commits. Saving the limit uses today's configuration save and its permit withdrawal, unchanged. A withdrawn permit already marks its send `not-sent`, which gives the place back. A send whose permission is on its way back during the save may still leave; permits last 10 seconds, so at most a few can. A model test withdrawn this way behaves as it does after any other AI settings save. Add no machinery to restore it.

#### Wakes and overlapping waits

Use one reconciliation function for startup, reset, a raised limit, `ui.timeZone` changes, AI being turned back on, and a counted send becoming `not-sent`. For a write-caused transition, run it in the writer transaction that establishes readiness. When the enabled budget opens, call `jobs.unblock(tx, 'ai-daily-limit')` and `retries.wakeAll(tx)`. For closure evidence, detect the first actual transition to `not-sent` for a send within today's window, including an indeterminate send corrected later. Wake on full-to-room, not every settlement. A raise that leaves `used >= limit` does not wake quota-held work. Keep the reason-specific wake sequence so a job still parking cannot miss the transition.

Use **one in-process timer owned by the database worker**, not a saved job. Arm it after commit while quota is full or work is held. Use the earlier of the next reset and a 30-second wall-clock recheck. Short checks compare the date/window first; if unchanged they do not recount, write rows, or wake jobs. On delivery, including after sleep, take a fresh wall-clock reading and reconcile if the window changed. Cancel the timer when no longer needed or at shutdown. Reconcile and rearm at startup after send-ledger recovery; the timer itself does not survive a stopped service. Reconcile immediately on a saved zone change from the existing configuration callback. Use injectable clock and timer events in tests. There is no per-job or per-provider timer and no new client poll. A late timer can delay held work, but `begin` derives the day from the clock and cannot admit against a stale allowance.

- **Daily limit ends first:** A provider-held job keeps its provider wait. A due API probe held only by the limit can send once; only normal provider recovery releases the provider's work. A pending timeout diagnostic is not a completed test. A stopped subscription still needs its account recovery and existing trial gate.
- **Provider stop ends first:** On normal recovery, eligible work meets the daily gate and waits without using an attempt or trial. An API recovery that itself needs a model probe cannot end until there is room for that probe; metadata-only repair can still succeed. A subscription look can make a trial eligible, not spend it. Neither recovery changes another provider's wait or retry time.
- **Large backlog:** A raise that frees 100 places wakes the existing reason once, including all 10,000 held jobs, plus coalesced retry drains. No new rows per held job and no advance allocation. At most 100 additional sends can be admitted before the allowance fills again, absent returned places. Remaining claims re-park without an attempt and skip provider preparation once preflight sees the full budget. Bulk wake and re-parking work is proportional to the held backlog. Keep existing order, concurrency, and connection throttles.

#### Reads, estimate, and incomplete status

Extend `GET /v1/ai/configuration` and the successful response from `PATCH /v1/ai/configuration` with `dailyCheckLimit`. PATCH accepts that optional integer alongside `expectedVersion` and other optional edits; omission means unchanged. Validate the range in the contract and writer before any part of an edit applies. Malformed input uses `invalid_request` (400), a stale version uses `ai_edit_conflict` (409), and existing authorization and storage errors are unchanged. First run reads the limit from its existing configuration read and uses the same save. No new route or access scope.

Extend `GET /v1/ai/connections`, with or without `detail=settings`, with a committed `dailyLimit` snapshot: `enabled`, `used`, `limit`, `reached`, `resetAtMs`, `localDate`, `timeZone`, and `checksPerConversation`. Keep the snapshot if optional waiting counts fail; a failed quota read is not a successful zero-count read. Use the snapshot and its zone in Settings and the toolbar, and carry it beside the connection items in the shared cache. Refresh after save and keep the existing cadence (normally 5 seconds in Settings, 30 seconds in the toolbar). An older read must not overwrite the post-save snapshot. Configuration owns the confirmed field value; draft text does not drive pause status.

Use 7 checks per conversation until 50 distinct conversations have a successful details check in the previous seven elapsed days. Then divide counted sends in that window by the number of distinct conversations with a successful details send in the same window. Use the same send evidence and inclusion rule. For the denominator, join successful `conversation-properties` usage to its `conversations.conversation-properties` job by `job_id` and use the address in the job key. Count repeated successes for the same address once and skip missing attribution. Compute at startup and at most once per hour thereafter on a coalesced background committed read, not in admission or a polling read. Serve the last completed estimate, using 7 before the first result or if history is insufficient. Recompute against the corrected window on the next refresh after a clock change. Use the unrounded average to compute capacity; display the average and conversation estimate to two significant figures, using the small-number wording above. Typing runs no query.

In `countWaiting` and `readIncompleteChecks`, include an `inline`, `waiting` or `released` retry row while its attached job is blocked on `ai-daily-limit`, even if a new message has given that job a newer trigger. The conversation still waits. A row whose trigger no longer matches describes an earlier question, so show the `daily-limit` reason rather than its old failure, and count it for the conversation but no provider. Use existing authorization, ownerless proof, deduplication and pagination. The first unsent check has no failure: map its placeholder `attempts-used-up` to a `daily-limit` display reason and render just the approved sentence. Add a `daily-limit` condition; a repair or retry keeps its original reason and shows the approved sentence as its next step when the daily limit is the binding wait. Include due retries held out of the drain even if their job still has its ordinary input-wait reason. Never label built-in search or terminal work quota-held.

Storage, review, setup/Off, and real provider stops take precedence in Incomplete checks. A retry deadline later than reset takes precedence over the quota; a retry due by reset can show the limit even before its own due time. A dependent retry waiting on a diagnostic shows the daily reason only if the diagnostic itself is quota-held and no higher-priority wait applies. Use the current selected connection and quota status, not a stale failure or block reason. Keep the distinct conversation count inside `detail=settings` and preserve the meaning of per-provider waiting counts.

In `problems.ts`, create a separate non-urgent, non-owner-action AI problem keyed `ai-daily-limit:<YYYY-MM-DD>`. Show it only from an AI-on snapshot with `reached: true`. Give it a visible slot even if the provider list is truncated; it does not consume a provider slot. `hasEnded` ends it on a good read showing room or a different local date. AI Off hides it; a failed read does not end it. Recognize its key in `savedKey`, keep other dismissal behavior unchanged, and exclude it from banner text and urgent counts.

#### Safety, observability, and tradeoffs

Keep owner authorization, action receipts, model input guards and publication fences. No prompts, credentials, or conversation titles go into new status or logs. Use existing job outcomes and quota transition logs with counts and reset time only. Do not log every held job, add alerts, or record a daily hold as a provider failure.

A separate counter would need recovery, timezone re-bucketing, and not-sent corrections. Per-provider counters or a gate in `dispatchBlock` miss the shared limit or paths that bypass that hook. A broad wake avoids advance allocation that changes ordering or strands work behind another stop. The risks to verify are index work under import load, a drain racing with a carrier's park, and a held probe falling into its ordinary timeout or interruption branch.

#### Verification

Use forced clocks and synchronization events, never sleeps. Use fabricated data, fake providers, and an in-process writer with file-backed restart fixtures. Do not start an installed or live service or make real AI calls. Prefer unit and in-process tests. Keep integration in CI's existing 600-second shards without raising limits. Search existing tests for affected copy and reply shapes.

- Assert exact provider calls, committed rows and used counts: one last place shared by two providers produces one send and one wait; restart while full produces no sends; a raise by one produces one more. Compare a no-answer request, a crash after commit before transport, and `not-sent` evidence, including an indeterminate send corrected later. Only proof of no send returns a place and wakes work. Lower the limit with a send already in flight and assert that its result still settles.
- Cover every language step and table path, including every saved retry phase, repair, a subscription recovery trial, grouping maintenance and excluded paths. For ordinary refusal before `beginProbe`, prove no probe state or time is used and exactly one still-due test sends after a raise. Cover provider-stop and quota overlap in both orders for API key and subscription. At least seven checks on one connection, including due retries, finish after reset. Include a wake landing before final park and a retry drain running before the carrier re-parks.
- Assert day bounds and exact counts for 23-hour and 25-hour days, missing midnight, skipped date, travel and clock changes in both directions, and shutdown or sleep across the reset. A permit granted just before midnight and used just after remains charged once to its saved start day; a fresh `begin` uses the new window even with timer delivery held. Verify no recurring job rows or quota writes on unchanged timer ticks.
- Test the estimate at 49 and 50 conversations, duplicate addresses, exclusions, expired history, and small limits. Test every wording row and stated exception, singular, unavailable counts, a reset formatted in a zone different from the Mac's, valid separated and unseparated input, invalid input classes, nine-digit boundary, Enter and blur, failed/conflicting save, AI Off, no connection, and first run. Verify toolbar navigation, no daily banner alongside an urgent problem, and end/reset behavior.
- With fake data record `begin` timing and query plan with 20,000 usage rows today including local search; Settings read timing with 6,000 held checks; and writer time, claims, preparation count and grants after a raise by 100 with 10,000 held. Compare with main on the same machine. Check that historical rows do not enlarge the hot scan, the estimate adds no aggregate work to the five-second read, and the wake does not admit above the raised ceiling. Investigate regressions. Run applicable `pnpm verify` groups and report passed and unrun groups separately; CI runs integration.

## Task list

*(Added by task decomposition stage)*

- [x] **Story: Share one daily allowance across providers**
  - [x] **Task: Save the limit and calculate the local-day count**
    - **Description**: Add migration 0050, the versioned configuration field, and the shared calendar and ledger query.
    - **Acceptance criteria**:
      - [x] The default is 1,000; only integers from 1 through 999,999,999 save; omissions and refused or conflicting edits leave the value unchanged.
      - [x] Forced-clock tests prove the calendar cases and the query uses the day-range index and send primary key without counting local search.
    - **Dependencies**: None
  - [x] **Task: Admit every model send at the writer**
    - **Description**: Gate `begin` before probe and reservation side effects and charge the saved start day.
    - **Acceptance criteria**:
      - [x] Two destinations racing for the last place produce one grant; refusal produces no usage row, trial, or attempt.
      - [x] No answer and uncertain sends still count after restart. A grant crossing midnight is not recounted, and a lowered limit does not cancel an already sent result.
      - [x] A send marked `not-sent` gives its place back.
    - **Dependencies**: Save the limit and calculate the local-day count
- [x] **Story: Keep waiting work and let it continue**
  - [x] **Task: Reconcile the daily wake in the writer**
    - **Description**: Connect the common wake to saves, closure evidence, startup, AI-on, zone writes and the in-process timer.
    - **Acceptance criteria**:
      - [x] Restart, sleep, a clock or zone change, and a raise reconcile from saved rows without premature admission or a lost park/wake race.
      - [x] Unchanged timer ticks create no recurring job or quota writes. Only room triggers the daily reason and retry-drain wake.
    - **Dependencies**: Admit every model send at the writer
  - [x] **Task: Preserve check, retry, and probe obligations**
    - **Description**: Pass the daily block through jobs and both probes, keep retries out of batches while full, preserve saved phase, mode and due time, and cover subscription recovery.
    - **Acceptance criteria**:
      - [x] At least seven held checks on one connection, including due retries, finish after reset; a later or unrelated wait cannot strand the batch.
      - [x] Both probe kinds park without repeated attempts or health or timing changes. API-key and subscription overlap passes in either recovery order.
    - **Dependencies**: Reconcile the daily wake in the writer
  - [x] **Task: Report held grouping maintenance cases**
    - **Description**: Stop at the first refused ask or repair and carry the held result through evaluation reporting.
    - **Acceptance criteria**:
      - [x] Held and unprocessed cases preserve position and report separately from failures, with no further requests; a later invocation with room can ask.
    - **Dependencies**: Admit every model send at the writer
- [x] **Story: Show and edit the limit without misreporting provider health**
  - [x] **Task: Publish quota status, estimate, and waiting reads**
    - **Description**: Extend existing replies, project held rows, and compute the cached estimate away from polling reads.
    - **Acceptance criteria**:
      - [x] Both connection reads expose the same quota snapshot and Settings counts an authorized quota-held first-time conversation once.
      - [x] First-time and retry rows preserve wording inputs and precedence; the history threshold and estimate are deterministic under a forced clock.
    - **Dependencies**: Preserve check, retry, and probe obligations
  - [x] **Task: Add the shared field to Settings and first run**
    - **Description**: Extend `SettingsTextField`, its lab specimens and documentation. Wire the field through the existing save, feedback and refresh behavior.
    - **Acceptance criteria**:
      - [x] Valid edits save on blur or Enter exactly once; invalid input reverts silently; a failed save uses existing feedback and typing sends no request.
      - [x] Placement, disabled state, estimates, wording and status visibility match the design. The paused Model line replaces the running line.
    - **Dependencies**: Publish quota status, estimate, and waiting reads
  - [x] **Task: Show the daily pause in the toolbar and Incomplete checks**
    - **Description**: Add the non-urgent toolbar problem and render the incomplete condition without inventing a failure.
    - **Acceptance criteria**:
      - [x] The toolbar opens Settings › AI, lists the daily pause with other stops, never adds a daily banner, and handles recovery, failed reads and AI Off as specified.
      - [x] A first-time held check shows only the approved sentence; a retry keeps its reason and shows that sentence only when the daily limit is the binding wait.
    - **Dependencies**: Publish quota status, estimate, and waiting reads
- [x] **Story: Verify the change for review and delivery**
  - [x] **Task: Measure the backlog and record verification**
    - **Description**: Run the forced-clock matrix, collect the three manual measurements on fake data, and update the agent wiki and decision in the same change.
    - **Acceptance criteria**:
      - [x] Fake-provider totals and file-backed restart tests match the matrix; the measured query plan and backlog work are recorded.
      - [x] The code map and AI wiki locate the count, boundaries, and wakes; the design system documents the field; verification distinguishes passed checks from checks not run.
    - **Dependencies**: Preserve check, retry, and probe obligations; Report held grouping maintenance cases; Add the shared field to Settings and first run; Show the daily pause in the toolbar and Incomplete checks
