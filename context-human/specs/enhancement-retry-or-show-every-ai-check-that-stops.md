---
created: 2026-12-24
last_updated: 2026-12-24
status: draft
issue: 95
specced_by: autocatalyst
---
# Enhancement: Retry or show every AI check that stops

**Scope: M, including Claude Team recovery and the proposed ADR-016 amendment.** Keep Jobs queue order, attempt limits and expiry policy. The AI retry record outlives an exhausted Jobs row; a producer can attach one guarded successor at the saved slot. Release recovery work two checks at a time. Use existing `defer` when capacity is unavailable. If post-#213 code requires broader Jobs changes, bring the specific gap back to the owner before building.

Build after #213 merges. Recheck producer ownership, access, publication and migration assumptions on that main before selecting a migration number. Land before the full AI-enabled import. Stop for the owner's decision if this requires a general job system, #108 spending limits or cost display, or changing how much conversation material is sent, including the Team context envelope. Do not re-drive #86 upgrade holds, change Done or list ordering, or work on Browse backup restore. Isolated AI save failures recover without restart while Jobs bookkeeping can proceed. A database-wide failure that takes down the worker uses the existing restart path.

**Settings copy exceptions:** For a lost lease while Accomplice is still running, use “This check stopped before the answer arrived.” For Team input over the context envelope, use “Accomplice will try again when this conversation or the AI profile changes.” instead of suggesting a longer Team profile. If there is no editable output limit, use “To check it, choose a profile that allows longer answers.” Once local writes recover and provider recovery is pending, use “Accomplice couldn't save the answer. Accomplice will try again when the AI provider is available.” rather than saying the app is still trying to save.

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) selects profiles, validates results and records usage. This spec changes recovery and Settings in [Let model work settle, stop, and recover](enhancement-model-work-churn-provider-failures-invalid-output.md), and narrows when [conversation ask checks](feature-conversation-asks.md) hold downstream work. Keep the [durable jobs](feature-change-log-durable-jobs-worker.md) and [Done and mute](feature-mark-items-done-or-muted.md) contracts.

## What

Keep checking when a provider gives no answer, including Claude Team. Retry unusable answers only as specified below, then show why the check stopped. Settings also shows checks waiting for another try. A delayed or stopped reply check does not block new-request detection. A Done conversation returns only when a valid check finds a new direct request for the user.

## Why

Repeated outages, slow replies or interruptions can quietly end a check. A delayed reply check can also leave newer messages waiting behind it. Either can hide a new request in a Done conversation. A check that failed should not look like one that found nothing.

## User stories

- The owner can use an API-backed profile or Claude Team through outages, sleep and restart without re-queuing unanswered checks or reauthorizing solely because the machine went offline.
- The owner can see which accessible conversations were not checked, why, and whether Accomplice will try again.
- The owner can leave a conversation Done through a failed check or a routine reply and see it return when a valid check finds a new request.
- The owner can continue checking fresh messages while older work catches up or one conversation repeatedly times out.

## Design changes

*(Added by design specs stage — delta on AI provider configuration.)*

### Placement and navigation

In `apps/mac/src/ai/settings.tsx`, add **Incomplete checks** below **Task routes** on **Settings › AI › Routing**. No new tab or first-run setup section. Keep provider notices in the existing route and endpoint locations.

```mermaid
flowchart TD
    A[Open Settings › AI › Routing] --> B{Read incomplete checks}
    B -->|None| C[No incomplete checks.]
    B -->|One or more| D[Show stopped and waiting checks]
    B -->|Unavailable| E[Show error and Try again]
    D -->|Next or Previous| B
    D -->|Open conversation| F{Still accessible?}
    F -->|Yes| G[Open the existing reader]
    F -->|No| B
```

Use shared headings, table, status text and buttons. Columns are **Conversation**, **Check**, and **Status**. Show the permission-checked label, or “Conversation” if the row is authorized but its title cannot be shown safely. Put an **Open conversation** button below the label and include the label in its accessible description. Open the existing reader without altering Done. Never display excerpts or provider text.

| Work | Check |
| --- | --- |
| Ask generation | New requests |
| Reply check | Answered requests |
| Attention | Attention |
| Grouping | Grouping |
| Embeddings | Search |
| Topics | Topics |
| Generated properties | Details |
| Summary or brief | Summary |
| Outcome | Outcome |

Show stopped rows first, newest stop first, then waiting rows, newest reason or retry-state change first. Break ties by Check order above, then stable conversation and check IDs. Polling does not change recency. Use the same row for one entry as for many. Replace pages with **Previous** and **Next**, up to 25 rows per page; show no total. Return to page one if refresh empties the current page. Read when Routing opens and refresh on the existing visible Settings cadence, focus, reconnect, configuration save and access invalidation. Do not restore a page from another visit or session.

- Loading: “Loading incomplete checks…”
- Empty when neither list has visible work: “No incomplete checks.”
- Error: “Accomplice couldn't load incomplete checks.” with **Try again**. This rereads Settings and does not send an AI request.

### Status copy for approval

Show one reason and one next step. Show the current blocker rather than a dated promise while paused. Substitute the actual local date and time in the dated example.

| Reason | Text |
| --- | --- |
| Connection error, 5xx, or Team reply lost or delivery unknown | The AI provider didn't answer. |
| Team session not reachable or not ready to send | Accomplice couldn't connect to the Claude Team session. |
| Timeout | The AI provider took too long to answer. |
| Rate limit | The AI provider is limiting requests. |
| Quota or billing allowance | Your AI account reached its usage or spending limit. |
| Key or access | The AI provider rejected the API key or its permissions. |
| Model or static settings | The AI provider rejected this profile's model or settings. |
| Other rejection | The AI provider rejected this check. |
| Refusal | The AI provider declined to answer. |
| Unreadable | Accomplice couldn't read the AI provider's answer. |
| Too long | This conversation is too long for the current AI profile. |
| Cut off | The answer is longer than this AI profile allows. |
| Service stopped | Accomplice stopped before the answer arrived. |
| Storage | Accomplice couldn't save the answer. |
| Attempts used up | Accomplice couldn't finish this check. |
| Team account, workspace, runtime or billing mismatch | Claude Team didn't match the session or billing Accomplice expected. |
| Team permission missing or expired | Accomplice doesn't have permission to send this Claude Team check. |

