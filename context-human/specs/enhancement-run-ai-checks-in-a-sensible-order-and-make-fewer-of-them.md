---
created: 2026-12-28
last_updated: 2026-12-28
status: complete
issue: 88
specced_by: autocatalyst
---
# Enhancement: Run AI checks in a sensible order, and make fewer of them

**Scope gate for #88:** Extend the existing Jobs worker and grouping writer. If the work requires a general job system or a change to how grouping decides, stop and bring it back to the owner for spec review. Land this before enabling AI on the retained import.

| Where | Owner-visible wording | When |
| --- | --- | --- |
| Settings › AI › Model | Accomplice groups messages into conversations before checking them. | One sentence below the existing count, only when AI is on and the count includes a conversation currently held for grouping. |
| Incomplete checks | Summary and details | Replaces the separate Details and Summary labels. |
| Usage by task | Conversation properties | Keep the existing label for the surviving task; historical Conversation summary entries keep their label. |
| Daily limit estimate | At about 6 checks per conversation | Existing estimate before sufficient measurements; preserve rounding and singular/plural rules. |
| Incomplete checks | This conversation is too long for the current model. | Existing wording, including for a Claude subscription's explicit length rejection. |

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md), as updated by [per-check choices](enhancement-let-each-type-of-check-use-any-provider.md), [AI Settings](enhancement-make-ai-settings-one-page-and-show-when-a-provider-stops.md), and the [daily limit](enhancement-limit-how-many-ai-checks-run-each-day.md). The change affects [generated properties](feature-generated-conversation-properties.md), [grouping](feature-conversation-grouping-by-outcome.md), and [lifecycle](feature-conversation-lifecycle.md) on [durable Jobs](feature-change-log-durable-jobs-worker.md).

## What

After an import, Accomplice finishes available checks on newer conversations before starting older ones. Live messages go ahead of imported work. Checks give grouping time to finish, find asks before summarizing when both can proceed, and get summary and details in one request. On a Claude subscription, asks and attention accept larger inputs. Conversations that still do not fit show under Incomplete checks.

## Why

The current backlog leaves many conversations partly checked. Checking before grouping can pay twice for a conversation that joins or splits. Fewer requests and better ordering use more of the daily allowance on results the owner can read now.

## User stories

- The owner can read checked recent conversations without waiting for the whole import.
- The owner can get checks on live messages ahead of the backlog and keep getting results from a healthy provider when another stalls.
- The owner can make one model choice for summary and details and see those fields update together.
- The owner can see that grouping is holding some conversations and distinguish that from a conversation that is too long.

