---
created: 2026-12-24
last_updated: 2026-12-24
status: draft
issue: 95
specced_by: autocatalyst
---
# Enhancement: Retry or show every AI check that stops

**Scope: upper end of M; confirm at spec review.** This includes a deterministic migration, one read-only Settings endpoint, and small opt-in changes to Jobs: give fresh AI work precedence at destination grant, start the remote call guard at grant rather than while queued, and return expired AI capacity waits without spending a job attempt. The timed wake is one AI-owned job using the existing deadline mechanism, not a new Jobs scheduler. These changes keep a recovery backlog from delaying new messages or stopping checks before they send. Keep the Settings read and screen in this release: stopping visibly is part of the fix. If the hooks cannot stay AI-specific after #213, stop for the owner's decision before broadening Jobs or splitting delivery; do not ship a runtime-only fix that still hides stops.

Build only after #213 merges. Recheck producer, access, view publication, and migration assumptions against that main; do not choose a migration number now. Land this before the full AI-enabled import. Also out of scope: daily spending limit and cost display (#108), changing how much conversation material is sent, re-driving #86 upgrade holds, changing Done or list ordering, and Browse backup restore. Stop for the owner's decision if the work needs any of these or a general job system.

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) selects a provider and profile for each task, validates results, and records usage. This spec changes the recovery and Settings behavior in [Let model work settle, stop, and recover](enhancement-model-work-churn-provider-failures-invalid-output.md). It retains the [durable jobs](feature-change-log-durable-jobs-worker.md) and [Done and mute](feature-mark-items-done-or-muted.md) contracts.

## What

Keep checking when a provider gives no answer. When it gives an answer Accomplice cannot use, try again only as specified below or stop and explain why. Settings shows incomplete checks, including checks still waiting to retry. A failed check is not a negative result. A Done conversation stays Done unless a later valid check finds a new direct request for the user.

## Why

After repeated outages, slow replies, or local interruptions, an AI check can stop quietly. A new request in a Done conversation can then stay hidden until another message arrives. Recovery should not depend on a new message or a restart, and a check that could not finish should not look like one that found nothing.

## User stories

- The owner can leave AI work running through an outage, sleep, or restart without re-queuing checks by hand.
- The owner can see which accessible conversations could not be checked, why, and whether Accomplice will try again.
- The owner can keep a conversation Done through a failed check or a routine reply and see it return when a later valid check finds a new request.
- The owner can keep checking new messages while older checks catch up or one conversation repeatedly times out.

## Design changes

*(Added by design specs stage — delta on AI provider configuration.)*

### Placement and navigation

In `apps/mac/src/ai/settings.tsx`, add **Incomplete checks** below **Task routes** on **Settings › AI › Routing**. Do not add a tab or show this in the first-run setup wizard. Keep provider-wide messages in the existing route and endpoint notices. Keep the existing **Review Claude Team** action when the applicable recovery controls are in that tab.

```mermaid
flowchart TD
    A[Open Settings › AI › Routing] --> B{Read incomplete checks}
    B -->|None| C[No incomplete AI checks.]
    B -->|One or more| D[Show stopped and waiting checks]
    B -->|Unavailable| E[Show unavailable message and Try again]
    D -->|Next or Previous| B
    D -->|Open conversation| F{Still accessible?}
    F -->|Yes| G[Open the existing reader]
    F -->|No| B
```

Use shared Settings headings, table, status text, and buttons; no new styles. Table headers are **Conversation**, **Check**, and **Status**. In the first cell show the current permission-checked display label, or “Conversation” if the row is authorized but a title cannot be shown safely. Below that label put a shared text button labeled **Open conversation**, with the display label included in its accessible description. It opens the existing reader without altering Done. Do not show a message excerpt or provider text. Use the following exact **Check** labels:

| Work | Check |
| --- | --- |
| Ask generation | New requests |
| Reply check | Reply check |
| Attention judgment | Needs your attention |
| Grouping judgment | Conversation grouping |
| Embedding work with one authorized conversation owner | Search and matching |
| Topic assignment | Topic assignment |
| Generated properties, including titles | Conversation details |
| Generated summary or brief | Conversation summary |
| Outcome evidence | Conversation outcome |

Show stopped rows first, newest stop first; then waiting rows, newest change to the reason or retry state first. For ties, use the Check order in the table above, then stable conversation and check IDs. Ordinary polling and unchanged writes do not affect recency. One entry uses the same layout as many. Show up to 25 conversation rows per page with **Previous** and **Next** where applicable. Replace, do not append, the current page. Do not show a total. If a page becomes empty after refresh, return to the first page. Use “Loading incomplete AI checks…” on initial read, “No incomplete AI checks.” when both the list and Other AI work are empty, and “Incomplete AI checks are unavailable.” with **Try again** on error. **Try again** rereads Settings; it does not send AI work. Read anew when Routing is shown, refresh on the existing visible Settings cadence, on focus, reconnect, configuration save, and access invalidation. Do not restore a cached page from another visit or session.