| Next step | Text |
| --- | --- |
| Dated retry | Accomplice will try again on Dec 24 at 10:40 PM. |
| Due now or waiting in a recovery batch | Accomplice will try again soon. |
| Waiting for the provider or Team session | Accomplice will try again when the AI provider is available. |
| Waiting for a key | Check the key in Endpoints and credentials. |
| Rejected model or settings | Check the model and settings in Profiles. |
| Waiting for storage | Accomplice will continue when it can save again. |
| Waiting for the timeout test | Accomplice will try again after it tests the connection. |
| Stopped | Accomplice will try again when this conversation or the AI profile changes. |
| Too long on an API-backed profile | To check it, choose a profile that accepts longer conversations. |
| Cut off | To check it, raise the output limit in Profiles. |
| Team owner action needed | Review Claude Team settings to continue this check. |

Use the copy exceptions above where applicable. Put **Other incomplete checks** below the table and pager for authorized work without one conversation owner. Labels are “Grouping conversations”, “Updating search”, and “Assigning topics”, in that order. Show one summary per kind, reason and waiting condition or stop. Use “This content” instead of “This conversation”, and “when the content or the AI profile changes” for stops. Use the earliest eligible time in an authorized dated summary, or due-now copy if any is due. Summarize blocked items separately. Show no names, links, inputs or totals. Omit mixed-source work whose authorization cannot be proved. Hidden work does not affect dates, labels, empty states or pagination hints.

In existing notice locations use “Accomplice paused AI checks because it couldn't save an answer. It will keep trying to save.” during local write recovery. Once the provider is available and its cohort has waiting work, use “The AI provider is available again. Accomplice is catching up on waiting checks.” For Team owner-only waits show “Review Claude Team settings to continue this check.” with **Review Claude Team**. A temporary offline or unprepared Team session uses the session reason and provider-wait next step, not the owner-action notice. Indeterminate delivery uses normal retry copy. On generic health-read failure use “AI settings are unavailable.” and suppress cached ready statuses. Show probe time only for a scheduled probe. An AI retry wait does not show a conversation as actively checking; preserve the existing Slack source-hold marker.

## Technical changes

### Affected files

- `apps/service/src/{ai-runtime,ai-jobs,ai-broker,ai-worker-port}.ts` and the next store migration — durable retry records, admission, diagnostics, batches and failed-write recovery.
- `packages/ai/src/clients/{transport,anthropic,openai-compatible}.ts`, `packages/ai/src/{provider,outcomes,schema}.ts` — typed evidence and API deadlines.
- `apps/service/src/{claude-inspect,claude-runtime,ai-subscription,ai-writer,ai-http}.ts` — Team deadline, no-answer settlement, typed session results and automatic recovery.
- `packages/jobs/src/{worker,destinations,types}.ts` — opt-in pre-grant wait and grant-started guard. Use a narrow read-only terminal-cause lookup if needed. Do not change scheduling order, claim counts, expiry, finalization or attempt limits.
- `packages/attention/src/asks/{coordinator,view-read}.ts`, `packages/attention/src/judgments.ts`, and AI producers in `packages/{conversations,embeddings,topics,lifecycle}/src/` — reply holds, publication coverage, owner references and guarded reissue.
- Service read wiring, typed contract, SDK, `apps/mac/src/ai/settings.tsx`, focused tests, `context-agent/wiki/{ai,code-map}.md`, and `context-agent/decisions/` — status, presentation and verification. The only additional human-document changes during the build are the approved ADR-016 amendment and its index line.

### Changes

*(Added by tech specs stage — delta on existing runtime, budgets and producer holds.)*

#### Baseline and invariants

At code baseline `b50ce93`, `reserve` increments the budget before send and `knownFree` releases only listed HTTP statuses. Network errors, 5xx, timeouts and interruptions can exhaust the basis without a wake. Dispatch sets `#unsettled` on failed settlement without local recovery. `streakFull` shares endpoint pause and misses invalid/obsolete release wakes. Settings does not read stops. API SDKs use 15 seconds and no retries; embeddings have no immediate repair. Team's 180-second child deadline and 181-second parent wait are cut short by Jobs' 60-second destination timer, which includes queue and preparation. Team ambiguity and `pre-send` can close the generation and abort siblings. The subscription `check` action currently compares a missing session to the binding as if it were a mismatch, and can discard grant and authorization; startup runs that action for a restart pause. The owner measured a 41-second Team reply at 13,295 output tokens for 128 messages; the split cap is 16,384 tokens. API timing is unmeasured. Use no live provider calls for this work and do not port #93.

Follow ADR-004, ADR-005, ADR-006 and ADR-009 and the approval-gated ADR-016 draft below. The writer owns admission, retry state and accounting; the broker owns credentials and network I/O. Do not hold a writer transaction or publication permit across I/O. Preserve recipe, route, account, permission, source, claim and publication fences. Only guarded publication changes accepted asks or Done. A valid empty finding is usable; failure is not “nothing found.”

#### Outcomes, accounting and next action

Fence obsolete and unauthorized work first. Use positive auth, quota, rate or configuration evidence before generic HTTP fallback. Account for every admitted possible send without assuming billing. API synthetic probes count separately; Team session inspection sends no prompt. A capacity wait or proved pre-send failure is not a provider send.

