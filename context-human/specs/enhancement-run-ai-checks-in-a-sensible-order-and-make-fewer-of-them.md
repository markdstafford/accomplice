---
created: 2026-12-28
last_updated: 2026-12-28
status: draft
issue: 88
specced_by: autocatalyst
---
# Enhancement: Run AI checks in a sensible order, and make fewer of them

**Scope gate for #88:** Extend the existing Jobs worker and grouping writer. Do not replace the job system or change how grouping decides. If either becomes necessary, stop and bring the change back to Mark for spec review. Land this before enabling AI on the import Mark keeps.

| Where | Owner-visible wording | When |
| --- | --- | --- |
| Settings › AI › Model | This includes conversations waiting for their messages to be grouped. | Add this one sentence below the existing count only when AI is on and at least one conversation in that count is still parked for grouping. |
| Incomplete checks | Summary and details | Replaces the separate Details and Summary check labels. |
| Usage by task | Conversation properties | Keep the existing label for the surviving task, which can include old details-only calls and new combined calls. Historical Conversation summary entries keep their label. |
| Daily limit estimate | At about 6 checks per conversation | Use 6 in the existing estimate until enough measurements are available. Keep existing rounding and singular/plural rules. |
| Incomplete checks | This conversation is too long for the current model. | Keep existing wording, including when a Claude subscription rejects the request for length. |

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md), as updated by [per-check choices](enhancement-let-each-type-of-check-use-any-provider.md), [AI Settings](enhancement-make-ai-settings-one-page-and-show-when-a-provider-stops.md), and the [daily limit](enhancement-limit-how-many-ai-checks-run-each-day.md). This changes how [generated properties](feature-generated-conversation-properties.md), [grouping](feature-conversation-grouping-by-outcome.md), and [lifecycle](feature-conversation-lifecycle.md) share [durable Jobs](feature-change-log-durable-jobs-worker.md).

## What

After an import, Accomplice gives its first checks to the newest conversations, finishing their available work before starting older work. Live messages go ahead of imported work. Checks give grouping time to finish, find asks before summarizing when both can proceed, and get the summary and details in one request. On a Claude subscription, asks and attention accept larger inputs. Conversations that still do not fit remain visible under Incomplete checks.

## Why

The current backlog leaves many conversations partly checked and few ready to read. A check that runs before grouping can repeat after a join or split. Fewer requests and newest-first ordering put the daily allowance toward results the owner can use.

## User stories

- The owner can enable AI after an import and read checked recent conversations without waiting for the whole import.
- The owner can get checks on a live reply ahead of the backlog and continue getting results from a working provider when another stalls.
- The owner can make one model choice for summary and details and see those fields update together.
- The owner can distinguish work waiting for grouping from a conversation too long to check.