### Status and provider copy for approval

Start with the reason sentence in the outcome table. Then show one of the following:

- Dated retry that is not blocked: “Will try again on {local date} at {local time}.” If it is already eligible but waiting for capacity: “Waiting for another try.”
- Waiting for the provider, including an overdue retry whose provider is paused: “Will try again when the provider is ready.” For a rejected key: “Will try again after you fix the API key or its access.” Do not promise a time while the necessary recovery has not happened.
- Waiting for storage: “Will continue when Accomplice can save results again.” Waiting for the first timeout diagnostic: “Will try again after Accomplice checks the provider.”
- Stopped, including exhausted work or a known unsaved answer: “Will try again only if the input or AI profile changes.” For too-long input: “Will not retry this input with the current AI profile.” For explicit output truncation: “Check the output limit in Profiles. Accomplice won’t retry with the current limit.” An ambiguous Claude Team check uses its complete message below instead of a retry sentence.

Keep the existing **Model work paused** notice and rate, quota, server, and connection messages in `RuntimeNotice`. For a rejected key use “The provider rejected the API key or its access. Check the key in Endpoints and credentials.” For an explicit model or static settings rejection use “The provider rejected this AI profile. Check the model and settings in Profiles.” For storage use “AI checks are paused because Accomplice couldn’t save a result. Accomplice will try saving again automatically.” For a health-read failure use the existing “AI settings are unavailable.” and suppress stale ready states. Keep existing “Checking…” and “Next check: {local time}” only when a provider check is actually running or scheduled. After an outage use “The provider is answering again. Waiting checks will resume automatically.” while its recovery cohort still has eligible work.

Put **Other AI work** below the conversation table and pager when there is authorized work without a single conversation owner. Use the labels “Grouping conversations,” “Updating search and matching,” and “Assigning topics,” in that order. Show one summary per kind, reason, and waiting condition or stop, with no names, links, inputs, or totals. For scheduled work in a summary, show the earliest eligible retry among authorized items in that summary: “Next retry on {local date} at {local time}.” If any such item is already eligible, use “Waiting for another try.” Keep blocked summaries separate from dated ones and use their provider, storage, or Team wording rather than a time for an unrelated item. No date for a stop. Include only authorized work; if permission cannot be proved for mixed-source work, omit it. Hidden work does not influence a label, date, total, empty state, or pagination hint.

## Technical changes

### Affected files

- `apps/service/src/{ai-runtime,ai-jobs,ai-broker,ai-worker-port}.ts` — classify, admit, settle, recover, and cancel remote calls.
- `packages/ai/src/clients/{transport,anthropic,openai-compatible}.ts`, `packages/ai/src/{provider,outcomes,schema}.ts`, and the next store migration — typed failure evidence, per-call deadlines, and durable retry records.
- `packages/jobs/src/{queue,worker,destinations,types}.ts` — narrow, opt-in AI grant and expiry hooks. Keep every other destination's pacing and attempt policy unchanged.
- `apps/service/src/{ai-http,ai-writer,database-worker,database-client,database-protocol,ai-subscription,claude-runtime}.ts`, typed contract and SDK — health/status reads, recovery, and Team projection.
- Producers in `packages/{attention,conversations,embeddings,topics,lifecycle}/src/` and `apps/service/src/embeddings-worker.ts` — retain access and publication guards, pass actual owner references, and propagate waits without publishing a negative result.
- `apps/mac/src/ai/settings.tsx`, focused tests, `context-agent/wiki/{ai,code-map}.md`, and `context-agent/decisions/` — presentation, verification, and agent notes.

### Changes

*(Added by tech specs stage — delta on the existing runtime and budget.)*

#### Baseline and invariants

At `b50ce93`, `reserve` adds a reservation before dispatch. `knownFree` releases only the listed HTTP statuses; a network failure, timeout, 5xx, or interrupted call can leave two reservations and an input wait with no stop reason. `AiDispatch.dispatch` sets the in-memory `#unsettled` gate when settling throws; nothing recovers it without restart. `streakFull` shares the endpoint pause reason; early returns for obsolete or invalid results miss the capacity wake. Per-input stops have no Settings projection. Both SDK clients use a 15-second timeout and zero SDK retries. The issue reproductions are on `ea8b021`; neither real response times nor the live Claude Team path were measured. Closed PR #93 is a sketch, not a patch to port.

Follow [ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), [ADR-006](../adrs/adr-006-ai-provider-configuration.md), [ADR-009](../adrs/adr-009-background-work.md), and the Team admission rules in [ADR-016](../adrs/adr-016-claude-team-submission-admission.md). The sole writer owns admission, retry state, and usage; the broker owns credentials and network calls. No writer transaction or publication permit spans provider I/O. Keep the exact recipe basis, execution pin, authorization, source and publication fences. Failure cannot replace the last safe result, advance an accepted checkpoint, become “nothing found,” or clear Done.