| Outcome | Class and next action | What counts; Settings reason |
| --- | --- | --- |
| API DNS, connection error or 5xx | No answer. Pause the endpoint and run the shared probe; release the saved slot on recovery. | One possible send, no answered allowance. Connection error or 5xx. |
| API inference deadline or SDK transport timeout | No answer. Use the first-time diagnostic below; isolated timeout does not pause the endpoint. | One possible send. Timeout. |
| API 429/rate code, 402 or recognized quota/billing code | Provider problem. Pause and probe with valid Retry-After. | One request, no answered allowance. Rate limit or Quota or billing allowance. |
| API bad key/access, including 401/403 | Provider problem. No polling with rejected credentials. Repair/recheck credentials, then use an ordinary inference probe. | One request. Key or access. |
| Explicit model or static settings rejection, including known `model_not_found` on 404 | Profile problem. Keep generation-checked setup handling; no automatic send on an invalid profile or unrelated route invalidation. | One request if admitted. Model or static settings. |
| API bare 400/422 or explicit request rejection | No usable answer. Stop this basis. Fresh distinct rejections can escalate; matching usable proof reopens escalated members once. | One request even if known free; at most one escalation repeat. Other rejection. |
| API bare 404, 408, 409 or other `provider-rejected` status | Provider problem. Keep pause/probe. Matching proof authorizes the triggering basis's one repeat; a repeat rejection stops without re-pausing. HTTP 408 is not a local deadline. | Count requests and probe separately. Other rejection. |
| Team session inspection unreachable or preparation cannot finish before handoff, with no positive mismatch | Temporary provider availability wait, not an unanswered send or an owner hold. Keep permissions and existing calls intact; recover through the session check below. | Zero prompts; no retry slot, answered reservation or no-answer strike. Team session not reachable or not ready to send. |
| Team timeout, lost reply, unknown delivery or service interruption after possible handoff | No answer. Settle this send only; use the shared saved phase. One input timing out cannot close the Team destination. | One possible send, indeterminate if delivery is unknown; no answered allowance. Timeout, Connection error or 5xx copy, or Service stopped as applicable. |
| Team allowance rejection | No answer plus Team availability pause. Recover by session inspection and one due real check, without manual quota recovery. | One request if handed off, no answered allowance. Quota or billing allowance. |
| Positively observed Team `identity-or-billing` or incompatible session; missing/expired owner permission | Owner-only hold. On approved resume rejoin the saved phase. Permission loss is not proof an earlier call was not sent. | Zero sends while blocked; account for earlier handoff if applicable. Team mismatch or permission. |
| Refusal; blank, unreadable, invalid shape or content | No usable answer. API refusal goes straight to one next-day slot. API language unreadable uses its existing immediate repair then separate next-day slot. Remote vectors skip immediate repair. Team follows its answered policy below. | Count each sent answer. Refusal or Unreadable. |
| Too-long input including API 413 or Team preflight rejection; output truncation | Too long. Stop on exact input and effective profile; do not resend or increase limits automatically. | Zero sends for Team preflight; otherwise existing send only. Too long or Cut off. |
| Obsolete result or lost access | Not a current failure. Account for usage and release capacity; no publication, retry recreation or Settings row. | Any admitted send still counts. |
| API service stop, crash or lease loss after admission | No answer if no outcome survived. Keep saved slot even if Jobs exhausts its row. Local interruption alone is not an outage. | One possible send. Service stopped or lease-loss exception. |
| Storage failure settling or saving | Treat unsaved current work as interrupted. Fix the write and follow provider-specific recovery and saved no-answer slot. | Preserve known usage; count any scheduled resend. Storage. |
| Genuine execution exhaustion | Stop current authorized work visibly. A surviving admitted interruption is not this case. | No extra send. Attempts used up. |

For OpenAI-compatible input length recognize 413 or structured codes `context_length_exceeded`, `input_too_large`, `request_too_large`, `prompt_too_long` and `input_length_exceeded`, including nested SDK evidence. For Anthropic use 413, `request_too_large` or an explicit length code; for generic 400 `invalid_request_error` recognize only the bounded, anchored `prompt is too long: <digits> tokens > <digits> maximum` format. Emit only the closed outcome, not matched text. Unknown 400 is request rejection. Use documented `max_tokens` or `length` completion evidence for truncation, not token totals or malformed JSON.

#### Durable slots, admission and exhausted Jobs rows

Keep the API input budget at 0–2; the API next-day send uses a separate durable slot. Store unanswered sends in usage, not as consumed answered allowances. Add `ai_check_retry` for the exact basis with stable logical obligation and trigger, Jobs row, recipe/task and profile/space, provider binding and recovery generation, authorized owner/source and optional conversation, closed reason/condition, retry phase, repair and next-day state, UTC integer deadline, active call/claim and timestamps, diagnostic link and released batch membership. Index deadlines, active recovery and current status. Use one deterministic additive migration, no SQL clock or random values, no prompt/answer text, no #86 hold backfill, and bounded retirement. A route-only change preserves the logical schedule; changed underlying input retires it. No automatic provider fallback.

1. **No answer, either provider:** One prompt retry at provider availability or when local interruption is reconciled and the destination is ready; if unanswered, one hour from that admitted send, then daily at 24 hours from actual admitted sends. Restart or sleep cannot reset phase or create a send for every missed day. Provider pauses delay a slot without refilling it. Consume it with the admitted call transaction; return the unused slot only on proved non-send. An ambiguous send advances the phase as appropriate.
2. **API unusable answers:** First unreadable language reply gets its existing eligible inline repair, then one next-day slot if still unusable. A first refusal or invalid vector skips repair and gets one next-day slot. Schedule 24 hours after the scheduling outcome. Another unusable answer at that stage stops; length or terminal rejection stops immediately. An unanswered send during repair or next-day work uses the saved no-answer phase without creating another repair or next-day allowance.
3. **API probe repeat:** Matching binding/generation proof reopens only the unrecognized-rejection trigger and escalated members once. Record the repeat at admission. A repeated generic rejection stops without growing the streak or opening another pause. An unanswered repeat keeps the guard and uses its no-answer slot. Proof does not replenish allowances.
4. **Park and admit:** Timed producer jobs park on `modelInputWait(canonicalLogicalKey)` (`ai-failed-input:<logicalKey>`), with the deadline in AI state rather than the Jobs run-after floor. Scoped due wakes release batch members; material input/route changes may supersede and wake before that time. Recheck exact input, trigger, access, binding, lease, deadline, batch place and active send at writer admission. Permit only one active send per basis, including across attention lanes and a route change. Guarded publication, supersession-with-retirement or withdrawal clears the old entry. Cosmetics and duplicate triggers do not reset eligibility.

Jobs may exhaust an admitted row after repeated lease losses. Leave that row and history unchanged. The AI drain checks indexed active claims after Jobs startup lease cleanup and at runtime lease recheck times. Follow live renewals; after old ownership and local I/O are fenced, mark the send indeterminate once and save the next slot. Reconcile Team possible handoffs before new admission. A reclaimed carrier obeys the saved slot. If the carrier died from lease expiry, at release the recipe producer adopts or enqueues exactly one same-key successor for the still-current obligation and binds membership atomically. Rebuild from current domain records and honor the pin/handoff and current access checks. Do not replace newer work or reissue genuine pre-admission failure, invalid payload, completed publication, withdrawal or supersession.

