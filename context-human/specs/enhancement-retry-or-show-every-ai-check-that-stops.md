---
created: 2026-12-24
last_updated: 2026-12-24
status: draft
issue: 95
specced_by: autocatalyst
---
# Enhancement: Retry or show every AI check that stops

**Scope: M.** Keep Jobs queue order, attempt limits, and expiry policy. An admitted AI check owns its retry schedule independently of its Jobs row. If lease recovery exhausts that row, the AI producer can enqueue one guarded successor at the saved retry time without reviving the old row or resetting the input budget. Release recovery work two checks at a time per endpoint. Start the remote destination timer at grant and use the existing `defer` if capacity is unavailable. A waiting reply check keeps its retry record but does not hold up checks for new requests or attention. Bring any need for broader Jobs changes back to the owner before building.

Build after #213 merges. Recheck producer, access, publication and migration assumptions on that main; do not choose a migration number now. Land before the full AI-enabled import. Stop for the owner's decision if this requires a general job system, a daily spending limit or cost display (#108), or changing how much conversation material is sent. Do not re-drive #86 upgrade holds, change Done or list ordering, or work on Browse backup restore. Recovery without restart covers AI save failures while the writer can still finalize Jobs. A database-wide failure that takes down the worker uses the existing service exit and restart path.

**Settings copy exceptions:** For lease loss while Accomplice is running, use “This check stopped before the answer arrived.” If a profile has no editable output limit, use “To check it, choose a profile that allows longer answers.” Once local writes recover and a regular probe is pending, use “Accomplice couldn't save the answer. Accomplice will try again when the AI provider is available.” rather than saying the app is still trying to save.

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) selects a profile for each task, validates results, and records usage. This spec changes recovery and Settings behavior in [Let model work settle, stop, and recover](enhancement-model-work-churn-provider-failures-invalid-output.md). Keep the [durable jobs](feature-change-log-durable-jobs-worker.md) and [Done and mute](feature-mark-items-done-or-muted.md) contracts.

## What

Keep checking when a provider gives no answer. Retry unusable answers only as specified below, then show why the check stopped. Settings also shows checks waiting for another try. A waiting or stopped reply check does not prevent Accomplice from looking for a new request. A failure is not a finding: a Done conversation returns only when a valid check finds a new direct request for the user.

## Why

Repeated outages, slow replies, or interruptions can quietly end a check. A reply check can also leave later messages waiting behind it. In either case a new request in a Done conversation can stay hidden. Recovery should not depend on another message, and a check that could not finish should not look like one that found nothing.

## User stories

- The owner can leave AI work running through an outage, sleep, or restart without re-queuing checks by hand.
- The owner can see which accessible conversations could not be checked, why, and whether Accomplice will try again.
- The owner can keep a conversation Done through a failed check or a routine reply and see it return on a later valid new request, even if an earlier reply check could not finish.
- The owner can keep checking new messages while older checks catch up or one conversation repeatedly times out.

## Design changes

*(Added by design specs stage — delta on AI provider configuration.)*

### Placement and navigation

In `apps/mac/src/ai/settings.tsx`, add **Incomplete checks** below **Task routes** on **Settings › AI › Routing**. Do not add a tab or show it in first-run setup. Keep provider notices in existing route and endpoint locations.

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

Use shared Settings headings, table, status text, and buttons. Columns are **Conversation**, **Check**, and **Status**. Show the current permission-checked display label, or “Conversation” if the row is authorized but its title cannot be shown safely. Put an **Open conversation** button below the label and include the label in its accessible description. Open the existing reader without altering Done. Never show an excerpt or provider text.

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

Show stopped rows first, newest stop first, then waiting rows, newest reason or retry-state change first. Break ties by Check order above, then stable conversation and check IDs. Polling and unchanged writes do not change recency. Use the same layout for one entry as for many. Show up to 25 conversation rows per page, replacing pages with **Previous** and **Next** as applicable. Show no total. If a refresh empties the page, return to the first page. Read when Routing is shown and refresh on the existing visible Settings cadence, focus, reconnect, configuration save and access invalidation. Do not reuse a page from another visit or session.

- Loading: “Loading incomplete checks…”
- Empty, when neither list has visible work: “No incomplete checks.”
- Error: “Accomplice couldn't load incomplete checks.” with **Try again**. It rereads Settings; it does not send an AI request.

### Status copy for approval

Show one reason and one next-step sentence. Use the current blocker rather than a dated promise when a pause prevents a send. Substitute the actual local date and time in the dated example.

| Reason | Text |
| --- | --- |
| Connection error or 5xx | The AI provider didn't answer. |
| Timeout | The AI provider took too long to answer. |
| Rate limit | The AI provider is limiting requests. |
| Quota or billing | Your AI account reached its usage or spending limit. |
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

| Next step | Text |
| --- | --- |
| Dated retry | Accomplice will try again on Dec 24 at 10:40 PM. |
| Due now, including waiting in a recovery batch | Accomplice will try again soon. |
| Waiting for the provider | Accomplice will try again when the AI provider is available. |
| Waiting for a key | Check the key in Endpoints and credentials. |
| Rejected model or settings | Check the model and settings in Profiles. |
| Waiting for storage | Accomplice will continue when it can save again. |
| Waiting for the timeout test | Accomplice will try again after it tests the connection. |
| Stopped | Accomplice will try again when this conversation or the AI profile changes. |
| Too long | To check it, choose a profile that accepts longer conversations. |
| Cut off | To check it, raise the output limit in Profiles. |