#### Classify before scheduling

Apply cancellation and obsolescence fences first. Use positive authentication, quota, rate, and configuration evidence before generic 4xx classification. A validated result of “no new request” is usable. Count every admitted possible send in the existing usage ledger without assuming it was billed; identify proved pre-send cancellations separately. Count probes separately. A scheduled wait is not an inference attempt.

| Outcome | Class and next action | Count and Settings reason |
| --- | --- | --- |
| DNS, connection error, or HTTP 5xx | No answer. Pause the endpoint on current evidence, use its shared probe, and follow the no-answer schedule. | One inference; no unusable-answer allowance spent. “The AI provider couldn’t answer.” |
| Inference deadline, SDK timeout, or bare HTTP 408 | No answer. Diagnose the first timeout as specified below. A healthy or inconclusive diagnosis without endpoint-wide evidence allows the one prompt recovery retry without pausing the endpoint. | One inference. “The AI check took too long.” |
| HTTP 429 or recognized rate code; HTTP 402 or recognized quota/billing code, even on a 400 or 429 | Provider problem. Use one shared pause and probe, honoring a valid Retry-After. Affected unanswered sends follow their existing slot; parked but unsent work has not used one. | One request; no unusable-answer allowance spent. “The provider is limiting requests.” or “The provider’s quota or spending limit was reached.” |
| Bad key or access rejected (401/403 or explicit authentication evidence) | Provider problem. Do not poll with a rejected key. After binding repair or an explicit successful credential recheck, use one inference probe to confirm readiness on the binding that will run. A model-list result alone does not clear the pause. | One request. “The provider rejected the API key or its access.” |
| Explicit model or static settings rejection | Profile problem. Preserve the generation-checked setup handling; no other automatic call on the invalid profile. Do not invalidate unrelated routes. | One request. “The provider rejected this AI profile.” |
| Other 4xx, including bare 400, 404, 409, and 422 | No usable answer. Stop this basis once. Only fresh distinct generic rejections can escalate through the shared guard; endpoint recovery alone does not reopen stops. | One request even if known free. “The provider rejected this request.” |
| Explicit refusal, including policy refusal | No usable answer. One next-day slot; stop on another unusable answer. | One allowance per unusable answer. “The AI provider declined to answer.” |
| Blank, unreadable, invalid shape or content | No usable answer. Same next-day rule for language and remote embeddings; remove immediate remote structured-output repair. | One allowance per unusable answer. “Accomplice couldn’t read the AI answer.” |
| Too-long request (including 413); explicit output truncation | Too long. Stop immediately for this input and effective profile. Do not resend or increase the output cap. | One request. “This input is too long for the current AI profile.” or “The AI answer was cut off.” |
| Obsolete result or permission withdrawn | Not a failure of the current obligation. Settle usage, release capacity, and do not recreate a stop or retry for the obsolete obligation. Any successor belongs to the current producer. | Count any admitted send. No obsolete or unauthorized row. |
| Service stop, crash mid-call, or lease loss after admission | No answer when no result was durably recorded. Resume at the appropriate slot when local execution and destination admission are available; do not pause a provider for a local interruption. | One possible send if admitted. “The AI check was interrupted.” |
| Storage error while settling or saving | Local provider gate. Repair storage first and resolve the original outcome; no provider call to test local storage. | Existing send only. “Accomplice couldn’t save the AI result.” |
| Job attempts exhausted for another execution failure | Explicit current stop, not a provider result. No automatic send. Capacity waits and policy retries do not exhaust generic attempts; #86 legacy holds are not re-driven. | No extra call. “Accomplice couldn’t finish this AI check.” |

Bare 404 or 409 can indicate a route problem or a transient conflict, but status alone does not identify either reliably across compatible gateways. An immediate retry would add an unapproved send for a generic rejection; invalidating a profile on one ambiguous response could block unrelated work. Prefer the visible per-check stop for a single ambiguous rejection. Positive model, authentication, limit, or other recognized evidence still takes precedence. Five distinct fresh generic rejections, including bare 404s or 409s, trigger shared diagnosis rather than an indefinite stream of silent stops. A healthy probe means the endpoint can answer; it does not make a previously rejected input valid. Test isolated and repeated bare errors, plus explicit `model_not_found` on 404.

For OpenAI-compatible responses, use 413 or an allowlisted structured length code: `context_length_exceeded`, `input_too_large`, `request_too_large`, `prompt_too_long`, or `input_length_exceeded`; inspect nested provider codes as well as the SDK-normalized code. For Anthropic, use 413, `request_too_large`, or an explicit length code. Anthropic can place length evidence in a generic 400 `invalid_request_error`; match only its bounded, anchored `prompt is too long: <digits> tokens > <digits> maximum` format at the adapter and emit the closed length outcome. Never store the matched text, construct a diagnostic code from it, or classify arbitrary mentions of tokens or length. An unknown 400 remains a generic rejection. Use the documented `max_tokens` or `length` completion stop fields for truncation, not token totals or malformed JSON. Test positive and negative cases on both adapters, including quota on 400 and echoed request text resembling a length error.