The reply coordinator's `onDead` reads the terminal row in the callback transaction by job ID and trigger sequence. Require `state = dead`, `lastError = lease-expired`, matching admitted AI record and current owner; Jobs writes the terminal row before the callback. Keep the pending trigger for this admitted interruption, but release the AI checking hold. `#recoverCheck` must not enqueue early. At saved release rebind `triggerJobId` with the existing enqueue path and generation. Real terminal failures retain ordinary cleanup. Use the same producer-owned rebinding elsewhere when a Job ID is part of the domain guard.

```mermaid
sequenceDiagram
    participant J as Jobs carrier
    participant W as SQLite writer and AI drain
    participant B as Broker
    J->>W: Request current due slot
    W->>B: Grant after durable admission
    alt Result received
        B-->>W: Outcome and usage
        W-->>J: Guarded result or existing disposition
    else Carrier interrupted
        W->>W: Fence send and save next slot
        W->>W: At release adopt carrier or enqueue one successor
    end
```

#### Reply checks, coverage and downstream holds

For every provider, separate pending reply ownership from `asksChecking`. Initial live execution and immediate repair can briefly hold generation and attention. A retry deadline, provider/session recovery, diagnostic, storage, setup, capacity defer or fenced AI interruption releases the active marker and its two local holds, but retains retryable ownership. Stops clear pending ownership too. A background retry does not reacquire a conversation-wide hold. **Keep today's Slack source hold:** missing Slack source readiness/access, history gap or session retains the checking marker and generation. Reopening the source wakes existing work; it does not create a retry. Authoritative revocation still withdraws immediately.

On AI hold release, set `asksChecking = false` and wake `attention-check-active:<address>` in the same writer transaction. Use the Properties observer to wake `attention-rules-reply-check:<address>` and reconsider attention on current evidence. Capture and publication guards use the active marker, not mere pending generation. Unknown ask evidence still needs its own publication/withdrawal wake; do not infer an empty list. Marker changes alone do not make unchanged input eligible for another send. Guard both publication paths against stale accepted revisions.

When valid new-request detection publishes from actual admitted input containing the current triggering reply, retire that reply check, retry slot, batch membership and Settings entry in the same transaction. Match authorized message identity and material version, not later timestamp, conversation membership or a mention in output. This works for waiting, stopped or admitted reply checks, and for valid results that found an ask, handled one or found nothing. Partial coverage omitting the reply, an older reply version or stale/failed publication does not retire it. Keep usage and late-result fences. Do not create a new reply allowance from a changed ask list.

A new admitted live peer message can supersede an older unresolved reply without waiting for its retry. Use the existing authorized accepted-message reconcile path, not duplicate delivery, replay, reactions or metadata-only changes. Preserve a later own-reply generation in the same slice. Atomically retire the old reply slot and superseded stop, release its local holds and enqueue fresh detection. Do not mark an ask handled or change Done on supersession. An old admitted send can settle usage but cannot publish or recreate the wait. Fresh detection still respects Slack authority, real provider pauses and Team admission.

#### Deadlines, API diagnostics and batch limits

Use `REMOTE_INFERENCE_TIMEOUT_MS = 45_000` from API transmission, not queue or credential time. Start the existing 60-second API destination guard at grant. Preserve 10-second API probes and zero SDK retries; remove the earlier 15-second SDK inference cutoff. Keep the 30-second Jobs lease, 10-second renewal, five-minute handler deadline, two-second abort grace and three-second drain. Neither answer limit grows with request size. Abort on loss of ownership or shutdown rather than waiting out the deadline.

Use `CLAUDE_TEAM_ANSWER_TIMEOUT_MS = 90_000` from permitted handoff in child and parent. The **110-second Team guard** starts at grant: 12 seconds for preparation, 90 for the answer, eight for handoff, IPC and settlement. Use the same absolute answer cutoff in `claude-inspect.ts` and `claude-runtime.ts` and the earlier grant/billing expiry if sooner; remove the obsolete 180/181-second assumptions. Keep the Team `context = 64 * 1024` envelope, framed-input-plus-completion test and split output cap. Exceeding the envelope stops before handoff, with zero sends and no unchanged-input retry.

Keep cancellable FIFO pre-grant waits of at most 150 seconds for API and 180 for Team, shortened to leave 65 or 115 seconds of handler headroom respectively. If no headroom, defer before joining. On timeout remove only that waiter and return existing `defer` for one second later or a later known readiness time. Grant/timeout has one winner. Existing `defer` finalization refunds that claim only; no attempt restoration or order change.

Persist API first-time timeout diagnostics in `ai_timeout_diagnostics`, coalesced by binding, operation and generation, with due time, pending/admitted/completed state, call identity and closed result. Link suspects in settlement. A usable matching inference begun after the timeout can satisfy the test before admission. A usable test or an inconclusive returned reply without endpoint-wide evidence closes the round without pausing. Test timeout, connection failure, 5xx or positive provider-wide evidence opens ordinary pause. Restore pending diagnostics on boot; reconcile an ambiguous admitted test without another send. Only proved pre-send cancellation may return it to pending. Retire on binding change and retain completed diagnosis per basis/binding. A permanently slow input with a healthy test sends once, gets one diagnostic, retries promptly, then at the hour and daily, without recurring tests or pauses. Ordinary API probes start after 15 seconds and back off to five minutes, honoring later valid Retry-After and existing flap rules. Only usable matching proof clears a provider pause.

Select two waiting checks per API endpoint or Team destination per batch, oldest eligible time first then stable job ID. Advance only after both members settle, repark or retire; a capacity defer keeps its place. Team's single recovery trial below precedes this drain. Reconcile membership on boot. Use scoped wakes, not bulk release; late parkers still need a place. Material new input is fresh work. Keep FIFO, live lanes, two in flight, burst two and refill two per second. Batch release does not grow a rejection streak or cause a pause. New actual provider failures and unrecognized API statuses keep their pause behavior; an isolated timeout or rejection on a probe-authorized repeat does not re-pause by itself.