**Out of scope:** A general job system; changing grouping decisions, check eligibility, or ask quality; daily limit policy (#108), prices or spending, 5-hour and weekly limits, sending only what changed (#111), structured output for other API providers, and compatibility or upgrade work for old AI results. No load harness is needed. Plan one PR in two separately reviewable groups: fewer and smaller checks first, then ordering. The task list does not authorize implementation.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
  S[Settings: AI] --> M[Existing Model choice and AI switch]
  M --> E{AI on?}
  E -->|No| O[Existing off state]
  E -->|Yes| W[Existing count when nonzero]
  W --> G{Count includes a grouping wait?}
  G -->|Yes| N[Show one grouping sentence]
  G -->|No| U[Show no added sentence]
  S --> I[Incomplete checks]
  I --> L[Combined check row or existing too-long state]
```

Keep the existing **Summaries and outcomes** choice and the surviving step's saved model. Do not add another Summary or outcome control. Keep the six output slots and their current pending, stale, and withdrawn states. A normal grouping hold adds to the waiting count, not the failure list. Count each readable conversation once across all steps, channels, and reasons. The sentence remains true when some conversations go ahead and others still wait; hide it when the last grouping hold clears. Use the existing unavailable/loading states and accessible Settings status text. No countdown, progress bar, additional fetch, polling, or new styles.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/conversations/src/generated/{definitions,recipe,jobs}.ts`, `packages/ai/src/tasks.ts`, and `apps/service/src/database-worker.ts` — combined generation, route, and producer.
- `packages/conversations/src/grouping/{writer,evaluation}.ts`, `packages/conversations/src/judge/prompt.ts`, and Slack intake and conversation projection writers — smaller answers, committed live provenance, channel coverage, and grouping dependency events. Reuse the existing serving-vector publication hook for progress.
- `packages/lifecycle/src/{first-evidence-gate,outcome-job,lifecycle,status,projection}.ts` — per-revision outcome gate and removal of the unused explanation reason.
- `packages/jobs/src/{queue,worker,destinations}.ts` and `apps/service/src/{ai-jobs,ai-runtime,ai-check-retry,ai-incomplete-checks,ai-daily-limit}.ts` — opt-in rank and reservation, retry selection, scoped wakes, waiting count, and estimate. Thread ranking and parking through existing asks, attention, and topics producers.
- `apps/service/src/{ai-adapters,claude-inspect}.ts` and the Claude completion boundary — one length policy and explicit length-rejection handling. Keep edits narrow around #243 in `claude-inspect.ts`, `packages/ai/src/{claude,configuration}.ts`, and generated OpenAPI; do not refactor sign-in or general rejection handling.
- `packages/contract/src/{ai/index,conversations}.ts`, generated OpenAPI, and Mac AI Settings, Usage, and Incomplete checks — active steps, provenance, explanation, and the existing count read.
- `packages/store/migrations/0051_*.sql`, schema registration and metadata, and `apps/service/src/browse-preparation.ts` — narrow cleanup and scheduling state. `packages/conversations/scripts/eval-grouping.ts` and `apps/service/src/grouping-maintenance.ts` — capped comparison.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Overview and boundaries

Keep SQLite, typed REST, the provider broker, guarded Jobs writes, and the design system ([ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), [ADR-006](../adrs/adr-006-ai-provider-configuration.md), [ADR-007](../adrs/adr-007-local-embeddings.md), [ADR-009](../adrs/adr-009-background-work.md), [ADR-010](../adrs/adr-010-client-stack.md), [ADR-014](../adrs/adr-014-design-system-enforcement.md)). No new endpoint, daemon, or general scheduler. At `e5311af`, `worker.ts:423–469` uses an uncapped age score and `destinations.ts:47–84` grants by arrival. `grouping/writer.ts:238–261,274–302,348–383` has a global recovery seed, dirty refresh, and background judges. `generated/jobs.ts:174–217` registers separate normal-priority checks and seeds by address. `ai-runtime.ts:128,364` wakes the daily and AI-off backlogs; `ai-incomplete-checks.ts:149–200` does not yet count pre-send grouping waits. Serving vectors already notify grouping through `database-worker.ts:345` and `grouping/writer.ts:1020`.

```mermaid
sequenceDiagram
  participant S as Intake and projection writers
  participant J as Jobs and committed SQLite state
  participant G as Grouping writer
  participant A as AI broker and destinations
  participant M as Mac Settings
  S->>J: Commit import and grouping dependencies
  M->>A: Enable AI through existing action
  A->>J: Wake AI-off work
  J->>G: Prioritize grouping needed by recent conversations
  G->>A: Request judge with existing safeguards
  G->>J: Commit progress and follow-up work before waking dependents
  J->>A: Dispatch highest-ranked ready conversation check
  M->>J: Read deduplicated waits in existing snapshot
```

#### Review group 1: Fewer and smaller checks

**One generated batch.** Keep the `details` step, `conversation-properties` task, and `conversations.conversation-properties:` job key. Remove the active `summary` step, recipe, job, and route, not the `summary` property. Keep `conversation-summary` valid for historical provenance and Usage, not routing or new sends. Keep the details choice or inheritance and existing outcome routing. Do not copy a retired summary override onto details. No historical Usage classification or ledger changes.

Pack visible messages once. Use a versioned prompt for `title`, `summary`, `state`, `mover`, `outcome` (the aim), and `progress`, preserving their meanings, explicit empty values, and reference checks. Use a 24 KiB estimated packed-request budget including an 8,192 answer allowance in existing estimator and provider limit units. Include schema, repair suffix, and framing; verify early and recent messages are retained and omissions are marked. A bad field rejects the whole answer at parse or publication, retains authorized prior results, and uses existing bounded repair. Publish all six fields atomically. Update summary provenance to accept `conversation-properties`; regenerate OpenAPI. Keep the measured estimate's job/task denominator (`ai-daily-limit.ts:55`) and measurement threshold; change only the cold estimate from 7 to 6.

**One outcome check per evidence change when possible.** Replace the first-only elapsed timer with a per-address dependency on the combined batch for the current input revision. When both are affected, wait for a current publication, a proven no-op, or confirmation that details cannot proceed. A stale publication is not sufficient. Compare the trimmed aim and release or coalesce the waiting outcome in the batch's writer transaction. A summary-only change with the same aim and evidence enqueues nothing. Outcome-only changes can use the permitted aim when no matching combined batch is pending.

Keep this dependency through debounce, running work, transient capacity waits, AI off, and a daily hold. If details is unconfigured, terminal, or waiting on a stopped provider or a scheduled provider retry, allow otherwise eligible outcome with the last permitted aim or no aim. A later genuinely changed trimmed aim may require one correction; the same aim does not. New evidence after a send may also require a successor. Keep lifecycle access, original-message, and freshness checks. Wake from producer/readiness transitions, not polling. Do not hold unrelated checks for outcome.

**Remove unused answer fields.** Remove join `reason`, split part `outcome` including rechecks, and outcome evidence `reason` from requests, schemas, and new writes. Remove `outcomeStatus.explanation.reason` from contract and OpenAPI; keep witnesses, evidence version, and verdict. Leave topic reasons alone. Ignore only those exact obsolete keys at their former locations if echoed in a new answer. Other extra fields and invalid citations still fail strict validation. Do not add a citation hint or change candidate evidence, admissible IDs, guard thresholds, or how decisions apply. Record a valid shape rejected by citation validation separately from malformed shape, internally only. Preserve repair budgets, retry handling, and owner wording.

**Longer Claude subscription requests.** Use one inclusive 262,144-byte ceiling across subscription models, up from 65,536. Use the same measurement before the permit and at send: UTF-8 prompt with schema and actual repair suffix, 4,096 framing bytes, and answer allowance. Keep narrower recipe budgets and any existing smaller comparable limit. This is not a token guarantee: a 200,000-token model can reject an input below the byte ceiling. The rough 300-versus-70-message estimate depends on message size. Map explicit context-length errors from trusted provider responses to `input-too-long`, not a provider stop or invalid answer. Never infer it from generated text; keep existing classification for ambiguous errors and accounting for requests that may have left. API-key providers are unchanged.

At the 0051 transition, reconsider current stopped `input-too-long` carriers once via the retry writer, only when the saved destination is a `claude-subscription` and the current route and authority match. Capture the pre-transition set from saved metadata without preparing Claude or guessing old request sizes. Advance the marker transactionally in bounded pages. Use existing carriers to rebuild current input and apply the new cap. Still-too-long rows stop again; retired or API-key carriers and rows stopped after the transition are not woken by it. Ordinary retry behavior is unchanged.

#### Review group 2: Newest ready work first

**Rank before admission.** A live message is a first accepted live create at intake, not history, catch-up replay, a duplicate, edit, reaction, or vector publication. Save the committed arrival sequence and triggering message. Keep an unchecked live trigger when coalescing; clear it when the affected work finishes or retires. On split, only the row containing the triggering message inherits the trigger; on join, use the latest qualifying member trigger. Recency is the maximum `source_messages.source_time_ms` of current readable, nondeleted member messages. Unknown times sort last. Do not infer live intake from job age or message timestamps.

1. Choose ready live-triggered work before backlog, newest committed live arrival first. Then compare latest message time descending and stable address. Within a conversation rank prerequisite grouping, find asks and eligible reply checks, attention rules, summary and details, outcome, then topics. Due time and job ID break remaining ties. Preserve the existing asks dependency of attention. For the same input, a finding-asks check in ordinary debounce gets its turn before summary; disabled, terminal, or provider-held asks does not block summary. An unavailable step does not block unrelated later work. Do not preempt sends already started.
2. Grouping inherits the best rank among its current waiting beneficiaries, including both channels of a pair. A recent conversation that is ready outranks grouping for older conversations. When a check goes ahead without grouping, it no longer lends its rank to the bypassed prerequisite.
3. After nine regular backlog sends, give one eligible backlog turn to the oldest continuously ready obligation or its ready grouping prerequisite. It never displaces ready live work. Reset the counter after AI enable or a daily release so the first place follows recency. Backlog gets turns left by live traffic, not an unconditional guarantee while live traffic consumes all capacity. Keep ordinary class, uncapped aging, lane eligibility, and relative order for imports, Slack, search, replay reservations, and other non-opted-in jobs.

Choose the AI head separately from the ordinary head; retain legacy arbitration between those two heads. Use the AI rank for job selection, shared admission, connection send selection, and due retry release. Preserve due times, slot limits, and provider backoff policy. No retry slot is held by a carrier otherwise parked for grouping or another independent hold.

Unsendable work waits on existing Jobs rows, not in a FIFO of admitted handlers. Use a non-waiting reservation on the existing limiter before shared admission for opted-in jobs. Release it on no-op, change of route, park, timeout, abort, or a higher-ranked contender becoming ready before send. Recheck rank among ready contenders and route, authority, and capacity at dispatch. Keep preparation and sends bounded by the connection's existing cap; release running slots during provider I/O as today. A slow connection cannot fill shared places with waiters or prevent another available connection from sending. Wake on capacity, refill, readiness, route change, and due time; a lost reservation race incurs no attempt or daily debit. `begin` still has the final word on daily spend; only `DailyChecks.reconcile` wakes the daily hold. Wake order does not decide send order.

**Define when grouping is settled.** A channel is `(source, conversation_units.place_id)`. A check waits for all readable member channels. A channel is settled when its current input frontier is covered and no relevant grouping work remains that can progress. Distinguish settlement from a bypass: a failed prerequisite does not prove grouping finished.

- Count undrained dirty units, seed/scope/refresh/discover/removal and bucket work including cursor continuations, and pending, running, or resumable judge carriers. Attribute pairs to both channels and splits/rechecks to all channels of the captured membership. A producer not yet narrowed fences the channels its scope can touch; each continuation holds until its final relevant page commits.
- Track initial and deliberate reseed coverage in bounded place pages using existing handlers and cursors, beginning with the places needed by recent checks. Persist covered frontiers and recipe/serving-space generation. Recovery of a covered frontier is not new work; keep unfinished cursors and reopen for actual changes. One older place's seed tail cannot hold unrelated newer places.
- A `dirty` row or cursor without a real continuation or carrier does not count. A rejected split or terminal unusable answer does not keep a channel busy. Handle `pending_vectors` as below. Commit follow-up obligations before clearing old ones, including a split after a join and a recheck when a message arrives after a finished outcome. Recheck frontiers and current membership before send. A later input, vector or new candidate can reopen grouping; never publish to a retired address.

Park before any shared place, attempt, preparation, or daily spend. A judge never waits for the downstream checks it holds. Release on committed grouping/readiness changes or the applicable grace rule. Source/access, import, provider, and daily gates still apply even when a grouping gate is bypassed.

**Give the front of the queue up to 15 active minutes.** Maintain one grouping focus: the highest-ranked parked conversation with a due downstream check that could otherwise proceed, ignoring transient execution-slot contention. Ordinary time behind newer conversations accrues nothing. Charge the focused wait for local work, debounce, or waiting on a recorded judge, retry, or serving vector. Include capacity waits at the head; exclude AI off, daily holds, downtime, sleep, and time out of focus. A new live message can take focus but still waits for all of its channels. On preemption save elapsed time and resume it on return. Persist elapsed time with the existing worker clock and one timer, checkpointing at most every five active seconds and on transitions and clean stop. Restart preserves checkpoints without charging wall time; at most one unfinished sample is lost. This bounds focused grace, not time spent queued behind other work.

Coalesced inputs at the same address keep accrued time. On join use the largest applicable elapsed time, not the sum. On split carry the accrued time once, to the continuing row or, if it retired, the successor containing the focused trigger. Do not copy it to every successor. At 15 focused minutes, first evaluate shared stalls below. If any grouping obligation still holds the focused cohort, bypass grouping for that cohort of checks only; keep that individual release through admission, not for a later independent input. This is the fallback for a local or conversation-specific stall. Other cohorts are not timed out by its clock.

**Release a shared stall once for everyone it actually blocks.** Use the same focus timer and writer events, not another watchdog or provider state. A shared cause is either the specific grouping connection and binding generation of a current blocked judge, or the serving vector queue and space generation of a current vector-dependent grouping obligation. Attribute exposure only when the focused conversation has an actual obligation waiting on that cause, not merely because other work uses the same provider or search model. For each exposed cause, accrue focused active time since its last qualifying progress, using the same pause and restart rules as for the conversation. Time may carry across focus changes while unresolved demand on that same cause remains, but accrues only while the current focus depends on it. Drop the observation when no relevant demand remains; reset it on committed progress or a key/generation change. No unselected conversation gets a timer.

| Shared cause | What counts as progress | What does not count |
| --- | --- | --- |
| Grouping connection | A usable grouping judgment commits for that connection generation, including a valid decision that leaves topology unchanged. | New sends, retry starts, timeout, generic health success, unusable output, or a response for a non-grouping recipe. |
| Serving vector queue | A current vector needed by pending grouping discovery becomes readable in that serving space, as recorded by the existing grouping publication hook. | Download progress, batch starts, retries, unrelated vector writes, or publication only in a non-serving space. |

When a cause reaches 15 minutes of focused exposure without progress and still blocks the current focus, mark that cause temporarily nonblocking **for grouping waits only**, under the same committed readiness check that verifies its progress marker has not changed. Treat all obligations currently blocked on that exact cause as nonblocking. Re-evaluate the indexed dependents through the existing wakes: every otherwise eligible cohort for which no other grouping obligation remains may proceed on the same transition, including in other channels. No second 15-minute clock is required. A cohort with another local, channel, or resource obligation still waits for that obligation; an unaffected channel does not get released. Ordinary queueing on a cause that is making qualifying progress never triggers this shared release. An individual timeout can still occur while shared work progresses, but it never releases other conversations.

Keep the original judges, vector work, retries, and rate limits intact. A shared stall is not a provider stop and does not authorize an extra probe or inference. Pending grouping on the stalled cause can proceed opportunistically when capacity returns, including on an existing oldest-ready turn, without reclaiming a bypassed cohort's rank. On qualifying progress, clear the cause mark and re-evaluate its remaining obligations in the same transaction that commits the judgment or vector; a new binding or serving generation is evaluated anew. For a shared-only bypass, restore the hold on unsent checks that still need grouping, even if queued or reserved; verify this before handing off a send. No change to a send already handed off, and no recheck just because a flag changed. An individual timeout remains in force for its cohort. The first next place goes to the highest-ranked ready check, not to its bypassed judge unless a strictly higher-ranked still-waiting beneficiary needs that judge; normal fairness turns remain the explicit backlog exception.

| Why grouping cannot progress | Do other checks wait? | What wakes or reopens work? |
| --- | --- | --- |
| AI off | No sends. Pause focus and cause clocks; local grouping can advance. | Existing enable wake rechecks grouping and rank. |
| No grouping model | Drain relevant local work; don't wait on judges blocked for setup. | Route readiness reopens affected obligations. |
| Grouping provider stopped or unresponsive | A stopped connection's judges do not hold usable checks after relevant local work. A not-stopped connection uses the shared no-progress rule or individual grace. | Existing recovery/route wakes for a stop; qualifying grouping progress or a new binding for a shared stall. Work on the connection still obeys its own provider rules. |
| Daily limit reached | No sends. Pause focus and cause clocks; local grouping can advance. | `DailyChecks.reconcile` on reset or a raise with room. |
| Unusable judgment | A real repair or scheduled retry may hold under the grace rules. Terminal work with no successor does not. | Existing retry or changed input/model. No requeue of an unchanged terminal basis just to settle a channel. |
| No serving search model or pending vectors | Drain local and explicit-evidence work. No serving model means no vector-only hold. Pending vectors in a serving queue use the shared no-progress rule or individual grace. | Current useful vector publication or a serving-space change. |

**State, migration, and read cost.** Use deterministic 0051 without clock reads or random values; add 50 to `priorBrowseSchemas`. Keep Jobs and the retry ledger as the obligations of record. Key rank and wait projections by current `(viewer, source, address)`, channel coverage by `(source, place)`, and outstanding scope by `(carrier/work, source, place)` with reverse indexes. Add a reverse index from an existing judge/vector obligation's cause key to affected waits. Persist the one focus pointer, per-wait elapsed time and individual release, the fairness counter, and current cause progress marker, active exposure and nonblocking flag. Retire obsolete generation keys. Use set-based reason-matched wakes or bounded indexed pages on a shared transition; the logical gate changes at once and wake processing must not wait another grace period. Do not query membership or re-scan the queue once per affected row. These fields do not change semantic model inputs.

Before activating new recipes, retire obsolete summary jobs and remove their active retry and route rows so deleted recipes cannot be followed. Preserve ledger and provenance. Apart from scheduling schema and the one-time Claude wake, add no data transition. Do not rewrite judgments or outcome values, convert old timer state, wake historical timer carriers, or sweep historical results for new prompts. The retained import has not run AI. Old outcome evidence with `reason` would not pass the new strict readers in `projection.ts`, `lifecycle.ts`, and `outcome-job.ts`; stores containing those old results are outside the supported rollout. Use a clean temporary installation for the comparison. Let existing Jobs handling retire the unregistered timer type; encounter recipe changes through ordinary producers only.

Add grouping holds to the existing typed Settings read under the same viewer/source/visibility fence and deduplicate by address. Use effective holds, excluding bypassed prerequisites; derive the sentence boolean in the same snapshot. Don't call them provider failures. No new endpoint or polling. At 10,000 pending jobs, keep the existing candidate scan with constant-time rank/readiness lookup per candidate from a bulk snapshot or committed map. Reuse bounded-slot sorting or linear head selection. For worker pass, AI-on wake, and Settings read, record before/after median, p95, rows read and query counts on the same synthetic fixture. Disallow per-job SQL or provider preparation, and repeated full scans on a shared wake. Fix regressions that increase p95 by both more than 25% and more than 20 ms.

#### Stored results and expected calls

Estimates below assume 1,300 eligible conversations before repair, rejection, new intake, or access churn. Redo means that old work is encountered by normal producers, not that 0051 queues a refresh. On the kept import these are first results. Do not add direct and dependent costs that coalesce.

| Change | What runs again | Requests for 1,300 conversations |
| --- | --- | --- |
| Combined prompt, schema, and recipe version | One combined batch per affected conversation; no separate summary | Up to 1,300 instead of 2,600 to produce both results, also saving 1,300 on a full first pass. |
| Outcome prompt and recipe version without reason | Current outcome evidence | Up to 1,300; after combined details when both are pending. |
| Combined batch changes trimmed aim | Outcome uses the new aim; summary-only changes do nothing | Zero additional when coalesced; otherwise up to 1,300 corrections if each aim changes after a send. |
| Join and split/recheck prompt and version changes | Each eligible changed pair, split window, or cut recheck; a schema change alone is not the grouping result key | **Roughly 1,000–1,500 judge requests** for a similarly shaped import, a planning band of about ±20% around the older trial's roughly 1,250 queued judges, assuming one send per job. Not a cap. Report actual `joins + splits + rechecks` separately in the fixture. |
| Different grouping answer changes topology or proof | Existing input invalidation for asks, attention, combined details, outcome, topics and newly eligible grouping work | Zero if consumed input is unchanged. A wave affecting all 1,300 current rows at one check per kind adds at most 6,500 before coalescing in that illustration. Count multiple rules, new identities and extra windows separately. No reply check without its normal trigger. |
| Higher Claude ceiling and one-time wake | Matching stopped checks that now fit, not accepted results | Zero if none qualify, 1,300 if exactly one newly sendable check per conversation. A locally rejected input costs no send. |
| Ordering, focus, stall, display, diagnostics, carrier cleanup | No result identity changes | Zero in themselves. If a later grouping or aim change invalidates a fallback result, count it under that actual cause. |

Combined details, outcome, and grouping alone are roughly 3,600–4,100 requests if all 1,300 details and outcome checks qualify, before other checks or repairs. Grouping alone could use about one to one and a half 1,000-check daily allowances. Finish recent settled work before spending the whole allowance grouping older channels.

#### Verification, privacy, and risks

Use synthetic data, fake providers, forced clocks, and explicit events. No real calls, real data, or service process in the build or tests. Preserve authority at capture, dispatch, and publication. Log safe IDs, transition reasons, wait duration, progress markers, and counts, not source excerpts, prompts, responses, credentials, or comparison contents. Prefer unit and in-process tests. Keep integration CI-only under the existing 600-second shard limit without adding slow cases or raising limits. In implementation run `pnpm verify`; report unrun groups and why.

**Fake import trace.** With two eligible conversations in different channels, require exactly one join judgment for the newest that leaves membership unchanged. Configure one attention rule per row and no topics or reply checks. Enable AI after the import and drive due times and completions. Expect one judge, then find asks, attention, combined details and outcome for the newer row, then those same four checks for the older: nine sends. Assert no sends while off, no attempt while parked, and a deduplicated count. Cover an aged backlog interrupted by a live create, the oldest-ready turn, ordinary jobs retaining their order, due retries, route/capacity races, and newest-first admission after enable, daily reset, and a raise.

**Local timeout and slow progress.** Use at least 45 minutes of fake grouping time. Leave old cohorts behind newer ones and assert they have zero accrued time and do not send ungrouped at global minute 15. Give a focused cohort a conversation-specific obstacle while the shared resource makes qualifying progress at intervals shorter than 15 active minutes. Restart just before the focused cap and advance off, daily-held, and stopped-service time. At the cap only the focused cohort may bypass; its former prerequisite loses that rank. Test the higher-ranked shared-pair exception. Include live preemption/resumption, cross-channel holds, joined/split time inheritance, transactional follow-ups, missing model, real provider stop, terminal judge, and no serving vector model.

**Shared stall traces.** In each of two fake-clock fixtures, park at least 100 conversations across multiple channels, all due, with downstream checks routed to a healthy second language connection. In the first, the grouping connection never returns a usable answer and remains configured, not provider-stopped; leave real pending demand through fake timeout/retry transitions. In the second, relevant vectors remain pending in a serving queue while unrelated writes continue. For each, no shared bypass before 15 active focused minutes. At that boundary, drain existing wake events without advancing the clock: every otherwise eligible cohort blocked only by the cause becomes ready, and healthy downstream sends begin newest first under their normal rate limits. Admission readiness must not take another 15 minutes per conversation. Include an unaffected cause and a cohort with an independent outstanding grouping obligation; neither is bypassed by this transition. Confirm that a qualifying judgment/vector restores waits on unsent work still dependent on the resource, does not interrupt already-sent work, and allows a later genuine stall to be detected anew. Test checkpoint/restart, AI off and daily pauses for the cause timer, and that regular qualifying progress prevents shared bypass beyond 45 minutes even if individual cohorts time out. Verify Settings accurately counts genuine remaining holds while released cohorts proceed.

**Operator grouping comparison.** Extend `pnpm nx run conversations:eval-grouping --compare --repeats=3 --max-requests=152`. Without `--model`, validate inputs and print counts and ceiling without sending. Mark must explicitly approve real requests before the operator adds `--model`; use Claude Haiku 5.5 on the owner's subscription in a temporary installation with the service stopped and AI on. Preserve the prior prompt/schema/validator and repair text from `e5311af` as evaluation-only fixtures. Both versions get the same normalized inputs. Accept legacy sides (`id`, `place`, `title`, `started`, `last`, `participants`, `message_count`, `excerpt[]`) and string labels keyed by case ID. Preserve supplied evidence and excerpt order; report missing or malformed required fields by case and field. Do not invent data; evaluation-local excerpt aliases are not source message IDs.

Compare 15 private join cases and four synthetic splits: coherent thread, clear split, interleaved work, and a partial window with deferred messages. Report join relations, label agreement where available, confidence, and citations; report split partition, deferred membership, valid support, and false splits. Separate first-pass shape/citation errors and repair outcomes. Three repeats per version are 90 join and 24 split requests. Allow at most one repair per case per version across all repeats (38 more), for a ceiling of 152. Count every possible handoff including repairs against the shared request cap, refuse flags beyond it, and stop on exhaustion or a daily hold. No hidden retries. The operator-wide 200-call limit includes all invocations. Keep baseline, candidate, and comparison reports separate and private under `data/lab/`; never commit them. Bring label regressions, false splits, or more unusable answers to Mark before enabling AI on the kept import. These samples are a regression check, not proof that grouping outputs are identical.

**Alternatives and risks.** Raising ordinary priorities leaves uncapped aging and destination FIFO in control. A global grouping barrier can use the day without finishing a conversation. Starting all grouping clocks at AI enable would release a progressing import prematurely; giving each victim of a shared stall a fresh clock could hold a healthy provider for days. Use a focused cap for individual obstacles and one scoped no-progress decision for a shared cause. A bypass may still lead to a recheck if topology later changes. Track those calls separately rather than changing grouping rules or adding retries.

## Task list

- [ ] **Story: Fewer and smaller checks**
  - [ ] **Task: Publish one summary and details batch**
    - **Description**: Combine generation under `details`, including routing, packing, and contract and Mac updates.
    - **Acceptance criteria**:
      - [ ] One fake request publishes all six fields atomically; an invalid field publishes none. Packing includes schema and retains omission markers.
      - [ ] One Settings choice remains, labels match the wording table, and the measured estimate still replaces the six-check fallback.
    - **Dependencies**: None
  - [ ] **Task: Coalesce outcome by evidence revision**
    - **Description**: Replace the first-only timer with the per-revision dependency and scoped wakes.
    - **Acceptance criteria**:
      - [ ] Summary-only change sends no outcome request; a new message sends one on the current basis, including after an hour off or daily-held.
      - [ ] Terminal or stopped details may release outcome; a later changed aim corrects once, and stale details cannot release a newer revision.
    - **Dependencies**: Task: Publish one summary and details batch
  - [ ] **Task: Remove unused answer fields**
    - **Description**: Reduce requested and projected fields, keep witnesses and grouping rules, and record citation rejection separately.
    - **Acceptance criteria**:
      - [ ] Only the exact obsolete keys are ignored in new replies. Unknown fields and invalid citations still fail; topic reasons are unchanged.
      - [ ] New outcome explanations preserve witnesses and evidence version without reason. No historical outcome or judgment rewrite is added.
    - **Dependencies**: None
  - [ ] **Task: Raise and recheck the Claude subscription limit**
    - **Description**: Share the framed byte ceiling, handle explicit provider length errors, and implement the once-only release for pre-transition rows.
    - **Acceptance criteria**:
      - [ ] Inputs just under and at the ceiling pass locally; one byte over does not. Explicit provider length errors use the existing reason without a connection stop.
      - [ ] The matching subscription carrier is reconsidered once across restarts; API-key and post-transition stops are not woken, and still-too-long work stops again.
    - **Dependencies**: None
  - [ ] **Task: Retire obsolete summary carriers**
    - **Description**: Add narrow 0051 cleanup for the obsolete summary job, retries and route, with separately reviewable ordering schema changes.
    - **Acceptance criteria**:
      - [ ] Deterministic preparation from a supported 0050 fixture works with 50 in `priorBrowseSchemas`; no obsolete summary work reaches a removed handler.
      - [ ] History is retained and reopen does not trigger old-result rewrite, timer conversion, all-results refresh, or repeated Claude wake.
    - **Dependencies**: Task: Publish one summary and details batch; Task: Raise and recheck the Claude subscription limit
  - [ ] **Task: Make the grouping comparison repeatable**
    - **Description**: Add legacy parsing, a baseline, synthetic splits, dry-run, and capped comparison mode.
    - **Acceptance criteria**:
      - [ ] Fake runs report field errors without invention, keep separate reports, and enforce one cap across both versions and repairs.
      - [ ] Operator instructions require approval and state cases, repeats, model, installation, and the 152-call maximum. Build and tests send nothing real.
    - **Dependencies**: Task: Remove unused answer fields
- [ ] **Story: Newest ready conversations finish first**
  - [ ] **Task: Record live and conversation rank**
    - **Description**: Persist intake rank and recency; apply the AI-only stage comparator and backlog fairness rule.
    - **Acceptance criteria**:
      - [ ] Genuinely new live messages outrank aged backlog without promoting replay, duplicates or edits. Topology changes preserve the right live trigger.
      - [ ] Oldest-ready turns never displace ready live work. Non-opted-in jobs keep their relative order.
    - **Dependencies**: Task: Retire obsolete summary carriers
  - [ ] **Task: Choose ready work before claiming capacity**
    - **Description**: Apply rank before shared and connection grants and due retry release within existing limits.
    - **Acceptance criteria**:
      - [ ] Unsent work for a stalled connection occupies no shared place and a healthy connection continues newest first.
      - [ ] Enable, reset, and raise prefer the newest eligible work; daily wake and final spend stay with `DailyChecks.reconcile` and `begin`.
    - **Dependencies**: Task: Record live and conversation rank
  - [ ] **Task: Track grouping coverage and focused waits**
    - **Description**: Persist channel coverage and scoped obligations, park dependent checks, and give the current focus bounded durable grace.
    - **Acceptance criteria**:
      - [ ] Tests cover cross-channel membership, vectors, terminal dirty rows, restart, and follow-up work in the same transaction. No parked check uses an attempt, place, or daily debit.
      - [ ] Age behind the focus releases nobody. Individual timeout releases only its cohort, and its ready checks outrank its former prerequisite unless another higher-ranked beneficiary still needs it.
    - **Dependencies**: Task: Record live and conversation rank; Task: Choose ready work before claiming capacity
  - [ ] **Task: Release and restore shared grouping holds**
    - **Description**: Observe focused exposure by current connection or serving queue, apply one scoped no-progress bypass to its dependents, and restore unsent holds on actual recovery.
    - **Acceptance criteria**:
      - [ ] Both 100-conversation stall fixtures release all exclusively affected waits at one shared threshold, without timed steps per address; healthy provider checks proceed newest first.
      - [ ] Relevant progress prevents shared release in a slow backlog, restores unsent holds on recovery, and leaves in-flight work intact. Mixed causes, unrelated progress, route/space generations, and global pauses are tested.
    - **Dependencies**: Task: Track grouping coverage and focused waits
  - [ ] **Task: Count grouping waits in Settings**
    - **Description**: Add effective grouping holds to the existing count and render the one conditional sentence.
    - **Acceptance criteria**:
      - [ ] Readable conversations count once; the sentence remains accurate across individual and shared bypasses and disappears when no grouping waits remain. No new polling or failure label.
    - **Dependencies**: Task: Release and restore shared grouping holds
  - [ ] **Task: Verify traces and record decisions**
    - **Description**: Run synthetic traces and the 10,000-job measurements. Update `context-agent/wiki/{ai,jobs,conversations,lifecycle,code-map}.md`, `context-agent/standards/model-work.md`, and `context-agent/decisions/`; correct grouping's documented background class. Leave other `context-human/` files untouched.
    - **Acceptance criteria**:
      - [ ] Import trace records the nine sends and call counts per conversation. Fixture accounting reports direct and dependent calls, including join, split, and recheck counts separately from the trial estimate.
      - [ ] Worker pass, AI-on wake, and Settings read meet timing and query checks. Verification records `pnpm verify` results and any unrun groups without real data, calls, or service processes.
    - **Dependencies**: Task: Count grouping waits in Settings; Task: Make the grouping comparison repeatable; Task: Coalesce outcome by evidence revision