Put **Other incomplete checks** below the table and pager when authorized work has no single conversation owner. Use “Grouping conversations”, “Updating search”, and “Assigning topics”, in that order. Show one summary per kind, reason and waiting condition or stop. Use “This content” instead of “This conversation”, and “when the content or the AI profile changes” for a stop. A dated summary uses the earliest eligible time among authorized items in that summary; if any is due, use due-now copy. Keep blocked items in separate summaries. Show no names, links, inputs or totals. Omit mixed-source work whose authorization cannot be proved. Hidden work does not affect labels, dates, empty states or pagination hints.

Use these notices in existing locations:

- Storage: “Accomplice paused AI checks because it couldn't save an answer. It will keep trying to save.”
- After an outage, while checks still wait: “The AI provider is available again. Accomplice is catching up on waiting checks.”
- Claude Team, owner action needed: “Review Claude Team settings to continue this check.” with **Review Claude Team**.
- Claude Team, unknown delivery: “Accomplice can't tell whether Claude received this check, so it won't send it again.” This replaces the normal reason and next-step pair for that hold.

On generic health-read failure use the existing “AI settings are unavailable.” and suppress cached ready statuses. Show a probe time only for a scheduled probe. Show the catch-up notice only when the provider is available and its cohort still has waiting checks. A reply check waiting for a later turn shows its status in Settings, not a conversation-level indicator that blocks new work.

## Technical changes

### Affected files

- `apps/service/src/{ai-runtime,ai-jobs,ai-broker,ai-worker-port}.ts` — classify, admit and settle calls, maintain durable retry and diagnostic records, release batches, and recover failed writes.
- `packages/ai/src/clients/{transport,anthropic,openai-compatible}.ts`, `packages/ai/src/{provider,outcomes,schema}.ts`, and the next store migration — typed evidence, deadlines and durable AI state.
- `packages/jobs/src/{worker,destinations,types}.ts` — opt-in remote AI pre-grant wait and grant-started guard. Expose the committed terminal cause through a narrow read-only Jobs helper if no equivalent exists after #213. Do not change callback signatures, queue order, finalization, claim counts, expiry, or generic attempt limits.
- `packages/attention/src/asks/{coordinator,view-read}.ts`, `packages/attention/src/judgments.ts`, and producer paths in `packages/{conversations,embeddings,topics,lifecycle}/src/` and `apps/service/src/embeddings-worker.ts` — separate reply retry ownership from downstream holds, propagate owner references and dispositions, and reissue interrupted work through existing producer enqueue paths.
- `apps/service/src/{ai-http,ai-writer,database-worker,database-client,database-protocol,ai-subscription,claude-runtime}.ts`, typed contract, SDK, and `apps/mac/src/ai/settings.tsx` — authoritative health and status reads, Team projection and presentation.
- Focused tests, `context-agent/wiki/{ai,code-map}.md`, and `context-agent/decisions/` — verification and agent notes.

### Changes

*(Added by tech specs stage — delta on the existing runtime and budget.)*

#### Baseline and invariants

At code baseline `b50ce93`, `reserve` increments the input reservation before dispatch; `knownFree` releases only listed HTTP statuses. Network errors, timeouts, 5xx and interruptions can leave two reservations and an unwakeable wait. Dispatch sets `#unsettled` on settlement error without local recovery. `streakFull` shares the endpoint pause reason and misses wakes on invalid or obsolete outcomes. Settings does not read input stops. Both SDKs use 15-second timeouts and zero SDK retries; the embedding caller passes zero immediate repairs. Jobs counts each claim, and its lease recovery can exhaust the row. `onDead` receives the ID and trigger sequence, not the terminal cause. The reply coordinator holds ask generation on `pendingGeneration`; attention separately holds on `asksChecking` or unavailable admitted ask evidence. A peer message can refresh generation without clearing that reply hold. The issue reproductions were on `ea8b021`; neither live timing nor Team behavior was measured. #93 is a sketch, not a patch to port.

Follow [ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), [ADR-006](../adrs/adr-006-ai-provider-configuration.md), [ADR-009](../adrs/adr-009-background-work.md), and [ADR-016](../adrs/adr-016-claude-team-submission-admission.md). The writer owns admission, retries and usage; the broker owns credentials and network calls. Do not hold a transaction or publication permit across provider I/O. Preserve recipe identity, execution pins, authorization, source and publication fences. Only guarded publication changes accepted ask evidence or Done. A validated empty finding is usable; failure is never “nothing found.”

#### Outcomes, accounting and next action

Fence obsolete and unauthorized work first. Honor positive auth, quota, rate and configuration evidence before generic HTTP fallbacks. Record each admitted possible send in usage without assuming billing. Count probes separately; a queued wait or proved pre-send cancellation is not an inference.