A fresh FIFO entrant can have at most two released old checks ahead, adding one granted wave: up to 60 seconds for API or 110 for Team. With two unrelated calls already in flight, the two-wave bound is **120 seconds for API or 220 seconds for Team**, with no other ordinary waiters or new pause. The Team two-wave case can exceed one handler's pre-grant budget; defer and rejoin rather than extend the handler. Later batches join behind a fresh waiter already in FIFO. These bounds describe contention from admitted and released work, not a message-to-send deadline across defer, outages or sleep.

#### Claude Team admission and automatic recovery

For every Team recipe, including regular splits, use the shared no-answer phase for timeout, service stop/crash, lost reply, unknown handoff and allowance rejection. Account for each send and retain indeterminate delivery, continuation and token evidence. Settle an unanswered reservation exactly once so it does not spend answered allowance. **Answered but unusable Team policy:** One answered send per unchanged regular split input and two for other eligible recipes under existing repair conditions; no next-day retry for refusal, unreadable or cut-off answers. Keep existing caps and repair eligibility. Do not add recipes, embeddings or fallback.

**Distinguish no session from a different session.** Give both `inspect` and `prepare` a typed outcome: matching observation, positive mismatch/incompatibility, or temporarily unavailable. No observation, timeout, offline transport failure, or session not prepared before handoff is temporary unless there is affirmative incompatible-session or identity/billing evidence. In the `check` writer path, do not run the `!sameRuntime` invalidation branch on missing evidence: do not overwrite the last confirmed binding observation with a failed attempt, clear grant or unexpired charged-credit authorization, advance the security generation, or abort existing calls. Record separate temporary availability and the next session inspection time; health must show waiting, not ready. Apply this to automatic startup and explicit checks. In the broker preparation path return the temporary wait rather than the generation-closing `failed('pre-send')` path. A failed preparation before durable admission records zero sends and uses no retry phase or allowance. If admission already reserved a slot but the broker proves it never handed off, idempotently return that unused slot and reservation; absent proof, settle it as indeterminate under the no-answer rule. Neither kind of pre-handoff wait increments the unanswered-dispatch counter. Active permitted siblings may settle and publish. Do not cancel an active session solely because a new preparation or health check failed.

**Recover temporary session waits without owner action.** Persist the binding, reason, inspection deadline and recovery generation. Reuse `prepare`/`inspect` as the no-prompt session check and the existing automatic restart entry; schedule another inspection at 15 seconds initially, doubling failed recovery delays to five minutes, honoring a later reliable allowance reset if supplied. A failed inspection keeps the existing grant and still-current permission, parks new sends, and schedules another inspection. For startup, reconcile `possible` sends as unanswered first and recover with the existing automatic restart check, not a permanent ambiguity hold. A matching inspection can advance a temporary wait to the one-real-check gate below; it does not itself prove the allowance is available. A positive observed mismatch or truly missing/expired permission enters owner review instead. Keep genuine revocation, policy changes and expiry fencing; preserving old evidence during an outage does not extend it.

**One slow conversation cannot close Team.** Ordinary timeout or ambiguous delivery fences only the individual call; do not use `failed('ambiguous')` to close a whole generation. After a first isolated timeout, allow one no-prompt inspection for that basis on the binding; a usable matching sibling may supply readiness. The affected real retry uses the saved phase while other work remains eligible if the session is available. For dispatch evidence alone, close new admission only after **two different logical inputs from different conversation owners, or distinct ownerless work items, go unanswered on the same binding within five minutes without an attributable answer between them**. Deduplicate by authorized conversation where known, otherwise the stable logical work input; neither another attempt, recipe or revision of the same conversation nor a restarted/rerouted copy creates a new vote. Keep only the bounded recent evidence needed for this threshold; reset it on a current attributable answer or binding retirement. Service stop, lease recovery and other purely local interruptions do not vote. A repeated timeout for one conversation remains on its prompt/hourly/daily slots without repeated inspections or a destination-wide pause from that conversation alone. An independently unavailable Team session or actual allowance rejection still gates new work, regardless of the counter. A sibling answer may clear dispatch suspicion, not an allowance or session wait requiring new inspection. Do not revoke permitted in-flight calls merely because of a temporary pause.

**One real recovery check, selected at release.** After a matching no-prompt inspection, admit at most one eligible current Team check as the trial. Prefer a fresh eligible check that did not contribute to the failure evidence; otherwise pick the oldest eligible check not implicated in the incident. Skip an oldest known-slow suspect when such an alternative exists. Only if there is no eligible alternative use the oldest due suspect, with stable job ID as tie-breaker. Re-evaluate the choice on each release, including after a failed trial; if an eligible new check arrives before trial admission, it can take that place. Do not preempt an already admitted trial; in that case fresh work waits behind at most that one Team guard, not a backlog of suspects. If none is eligible, wait for a due slot or new eligible work. The trial uses that check's existing slot or initial send, never a synthetic or additional probe. A complete attributable response, even unusable, establishes availability unless it is allowance rejection or a positive mismatch. Then reopen the normal two-check drain. No answer or allowance rejection keeps recovery gated, advances only the trial's check schedule, and backs off session checks. Restore the recovery record and reconcile any ambiguous trial at startup without a duplicate send. Do not require manual quota recovery.

Every handoff checks current account, workspace, model, runtime, route, policy, `allowedBilling`, grant, expiry and exposure in the writer admission transaction. Charged credits require separate current permission; missing or expired permission means zero sends, including for the trial. A retry cannot create, extend or widen permission. A positive `identity-or-billing` mismatch retains owner-review fencing and may cancel revoked permits. After the owner resumes, revalidate and rejoin the saved phase. At publication require current admitted call ID, generation, role/route, owner, authorization and source proof, and a complete valid result. An earlier call cannot publish after its attempt is superseded, even if a newer send also fails. Keep usage for each attempt.

#### Storage recovery and wake owners