**Out of scope:** Changes to which conversations get AI, how grouping decides, or ask quality; daily limit policy (#108), prices or spending, 5-hour and weekly limits, sending only what changed (#111), structured output for other API providers, compatibility for old AI results, and a load harness.

**Build order:** One PR, two review groups. Finish all of Group 1 and pass its checks before starting Group 2. Group 1 must work without Group 2. Ordering schema belongs to Group 2 even though the final PR uses one migration, 0051. This task list does not authorize implementation.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
  S[Settings: AI] --> M[Existing Model choice and AI switch]
  M --> G{AI on and count includes a grouping hold?}
  G -->|Yes| Y[Existing count and one grouping sentence]
  G -->|No| N[Existing status without the sentence]
  S --> I[Incomplete checks: combined row or existing too-long state]
```

Keep the existing **Summaries and outcomes** choice, the surviving model, and the six output slots with their current pending, stale, and withdrawn states. Add grouping waits to the existing Model count, once per readable conversation across all steps and reasons. They are not failures. Show the sentence only for an actual grouping wait, not a bypassed one. Reuse existing Settings components and accessibility behavior. No new styles, progress bar, countdown, fetch, or polling.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/conversations/src/generated/{definitions,recipe,jobs}.ts`, `packages/ai/src/tasks.ts`, `apps/service/src/database-worker.ts` — combined recipe, producer, and route.
- `packages/conversations/src/judge/prompt.ts`, `packages/conversations/src/grouping/{writer,evaluation}.ts`, Slack intake and conversation projection — smaller answers, channel facts, and live rank. Reuse the existing grouping vector publication hook.
- `packages/lifecycle/src/{first-evidence-gate,outcome-job,lifecycle,status,projection}.ts` — outcome dependency and reason removal.
- `packages/jobs/src/{queue,worker,destinations}.ts` and `apps/service/src/{ai-jobs,ai-runtime,ai-check-retry,ai-incomplete-checks,ai-daily-limit}.ts` — AI-only admission order, waits, and count. Wire existing asks, attention, and topics producers.
- `apps/service/src/{ai-adapters,claude-inspect}.ts` and the Claude completion boundary — size and length rejection. Keep changes narrow around #243, including `packages/ai/src/{claude,configuration}.ts` and generated OpenAPI; no sign-in or rejection refactor.
- `packages/contract/src/{ai/index,conversations}.ts`, generated OpenAPI, and Mac AI Settings and Incomplete checks — active steps, provenance and explanation, waiting count.
- `packages/store/migrations/0051_*.sql`, schema metadata, and `apps/service/src/browse-preparation.ts` — narrow cleanup, then ordering state. `packages/conversations/scripts/eval-grouping.ts` and `apps/service/src/grouping-maintenance.ts` — comparison.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

Keep SQLite, typed REST, the guarded Jobs writer, the broker, and the design system ([ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), [ADR-006](../adrs/adr-006-ai-provider-configuration.md), [ADR-007](../adrs/adr-007-local-embeddings.md), [ADR-009](../adrs/adr-009-background-work.md), [ADR-014](../adrs/adr-014-design-system-enforcement.md)). At `e5311af`, `worker.ts:423–469` scans candidates and applies uncapped aging; `destinations.ts:47–84` grants in arrival order. `grouping/writer.ts:238–261,274–302,348–383` has a restart seed, dirty refresh, and background judges. `generated/jobs.ts:174–217` registers two normal-priority steps; `ai-runtime.ts:128,364` wakes daily and AI-off work. `ai-incomplete-checks.ts:149–200` does not yet count grouping holds.

#### Group 1: Fewer and smaller checks

**One generated batch.** Keep `details`, task `conversation-properties`, and job key prefix `conversations.conversation-properties:`. Retire the active `summary` step, separate recipe, job and route, not the summary property. Keep historical `conversation-summary` provenance and Usage. Keep details' saved choice or inheritance and existing outcome routing; do not copy a summary override. Use one versioned prompt for `title`, `summary`, `state`, `mover`, `outcome` (the aim), and `progress`. Keep meanings, references, and explicit empty values. Pack once using a 24 KiB estimated request budget including an 8,192 answer allowance in existing estimator and provider units. Include schema, framing, and repair suffix; test early/recent selection and omission markers. One invalid field rejects the entire batch, keeps authorized prior values, and uses existing bounded repair. Publish the six together. Accept `conversation-properties` as summary provenance and regenerate OpenAPI. Keep the measured estimate's key, task, and threshold; change only the cold estimate from 7 to 6.

**Outcome follows the current aim.** Replace the first-only elapsed timer with a dependency on the combined batch for the current address and input revision, on every change that affects both. Wait for a current publication or proven no-op, not a stale result. Compare the trimmed aim and release or coalesce the pending outcome in the same write. A summary-only change with unchanged aim and evidence queues nothing; a change only to outcome evidence can use the current aim if no matching combined batch is pending. Preserve the dependency through debounce, running work, transient capacity waits, AI off, and the daily hold. If details is unconfigured, terminal, provider-stopped, or waiting for a scheduled provider retry, use the last permitted aim or no aim. A subsequently changed aim or new evidence after a send can require a correction; an identical aim cannot. Keep existing access, original-message, and freshness checks. Wake from current producer/readiness events. This does not depend on new scheduling.

**Smaller answers.** Remove join `reason`, split part `outcome` including rechecks, and outcome evidence `reason` from prompts, schemas, and new writes. Remove the outcome explanation's `reason` from the contract and OpenAPI; keep witnesses, evidence version, and verdict. Leave topic reasons alone. Strip only those exact obsolete keys at their former locations if echoed in new answers; still reject other extra fields and invalid citations. Do not change candidate inputs, offered IDs, citation rules, thresholds, or application of decisions. Do not add a citation hint in this comparison. Distinguish citation-validation failure from invalid shape internally without changing retry or owner-visible behavior.

**Claude subscription length.** Raise 65,536 to an inclusive 262,144 bytes for all subscription models. Measure the same UTF-8 prompt, schema, actual repair suffix, 4,096 framing bytes, and answer allowance before the permit and at send. Retain narrower recipe budgets and any existing smaller comparable limit. This byte guard is not a token guarantee: a 200,000-token model can reject a locally admitted request. The estimate of about 300 rather than 70 messages depends on their size. Only explicit trusted provider length errors map to the existing `input-too-long` state, not generated text or ambiguous errors. Keep delivery accounting, and do not stop the provider on length. API-key providers are unchanged.

Reconsider pre-transition `input-too-long` stops once via the existing retry writer, only when the saved destination is a Claude subscription and the current route and authority still match. Select from saved metadata; do not prepare Claude or guess old sizes for selection. Advance the one-time marker transactionally, in bounded pages. Rebuild current input through the carrier. Requests still too long stop again; retired carriers, API-key stops, and new stops are not released by this transition.

**Narrow transition.** In deterministic 0051 retire obsolete summary jobs and remove active summary retry and route rows before registering recipes. Preserve history and provenance; add 50 to `priorBrowseSchemas`. No stored-result rewrite, old timer conversion, or refresh sweep. The retained import has no old AI results. Old reason-bearing outcome evidence would not pass the new strict read shape and is outside the supported rollout; use a clean temporary installation for evaluation. Let normal Jobs handling retire an unregistered timer. Ordinary producers, not migration, encounter changed recipe identities.

#### Group 2: Newest ready work first

**One internal order.** A new live message is a first accepted live create, not import, catch-up replay, duplicate, edit, reaction, or vector publication. Save the committed arrival order and trigger. Keep the trigger through coalescing until affected work finishes or retires. A join takes the latest qualifying member trigger; a split gives live rank only to the row containing the trigger. Rank live work ahead of backlog, newest live arrival first; then use the latest `source_messages.source_time_ms` among current readable, nondeleted messages, descending. Unknown time sorts last; use address for a stable tie.

Within a conversation, choose needed grouping, find asks and eligible reply checks, attention rules, combined details, outcome, then topics. Due time and job ID break remaining ties. Keep attention's dependency on asks. A finding-asks check in ordinary debounce gets its turn before summary for the same input, but a disabled, terminal, or provider-held check does not delay an unrelated ready check. Grouping borrows the highest rank of the conversations it actually holds. Ready checks on newer settled conversations beat grouping for older channels. Older conversations get their turn when newer work is finished or cannot proceed; if new work alone spends the whole daily allowance, the oldest work waits.

**Preserve competition with other jobs.** For each existing lane, find the strongest *legacy* arbitration tuple (class, base priority and accrued due age as used by the existing score, with its current ties) among AI jobs ready for that lane. This is the tuple of the AI candidate that would win under the old ordering, not the newly chosen conversation's age. Use it against the ordinary head and preserve existing replay reservations. If AI wins the place, take the highest-ranked ready AI job eligible for that lane. A ready live check thus takes the AI place ahead of any aged AI backlog without weakening AI's claim on the shared lane. Blocked work contributes no age to that comparison. Keep ordinary ordering, aging, and lane limits; do not borrow a lane the selected job cannot use.

Use the same AI order for shared admission, connection sends, and release of eligible due retries. Keep retry deadlines and slot limits. Unsendable checks stay on existing Jobs rows, not in an admitted FIFO. For opted-in work, use a non-waiting reservation on the existing destination limiter before taking shared admission. Release on a lost race, no-op, changed route, park, abort, or timeout; keep preparation bounded by connection capacity and provider I/O off running slots as today. Recheck rank among ready contenders, grouping, authority, route, and capacity before handing off a send; never interrupt one already handed off. A wait or lost reservation spends no attempt or daily place. `begin` remains the final daily gate and `DailyChecks.reconcile` the only daily wake. Newest-first applies after enable, reset, or a limit raise, regardless of row wake order.

**Channel settlement.** A channel is `(source, conversation_units.place_id)`. A check waits on every current readable member channel. A channel is settled when grouping has covered its current input and no relevant work remains. Use existing dirty units, grouping work/cursors, and pending, running, or resumable Jobs and retry records for seed, scope, refresh, discover, reference removal, and judges. Account for the full scope until it narrows or drains; use bounded place pages with newer required places first. Commit coverage and follow-up work with the writer's changes. A clock bypass does not make a channel settled.

| Case | Channel fact |
| --- | --- |
| Rejected split stays dirty | Dirty without an actual carrier or continuation is not outstanding work. |
| Unusable answer | Only a real repair or retry still counts; a terminal answer holds nothing. |
| Seed runs after restart | Preserve covered input and unfinished cursors. The routine seed over unchanged, covered input does not reopen a settled channel. A real input or grouping configuration change can reopen it. |
| Join queues a split | Add the split obligation in the same commit that clears the join, before admitting checks. |
| New message after a finished outcome | Intake marks the affected channel unsettled with the new work; a required recheck replaces that obligation before the writer can clear it. |
| Pair crosses channels | Count it on both sides until resolved. A split/recheck counts on its current member channels. |
| Vector pending | Keep it distinct from local work and judges; apply the serving-model and vector clock rules below. |

**Compute the hold with one front clock and two installation clocks.** A *cohort* is the current checks for one conversation, not every conversation in a channel. Use the same grouping predicate at candidate selection and immediately before send. It reads current channel facts and the clock values; do not save a separate hold verdict or run a restore pass. Park before preparation, shared admission, attempt, or daily spend. Grouping never depends on the checks it holds.

- **Front time:** Pick the highest-ranked conversation with a due check that waits only for grouping, ignoring momentary slot contention. Charge that conversation alone. At 15 accumulated minutes its current cohort can proceed even if grouping has not settled. A newer live message can take the front but still waits on its channels. Save elapsed time on preemption and resume later; coalescing does not restart it. A join keeps the larger time; a split gives it only to the row that keeps the address. Front release expires with the current cohort, not with a later independent input. It does not release other conversations in the channel.
- **Grouping-answer clock:** Count installation-wide active time without a usable saved grouping answer, only while the front waits for judge work. At 15 minutes, judge work no longer holds any check. A usable committed answer, including a valid no-change result, resets it; switching grouping provider or model also resets it. Starting a request, a timeout, and an unusable answer do not reset it.
- **Vector clock:** Count installation-wide active time without a vector publication needed by grouping, only while the front waits for that work. At 15 minutes, vector work no longer holds any check. A needed serving vector published through the existing hook resets it; download progress and unrelated vectors do not. If the front waits on both kinds, both clocks can run. Other outstanding work still holds a check unless its own cohort is released.

All three clocks count only enabled, awake service time with daily room and a front check otherwise able to proceed. Save on changes and checkpoint once per minute while charging; a restart may lose up to one minute but does not charge downtime. Use one worker timer. Time behind the front never counts toward a conversation's grace. A progressing judge/vector backlog does not get released merely because it is old. The two installation clocks do not distinguish items: if one retry, vector, or local step is stuck while work of the same kind elsewhere progresses, the per-conversation front limit still applies and other conversations can remain parked. There is no per-item clock or wall-clock bound for the whole channel.

Recompute readiness using existing scheduling wakes on clock thresholds and committed grouping/readiness changes. When progress resets a clock, the same predicate holds unsent checks again if needed; already-started sends are not interrupted. Bypassed grouping loses the released cohort's rank. It can still run under ordinary limits, at another waiting conversation's rank if one still needs it, or as background work. No extra probes, retries, or rechecks on a clock change; actual new inputs or topology changes still invalidate results normally.

| When grouping cannot proceed | Do other checks wait? | What changes it? |
| --- | --- | --- |
| AI off or daily limit reached | No sends; clocks pause. | Enable or `DailyChecks.reconcile` restores eligible work. |
| No grouping model or its provider is stopped | Those judges hold nothing; other outstanding work still counts. | Model setup or provider readiness. |
| Provider unresponsive but not stopped | Judge work stops holding at the installation limit or for a front-released cohort. | Usable saved judgment or changed grouping choice. |
| Unusable answer | Terminal answer holds nothing. An active repair, a released retry, or a retry due in less than 15 minutes is pending work subject to the same clocks. | Existing repair or retry; don't rerun a terminal basis just to settle a channel. |
| No serving search model or pending vector | Without a serving model, vector-only work holds nothing. With one, use the vector clock or front limit. | Serving readiness and needed vector publication. |

**Keep three kinds of ordering records.** Group 2 adds only: (1) a row per conversation with live trigger, latest message time, accumulated front time, and the current cohort to which that time or release applies; (2) a row per channel with covered input frontier and outstanding local, judge, and vector facts needed to answer settlement; (3) one installation row with the front address and the two clocks. Derive limits from elapsed time rather than storing stall flags. Reuse existing Jobs/retry state, membership indexes, and producer events to update channel facts. No cause keys, generation-keyed stall records, reverse cause indexes, or oldest-turn counter. Place this schema in Group 2's part of deterministic 0051.

For Settings, union effective grouping waits into the existing typed count under the same viewer/source/visibility fence, deduplicate by address, and return the sentence boolean from the same snapshot. No new endpoint or failure count. At 10,000 pending jobs, retain the existing candidate scan: constant-time rank and readiness lookups from committed maps or a batched snapshot, no SQL or provider preparation per candidate. Apply a clock transition once to that snapshot, not a backlog scan per affected job. Measure worker pass, AI enable, and Settings read before/after on the same synthetic backlog. Report queries, rows, median and p95; fix new per-job work or a p95 increase exceeding both 25% and 20 ms.

#### Stored results and expected calls

For 1,300 eligible conversations before repair or churn, redo means normal work encounters a changed basis, not a migration refresh. These are first results on the retained import. Do not double-count coalesced sends.

| Change | Results affected | Requests for 1,300 conversations |
| --- | --- | --- |
| Combined prompt, schema and recipe version | Details and summary together | Up to 1,300, previously 2,600 for both. |
| Outcome prompt/version without reason | Outcome evidence | Up to 1,300, after the combined batch when both are pending. |
| Different trimmed aim | Outcome evidence; summary-only change has no effect | Zero additional when coalesced; otherwise up to 1,300 if each already sent on the former aim. |
| Shortened join and split/recheck prompt versions | Eligible current pairs, split windows and cut rechecks | Roughly **1,000–1,500** for a similar import, a planning band around the trial's 1,250 waiting jobs at one send each, not a cap. Measure join, split and recheck counts separately. |
| Grouping changes topology or consumed proof | Affected asks, attention, combined batch, outcome, topics and new judges | Zero if inputs are unchanged. One wave across all rows at one of each conversation step is up to 6,500 before coalescing; count multiple rules, new identities and judge windows separately. No reply check without its ordinary trigger. |
| Claude size increase and one-time wake | Matching stopped checks that now fit | Zero if none qualify, 1,300 if one per row qualifies. No accepted result is invalidated. |
| Scheduling, clocks, wording, diagnostics and cleanup | No changed result input | Zero on their own. Charge a later fallback recheck to its actual input or topology change. |

Combined details, outcome, and grouping alone are roughly 3,600–4,100 first-pass requests if all rows qualify. Grouping alone could consume one to one and a half 1,000-check daily allowances, which is why the worker finishes recent settled conversations instead of grouping the whole import first.

#### Verification and operator comparison

Use synthetic inputs, fake providers, forced clocks, and explicit events. No real data, calls, or running service in the build or tests. Keep input/send/publication authority checks and log only safe IDs, transitions and counts, not messages, prompts, replies, credentials, or reports. Prefer unit and in-process tests; leave integration CI-only with 600-second shards and no raised limits. Run `pnpm verify` in implementation and list any unrun groups and why.

- **Import and sharing:** After a made-up import, enable AI with two conversations in different channels. Require one no-change judge for the newer, one attention check each, and no topics/reply checks. Drive due times and assert nine sends: judge, then asks, attention, combined batch and outcome for the newer, then the same four for the older. Check live preemption over aged AI backlog, due retries, two destinations with one stalled, and enable/raise/reset precedence. With steady ordinary arrivals and a ready AI backlog, compare shared-lane decisions against the legacy comparator on the same eligibility trace. Both sides get places: aged ready AI can win even when its selected recent job is young, and ordinary import/search/Slack work still wins its legacy places while AI remains backlogged. Assert ordinary relative order and no spent attempts on parked work.
- **Grouping waits:** Test every settlement and availability row, including a restart that leaves a settled channel settled, cross-channel pairs, mixed holds, front preemption, join/split time, and pause/resume. For a localized pending retry, missing vector or stalled local page while other work progresses, verify the front's 15-minute release is limited to its cohort. For each installation clock, park at least 100 conversations on that kind of work and use a healthy second provider for downstream checks. In one case the configured grouping provider never yields a usable answer; in the other needed serving vectors never arrive. At 15 active minutes, all otherwise eligible checks held only by that kind become ready after one scheduling wake, without advancing 15 more minutes per row. A qualifying reset must hold unsent checks again where needed, without interrupting sends. In a slow but moving import lasting more than 45 fake minutes, qualifying progress prevents an installation-wide bypass and queued conversations do not age out. Check the Settings count and sentence across both releases and renewed holds.
- **Comparison:** Extend `pnpm nx run conversations:eval-grouping --compare --repeats=3 --max-requests=152`; without `--model` validate inputs and print counts and ceiling without sending. The owner has approved at most 200 real calls in total, by the operator **after** the build, using Claude Haiku 5.5 on the owner's subscription in a temporary installation with the service stopped and AI on. Preserve the `e5311af` prompt, schema, validator and repair text for evaluation only. Feed both versions the same normalized inputs. Accept legacy sides (`id`, `place`, `title`, `started`, `last`, `participants`, `message_count`, `excerpt[]`) and string labels keyed by case ID. Report missing or malformed evidence by case and field without inventing it. Preserve excerpt order; evaluation-local aliases are not source IDs.
- **Comparison counts and reports:** Use 15 private join cases and four synthetic splits: coherent, clear split, interleaved, and partial with deferred messages. Compare joins on relation, label agreement where known, confidence and citations; splits on partition, deferred membership, support and false splits. Report first-pass shape/citation errors and repairs separately. Three repeats on both versions give 90 join and 24 split sends; at most one repair per case per version across repeats adds 38, for **152** total. Count possible handoffs including repair against one cap, reject flags above it, stop at it or a daily hold, and use no hidden retry. Keep separate old, new and comparison reports privately under `data/lab/`; don't overwrite the baseline or commit reports. Bring regressions to the owner before running AI on the retained import.

## Task list

- [ ] **Story: Fewer and smaller checks**
  - [ ] **Task: Combine summary and details**
    - **Description**: Keep the details route and keys, update packing, and align the contract, Settings and reporting.
    - **Acceptance criteria**:
      - [ ] One fake call produces all six fields; an invalid field publishes none. One choice remains, and measured checks per conversation still replace the fallback.
    - **Dependencies**: None
  - [ ] **Task: Coalesce outcome on the current aim**
    - **Description**: Replace the first-only timer with the matching combined-batch dependency.
    - **Acceptance criteria**:
      - [ ] Summary-only sends none; a new message sends one, including after an hour off or held by the daily limit. A changed aim after fallback can correct once; stale details cannot release the wait.
    - **Dependencies**: Task: Combine summary and details
  - [ ] **Task: Remove unused answer fields**
    - **Description**: Reduce prompts and contract; distinguish citation failure internally without changing grouping rules.
    - **Acceptance criteria**:
      - [ ] Only the exact obsolete extras are ignored; malformed answers and bad citations still fail. Keep witnesses and topic reason; no historical rewrite.
    - **Dependencies**: None
  - [ ] **Task: Raise the Claude subscription limit**
    - **Description**: Share the length check, map explicit provider rejection, and release matching old stops once.
    - **Acceptance criteria**:
      - [ ] Below and at the ceiling pass locally; just above and explicit provider rejection use the existing reason. Repeat startup and API-key stops do not trigger the wake.
    - **Dependencies**: None
  - [ ] **Task: Retire obsolete summary work**
    - **Description**: Add only Group 1's deterministic cleanup and Claude transition to 0051, and register prior browse schema 50.
    - **Acceptance criteria**:
      - [ ] Supported 0050 preparation succeeds, no obsolete summary carrier runs, and no historical refresh or result conversion is added.
    - **Dependencies**: Task: Combine summary and details; Task: Raise the Claude subscription limit
  - [ ] **Task: Prepare the capped grouping comparison**
    - **Description**: Add legacy parsing, a preserved baseline, synthetic splits, dry run and separate reports. Verify all of Group 1 with ordering absent.
    - **Acceptance criteria**:
      - [ ] Fake tests enforce the 152-call ceiling across both versions and repairs, report missing fields, and do not send real requests.
      - [ ] Group 1 checks pass independently before Group 2 starts.
    - **Dependencies**: Task: Retire obsolete summary work; Task: Remove unused answer fields; Task: Coalesce outcome on the current aim; Task: Raise the Claude subscription limit
- [ ] **Story: Newest ready conversations finish first**
  - [ ] **Task: Rank and admit ready AI work**
    - **Description**: Add the conversation rank portion of ordering schema in 0051, the AI comparator, ready-group legacy arbitration, and non-waiting destination reservation.
    - **Acceptance criteria**:
      - [ ] Live outranks AI backlog; due retries and day/enable wakes obey the same order. A stalled provider cannot fill shared places with waiters.
      - [ ] Under steady ordinary and AI work, both get their legacy share and ordinary relative order is unchanged.
    - **Dependencies**: Task: Prepare the capped grouping comparison
  - [ ] **Task: Settle channels and compute grouping waits**
    - **Description**: Finish Group 2's three ordering record types and derive holds from channel facts, front time, and the two installation clocks.
    - **Acceptance criteria**:
      - [ ] Settlement traps, restart, cross-channel work, and clock pauses pass with no attempt or daily debit on a grouping hold.
      - [ ] Both 100-conversation stalls release eligible work at one threshold each; slow progress does not. Individual release stays local and recovery is evaluated at send without a restore sweep.
    - **Dependencies**: Task: Rank and admit ready AI work
  - [ ] **Task: Show waits and verify the complete trace**
    - **Description**: Use the existing Settings read, run the import and 10,000-job checks, and update `context-agent/wiki/{ai,jobs,conversations,lifecycle,code-map}.md`, `context-agent/standards/model-work.md`, and `context-agent/decisions/`. Correct grouping's background class. Leave other `context-human/` files untouched.
    - **Acceptance criteria**:
      - [ ] Count and wording reflect only current authorized holds, without polling. The trace shows nine sends and separates actual judge counts from the planning estimate.
      - [ ] Report performance measurements and `pnpm verify`, including any unrun groups. No real calls, data, or service processes in build verification.
    - **Dependencies**: Task: Settle channels and compute grouping waits