| Outcome | Class and next action | What counts; Settings reason |
| --- | --- | --- |
| DNS, connection error or 5xx without stronger evidence | No answer. Pause the endpoint, run the ordinary shared probe and use the saved no-answer slot on recovery. | One possible send; no answer allowance. Connection error or 5xx. |
| Inference deadline or SDK transport timeout | No answer. Use the first-time diagnostic below and the saved no-answer slot. An isolated timeout does not pause the endpoint. | One possible send. Timeout. |
| 429 or recognized rate code; 402 or recognized quota/billing code, including on 400 or 429 | Provider problem. Keep ordinary pause and probe with valid Retry-After. Unsent work has not used a slot. | One request, no answer allowance. Rate limit or Quota or billing. |
| Bad key or rejected access, including 401/403 | Provider problem. Do not poll a known rejected binding. Repair or explicitly recheck credentials, then confirm with one ordinary inference probe. Discovery alone is not readiness. | One request. Key or access. |
| Explicit model or static settings error, including known `model_not_found` on 404 | Profile problem. Keep generation-checked setup handling; do not invalidate unrelated routes or automatically resend on the invalid profile. | One request. Model or static settings. |
| Bare 400/422 or other explicit request rejection | No usable answer. Stop the basis. Fresh distinct rejections can contribute to escalation; a matching healthy probe reopens only escalated members once. | One request even if known free; at most one escalation repeat. Other rejection. |
| Bare 404, 408, 409 or other unrecognized status mapped to `provider-rejected` today | Provider problem. Keep ordinary pause/probe on first result. Matching proof authorizes a single repeat for its triggering basis; a repeat rejection stops without re-pausing. HTTP 408 is not a local deadline. | Each request once; probe separately. Other rejection, with provider wait while paused. |
| Explicit refusal, including policy refusal | No usable answer. One next-day attempt, no immediate repair after refusal. | At most two sends in a refusal-only sequence. Refusal. |
| Blank, unreadable, invalid shape or content | No usable answer. Keep one immediate API language repair where supported, then one next-day slot if still unusable. Remote vectors skip immediate repair and get only the next-day slot. | At most three sends for unreadable language or two for invalid vectors when every send answers. Unreadable. |
| Too-long input, including 413; explicit output truncation | Too long. Stop on exact input and effective profile, including during repair. Do not resend or auto-increase limits. | Existing request only. Too long or Cut off. |
| Obsolete result or lost access | Not a failure of the current obligation. Settle usage and release capacity; do not publish or change current retry state. | Any admitted send counts; no obsolete or unauthorized row. |
| Service stop, crash mid-call or lease loss after admission | No answer if no outcome survived. Recover the send and saved slot even if Jobs exhausted its carrier. Local interruption alone does not pause the provider. | One possible send. Service stopped or the lease-loss exception. |
| Storage error settling or saving | Treat unsaved work as interrupted. Repair the local write, then use ordinary pause/probe and the saved no-answer slot. | Preserve original usage and count the scheduled resend. Storage. |
| Attempts exhausted for a genuine execution failure | Stop current authorized work visibly; do not fabricate a result or resend. An admitted interruption with a surviving retry obligation is not this case. | No extra send. Attempts used up. |

For OpenAI-compatible inputs recognize 413 or allowlisted structured codes `context_length_exceeded`, `input_too_large`, `request_too_large`, `prompt_too_long`, and `input_length_exceeded` in nested or normalized SDK fields. For Anthropic use 413, `request_too_large`, or explicit length codes. An Anthropic 400 with generic `invalid_request_error` counts as length only for the bounded, anchored `prompt is too long: <digits> tokens > <digits> maximum` format. Emit only the closed outcome, not the text. Unknown 400 remains request-rejected. Recognize documented `max_tokens` or `length` completion stops, not token totals or malformed JSON.

#### Durable slots and dispatch

Keep `ai_input_budgets` at **0–2**. Initial and immediate language repair use that allowance; a next-day send uses a separate durable slot rather than a third reservation. An unanswered send remains in usage, including possible billing, but does not permanently spend an answer allowance. Team counters stay separate.

Add `ai_check_retry` keyed by exact basis ID. Persist producer obligation and trigger identity, Jobs carrier, recipe/profile/space and binding/recovery generation, authorized viewer/source and optional conversation owner, closed disposition and reason, no-answer phase, immediate-repair and next-day state, eligible UTC deadline in integer milliseconds, active call/claim and send time, diagnostic reference and completed diagnosis for the binding, released batch membership and disposition-change time. Keep enough proved reply trigger identity to revalidate a stopped check after a genuine profile or material input change; it is not a pending-generation hold. Index deadlines, binding/generation, active recovery and authorized status seek. Use one deterministic additive migration, no SQL clock or random values, no migration or compatibility layer for old holds, and bounded retirement. Do not store request or answer text.

1. **No answer:** One prompt recovery slot, then one hourly slot, then daily. The prompt slot becomes eligible on matching provider proof, a completed isolated timeout test or local interruption reconciliation with the destination available, including at restart. If that send gets no answer, schedule one hour from admission. After an unanswered hourly send, schedule 24 hours from admission and continue daily from actual sends. An outage or sleeping Mac can make one slot overdue, not reset the phase or add missed sends. Unsent work has not consumed a retry.
2. **No usable answer:** A first unreadable API language reply permits its existing immediate repair. If still unreadable or refused, schedule one separate next-day slot 24 hours after settlement. A first refusal or invalid remote vector goes directly to the next-day slot. Another unusable answer at that stage stops. Length or terminal rejection overrides any slot. If a repair or next-day send gets no answer, continue that outstanding stage under the saved no-answer schedule; do not grant another repair or next-day allowance.
3. **Probe repeat:** Keep the binding/generation check for the unrecognized-rejection trigger and escalated members. Usable matching proof reopens only these current obligations once. Mark the repeat at admission; another generic rejection stops without growing a streak or pausing again. An unanswered repeat follows its saved no-answer phase and retains the repeat guard. A probe does not refill an allowance or reset a timed phase.
4. **Park timed work rather than delaying a Jobs row:** An hourly, daily or next-day wait returns existing `blocked` on `modelInputWait(canonicalLogicalKey)` (`ai-failed-input:<logicalKey>`). The deadline lives in AI state. The drain emits a scoped wake only when the saved slot is due and released. Existing changed-input and route wakes can release the job earlier, including a wake racing a late park. Retire superseded retry eligibility with the producer transition; admission checks the basis again. Use producer-job `defer` only for the short pre-grant capacity wait, not a retry clock.
5. **Admit once:** Recheck current basis, producer trigger, access, binding, lease, due time and batch membership before waiting and at writer admission. Consume the slot, write active call/claim and record usage start in one transaction. Fence one active send per basis across attention lanes. Proved pre-send cancellation leaves the slot available; an indeterminate send follows the saved phase. Guarded publication clears the entry. Material changes may select a new basis through existing handoff rules. Unchanged triggers and cosmetics do not reset the original budget; withdrawal and supersession retire without sending.