#### Durable schedule and single admission

Keep `ai_input_budgets` for exact-basis identity and the bounded answer allowance; do not raise the 0–2 constraint or repurpose Team counters. Keep unanswered API sends in usage and in the active-send lifecycle, not as permanently consumed answer allowances. Add `ai_check_retry` keyed by basis ID with a foreign key to the budget. Store canonical job/trigger identity, endpoint binding and recovery generation where applicable, viewer/source and optional authorized single-owner conversation address, closed disposition/reason, no-answer phase, nullable UTC deadline (integer milliseconds), nullable active call and claim identity with send time, and disposition-change time. Task, revision, and space are available through the budget; distinguish recipes sharing a route. Index ready deadlines, matching recovery generations, and the current owner/sort seek. Enforce one active send per exact basis across the live and background attention lanes, and one current status per canonical obligation. Retain old limits only where existing replay/retirement fences require them; do not list old bases. Project a current job that dies before basis capture from its terminal job and verified owner, not from a fabricated inference result. Use one deterministic additive migration, no SQL clock or random values, no backfill or compatibility layer for #86 holds, and bounded retention.

1. **No answer:** Persist a one-time first recovery slot, then the hourly slot, then the daily phase. The first recovery slot is eligible as soon as matching provider recovery is proved, a first isolated timeout diagnosis completes without endpoint-wide evidence, or local interruption recovery closes the old call and finds the destination available. This includes the first eligible turn after restart; it does not wait an hour just because there was no provider pause. Consume that slot when admitted, not when woken. If it gets no answer, the next slot is one hour from its admitted send. If the hourly send gets no answer, the next slot is 24 hours from that send; repeat at 24-hour intervals from subsequent admitted sends. A call must be closed or safe to reclaim before another send. If a provider is down at a timed deadline, make that slot eligible once at recovery, not a timed send plus another recovery send. A later outage or restart does not reset the phase. An admitted, unanswered sibling can join the matching recovery generation; unsent work is not a retry.
2. **No usable answer:** First refusal or unreadable reply sets one next-day slot 24 hours after settlement; no inline repair. Stop on another unusable answer. Too-long and generic rejection stop immediately. If the next-day send itself gets no answer, consume the next-day slot but not a second answer allowance. Continue the no-answer schedule from its saved phase (start at first recovery only if that phase has not already been used). Do not create another next-day slot. A usable result ends retries when the producer accepts it.
3. **Wake and claim:** Register one AI-only due drain using Jobs' existing durable deadline API. It wakes up to 25 due bases per turn, yields, and reschedules from the earliest remaining indexed deadline. Record released rows so a due row cannot monopolize the drain while awaiting its handler; boot repairs missing timer or wake obligations. The due wake makes a row eligible for consideration, not for transmission. Before pacing and again at writer `begin`, check phase, deadline, current basis, active call, access, binding and lease. In one transaction consume the slot, set active call/claim identity, and record usage start. A proved pre-send cancellation restores the same slot; an uncertain send follows the saved phase. Reconcile started calls before renewed admission at boot. An unchanged trigger, duplicate wake, restart, or missed Mac sleep deadline does not manufacture another slot. Make one overdue attempt, not one per missed day.
4. **Clear or supersede:** Guarded publication clears the visible entry. A material recipe-input or profile/route change can select a different basis and retire the previous visible obligation. Preserve the limit if the exact old basis recurs. Re-select unfinished pinned work via the existing guarded handoff; cosmetics and successful setup tests do not reset an input stop. Withdrawn owners and obsolete triggers clear without sending. If a known usable response settled but the process lost it before guarded publication, do not resend to disguise the loss: report the save stop if work is still current and publication did not commit.

```mermaid
sequenceDiagram
    participant J as Durable job
    participant W as SQLite writer
    participant B as Credential broker
    J->>W: Recheck current obligation and due slot
    W->>B: Grant after durable admission and usage start
    B-->>W: Outcome and usage evidence
    W->>W: Settle slot, schedule or stop, and wake released waits
    W-->>J: Park, or return a result for guarded publication
```

#### Timing, timeouts, and backlog

Use a fixed **45-second remote inference deadline** for language and remote embeddings, measured from broker transmission after credential and final writer admission. This triples the current window without estimating tokens or indefinitely tying up a slot. It does not grow with request size. Keep probes at **10 seconds**, SDK retries off, and configuration/discovery limits unchanged. Remove the 15-second SDK inference cutoff; distinguish the broker's inference deadline from caller cancellation. The Jobs lease is 30 seconds, renewed every 10 seconds, including while waiting and while the broker works. Start the existing 60-second destination guard at grant for remote AI only; otherwise time in the FIFO would cut into the inference window. Keep the five-minute handler limit, two-second abort grace, and three-second worker drain policy. Abort on lost ownership or shutdown; keep the send fenced until the existing cancellation/expiry boundary. Shutdown does not wait for the remote deadline.