Set the existing `#unsettled` gate before releasing capacity on failed AI settlement or result save. Keep call/claim IDs and binding/operation metadata; discard the unsaved answer. If Jobs writes work, use existing `blocked` with a reason-matched wake and release the reply's local AI hold. Retry local writes from one second up to 30 seconds. Writer-backed health shows storage recovery, not a cached ready snapshot; no committed-read fast-path bypass. Other destinations may still dispatch. On successful write preserve known usage or mark the possible send indeterminate, then save interruption, next slot and applicable provider recovery before clearing the gate. API uses its ordinary probe; Team uses no-prompt inspection and one due permission-checked real send. Never send a prompt to test SQLite, buffer an unsaved answer, buy an extra storage retry or repeat committed publication. If database-wide failure prevents required finalization/renewal and the worker exits, report unavailable and reconcile saved admitted records on the next startup.

Separate the API rejection capacity wait from endpoint pause. Preserve the three-distinct-rejection/five-total admission limit and five-distinct escalation for fresh work. Wake on every occupying release, including unreadable, obsolete, cancelled, expired and crashed calls. Matching `finishProbe` proof still reopens escalated stops once. Existing `ai-failed-input` wakes come from `wakeChangedModelInput` in asks, attention, grouping, embeddings, generated properties and outcome evidence; queue `wakeOnInputChange` for topics; `AiRuntime.routeChanged` with the retired-revision lookup; escalated `finishProbe`; and `SubscriptionWriter.configurationChanged` for stopped Team splits moved to a remote route. `pruneAiState` issues final retirement wakes. Keep these paths and the late-park watermark. A time wake does not reselect a profile.

| Wait | Wake or retirement | Owner |
| --- | --- | --- |
| `ai-failed-input:<logicalKey>` timed or terminal | Saved deadline and scoped release; material input/profile/route change or retirement. Time never wakes a terminal stop; matching API probe reopens only its escalated members once. | AI drain, producer and configuration writer |
| Expired/exhausted carrier with admitted send | Reconcile fenced send once and rebind at due release if current. Publication, coverage, supersession or withdrawal retires it. | AI startup/due recovery and producer |
| `attention-check-active:<address>` | Release marker on AI wait/defer, interruption, success, terminal stop, covering publication, supersession or withdrawal. Keep it on Slack source park. | Asks coordinator |
| `attention-rules-reply-check:<address>` | Properties observer wakes on the same marker release; if admitted evidence remains unknown, wake on evidence publication or withdrawal. Keep Slack source guard. | Attention Judgments via Asks Properties observer |
| Slack source access/readiness, history gap or session | Existing matching source wake resumes parked work with marker and generation retained. Authoritative revocation withdraws it. | Slack/source and Asks writers |
| API timeout diagnostic | Matching live or test result. Repair pending on boot, finish ambiguous admitted test without another diagnostic, or transfer to ordinary pause. | AI diagnostic job and startup recovery |
| `ai-endpoint-paused:<id>` | Matching inference proof then scoped release, or binding retirement. Repaired key enables a probe; restore missing probe deadlines. | AI runtime and configuration writer |
| Team temporary session inspection or pre-handoff preparation unavailable | Durable automatic session recheck, then a permission-checked real trial if ready. No retry slot while no handoff is possible; no owner action without positive mismatch or actual permission loss. | Team writer, runtime and AI drain |
| Team distinct-input unanswered gate or allowance gate | Matching inspection then one eligible trial, preferring fresh unaffected work. Attributable trial answer opens two-check drain; failure backs off. Genuine allowance rejection is not cleared by an earlier sibling. | Team writer, runtime and AI drain |
| Team owner-only review | Owner restores current permission/grant or resolves positive mismatch and resumes; rejoin saved phase after checks pass. | Team writer and owner |
| Released batch or FIFO capacity | Completed, reparked or retired members free next batch; FIFO grant or short defer resumes a capacity waiter. | AI drain and Jobs destination |
| Rejection capacity / `ai-input-in-flight:<callId>` | Matching release on settlement, cancellation, expiry or startup recovery, then scoped wake/retirement. | AI dispatch and Jobs |
| Storage dependency | Local commit, then API probe or Team session and real-check recovery; startup takes over after worker failure. | AI writer and provider runtime |
| Route/space setup, embedding startup, import, projection, vector or other producer prerequisites | Existing committed readiness or withdrawal, not elapsed time alone. | Configuration, source and domain writers |
| #86 upgrade hold | Existing retirement/route rules only; no #95 resend. | Existing upgrade path |

#### Work covered, status reads and diagnostics

Apply the runtime to asks, replies, attention, grouping pair/split judges, remote vectors, topics, generated details/summaries and outcome evidence. Retain last authorized evidence, grouping, vector space/batch identity and memberships when checks fail. No merge, split, empty judgment, completed index, handled ask or new request follows from failure. Use true owner references. Local embeddings retain installation, readiness and compute behavior; their terminal/save failures appear as incomplete search work. Team applies only to already supported recipes.

Add authenticated `GET /v1/ai/incomplete-checks` to typed REST/SDK. Accept opaque `after` and limit 1–25 (default 25). Return authorized conversation reference and label, Check kind, closed reason/condition, nullable `retryAtMs`, `next` and fixed-size ownerless summaries. Seek by stopped/waiting rank, change time descending, Check rank and stable owner/check keys. Bind cursor to session/viewer and discard anchors on access invalidation. Use existing auth errors, 400 for invalid query and 503 for unavailable authority/storage.

Filter current conversation, source and place access **before** ordering, limit, lookahead or computing ownerless earliest date. Projection is not proof. Use indexed predicates, at most 26 visible conversation rows including lookahead and bounded summaries, not a Jobs/history scan. Revalidate label proof and access at response admission; hide old data on access invalidation and reject stale responses. Reader rechecks at open. No disk page cache, new unrelated stream, provider traffic or Keychain I/O for status. Log closed outcome, wake, phase and usage without prompts, names, source text, credentials or raw provider errors. #108 could reuse scoped pause, saved eligibility, incomplete-check projection and usage accounting. Build no spending or cost-display policy here.

#### Draft ADR-016 replacement — waiting for owner approval

Replace only **Decision**, **Consequences**, and **Alternatives considered** after approval. The two existing alternatives follow the new alternative unchanged. This is the exact proposed replacement text, not an approved ADR change:

```markdown
## Decision

For a named **Claude Team** seat using published Claude Code, Accomplice controls which checks it
sends and when. The owner approved the original scope on 2026-12-16 at 00:34:15 UTC
(feedback `fb_e2a9445c-e98e-4958-bfb1-e4f80411dcda`, human message
`c5c7b5e1-7e30-4d04-9b10-664571ce6279`) and changed the retry rule on 2026-12-23.

Before every send, including a retry, check the account, workspace, exact model, and runtime
controls. Send through that same session only after saving a durable record of the send under
current owner permission, billing evidence, route selection, and any required exposure
authorization.

Retry a check that gets no answer on the same schedule as any other provider: once when Claude
Team is available again, once an hour later, then once a day. A timeout, a service stop or crash,
and a send whose delivery is unknown all count as no answer. So does a rejection because the
allowance ran out. This applies to every kind of check, including split scans. These retries don't
count toward the limits in the next paragraph. A restart or route change keeps the check's place in
the schedule.

When Claude answers but Accomplice can't use the answer, the existing limits stay. A regular split
scan gets one answered send per unchanged input. Other checks get two, under their existing repair
conditions.

Use charged credits only under the owner's separate, current permission. A retry never extends or
replaces that permission. If it is missing or has expired, the check waits for the owner. A mismatch
in the account, workspace, or billing also waits for the owner.

Publish only a complete, attributable result that passes parsing, validation, and the current
permissions, route, and source evidence checks. A late answer to an earlier send never publishes.

## Consequences

- Claude may have received a check whose answer never arrived. Retrying it can use the allowance
  more than once for the same check.
- A check that never gets an answer is sent about once a day until it succeeds, its input or
  profile changes, or it is no longer needed.
- Claude Code can continue internally after handoff or even after abort. Accomplice provides no
  upstream request ceiling or dollar ceiling.
- Show confirmed submissions, indeterminate handoffs, observed continuation, and reported tokens
  separately. List-price estimates are not actual debit. Actual Team debit remains unknown unless
  independently reported.
- This decision does not extend to ChatGPT Business, other provider routes, or embeddings. It
  does not authorize a live qualification, production rollout, or fallback.

## Alternatives considered

- **Never resend a check that Claude may have received.** This was the rule until 2026-12-23. One
  timeout or restart could leave a check unanswered for good.
- **Require a hard upstream request and dollar ceiling.** Keep Team disabled until the runtime
  exposes those controls. The owner accepted the narrower submission contract instead.
- **Treat the installed runtime like a metered API endpoint.** Reject this: an SDK turn is neither
  an upstream request count nor a billing receipt.
```

#### Verification and tradeoffs

Use fake fetch and Team sessions, synthetic conversations, injected clocks, commit/grant barriers and a file database. Count sends and API probes separately for every issue reproduction. Cover API answers past 15 seconds but within the limit, repeated outages and interruptions, quota clearance, isolated slow input, all rejection-capacity endings, fallback statuses and guarded repeats. Restore a pending diagnostic and reconcile an ambiguous admitted diagnostic without resending. Assert exact counts for all-unreadable API language (three), invalid vectors (two), refusals (two), and length/truncation (one). Verify missed daily slots and unchanged-input route moves do not reset the phase.

Interrupt an admitted reply more than four times across prompt, hourly and daily phases. Hold detection before admission with a test barrier so it cannot publish covering evidence during that test. Assert terminal cause, one successor at release and no phase reset; cover the three-attempt property path and ordinary non-lease cleanup. Separately, with no peer message, decline the reply check then publish detection covering the exact reply. Its job, slot and Settings row retire together; advance to the next-day time and count one reply-check send total. Partial coverage does not retire it. Preserve the Slack source-hold marker and generation test. Start Done fixtures with a daily AI wait and a permanent stop; a fresh peer request runs without the old hold, can reopen Done on a valid result, and cannot revive the old slot. “Thanks!” keeps Done. Cover stale publication, supersession races and duplicate or metadata-only events.

Count fake Team sends in these cases:

- Offline startup with a valid persisted grant and unexpired charged-credit permission: inspection cannot obtain a session, health shows a temporary wait, and zero prompts send while offline. Existing grant, authorization and saved phase remain unchanged. Restore the matching session and recover without owner action through one eligible real trial. Repeat with expired permission and assert no trial sends.
- Preparation fails before handoff while another Team call is active. Count zero prompts for the failed preparation or new work during the temporary wait, no consumed slot/allowance or dispatch vote, and no generation close or sibling abort. The already admitted sibling may publish. Matching session recovery resumes unattended; a positive mismatch uses owner review instead.
- With no other Team traffic, drive one persistently slow conversation through prompt, hourly and multiple daily slots. Assert exact scheduled sends, no repeated diagnostic or destination closure from that input, and prompt admission of a new check in another conversation. Separately create unanswered sends in two distinct conversations within the evidence window; keep the oldest suspect waiting, introduce a fresh eligible check, and verify the single trial chooses the fresh check. No backlog sends before verified recovery.
- Crash after split and non-split handoff, restart and retry without charging answered allowance. Cover allowance rejection recovering automatically, allowance recovery with expired charged-credit permission sending nothing, positive account mismatch waiting for owner resume, and an earlier late answer that cannot publish. Inspection sends zero prompts. Test an 80-second answer, one past 90, earlier grant expiry, oversized context, and the two-wave capacity-defer case.

For hundreds of outage and coincident-deadline waits assert two released members, no more than two sends in flight, fresh work ahead of later batches, and no pause from release alone. Force a pre-grant timeout and grant race. Inject isolated AI save failure with working Jobs writes; observe blocked finalization, paused health and API probe or Team session-plus-real-check recovery without restart. Separately exercise worker-fatal write failure and file-backed startup recovery. A committed answer never repeats. Test bounded pages, authorized ownerless dates, both access-loss races and removal after successful or covering publication.

Use focused unit and in-process tests and the deterministic migration seam. No sleeps, paid calls, slow shard additions, shard moves or longer CI budgets; shard 1 reached 556 of 600 seconds. Run `pnpm verify` after implementation and report unrun groups. No implementation checks ran during authoring. Small batches bound backlog delay at the cost of some catch-up throughput. Retrying indeterminate Team delivery can spend allowance again; it never grants charged-credit permission or permits duplicate publication.