#### Reply-check ownership is not a hold on new requests

Keep two meanings separate in the asks coordinator. `pendingGeneration` and trigger ownership identify an unresolved reply that can still be retried. The existing `asksChecking` projection identifies an actively progressing check that temporarily holds other work. Initial live execution and an immediate repair may use the short hold. A retry parked on a deadline, provider, diagnostic, storage or setup wait, a capacity defer, or a fenced interruption releases it. A terminal check records its stop and clears pending reply ownership as well. Keeping a retry record or a Settings stop must never set `asksChecking` by itself.

On a guarded transition out of active checking, project `asksChecking = false` and wake `attention-check-active:<address>` in the same writer transaction; use the existing Properties observer in Judgments to wake `attention-rules-reply-check:<address>` and reconsider attention on the committed ask inputs. A parked or stopped reply must release both holds even if there is no newer message. Check the active marker, not merely `pendingGeneration`, in ask generation's capture and publication guards. Retain the independent attention prerequisite that admitted ask evidence must actually be available: if it is unknown, reconsider when ask publication or withdrawal changes the evidence, never substitute an empty ask set. Clearing the marker is bookkeeping, not a changed recipe by itself and not permission to spend an extra unchanged-input call. A retry that resumes in the background does not reacquire the conversation-wide hold. Guard any reply and generation publication with current producer identity and accepted ask revision so they cannot overwrite a newer ledger.

In the existing accepted-message reconcile path, a **new, admitted, live message from another author** in the conversation supersedes an older unresolved reply check that has not published. Identify the author and current conversation through the existing authorized source/projection path. Do not treat duplicate delivery, replay, a reaction, an unchanged body, or a metadata-only update as a new message. If a reconcile slice has multiple accepted messages, use their existing source/trigger ordering: do not cancel a newer own-reply generation on account of an older peer message in that slice. Retire the older reply carrier and its timed/batch slot, clear its active marker and pending trigger if present, and enqueue normal new-request detection from the changed input in the same producer transaction. If the prior check was already stopped, there is no pending owner to clear; supersede its old visible stop when the input changes and enqueue normal detection. An admitted old call may finish usage accounting but cannot publish or recreate its wait. Preserve ask handling records and Done: only a subsequent valid publication may establish a new direct request or mark an ask handled. An unchanged “Thanks!” finding no new request cannot reopen Done. Apply existing access and provider-readiness gates to the fresh check; bypass the local reply hold, not a genuine provider pause or Team authorization hold.

#### Interrupted sends outlive exhausted Jobs rows

The AI record is authoritative for an admitted send; a Jobs claim is its carrier. Persist the exact claim link at admission. Reconcile after existing Jobs lease cleanup at boot and before new provider admission. While running, the AI drain rechecks indexed active records at lease recheck time, follows live renewals, and resolves a missing claim only after the old send is fenced and locally owned I/O has settled or been cancelled. Mark the call indeterminate once, close it and record the next slot. Release any reply-check active hold at that transition. If a recovered Jobs carrier is still below its limit, it must obey that slot and park until eligible.

If lease expiry exhausts a Jobs row, keep the row and history unchanged. At release use the producer's existing same-key enqueue path for one current, authorized, unanswered obligation. Atomically adopt the successor and its batch membership, or adopt an already queued carrier for that exact obligation. Do not replace newer work or replay a stored prompt. Rebuild from current domain records and preserve the effective revision through the guarded pin/handoff check. Supersession, publication, withdrawal or a retired space closes the old record instead. Genuine pre-admission failure and invalid payload do not qualify.

**Terminal cause lookup:** Jobs writes the terminal row and its `lastError` before invoking `onDead` in the same transaction. Use a read-only Jobs lookup scoped to the callback's job ID and trigger sequence: require `state = dead`, `lastError = lease-expired`, a matching durable admitted AI record and the current owner. Recheck this seam after #213. If the current status helper still exposes only state, extend the read surface, not the callback or failure policy. For a recoverable reply check, the callback releases the active marker and both downstream holds but retains pending generation and trigger evidence. Leave ordinary terminal cleanup intact for genuine exhaustion. While the durable AI record owns the wait, `#recoverCheck` must not enqueue early because its carrier is dead. At the saved release rebind `triggerJobId` atomically with the existing producer enqueue, retaining the validated reply generation. A peer-message supersession as above prevents rebind and send.