**Capacity expiry is not a failure.** Jobs increments its handler counter at claim today and normally processes expiry as failure. When an otherwise healthy remote AI handler expires or is cancelled solely while queued for destination capacity, finish the claim with a capacity-yield outcome and restore that claim's generic attempt increment in the same writer transition. Do not retire the obligation, consume its retry slot, write usage, or reset its place among the waiting cohort. Resume on capacity admission; do not repeatedly claim behind the same full destination. Persist or recover this distinction for an expired lease using the claim's capacity-wait marker and absence of durable send admission. A genuine execution error before reaching the destination wait still follows ordinary Jobs failure rules; absence of a send alone does not exempt it. After admission an interruption uses the AI no-answer lifecycle, not ordinary Jobs exhaustion. Non-AI expiry semantics stay the same.

**A timeout is not by itself a provider outage.** The first timeout of a basis on a binding requests one short synthetic diagnosis for that binding and operation, shared by simultaneous suspects. A usable matching inference started after the timeout may satisfy the diagnosis before sending the probe. Pending diagnosis does not pause unrelated work. A usable probe isolates the failure to the request; an inconclusive but returned reply with no endpoint-wide evidence also leaves the endpoint open. Both allow the prompt recovery slot if unused. A diagnostic with no answer, or positive endpoint-wide evidence, opens the normal pause if still current. Persist the completed diagnostic or its matching pause, so later timeouts of the same basis on that binding do not schedule another diagnostic. Independent network, server, quota, or rate failures can still pause the endpoint. For a permanently slow input with a healthy diagnostic: initial inference, one diagnostic, one prompt recovery inference, one inference an hour after that, then one per elapsed day. There are no later probes or pauses solely because of that input. On a real outage keep the existing 15-second first probe delay, doubling to five minutes with existing flap behavior and any later valid Retry-After. Clear the pause only on usable matching inference proof, not an earlier sibling response.

**Bound recovery at destination grant.** Keep `ai:<endpointId>` shared by remote tasks and probes: two in flight, burst two, refill two per second. Two already-granted slow sends can hold both slots for 45 seconds; do not add a third or preempt either. At the next grant serve a due provider probe if recovery requires one, then fresh interactive/live checks and checks triggered by new messages, then the old cohort by eligible time and stable job ID. Give eligible old work one grant after four fresh grants when both are waiting, unless a live check is already waiting; preserve the existing live admission lane. Do not rely on worker claim order alone: current destination waiters are FIFO. Use the existing bounded admission slots and the same order when advancing outage, hourly, and daily backlogs; do not fill them with hundreds of waiters. A released old job remains old even if previously unsent. Releasing a cohort does not contribute to rejection streaks, and generic rejection, invalid output, or an isolated timeout in that cohort cannot itself re-pause the endpoint. New positive endpoint-wide evidence still pauses it.

#### Storage recovery and wake ownership

If settlement or a required save fails, set a writer-local quarantine for that binding before releasing capacity or admitting another call. The failed transaction cannot persist its own pause. Try a separate short transaction to record the storage pause. If SQLite still cannot write, retain the quarantine and affected call IDs in memory along with at most the already admitted results for that binding, behind their original publication guards. Run one local write recovery turn per quarantined binding with backoff from one second up to 30 seconds. Do not probe the provider to test SQLite. Health reads for Routes, Endpoints and Readiness use the writer's status projection: show the quarantine over a stored ready row, or report unavailable if the writer cannot answer. Do not block unrelated destinations on this binding's quarantine.

Once local writes work, idempotently account for each call ID and restore its durable wait or stop. Publish the saved answer only if the original guarded continuation can still accept it. A known answer that cannot be saved stops visibly; an unanswered or indeterminate send follows its saved interruption phase. Do not resend solely because storage failed. Wake and clear the quarantine after the writer commits repair of all affected obligations; preserve any real provider pause. On crash before a storage pause could be written, reconcile the surviving pre-send record before reporting ready; without durable answer evidence that send is indeterminate, not known free. A persisted storage pause uses the same local recovery path on boot. No second database or sidecar.

Keep the three-distinct-rejection/five-total admission threshold and five-distinct-rejection escalation for fresh work only. Use a distinct capacity wait instead of an endpoint pause reason. Re-evaluate and emit the scoped wake on **every** in-flight release: usable, unreadable, stopped, obsolete, cancelled, or recovered after a crash. Unreadable and obsolete results do not grow the streak. Usable current results or a matching healthy probe reset the relevant streak. If the endpoint is truly paused, an awakened waiter moves to the provider wait without a send. A healthy probe no longer clears terminal generic rejections.