## Task list

*(Added by task decomposition stage. Planning only; does not authorize implementation.)*

- [ ] **Story: Preserve AI checks and their next eligible attempt**
  - [ ] **Task: Recheck main after #213**
    - **Description**: Verify producer ownership, reply holds, terminal-cause lookup, Team admission, publication and migration seams. Escalate any need for wider Jobs changes.
    - **Acceptance criteria**:
      - [ ] Build waits for #213 and does not change list ordering or choose a migration number before rechecking main.
    - **Dependencies**: None
  - [ ] **Task: Classify outcomes and enforce provider deadlines**
    - **Description**: Add closed outcome evidence, grant-started guards and named API and Team deadlines; preserve Team context and earlier expiry.
    - **Acceptance criteria**:
      - [ ] API length and fallback-status classification works without retaining provider text, and probes stay short.
      - [ ] Fake Team results at 80 seconds publish; results past 90 follow no-answer recovery; earlier expiry fences the call and oversized input sends nothing.
    - **Dependencies**: Recheck main after #213
  - [ ] **Task: Persist slots and rebind interrupted checks**
    - **Description**: Implement durable admission, timed parking and guarded producer rebind from committed lease-expiry evidence without changing Jobs attempt policy.
    - **Acceptance criteria**:
      - [ ] File-backed interruptions beyond Jobs limits, route changes and missed slots preserve phase and one due send; normal exhaustion does not reissue.
      - [ ] Counted API cases match the specified repair and next-day allowance, and new input does not send a superseded slot.
    - **Dependencies**: Classify outcomes and enforce provider deadlines
  - [ ] **Task: Release AI reply holds and retire covered replies**
    - **Description**: Separate pending ownership from active checking, preserve Slack source holds, retire covered replies atomically and handle peer supersession.
    - **Acceptance criteria**:
      - [ ] Daily-wait and terminal-stop cases release both AI holds; a valid new peer request reopens Done and “Thanks!” does not.
      - [ ] Covering detection after one declined reply prevents a next-day reply send and removes its entry. A Slack-held reply retains its marker and generation.
    - **Dependencies**: Persist slots and rebind interrupted checks
- [ ] **Story: Recover providers without flooding them**
  - [ ] **Task: Release batches and restore API diagnostics**
    - **Description**: Keep FIFO and defer, persist first-time API timeout tests, and preserve API capacity and healthy-probe wakes.
    - **Acceptance criteria**:
      - [ ] Outage and timed cohorts honor batch and grant limits, and a capacity defer consumes no send or attempt.
      - [ ] Pending diagnostic survives restart, an ambiguous admitted one is not repeated, and a permanently slow input does not repeatedly pause unrelated work.
    - **Dependencies**: Persist slots and rebind interrupted checks
  - [ ] **Task: Preserve Team permission through temporary session failures**
    - **Description**: Distinguish unavailable inspection/preparation from positive mismatch and retry the no-prompt check without using a slot or aborting siblings.
    - **Acceptance criteria**:
      - [ ] Offline startup and pre-handoff preparation failure send zero prompts during the outage, preserve current permissions and recover without owner action. An already admitted valid sibling can publish.
      - [ ] Positive mismatch still waits for the owner and expired permission still prevents all new sends.
    - **Dependencies**: Classify outcomes and enforce provider deadlines, Persist slots and rebind interrupted checks
  - [ ] **Task: Recover Claude Team through one due real check**
    - **Description**: Use the shared no-answer schedule and distinct-input gate. After inspection, prefer an unaffected fresh check over a known-slow suspect for the single trial.
    - **Acceptance criteria**:
      - [ ] A single chronically slow conversation never closes Team by itself; another conversation runs promptly. Distinct-input and allowance failures use one real trial, with no prompts from inspection.
      - [ ] Counted split/non-split crashes and allowance recovery preserve phase and allowance rules, and late replies do not publish.
    - **Dependencies**: Release batches and restore API diagnostics, Preserve Team permission through temporary session failures
  - [ ] **Task: Recover failed saves under each provider policy**
    - **Description**: Show the local storage gate, record interruption on successful write, and use ordinary API or Team recovery without extra sends.
    - **Acceptance criteria**:
      - [ ] Isolated failure recovers without restart or stale ready badges; worker-fatal failure reconciles on boot and committed publication does not repeat.
    - **Dependencies**: Recover Claude Team through one due real check
- [ ] **Story: Show incomplete work and record the approved decision**
  - [ ] **Task: Read authorized incomplete status**
    - **Description**: Add bounded typed seek, ownerless summaries and authoritative health, including temporary Team waits versus owner-only blocks.
    - **Acceptance criteria**:
      - [ ] Access precedes limit, lookahead and summary dates; revoked work cannot leak names, links or counts, and completed work clears status.
    - **Dependencies**: Recover failed saves under each provider policy, Release AI reply holds and retire covered replies
  - [ ] **Task: Present the approved Routing copy**
    - **Description**: Use shared components for approved labels, reason and next-step sentences and notices.
    - **Acceptance criteria**:
      - [ ] Offline Team uses provider-wait copy, owner-only waits use Review Claude Team, and unauthorized rows and stale ready data do not render.
    - **Dependencies**: Read authorized incomplete status
  - [ ] **Task: Apply the approved ADR-016 replacement**
    - **Description**: After owner approval of the spec and wording, copy the replacement into `context-human/adrs/adr-016-claude-team-submission-admission.md`, update `last_updated` and its line in `context-human/adrs/index.md`, and update `context-agent/decisions/claude-team-fencing.md`.
    - **Acceptance criteria**:
      - [ ] The three ADR sections match the approved text word for word, the date and index line are current, and the agent decision describes scheduled unanswered sends with current permission gates.
      - [ ] No other human document changes.
    - **Dependencies**: Recheck main after #213
  - [ ] **Task: Record runtime decisions and verify release readiness**
    - **Description**: Update the AI wiki and code map, record runtime decisions, and verify before the full AI import.
    - **Acceptance criteria**:
      - [ ] The agent wiki and decisions describe implemented behavior; verification reports actual results and unrun groups without paid calls or shard changes.
    - **Dependencies**: Present the approved Routing copy, Apply the approved ADR-016 replacement