```mermaid
sequenceDiagram
    participant J as Jobs carrier
    participant W as SQLite writer and AI drain
    participant B as Credential broker
    J->>W: Request admission for current due slot
    W->>B: Grant after persisting call and claim identity
    alt Known outcome
        B-->>W: Result and usage evidence
        W-->>J: Guarded result or existing disposition
    else Lease expiry or service interruption
        W->>W: Fence old call, release dependent holds, save next slot
        W->>W: At release adopt a carrier or enqueue one guarded successor
    end
```

#### Deadline, durable timeout test and small batches

Use one named `REMOTE_INFERENCE_TIMEOUT_MS = 45_000` constant for API-backed language and vector inference, from transmission after credentials and final admission. It does not grow with request size. It triples today's window while limiting how long two slow calls occupy both slots. Real answer times are unmeasured. Remove the earlier SDK cutoff, keep zero SDK retries, preserve the 10-second probe and existing configuration/discovery and Team limits. Keep Jobs' 30-second lease, 10-second renewal, five-minute handler limit, two-second abort grace and three-second drain. Renew while waiting or running, and abort broker work on shutdown or lost ownership. Shutdown does not wait for a 45-second reply.

For remote AI start the 60-second destination guard at grant. Use a cancellable **150-second pre-grant wait** in existing FIFO. Shorten it to leave 65 seconds of handler headroom for the granted guard and finalization; defer before joining if there is no headroom. On timeout remove only that waiter and return existing `defer` for one second later or a later known readiness deadline. A grant/timeout race has one winner; a timed-out waiter cannot send. Existing finalization refunds the attempt of that deferred claim only. No new Jobs outcome, attempt restoration, or queue order.

Persist the first timeout diagnostic in `ai_timeout_diagnostics`, coalesced by endpoint binding, operation and runtime generation. Record round ID, due time, pending/admitted/completed state, admission/call identity and closed result; link suspects to the round in the timeout settlement. An AI diagnostic job uses the existing deadlines and shared destination while the endpoint stays ready. A usable matching inference begun after the timeout can satisfy the test before admission. A usable test or an inconclusive received reply without endpoint-wide evidence (such as invalid JSON or a request-specific rejection of the synthetic input) closes the round without pausing the provider. A test with a transport timeout, connection failure, 5xx or positive provider-wide evidence starts the normal pause and transfers suspects to that wait.

At boot restore a pending diagnostic's job and deadline. An admitted but ambiguous diagnostic is not resent: fence it, close it as interrupted/inconclusive and release the suspect's saved slot without inventing an outage. Proved pre-send cancellation may return it to pending. Retire a round on binding withdrawal and revalidate suspects. Keep completed diagnosis per basis/binding so the same daily timeout cannot trigger another probe by itself. A permanently slow input with a healthy test makes the initial call, one diagnostic, one prompt retry, one retry an hour later, then one per elapsed day; it does not pause unrelated conversations. Actual outages keep the ordinary probe path: first after 15 seconds, then backoff doubling to five minutes, honoring later valid Retry-After and existing flap behavior. Only usable matching proof clears the pause.

**Release two waiting checks per endpoint per batch** after recovery and when hourly, daily or next-day slots coincide. Use the AI-owned drain on existing Jobs deadlines, oldest eligible wait/deadline first then stable job ID. Release another batch only once both members settle that turn, repark for another dependency, or retire. A capacity defer keeps its place; an immediate repair is part of its member. Reconcile released members at restart. Do not bulk-unblock endpoint or escalated-streak waits. Late parkers still need a place; a changed recipe is fresh work. Within Jobs keep FIFO, live lanes, two in flight, burst two, and refill two per second.

A fresh FIFO entrant waits behind at most two released recovery checks: one extra two-slot wave, up to the 60-second granted guard. Two unrelated calls already running can add one more wave: **up to 120 seconds from FIFO entry** with no other ordinary waiters ahead, no new pause and healthy worker and storage. Later batches join behind the fresh waiter. This bounds the backlog's contribution, not time from message ingestion; ordinary contention can lead to capacity defer. A release does not grow a rejection streak. Preserve pauses for actual provider-wide failures or a newly observed unrecognized status, not for isolated timeouts, unreadable replies, or a rejection of a probe-authorized repeat.

#### Storage recovery and wake owners

On failed AI settlement or result save, set `#unsettled` before releasing the affected endpoint's capacity. Keep only call/claim identifiers and binding/operation metadata. Discard the unsaved answer. If Jobs bookkeeping still works, return an existing `blocked` disposition for the storage dependency rather than throwing, which lets Jobs finalize without spending that claim's generic attempt. Release the reply hold when that blocked transition can be committed; preserve the saved reply obligation. Use the reason-matched wake watermark so repair just before finalization cannot strand it. Retry a short local write with backoff from one to 30 seconds. While the gate is active, authoritative writer-backed AI health reports storage recovery rather than a ready snapshot. Suppress cached ready statuses and do not bypass the gate via HTTP's committed-read fast path. Unrelated endpoints may still dispatch.

On the first successful write, preserve known usage or mark the possible send indeterminate. Record interruption, the saved retry slot, and the ordinary endpoint pause/probe in the same transaction; preserve stronger existing pause/key/Retry-After evidence. Clear the gate after commit. Ordinary probe recovery releases eligible checks in batches. Do not send a probe to test local storage. Permit the scheduled resend of an unsaved result, never a repeat of committed publication or an extra storage-specific retry. Do not override Team possible-send rules. If database-wide failure prevents required finalization or renewal and the worker exits, report unavailable, use the existing exit/restart behavior, and reconcile admitted records on the next successful boot. No durable evidence of the answer means indeterminate, not known free. Do not promise in-place recovery for that failure.