Today `ai-failed-input` is woken by `wakeChangedModelInput` from asks, attention, grouping, embeddings, generated properties and outcome evidence, plus the queue's `wakeOnInputChange` used by topics; `AiRuntime.routeChanged` on revision retirement, including its legacy fallback; `finishProbe` for escalated rejection-streak members; and `SubscriptionWriter.configurationChanged` for stopped Team split work moved to a remote route. `pruneAiState` performs a final `retireWake` after retiring an embedding obligation, not a retry. Keep producer and retirement fences; replace the streak stop-reset wake with the new admission wake. Verified input/route changes can supersede both scheduled and stopped work. Preserve the reason-matched wake watermark so a late park cannot lose its wake; all wakes still recheck the basis before sending.

| Wait | Wake or retirement | Owner |
| --- | --- | --- |
| `ai-failed-input:<logicalKey>` or current execution stop | Verified new input/profile/route or retirement. No clock wake; Team guards still apply. | Recipe producer, AI configuration writer, Jobs terminalization |
| Timed basis wait | Due drain, material input/profile change, or retirement. | AI runtime and recipe producer |
| First recovery after local interruption or initial diagnostic | Reconciliation/cancellation releases old ownership and the destination is available; or current diagnosis completes. Move to provider wait if it opens a pause. | AI dispatch/runtime and Jobs recovery |
| `ai-endpoint-paused:<id>` | Matching inference proof or retired binding and guarded reselect. A repaired key reopens the probe, not the input directly. Recover missing probe deadlines at boot. | AI runtime and configuration writer |
| Destination or rejection capacity wait | Matching slot release, streak reset, binding retirement or startup reconciliation. | Jobs destination and AI runtime |
| `ai-input-in-flight:<callId>` | Settlement, cancellation/expiry fence or boot reconciliation, then final retirement. | AI dispatch and Jobs |
| Storage quarantine | Successful local recovery commit or safe retirement, never a provider probe. | AI writer |
| `needs-setup:route:<task>`, `needs-setup:space:<id>`, embedding startup hold | Committed key/route/model readiness, embedding startup or space readiness, or withdrawal/retirement. | AI configuration, Keychain reconciliation, embedding worker |
| Team possible send, ambiguous input, grant/runtime/quota waits | Known settlement releases a duplicate wait. Existing explicit recovery and affirmative non-consumption rules apply; route change alone cannot replay a held send. | Team writer and runtime |
| Producer prerequisites: Slack access, gap/session, import, projection, vectors, other domain evidence | Matching committed readiness or withdrawal. No clock freshness wake or AI retry while the prerequisite holds. | Existing source and producer writers |
| #86 legacy upgrade hold | Existing retirement/route rules only; no #95 wake or resend. | Existing upgrade path |

#### Work covered and Claude Team

The same remote outcome, timing, accounting, and wait rules apply to all callers of remote dispatch. Do not infer a conversation from an opaque job key. Local embeddings keep their local-model readiness, installation and bounded compute behavior; local terminal or save problems use the incomplete search and matching status, not a provider outage or key warning.

| Work | Preserve on wait or stop; update only on guarded success |
| --- | --- |
| Ask generation and reply check | Keep prior ask evidence and the current pending check. Do not mark an ask handled, infer a negative result, or clear Done. Keep the reply check's live priority. A later valid new direct ask and a later “Thanks!” still follow existing attention rules. |
| Attention judgment | Keep last authorized judgment and existing rule behavior. No synthetic empty judgment or Done change. |
| Grouping pair and split judgments | Preserve permitted grouping. A missing answer does not authorize a merge, split, or negative match. List one conversation only if it owns the check. |
| Embeddings | Preserve space and batch identity, authorized vectors and fallback. Do not mark the index caught up. Show work with no single owner under Other AI work. |
| Topic assignment | Keep existing memberships and rules. Do not publish an empty assignment from failure; only list a conversation when proved. |
| Generated properties, summaries and outcome evidence | Preserve safe values, provenance and lifecycle evidence; no synthetic negative result. |

Team uses the same display and publication rules, not the API-key exception for potentially billed no-answers. Keep grant, route, identity, billing and runtime capability gates. A proved pre-send refusal or withdrawal can resume on existing readiness or owner recovery with no consumed submission. If owner action is required show “Review Claude Team settings before this check can continue.” with **Review Claude Team**. For possible handoff with no trustworthy result, including timeout, service stop or crash, retain the hold across restart and route changes: “Accomplice couldn’t confirm whether Claude received this check. It won’t resend this input automatically.” Keep existing Team quota, restart and authorization recovery, without synthetic API probes, fallback or a longer Team deadline. Keep one submission per unchanged regular split scan and the two-reservation ceiling and repair eligibility for other recipes. A conclusively empty/unreadable reply eligible for existing repair uses the next-day slot only if current gates and allowance permit it; no extra or immediate send. Refusal, truncation, non-repairable replies and exhausted splits stop with the applicable reason. These stricter rules preserve the existing submission and ambiguity guarantee; the app cannot count or bound upstream Team calls or workspace billing. Test the fake Team runtime only; do not expand enabled recipes.

#### Status read, access, and diagnostics

Add authenticated `GET /v1/ai/incomplete-checks` to the typed REST/SDK catalog. Accept opaque `after` and integer `limit` in 1–25 (default 25). Return conversation items with an authorized reference, permission-checked label, display kind, closed reason/condition, waiting or stopped state, and nullable eligible `retryAtMs`. Return `next` and fixed-size ownerless summaries with their earliest authorized eligible retry. Use an indexed seek on the display order: stopped/waiting rank, disposition-change time descending, Check rank, stable owner/check keys. Bind the token to the current session/viewer; keep previous-page anchors client-side and discard them when that binding changes. Return 400 for invalid query/token, the existing authentication error for lack of service access, and 503 when storage or current authorization cannot be established. No raw IDs from internal budgets, prompts, proofs, secrets, or provider text in the reply.

Filter by current conversation/source/place access **before** ordering, page limit, lookahead, or summary deadline calculation. Projected-row presence is not proof of access. Use indexed current-state and access joins or existence checks rather than assembling timelines. Read at most 26 visible conversation rows including lookahead; use indexed minimum-deadline reads over the fixed authorized summary categories, with no unbounded Jobs or usage history scan. Check the query plan with hundreds of checks and rows hidden by permissions. Revalidate current row access and label proof at reply admission; drop any stale page after session or access invalidation and hide it until the current read succeeds. The reader independently rechecks on open. Do not cache pages on disk, extend general list streams, or wait for provider or Keychain network I/O to display status.

Log closed outcome, phase, wait, stop, and recovery metadata with existing usage and worker logs. No source text, names, prompts, provider messages, or credentials. #108 could reuse the scoped pause, persisted eligibility, waiting/stopped projection, and usage accounting; add no spending or display policy here.

#### Verification and tradeoffs

Use a controlled clock, fake provider adapters and Team handoffs, a file-backed database, synthetic conversations, and commit/admission barriers. Assert exact inference and probe counts separately for every issue reproduction: one outage/5xx or slow answer, quota recovery, two failures or interruptions on one check, refusal, length, unreadable replies, settlement failure, and a waiting fifth check after four rejections. Check a response arriving after 15 seconds but within the new deadline, and a true timeout followed by prompt recovery and successful retry. On restart, show one immediate eligible retry for the first interrupted call; interrupt that retry and show no second immediate retry, then advance the saved hour and day slots. Force missed days, recovery after a timed deadline, and a restart with a claimed slot. Assert the permanently slow check's scheduled counts and no recurring probes, with other checks still succeeding. Include a refused or unreadable reply whose next-day send receives no answer, and prove that recovery does not create a second next-day slot.

For the hundreds-of-checks outage, hourly and daily cases, hold older work in the destination queue and force handler expiry, including the lease recovery path. Verify unchanged generic attempt allowance, preserved due slots, no sends from expired capacity waits, and eventual progress without stopped rows caused by backlog alone. Show newer checks take precedence, at most two sends are in flight, and the release itself does not grow a streak or pause the endpoint. Separately inject actual endpoint failure during the wave and verify the shared pause. Exercise invalid, obsolete, cancelled, and crashed endings of the occupying call in the rejection-guard fixture.

Test a Done conversation through failure, restart and later new direct ask; a later “Thanks!” must leave it Done. Cover a saved result cleared from Settings, one and hundreds of entries, display order and seek, ownerless earliest retry, and revocation both before reply submission and between the reply and client display. For storage force failure before a pause row can be written and observe unavailable or quarantined, never ready; restore writes and verify recovery without a new inference for a known answer. Verify deterministic migration with the existing test seam, not changes to Browse backup restore. Use focused unit and in-process tests: no sleeps, paid calls, new slow shard tests, shard moves, or longer CI budgets (shard 1 has reached 556 of 600 seconds). Run `pnpm verify` at implementation completion and report any unrun group. This authoring step did not run implementation checks.

Raising the budget only postpones the stop. Retrying every queued job immediately would amplify outages and bury new messages. This design accepts possible remote billing for an unanswered send under the owner's approved schedule; it bounds contention with deadlines and grant order, and makes a lost known answer visible instead of buying another. No product concept edit is required; attention already says only a new direct ask reopens Done.

## Task list

*(Added by task decomposition stage. Planning only; does not authorize implementation.)*