Keep the rejection guard's three-distinct-rejection/five-total admission gate and five-distinct-rejection escalation for fresh work. Separate the capacity wait from endpoint pause. Re-evaluate and wake on every occupying call release, including unreadable, obsolete, cancelled, expired or crashed calls. Invalid and obsolete replies do not grow the streak. Preserve `finishProbe` reopening matching escalated stops with its one-repeat guard.

Today `ai-failed-input` wakes through `wakeChangedModelInput` from asks, attention, grouping, embeddings, generated properties and outcome evidence; `wakeOnInputChange` in the queue for topics; `AiRuntime.routeChanged`, including the retired-revision legacy lookup; `finishProbe` for escalated rejections; and `SubscriptionWriter.configurationChanged` for stopped Team split work moved to a remote route. `pruneAiState` uses a final `retireWake` on embedding retirement, not to retry. Keep these paths and the late-park wake watermark. Time-only wakes do not reselect a profile.

| Wait | Wake or retirement | Owner |
| --- | --- | --- |
| `ai-failed-input:<logicalKey>` — timed or terminal | Timed: saved deadline and scoped batch release. Either: verified input/profile/route change or retirement. Terminal: no clock wake; matching healthy probe reopens only escalated members once. | AI drain, recipe producer and configuration writer |
| Admitted send with expired or exhausted carrier | Fence and reconcile once, then resume or rebind at saved release. Publication, supersession or withdrawal retires it. | AI drain/startup recovery and recipe producer |
| `attention-check-active:<address>` — new-request generation | Reply checking marker clears on park/defer, interruption, success, terminal stop, supersession or withdrawal. Fresh peer-message supersession also enqueues generation. | Asks coordinator |
| `attention-rules-reply-check:<address>` — attention rules | Committed `asksChecking` release wakes through the `asks`/`asksChecking` observer; if admitted ask evidence is still unknown, wake again on the existing evidence publication/withdrawal transition. Holding for a retry deadline is not an attention prerequisite. | Attention Judgments via the Asks Properties observer |
| Scoped timeout diagnostic | Matching live or test result. Restore pending test at boot; close ambiguous admitted test without another send. Transfer to provider wait on confirmed failure. | AI diagnostic job and startup recovery |
| `ai-endpoint-paused:<id>` | Matching usable proof then scoped batch release, or guarded binding retirement. Key repair enables a probe. Restore missing probe deadlines at boot. | AI runtime and configuration writer |
| Released recovery batch | Completed, reparked or retired members free the next batch; reconcile membership on boot. | AI due drain |
| Destination FIFO / pre-grant defer | Existing grant or short future defer deadline. | Jobs destination and AI handler |
| Rejection capacity wait | Every occupying call release, relevant reset or binding retirement, including boot reconciliation. | AI dispatch and runtime |
| `ai-input-in-flight:<callId>` | Settlement, safe cancellation/expiry or boot reconciliation, then retirement. | AI dispatch and Jobs |
| Storage dependency | Successful local interruption/pause write clears the gate; ordinary probe releases eligible endpoint waits. Startup takes over after a worker failure. | AI writer and runtime |
| `needs-setup:route:<task>`, `needs-setup:space:<id>`, embedding startup | Committed key, route, model or space readiness, or withdrawal/retirement. | Configuration, Keychain reconciliation and embedding worker |
| Team possible send, ambiguous input, grant/runtime/quota waits | Existing settlement, owner recovery and affirmative non-consumption rules. Route change alone cannot resend held input. | Team writer and runtime |
| Slack access/gap/session, import, projection, vector and other producer prerequisites | Matching committed readiness or withdrawal; not clock ticks alone. | Source and domain writers |
| #86 legacy upgrade hold | Existing route and retirement rules only; no #95 wake or resend. | Existing upgrade path |

#### Work covered and Claude Team

Apply remote policies across API-backed producers, with the vector repair limit above. Use a proved owner reference, not a parsed opaque key. Local embeddings keep local installation, readiness and bounded compute; a terminal or save failure is incomplete search work, not an HTTP outage or key warning.

| Work | Preserve on wait or stop |
| --- | --- |
| Ask generation and reply check | Keep authorized ask evidence and the current retry obligation, with pending reply generation only while retryable. Keep the existing live lane. Release the separate active hold as specified; failure does not mark asks handled or change Done. |
| Attention | Keep last authorized judgment and current rules; reconsider on hold release without treating unknown asks as absent. |
| Grouping pairs and splits | Keep permitted grouping. A missing answer does not authorize a merge, split or negative match; show a conversation only with a proved single owner. |
| Embeddings | Keep batch and space identity, authorized vectors and fallback. Do not mark the index caught up. Show ownerless work under Other incomplete checks. |
| Topics | Keep existing memberships; do not publish an empty assignment on failure. |
| Generated properties, summaries and outcome | Keep safe values, provenance and lifecycle evidence, not a synthetic negative result. |