- [ ] **Story: Classify each check and make its next action durable**
  - [ ] **Task: Recheck main after #213**
    - **Description**: Recheck producer, access, publication, migration, and Jobs seams on post-#213 main. Bring scope changes back to review before broadening the hooks.
    - **Acceptance criteria**:
      - [ ] Build waits for #213, uses the next migration slot, and does not change list ordering.
    - **Dependencies**: None
  - [ ] **Task: Classify outcomes and enforce remote deadlines**
    - **Description**: Add closed adapter evidence and distinguish remote timeout from cancellation. Limit each granted call without changing configuration, discovery or Team deadlines.
    - **Acceptance criteria**:
      - [ ] Both fake SDK paths distinguish input length, truncation, quota, explicit invalid profile, generic 4xx, refusal, unreadable output and timeout without retaining provider text.
      - [ ] Long calls get the specified window; probes remain short; SDK retries stay off and shutdown does not wait for inference.
    - **Dependencies**: Recheck main after #213
  - [ ] **Task: Persist and claim scheduled sends**
    - **Description**: Add the deterministic migration, AI due drain, retry phases, and writer admission fence. Keep usage and answer allowance distinct.
    - **Acceptance criteria**:
      - [ ] File-backed recovery permits the first prompt retry once, preserves timed slots through restart and sleep, and never replays an unchanged terminal stop.
      - [ ] Fake provider send counts match the policy for outage, interruption, refusal, length and invalid output; obsolete results cannot create current stops.
    - **Dependencies**: Classify outcomes and enforce remote deadlines
- [ ] **Story: Recover without blocking unaffected work**
  - [ ] **Task: Diagnose slow checks and wake rejection waiters**
    - **Description**: Coalesce first-timeout diagnostics and give rejection capacity its own scoped release wake.
    - **Acceptance criteria**:
      - [ ] A permanently slow input uses one healthy diagnostic and only its scheduled sends; unrelated checks continue.
      - [ ] The rejection waiter progresses after unreadable, obsolete, cancelled, or crashed occupying work; an isolated bare 404/409 stops visibly and five distinct fresh generic rejections trigger diagnosis.
    - **Dependencies**: Persist and claim scheduled sends
  - [ ] **Task: Pace recovery and return expired capacity waits**
    - **Description**: Apply the AI-only destination grant order and bounded admission; restore the attempt count on a verified pre-admission capacity expiry.
    - **Acceptance criteria**:
      - [ ] Outage and common-deadline backlog fixtures honor the two-call cap and fresh-work precedence, without triggering a pause by release alone.
      - [ ] Forced capacity expiry and lease recovery preserve the queued check and its allowance, record no send, and do not turn it into a terminal stop.
    - **Dependencies**: Diagnose slow checks and wake rejection waiters
  - [ ] **Task: Recover failed writes without additional sends**
    - **Description**: Quarantine the binding on settlement failure, overlay live health, and repair settlement and waits after local writes succeed.
    - **Acceptance criteria**:
      - [ ] Failed writes show paused or unavailable, not stale ready; local recovery resumes without restart and does not buy another known answer.
      - [ ] Startup reconciles interrupted calls before admission; unsafe-to-publish known answers stop visibly.
    - **Dependencies**: Persist and claim scheduled sends
  - [ ] **Task: Preserve Team and producer publication rules**
    - **Description**: Attach producer ownership/status, retain Team admission gates, and check Done behavior against the post-#213 projection.
    - **Acceptance criteria**:
      - [ ] Fake Team tests preserve ambiguous holds, split limits and repair eligibility; no fallback provider runs.
      - [ ] After failure and restart only a valid new direct ask reopens Done; “Thanks!” does not. Other producers retain safe prior values on failure.
    - **Dependencies**: Persist and claim scheduled sends, Recover failed writes without additional sends
- [ ] **Story: Show incomplete work in Settings**
  - [ ] **Task: Read authorized check status**
    - **Description**: Add the typed seek read and health projection with current access checks, reply admission, and bounded ownerless summaries.
    - **Acceptance criteria**:
      - [ ] Pages use the specified display order and visible lookahead; hidden work affects no name, link, date, or pagination hint.
      - [ ] Successful retry clears the entry; revoked and unavailable reads do not surface stale ready or conversation data.
    - **Dependencies**: Recover failed writes without additional sends, Preserve Team and producer publication rules
  - [ ] **Task: Present the approved Routing screen**
    - **Description**: Add the exact labels, open action, status copy, paging, and read-only refresh using shared components.
    - **Acceptance criteria**:
      - [ ] Empty, waiting, stopped, unavailable, Team and ownerless cases use the approved copy; the ownerless date reflects the earliest eligible authorized retry.
      - [ ] Stale or revoked replies cannot show a title or action, and the screen meets design-system keyboard, theme, density and motion checks without new styles.
    - **Dependencies**: Read authorized check status
  - [ ] **Task: Record decisions and verify release readiness**
    - **Description**: Update the AI wiki and code map, record retry, timeout and storage decisions, and run focused checks and repository verification before the full AI import.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/ai.md`, `context-agent/wiki/code-map.md`, and the decision records document implemented behavior; no other human docs are changed.
      - [ ] Verification lists actual results and any unrun groups, with no paid calls or shard or budget changes.
    - **Dependencies**: Present the approved Routing screen, Pace recovery and return expired capacity waits