Team uses the same presentation and publication rules and releases local reply holds, but does not use the API-backed exception for possibly billed no-answers. Keep grant, identity, billing, route and runtime capability gates. Proved pre-send withdrawal can resume under existing readiness or owner recovery. Ambiguous handoff, including timeout, service stop or crash, stays held across restart and route changes; use the approved unknown-delivery notice. Keep existing Team quota, restart and authorization recovery. Do not add a synthetic probe, fallback, deadline or enabled recipe. Keep the single submission for unchanged regular split scans and current two-reservation and immediate-repair eligibility for other Team recipes. No third or next-day Team send. Accomplice cannot count or cap upstream Team calls or billing; a local hold release never authorizes a Team replay. Test fake handoffs only.

#### Status read, access and diagnostics

Add authenticated `GET /v1/ai/incomplete-checks` to the typed REST/SDK catalog. Accept opaque `after` and `limit` 1–25 (default 25). Return authorized conversation reference and label, Check kind, closed reason and wait or stop condition, nullable `retryAtMs`, `next`, and fixed-size authorized ownerless summaries. Seek by stopped/waiting rank, disposition-change time descending, Check rank and stable owner/check keys. Bind cursors to viewer and session and discard earlier anchors on access invalidation. Use existing auth errors, 400 on invalid query or cursor, and 503 if current authorization or storage cannot be established. Do not return job/budget IDs, proofs, prompts, secrets or provider text.

Filter by current conversation, source and place authorization **before** ordering, limit, lookahead or calculating an ownerless earliest date. A projected row is not access proof. Use indexed current-state/access predicates and at most 26 visible rows including lookahead, plus bounded ownerless summaries. Inspect query plans with hundreds of visible and hidden items; do not build the page by scanning Jobs or usage history. Revalidate row access and title proof at reply admission. Drop stale replies after access invalidation and hide the old page while access is unverified. The reader rechecks access on open. No disk cache, unrelated stream changes or provider/Keychain I/O for the status read.

Log closed reason, phase, wake and recovery metadata alongside existing usage; no conversation names, messages, prompts, secrets or provider text. #108 could reuse the scoped pause, saved next-eligible time, incomplete-check projection and usage ledger. Build no spending or cost-display policy here.

#### Verification and tradeoffs

Drive clocks, grant barriers, commit barriers and fake providers with synthetic data. Assert inference and diagnostic/ordinary probe counts separately for every issue reproduction. Cover a response after 15 seconds but within the new limit, permanently slow input through simulated days with no recurring diagnostic, single and repeated outages, quota clearance, and exact counts for all-unreadable language (three), invalid remote vectors (two, not immediate), refusals (two), and length or truncation (one). Verify both SDK length classifiers and fallback-status behavior. Restore a diagnostic pending at restart; reconcile a possibly sent diagnostic without repeating it; exercise an inconclusive response. Cover mixed invalid/no-answer replies, guarded repeats after five escalated rejections, and rejection-capacity wakes on unreadable, obsolete and crashed endings.

Use a file database and interrupt the same reply check after admission more than four times, through prompt, hourly and daily slots. Verify the actual terminal row cause is visible in the callback's transaction, pending reply identity survives but the active hold does not, one valid successor is bound at release, and no phase restarts. Cover the three-attempt generated-property path, and prove genuine non-lease exhaustion performs ordinary cleanup without reissue. Test missed dates and a new message replacing a parked timed basis without using its old slot.

**Reply-hold regression:** Start each fixture with a Done conversation, outstanding ask evidence and a reply from the user. In one case interrupt the reply check through its prompt and hourly retries until it is parked for the daily slot; in the other stop the reply check on a too-long result. Observe both new-request and attention holds release, including an attention waiter parked before the transition. Accept a new peer request while the old retry deadline is still in the future, or while the old stop is still visible. With provider ready, verify the new-request check sends at its normal live/recipe timing without advancing to the old deadline. It must publish the valid new direct ask and bring the row back, not mark the earlier ask handled from the failed reply. Advance the old deadline and deliver an obsolete old reply result; assert neither an old send nor an old ledger write. Repeat with a peer “Thanks!” that yields no new ask and leaves the row Done. Also cover an already-accepted peer message racing old park/finalization and a duplicate or metadata-only event that must not create work.

For hundreds of outage and same-deadline waits assert two released members per endpoint, two in flight, existing FIFO, fresh work ahead of later batches, and no pause merely from release. Force pre-grant timeout and a grant race: verify `defer`, no send and unchanged attempt allowance. Fail AI save and at least one recovery write while permitting Jobs finalization and renewal. Assert blocked finalization, storage notice instead of ready, and one ordinary probe plus one scheduled resend after repair, without restart. Separately force a worker-fatal bookkeeping write and verify unavailable health and durable recovery at restart. An already committed publication never repeats. Test Settings read bounds, order, ownerless earliest dates, access loss before reply admission and before display, and entry removal after success.

Use focused unit and in-process tests and the existing deterministic migration seam. No sleeps, paid calls, slow shard additions, shard moves or longer CI budgets; shard 1 reached 556 of 600 seconds. Run `pnpm verify` after implementation and report unrun groups. No implementation checks ran during authoring. Small batches trade catch-up throughput for limited delay to fresh work. A known unsaved result can cost a scheduled resend. Reply-hold release changes local scheduling, not the Done concept or the conditions for marking an ask handled.

## Task list

*(Added by task decomposition stage. Planning only; does not authorize implementation.)*

- [ ] **Story: Retry or stop each check durably**
  - [ ] **Task: Recheck main after #213**
    - **Description**: Confirm producer ownership, reply holds, the committed terminal-cause read, access, publication and migration seams. Bring any need to change Jobs policy back to review.
    - **Acceptance criteria**:
      - [ ] Build waits for #213 and does not choose a migration number or change conversation list ordering before that recheck.
    - **Dependencies**: None
  - [ ] **Task: Classify outcomes and name the deadline**
    - **Description**: Add closed adapter evidence and the named remote deadline while retaining ordinary fallback-status, probe, discovery and Team limits.
    - **Acceptance criteria**:
      - [ ] Fake SDK tests distinguish length, refusal, transport timeout, explicit profile errors, quota and unrecognized statuses without recording provider text.
      - [ ] Remote calls use the named deadline, probes stay short and shutdown does not wait out inference.
    - **Dependencies**: Recheck main after #213
  - [ ] **Task: Persist slots and park timed work**
    - **Description**: Add deterministic retry state and scoped timed waits; enforce writer admission and distinct language and vector repair limits.
    - **Acceptance criteria**:
      - [ ] Restart and missed deadlines preserve one due slot; fresh input does not wait on or send the superseded daily slot.
      - [ ] Counted cases permit three answered unreadable language sends, two invalid-vector sends and two refusals, with no unchanged length repeat.
    - **Dependencies**: Classify outcomes and name the deadline
  - [ ] **Task: Release reply holds without losing retry ownership**
    - **Description**: Separate the active marker from pending generation; wire both reason-matched wakes and guarded peer-message supersession into asks and attention.
    - **Acceptance criteria**:
      - [ ] Daily-wait and permanent-stop reply checks release new-request and attention holds. A fresh peer request is checked before the old deadline and a valid new ask reopens Done in both fixtures.
      - [ ] An obsolete reply cannot publish, resend, mark an ask handled or reopen Done; a valid no-new-ask result keeps Done.
    - **Dependencies**: Persist slots and park timed work
  - [ ] **Task: Recover admitted work after Jobs exhaustion**
    - **Description**: Read the committed lease-expired cause in the existing callback transaction, reconcile fenced sends and rebind due producer-owned carriers without changing Jobs limits.
    - **Acceptance criteria**:
      - [ ] File-backed interruptions beyond the tested types' attempt limits preserve the AI schedule and pending reply identity without holding downstream work or duplicating sends.
      - [ ] A genuine non-lease failure or superseded owner gets no successor.
    - **Dependencies**: Release reply holds without losing retry ownership
- [ ] **Story: Recover without flooding the provider**
  - [ ] **Task: Release small batches using existing Jobs**
    - **Description**: Release two waiting checks per endpoint per batch, start the destination guard at grant, and return existing defer on capacity timeout.
    - **Acceptance criteria**:
      - [ ] Recovery and timed cohorts honor FIFO, the two-call cap and the stated backlog delay bound.
      - [ ] A timed-out waiter cannot send, and capacity defer spends no generic attempt.
    - **Dependencies**: Recover admitted work after Jobs exhaustion
  - [ ] **Task: Persist timeout tests and wake rejection waiters**
    - **Description**: Store and restore diagnostic rounds; reconcile ambiguous sends and keep the separate rejection-capacity and healthy-probe repeat wakes.
    - **Acceptance criteria**:
      - [ ] Boot restores a pending test but does not resend an ambiguous admitted one; the timed-out check resumes without recurring diagnostics for the same basis and binding.
      - [ ] Matching escalated checks reopen once and unreadable, obsolete or crashed occupying calls release their waiters.
    - **Dependencies**: Release small batches using existing Jobs
  - [ ] **Task: Recover failed saves through the ordinary probe**
    - **Description**: Keep the in-memory gate, finalize blocked if Jobs writes work, then record interruption and the ordinary pause before clearing the gate.
    - **Acceptance criteria**:
      - [ ] Isolated save failure reports storage recovery and recovers without restart or buffering the answer; worker-fatal write failure reports unavailable and reconciles on startup.
    - **Dependencies**: Recover admitted work after Jobs exhaustion, Release small batches using existing Jobs
- [ ] **Story: Show incomplete work in Settings**
  - [ ] **Task: Read authorized statuses and preserve Team holds**
    - **Description**: Add writer-backed health, typed seek read, ownerless summaries and Team status mapping without loosening submission or ambiguity gates.
    - **Acceptance criteria**:
      - [ ] Access precedes lookahead and summary dates. Revoked rows and successful checks disappear; no stale ready state survives a failed health read.
      - [ ] Fake Team tests preserve repair eligibility, split caps and cross-route holds without a new send or fallback.
    - **Dependencies**: Persist timeout tests and wake rejection waiters, Recover failed saves through the ordinary probe
  - [ ] **Task: Present the approved Routing copy**
    - **Description**: Use approved labels, reason and next-step sentences, notices and listed exceptions in shared Settings components.
    - **Acceptance criteria**:
      - [ ] Empty, waiting, stopped, storage, Team and ownerless cases match the approved copy; stale access cannot render a label or action.
      - [ ] Keyboard, theme, density and motion checks require no one-off style.
    - **Dependencies**: Read authorized statuses and preserve Team holds
  - [ ] **Task: Record decisions and verify release readiness**
    - **Description**: Update the AI wiki and code map, record decisions, and run verification before the full AI import.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/ai.md`, `context-agent/wiki/code-map.md` and agent decisions document the behavior, with no other human docs changed.
      - [ ] Verification reports actual results and unrun groups without paid calls, slow shard additions or budget changes.
    - **Dependencies**: Present the approved Routing copy, Release small batches using existing Jobs
