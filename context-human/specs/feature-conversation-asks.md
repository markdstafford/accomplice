---
created: 2026-12-02
last_updated: 2026-12-02
status: complete
issue: 18
specced_by: autocatalyst
---
# Find and track conversation asks

## What

Accomplice identifies requests that still need an answer, decision, or action from you. Each ask says what is needed, who needs it, and when the request first arrived. A conversation with several asks has one headline ask, but the others are tracked separately.

When you reply, Accomplice marks the conversation `you replied · checking` without assuming your reply settled anything. It keeps or clears each ask based on what happened. If later evidence shows that an ask wasn't settled after all, the original ask returns with the same identity and arrival time.

## Why

Finding what you owe means rereading threads and remembering which replies actually resolved something. A clarifying question can look like an answer, and a colleague can resolve one part of a conversation while you still owe a decision. Tracking each ask separately keeps the outstanding work visible without making users maintain a second checklist.

## Personas

- **Priya: product manager** — Needs to distinguish decisions waiting on her from updates she was copied on. She usually answers in Slack.
- **Curtis: customer support lead** — Needs to tell what engineering has resolved from what he still owes on the same escalation.

## Narratives

### Priya answers a rollout question

An engineer asks Priya whether to start a rollout with five customers or enable it for everyone. The conversation names the decision, the engineer, and when the request arrived. The engineer posts “Any update?” later in the thread. Priya still sees one ask, dated to the original request.

Priya replies in Slack, choosing five customers. Accomplice shows `you replied · checking` and keeps the ask visible until it confirms the answer. If the engineer later explains that Priya answered for the wrong launch, the same ask returns. In a separate thread, Priya answers her manager with “Which launch date should I use?” and the manager's original ask stays outstanding.

### Curtis shares an escalation with engineering

A Slack escalation asks for a technical explanation and for Curtis to choose when customers should receive an update. Both asks appear on the same conversation. An engineer posts the explanation, so only that ask clears. The customer update decision remains the headline ask.

Part of the discussion took place in a private channel. When Curtis closes his laptop and later wakes it, the headline remains unless the evidence or his access actually changed. When Curtis loses access to the private channel, Accomplice withdraws the affected result and stops checking any reply against it. The asks stay pending until Accomplice can assess what he can still read.

## User stories

**Priya answers a rollout question**

- Priya can see what is needed, who needs it, and when it first arrived.
- Priya can distinguish a new request from a reminder, repetition, or edit.
- Priya can tell that her reply is being checked while the previous judgment remains visible.
- Priya can ask for clarification or acknowledge a request without clearing it.
- Priya can see a previously cleared request return without resetting its age.

**Curtis shares an escalation with engineering**

- Curtis can see separate asks even when they share one conversation.
- Curtis can see one ask clear while the other remains.
- Curtis can distinguish a colleague taking on work from a colleague merely looking into it.
- Curtis can follow an ask across a merge or split without treating the move as a new request.
- Curtis can keep reading permitted asks during a temporary Slack interruption, and tell when a real access change instead leaves them pending.

## Goals

- Return one stable ask for an original request, an edit to it, a reminder, and a repetition. Return a separate identity for a genuinely distinct request, even from the same asker.
- Make the checking marker observable on conversation detail within one second of storing a reply placed in a row with outstanding asks, without waiting for the model.
- Clear only the handled ask. Restore it when the available evidence shows it is still outstanding, with the same identity and original arrival time.
- Withdraw unsupported asks and retire their pending checks in the transaction that removes access. A Slack gate hold or reopen with unchanged inputs must leave settled asks intact and cause zero model calls.

## Non-goals

- Attention and importance judgments, the policy engine, ask and item rules, policy ranking, the why, To do, and topic ownership context belong to #19.
- Done, mute, breakthrough, reopening, and applying new-ask or merge-origin data to choices and corrections belong to #20.
- Commitments as asks, corrections, and proposed rule changes are out of scope. So are asks introduced only by a non-message work-item activity and new source integrations.
- No new reply action, client view, or row layout. This feature supplies the state and events existing row and preview surfaces need.

## Design spec

### User flow

```mermaid
flowchart TD
    A[Read an outstanding ask] --> B[Reply in Slack]
    B --> C[See you replied · checking alongside the previous ask]
    C --> D{What does the current evidence show?}
    D -->|Reply handles the ask| E[Remove the ask from outstanding asks]
    D -->|Acknowledgment or clarification only| F[Keep the ask outstanding]
    D -->|Prior snapshot withdrawn| I[Remove the marker and show asks pending]
    I --> J[Reassess from readable evidence]
    E --> G{Later evidence reverses the judgment?}
    G -->|Yes| H[Restore the original ask and arrival time]
```

### Row and preview state

- Use the model's first-ranked outstanding ask as the headline in both surfaces. Show its short text, asker, and age from original arrival. The headline is not a policy judgment and the list is not capped. Handled asks never serve as the headline.
- While checking, show `you replied · checking` alongside the last permitted headline. The marker conveys state in text, not color alone. It does not move the row, change focus, or say the question has been answered. A temporary Slack interruption leaves both the last permitted headline and any existing checking marker in place.
- `pending` has no headline, past results, or checking marker. `empty` has no headline either, but means the system evaluated the evidence and found no outstanding asks. A readable stale value can remain visible while it refreshes. A withdrawal takes precedence over retaining a stale value.

| Example | Headline | Secondary status |
| --- | --- | --- |
| Before the reply | Choose a rollout size · Engineer | — |
| Reply stored; check running or parked during a Slack interruption | Choose a rollout size · Engineer | you replied · checking |
| Answer confirmed, no other asks | None | — |
| Clarifying question, check complete | Choose a rollout size · Engineer | — |
| Private evidence withdrawn during a check | None; asks pending | No checking marker |

## Tech spec

### Introduction and overview

A **row** is the viewer's current authorized projection of a conversation, not a shared conversation ID or a saved address redirect. **Arrival** is when the introducing message occurred, not when a model first noticed it. **New** means a request the conversation didn't contain before; neither transfer through a merge nor restoration is a new arrival. **Handled** means answered by the user or someone else, explicitly taken on by someone else who can do the work, or made moot by evidence.

Use [attention](../concepts/attention.md), [properties](../concepts/properties.md), [conversations](../concepts/conversations.md), and [participants](../concepts/participants.md) as the product contracts. Follow the [service pipeline](../spec.md#the-pipeline), [ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), [ADR-006](../adrs/adr-006-ai-provider-configuration.md), and [ADR-009](../adrs/adr-009-background-work.md). The implementation builds on durable jobs (#3), Properties (#6), AI configuration (#7), participant identity and manager evidence (#11), and conversation placement and visible history (#13). #7 and #13 are delivery prerequisites; the result unblocks #19. Reuse the Slack admission pattern from #15 and #16 and the liveness rule tracked in #61. The goals do not include a model response-time target or policy outcomes.

### System design and architecture

```mermaid
flowchart LR
    Slack[Slack intake] --> Writer[Service writer and authorized conversation projection]
    Writer --> Attention[Attention asks ledger and coordinator]
    Participants[Participant projection and profile hook] --> Attention
    Attention --> Jobs[Durable ask jobs]
    Jobs --> AI[AI routing and structured generation]
    AI --> Attention
    Attention --> Store[(SQLite: personal asks, Properties, change log)]
    Store --> Detail[Authorized detail and live invalidation]
    Detail --> Consumer[SDK and row or preview consumers]
```

- `packages/attention/src/asks/` owns the ledger, reconciliation, prompt contracts, scheduling, and guarded detail projection. `packages/attention/src/tuning.ts` owns pause and maximum wait. Attention reads upstream concepts through their public ports; it doesn't reconstruct visibility from shared tables.
- `apps/service/src/database-worker.ts` composes Attention with Conversations, Participants, Properties, Jobs, and the AI broker. Use one composed conversation projection observer that dispatches to Lifecycle and Attention and keeps their projections separate. Supply authorized row transfers and accepted message placement and mutation through the writer. Use the observer's `wakeSource` port only to unblock already parked work. Process actual permission loss in the source transaction, not an after-commit observer.
- `packages/properties` owns registered values, provenance, versioned support, staleness, and withdrawal. Extend the guarded model owner capability to cover the personal structured `asks` slot without opening the existing shared-model publisher to arbitrary personal writes. Register `asksChecking` as a personal, non-correctable rule flag written by Attention. Neither property defines a view filter, sort, or search operation in this feature.

```mermaid
sequenceDiagram
    participant I as Intake and placement
    participant W as SQLite writer
    participant J as Jobs and AI broker
    participant R as Authorized detail read
    I->>W: Place Priya's accepted reply
    W->>W: Set checking, enqueue priority check, record change, commit
    R->>W: Read current row
    W-->>R: Previous asks and checking true
    J->>W: Check authorization and dispatch gate
    opt Slack gate is held
        J->>W: Park existing check without changing asks or flag
        I->>W: Reopen and wake already parked work
    end
    J->>J: Run the admitted asks check and validate output
    alt Snapshot and check still current
        J->>W: Publish accepted transitions
        W->>W: Update asks, record changes, clear checking, complete job
    else Access withdrawn before publication
        I->>W: Withdraw snapshot and retire check in one transaction
        J->>W: Late check attempts publication
        W-->>J: Reject without changing asks or checking
    end
```

### Detailed design

#### Personal storage and property state

Define the Drizzle schema in `packages/attention/src/asks/schema.ts`. Use SQLite text for opaque IDs and enums, integer milliseconds for times, and integers for revisions and sequences. Use existing store schema discovery and a transactional migration. The logical schema is:

| Table | Key and fields | Constraints and indexes |
| --- | --- | --- |
| `attention_asks` | `(viewerId, askId)`; current row item ID, current conversation ID, kind, asker participant view ID, since, row text, introducing record kind and ID, first arrival time, status, rank, row revision | Kind `answer`, `decision`, or `action`; status `outstanding` or `handled`. Introduction is `message` in this release, with `activity` reserved. Rank only outstanding asks. Index by viewer and row/status, and viewer and introducing record. One message can introduce multiple asks. |
| `attention_ask_transitions` | `(viewerId, askId, ordinal)`; event kind, event time, optional handled reason, optional authorized topology operation reference | Owner-scoped foreign key to the ask. Record introduction, handling, restoration, and topology moves. A handling transition requires reason and witnesses. Reasons: `answered-by-user`, `answered-by-other`, `taken-on-by-other`, `moot`. Keep the original arrival through later transitions. |
| `attention_ask_support` | `(viewerId, askId, ownerOrdinal, materialRef)`; role and captured material version and permission epoch | Owner ordinal identifies current support or a history transition. Record introducing, supporting, and status-witness messages and inherited access edges. Reverse-index `(viewerId, materialRef)` for withdrawal. Historical support does not authorize access by itself. |
| `attention_ask_row_state` | `(viewerId, rowItemId)`; topology generation, last accepted asks revision and trigger sequence, latest allocated reply generation, nullable pending reply generation and its triggering message ID and version | One check obligation per row. The latest allocated reply generation is monotonic within the row generation, even after clearing the pending one. Store no source text here. |

Keep ask IDs independent of rows. Use foreign keys within personal data and stable upstream references rather than cascades from mutable projections. Publish the registered property with ordered outstanding IDs and a headline ID when set, or `empty` when no ask remains. The same accepted snapshot identifies permitted handled IDs for detail, even if the property is `empty`. A pending snapshot exposes neither list. The ledger and snapshot update together; direct ledger queries are not a second read path.

On upgrade, add the tables and start with pending values. Seed authorized rows by bounded durable cursor after conversation projection is ready; use the same normal job keys as live activity. Do not require a completed model backfill before startup. Initial history import coalesces normal work; it does not generate live-priority checks for historical messages or edits already present before an ask was assessed.

#### AI inputs, output, and identity

Register `asks` as a named structured task recipe in `@accomplice/ai`, with separate generation and check prompt versions. Bind it to the configurable `attention` routing key, which #7 seeds to `fast` and which the [technical overview](../spec.md) reserves for asks and unstructured attention. This gives asks distinct recipe provenance without adding a duplicate Settings route or changing the released task enum. Respect user route overrides. Pass the broker's `needs-setup` block/unblock disposition through Jobs: a never-generated or withdrawn slot stays pending, not empty. A previous authorized judgment remains visible if usable and stale if its inputs changed. A blocked check retains its marker only while it still has a permitted outstanding snapshot and has not been retired.

Capture the current row's readable messages in source order with IDs, accepted versions, author, participant kind, and occurrence time. Supply the user's own authorized accounts and participant identity, manager if known, and authorized prior asks with identities and status. The service profile hook supplies accounts and manager and versioned dependencies to fence changes. Missing manager evidence doesn't block generation. Record a needed decision without a literal question if visible material establishes that it is the user's to make; use the visible participant who raised the need as asker. Do not infer topic ownership until #19 supplies it.

Use strict Zod schemas and validate the parsed result against the captured inputs. Generation returns ranked outstanding candidates with kind, asker ID, introducing message ID, supporting message IDs, nonblank row text, and nullable `existingAskId`. It explicitly accounts for each prior outstanding ask by retaining it in the ranked list or handling it with reason and nonempty witnesses. A handled identity in the ranked list is a restoration and requires current evidence that the request is still open. Unchanged handled asks do not need a candidate. When a known handled ask's witness has been edited or deleted, require a decision to preserve handling with current witnesses or restore with current evidence that the request remains. Check mode returns exactly one kept or handled decision for each outstanding input ask; handling requires reason and nonempty witnesses. Preserve the relative order of remaining asks until normal generation reranks them. Check mode does not add or restore asks; normal generation evaluates those changes.

Reject the entire result on unknown or duplicate existing identities, conflicting candidates, missing required decisions, or message or participant IDs outside the captured inputs. A tombstone can mark continuity or indicate that a witness was removed, but cannot prove what a message said or justify that an ask was handled. `answered-by-user` needs a witness from an own account; other-person reasons need a witness from another participant. The prompts and semantic fixtures distinguish an answer from “on it,” a clarifying question, and “I'm looking into it” on a decision only the user can make.

Match continuations to labeled prior IDs. An edit, reminder, or repetition is not sufficient to issue a new ID, change the introducing record, or reset `since`. In an ambiguous match prefer keeping the prior ask rather than closing it or creating a duplicate. Only the writer allocates a new ID for a distinct unmatched request, derives `since` from the introducing message, and derives merge origin from authorized topology history. An omission alone never handles an outstanding ask. `moot` requires evidence that the request no longer needs action, not missing evidence or a failed model call. A restoration appends a transition without issuing a new arrival.

For every accepted snapshot, including `empty`, record task, routing key, provider, model, profile revision, prompt version, captured message IDs and versions, and computation time. Record Properties support for the recipe inputs, admitted prior ask evidence, relevant participant/profile inputs, and the current row's permission proof. Keep the actual model input manifest separate from full permission support; don't expose hidden proof references on the wire.

#### Scheduling, publication, and failures

1. Accepted new, edited, or deleted messages, authorized topology changes, and relevant profile changes invalidate the affected recipe in the writer transaction. Unless the reply rules below require priority work, enqueue `attention.asks.generate:<row>` with one normal, non-reserved key per viewer row. Start with a 5-second pause and 30-second maximum wait in `tuning.ts`; this bounds debounce eligibility, not provider completion. Own-account messages with no permitted outstanding snapshot take the normal path. Apply withdrawal first if material is no longer readable. Gate holds, heartbeat expiry, and gate reopens are not generation or check triggers.
2. When an accepted new message from an own account is placed in a row with a permitted outstanding snapshot, set checking and enqueue `attention.asks.check:<row>` in the same transaction, with zero debounce, highest live base priority, and eligibility for reserved live admission and worker capacity. Coalesce replies by advancing the pending generation and recording the newest triggering message and accepted version. Ignore duplicate and out-of-order versions. Do not start normal generation for the row while it is checking; preserve the normal refresh obligation for work a check cannot cover. An already running normal job cannot publish over a pending check. Reserved capacity does not bypass provider limits or preempt a call already at the provider.
3. Follow the #15/#16 admission pattern for both job types. At recipe capture, verify the source binding and row permission, then apply `dispatchBlock` before assembling the recipe. Pass the same `dispatchBlock` to `AiJobs.generateStructured` for dispatch admission, including broker rechecks. A closed Slack gate or expired heartbeat on a still-permitted source returns the source-scoped hold reason and parks the existing job with `blocked(reason)`. If the gate expires during capture, confirm the binding and real permissions still hold and park rather than treating the expiry as denial or failure. Parking does not spend a failure attempt, retire the generation, or change `asksChecking`. On reopen, `wakeSource` unblocks only jobs already parked for that source. Do not scan rows or enqueue new generate or check obligations; a parked check resumes with its retained marker and the usual current-input guards. A gate transition is not a reason to retry a call that was already admitted.
4. Job payloads carry references only. At `commitIfCurrent`, check lease ownership, actual authorization epochs and source binding, row topology, accepted sequence and ledger revision, row/profile/participant versions, and, for a check, equality with the pending reply generation and its current readable trigger. A gate hold or reopen alone does not change these permission or freshness guards; use last-known permitted support as in #15/#16 for an already admitted result. A stale or superseded check cannot change the asks or clear the marker. If the same check is still applicable, ensure it has a current successor; if the owner transaction retired it, never recreate it from the old attempt. Normal generation may publish stale-on-arrival only when authorized and not superseded, with no arrival or status transition and no pending check; otherwise retain the last permitted stale judgment and keep a refresh scheduled.
5. A current check writes accepted transitions and provenance, updates the headline, clears checking and the matching pending generation, appends changes, and completes the job atomically. Until then keep the prior permitted judgment. Retries do not clear checking. On terminal exhaustion, a fenced writer-side Jobs notification retires only its matching pending generation, clears checking, and leaves any prior permitted judgment stale. Apply the same rule on lease recovery when the job runs out of retries. A source-hold disposition never enters this failure path. Never clear a newer check or imply that a failure handled an ask.
6. Each change to an ask, exposed rank/state, or checking flag writes an identifier-only change entry in the writer transaction and signals the post-commit event pipeline. Include viewer-row invalidations for #19 and authorized live consumers. Use the existing withdrawal or resnapshot path to evict unsafe preview caches, including off-view caches. Do not broadcast ask text, hidden aliases, or model output. A gate transition by itself is not an ask change or a reason to append a change-log entry.

#### Edits and deletions of the user's replies

- **Accepted edit:** When an own-account reply in a row with a permitted outstanding snapshot changes substantively, treat the accepted version as a priority check trigger. This includes changing “on it” into an answer, even if checking the acknowledgment already completed. The edit advances the generation so a result based on the old text cannot settle the ask. With no permitted outstanding snapshot, send the edit through normal generation. If an edit changes a prior handling witness, mark that result stale and reassess it on the normal path, retaining a refresh after any priority check on other outstanding asks.
- **Delete the pending trigger:** If the user deletes the message that anchors the current check, retire that generation and clear checking in the deletion transaction. Fence a late response even if the provider returns an otherwise valid answer. Reassess surviving evidence through normal generation, including any earlier replies that coalesced into the retired check; don't reuse the deleted trigger. If the deleted reply was not the trigger but changes the inputs, fence the old capture and rerun a still-applicable check only if its trigger and outstanding snapshot remain permitted. Any withdrawal to `pending` retires the check as specified below.
- **Delete a prior handling witness:** If a deleted reply supported the published judgment, withdraw the affected snapshot to `pending` in the deletion transaction. Remove the deleted body and unsupported handling details from readable results; never convert a deletion directly to `handled`, `empty`, or `outstanding`. Regenerate on the normal path. If remaining witnesses still prove handling, keep the ask handled with current evidence. If the readable request still needs input and no remaining witness resolves it, restore the same ID and `since`. Retain only authorized lineage and the fact that handling needs reassessment; admit it to the recipe only when the original request and deletion signal are currently visible in the row. Do not send or reuse deleted text or cite the deleted reply as a witness.

#### Merges, splits, and access

- **Merge:** Use authorized before/after membership and operation history. Transfer eligible identities from visible losing parts by introducing message. Mark the transfer as merge-origin without changing arrival or recording a new request. Mark first-discovered asks as merge-origin when their introducing messages entered the row through its authorized merge history. Regenerate for the merged cohort; do not blindly union old payloads or reveal hidden parts. Preserve separate identities for distinct asks.
- **Split:** Transfer each identity to the part with its introducing record and keep its arrival and origin markers. Do not copy evidence from a sibling row. Use prior status only when supported by applicable current evidence. A cohort reset withdraws the previous snapshot and retires old checks; normal generation assesses surviving replies against the new cohort. Do not carry a check across a reset before a permitted outstanding snapshot exists.
- **Slack liveness is not access loss:** A gate hold or reopen after laptop sleep, a network interruption, an intake restart, or heartbeat expiry controls model dispatch only. It does not withdraw asks, set them pending or stale, change access epochs, retire reply generations, set or clear `asksChecking`, or enqueue row generation or check work. Reads keep the last-known permitted asks and marker during a hold. Reopen wakes only previously parked work. This follows the [generated conversation fences](../../context-agent/decisions/conversation-generated-fences.md) and #61.
- **Real access loss:** Treat only authoritative signals as access loss: place-access loss for a channel, retirement of a viewer row, a source access issue such as a revoked token or removed scope, or source disconnect or identity change. Handle these immediately even while the liveness gate is held. Message deletion and cohort reset can also withdraw a snapshot, but aren't liveness or source permission changes.
- **Withdrawal to pending:** In the same writer transaction, use reverse support and Properties withdrawal to remove the affected snapshot and unsupported history, retire any matching pending reply generation and queued or blocked obligation, clear `asksChecking`, and record the changes. In-flight work may unwind but cannot publish or reschedule the retired generation. A surviving row gets normal regeneration from currently permitted inputs, which may park on the gate; do not check against withdrawn asks. If only the check trigger loses access and the prior asks snapshot is independently still permitted, retire the check, clear the flag, leave the judgment stale, and enqueue normal regeneration. A later permission gain never revives a retired check or republishes old content. An inaccessible or redirected address is not a route back to prior asks.

#### API contract

Extend `GET /v1/conversations/:address` in `packages/contract/src/conversations.ts` and the SDK. Add `?properties=asks` and the ordered combinations `generated,asks`, `lifecycle,asks`, and `generated,lifecycle,asks`. Opt in because existing variants have strict decoders. Unselected reads, existing selectors, and the visible-choices response stay unchanged. Return the asks projection only on a current authorized row.

| Field or schema | Shape and meaning |
| --- | --- |
| `row.properties.asks`, `pending` | `state: pending`, `stale: false`, `checking: false`; no value, headline, or handled list. |
| `row.properties.asks`, `empty` | `state: empty`, `stale: boolean`, `checking: false`, `handled: HandledAsk[]`; no outstanding value or headline. |
| `row.properties.asks`, `set` | `state: set`, `stale: boolean`, `checking: boolean`, a nonempty `value: OutstandingAsk[]` in model order, `headlineAskId` equal to the first ID, and `handled: HandledAsk[]`. |
| `Ask` | Strict union discriminated by `status`. Both variants have opaque `id`, kind (`answer`, `decision`, or `action`), `asker` as an authorized participant view reference, `since` in integer epoch milliseconds, nonblank `text`, and boolean `restored` and `mergeOrigin`. `OutstandingAsk` has `status: outstanding` and forbids `handledReason`. `HandledAsk` has `status: handled` and requires `handledReason`, one of `answered-by-user`, `answered-by-other`, `taken-on-by-other`, or `moot`. |

The handled list is a projection of currently supported handled asks, not raw transition history. The service doesn't return handled entries with missing or unauthorized witnesses. The strict Zod contract and OpenAPI describe the same two ask variants and three property states.

Keep the installation bearer, current-row/visible-choices `200` semantics, opaque `404` for missing or inaccessible addresses, and `no-store` publication. Use existing contract errors for invalid address/selector (`400`), missing or invalid authorization (`401`), unavailable storage or exhausted publication retries (`503`), and unexpected failures (`500`). Missing model setup is property state, not an HTTP error. A liveness hold alone is not an error or a reason to hide last-known permitted asks. Extend writer IPC, strict selector decoding, SDK typing, and generated OpenAPI from the same contract. Read the slot and ledger projection in the same writer snapshot and keep the HTTP publication permit recheck.

### Security, privacy, and compliance

Ask text and witnesses can contain sensitive workspace information. Store them in the per-user personal database area; pass only admitted material to the configured provider. Check the source binding, viewer row, and supporting permissions at capture, provider admission, publication, and read. Check Slack liveness separately to control dispatch. Last-known reads while held still enforce stored source, place, row, and evidence permissions, including any revocation committed during the hold. Neither an open gate nor a stored ask proves access; a held gate neither revokes access nor grants an exception to withdrawal. Do not use the liveness clock as a permission epoch.

Do not expose raw proof IDs, credentials, prompts, provider responses, or source text in logs, job payloads, or live invalidations. Treat Slack and model text as data; validate on the service, render as plain text, and use bound Drizzle queries. Use synthetic fixtures only. No new data-sharing, correction, or write permissions are introduced.

### Observability

Reuse private worker logs and AI usage reporting. Track store-to-checking-read latency, queue and provider time separately, validation rejects, setup blocks, source-hold parks, retries, terminal failures, superseded and retired checks, and withdrawals. Log fixed outcome codes and durations without source or participant content. Do not count hold duration as model execution or a hold as a failure. Use existing job diagnostics for terminal errors. Investigate a repeat breach of the one-second marker budget or a marker without a durable obligation. Do not add a telemetry service.

### Testing plan

- **Unit:** Validate both prompt variants, captured IDs, duplicate and omitted decisions, witness authorship, multiple requests in one message, stable edit/reminder/repetition mapping, and all four handling reasons. Test stale, superseded, restored, and withdrawn outcomes. Use a controlled Jobs clock for pause, maximum wait, coalescing, and retries.
- **Writer and contract:** Test rollback and restart, setup block/unblock, terminal cleanup, live reserve under normal admission saturation, merge/split fencing, and permission loss before HTTP publication. Verify old selectors decode unchanged; reject `pending` with `checking: true`, a handled ask lacking a valid reason, and an outstanding ask carrying any handled reason. Check generated OpenAPI and SDK variants.
- **Service walkthroughs:** Drive synthetic Slack intake through `apps/service` and use a scripted fake model. Hold the reply check at a barrier and measure from the reply storage commit to a detail response with `checking: true` within one second. Assert the previous ask remains, then release the fake and assert `checking: false`, `state: empty`, and the same ask with `handledReason: answered-by-user`. Cover manager clarification, acknowledgments from Priya and her colleague, selective clearing on a support ticket, restoration by the asker, reminder versus new question, and two optional invitations producing two asks.
- **Idle Slack hold and wake:** In an otherwise idle fixture, settle the asks and drain due work. Record the detail value including `checking`, permission epochs, ask job records, and the change-log head. Hold the gate, expire the heartbeat with a controlled clock, and reopen without changing inputs. Read detail during the hold and after reopen. Assert the same permitted asks and checking state, unchanged permission epochs, jobs and change-log head, and zero additional model calls. Do not count baseline generation in the wake interval.
- **Dispatch parking:** Exercise a hold at capture and between capture and broker admission. Verify that existing work parks without a provider call or a failure attempt. For a parked reply check, assert checking remains true and the generation remains the same. Reopen, verify that only parked work unblocks, and complete that check once; an idle row must not gain a job.
- **Real access loss during a hold:** Park a check on a row with private support and revoke channel access without reopening. Assert immediate withdrawal and check retirement, with `pending`, `checking: false`, and no old payload for a surviving row. Prove reopen does not revive that generation. Separately hold an already admitted check at the model barrier, revoke access, and hold normal regeneration at a second barrier. Release the old result first and assert it cannot publish or reschedule; then verify that normal regeneration publishes only permitted content with no replay leak.
- **Own replies edited or deleted:** Edit “on it” into an answer and observe live-priority checking and handling with the edited version. Delete a pending trigger while the model is held; verify the marker clears at deletion, the late result cannot handle the ask, and normal reassessment keeps it outstanding without other evidence. Delete the sole accepted handling witness and read `pending` before regeneration restores the same ID and `since`. Repeat with an independent surviving witness and verify handling is retained on that evidence. Use bounded waits or barriers, not sleeps or real provider calls. Keep the existing emitted import performance test and its deadline unchanged.

### Alternatives considered

- **Replace the ask list on each call.** Simpler storage would make reminders, restoration, and merge transfers indistinguishable from new requests. Keep a stable ledger with a guarded property projection.
- **Clear on any own-account reply.** Fast, but hides the manager's ask as soon as Priya asks a question back. Publish checking immediately and require evidence before handling an ask.
- **Add a separate configurable routing entry.** This duplicates the asks portion of the existing `attention` route and changes the released task catalog. Keep the named asks recipe on the fast-by-default route.
- **Invalidate on Slack wake.** This would blank permitted asks or spend model calls after routine laptop sleep. Unblock existing work only; permission and content changes have their own signals.

### Risks

- **Identity drift and mistaken closure.** Require explicit accounting for known asks and evidence for handling or restoration. Test similar but distinct requests. Do not publish partial output after a validation failure.
- **Writer contention during import.** Do keyed lookup, invalidation, and enqueue on intake. Move recipe assembly and inference off the intake transaction. Seed in bounded batches and use the existing performance guard.
- **Late response after withdrawal or reply mutation.** Fence topology, permission epochs, and pending reply generation independently. Index support for synchronous withdrawal and keep the final HTTP publication permit recheck.
- **Confusing liveness with permission.** Keep `dispatchBlock` separate from authorization guards. Test idle wake and authoritative revocation while held; neither behavior can substitute for the other.

## Task list

Land the ledger, generation, topology and access handling, and API first. Then add handled-ask recognition and its walkthroughs. This list describes planned work, not approval to implement.

- [ ] **Story: Publish personal asks with stable identities**
  - [ ] **Task: Add the personal asks ledger and Properties definitions**
    - **Description**: Add the Drizzle schema, transactional migration, and owner-scoped publication capabilities for asks and checking.
    - **Acceptance criteria**:
      - [ ] Keys, constraints, and indexes support stable identities, rank, arrival, status history, and reverse support lookup.
      - [ ] The asks slot is personal, model-origin, and non-correctable. Pending and computed empty are distinct; ledger rows cannot bypass the slot.
    - **Dependencies**: #6 Properties and #13 Conversations.
  - [ ] **Task: Register the asks recipe and validate identity mapping**
    - **Description**: Route generation through the fast-by-default `attention` route. Build the versioned prompt, service profile hook, and input-bound parser.
    - **Acceptance criteria**:
      - [ ] Tests reject unknown IDs, duplicate claims, invalid shapes, and omitted outstanding decisions before any write.
      - [ ] Edit, repetition, and reminder retain ID and `since`; a new request in the same thread and two optional invitations get distinct IDs.
      - [ ] The hook supplies accounts and manager. A needed decision grounded in visible evidence need not be phrased as a question.
    - **Dependencies**: Task: Add the personal asks ledger and Properties definitions; #7 AI configuration; #11 Participants.
  - [ ] **Task: Schedule and publish debounced generation**
    - **Description**: Wire writer composition, bounded seeding, trigger coalescing, guarded publication, and durable invalidations.
    - **Acceptance criteria**:
      - [ ] New, edited, or deleted messages coalesce per row; a continuous burst reaches maximum-wait eligibility.
      - [ ] Accepted output publishes the headline and exact provenance. A route needing setup blocks and unblocks without manufacturing an empty value.
      - [ ] Stale or expired results cannot replace a newer result, and the existing import timing guard still passes unchanged.
    - **Dependencies**: Task: Register the asks recipe and validate identity mapping; #3 Jobs.
  - [ ] **Task: Park model dispatch during Slack liveness holds**
    - **Description**: Use `dispatchBlock` at capture and broker dispatch and `wakeSource` to unblock only existing source-held obligations. Share this path with priority checks.
    - **Acceptance criteria**:
      - [ ] A hold or heartbeat expiry parks existing work with a source-hold reason and no provider call or failure attempt. Reopen wakes only already parked work.
      - [ ] With settled asks and no due work, hold, heartbeat expiry, and unchanged reopen leave detail, checking, access epochs, jobs, and change-log head unchanged and cause zero model calls.
    - **Dependencies**: Task: Schedule and publish debounced generation; #15/#16 Slack admission pattern and #61 liveness rule.
- [ ] **Story: Serve only the asks the user can still read**
  - [ ] **Task: Carry ask identities through visible merges and splits**
    - **Description**: Consume authorized topology deltas and regenerate the receiving cohorts.
    - **Acceptance criteria**:
      - [ ] Imported asks retain IDs and `since` and are marked merge-origin, not new. First-discovered asks with imported introductions are marked using authorized history.
      - [ ] A split transfers an identity only to the part with the introduction; late results for the old row cannot publish.
    - **Dependencies**: Task: Schedule and publish debounced generation.
  - [ ] **Task: Withdraw lost ask material in the writer transaction**
    - **Description**: Invalidate property and ledger evidence through reverse support and schedule authorized regeneration. Keep real permission changes separate from liveness.
    - **Acceptance criteria**:
      - [ ] Authoritative place loss, row retirement, source access issue, or disconnect or identity change withdraws affected values immediately, even during a gate hold.
      - [ ] Access loss during inference or publication prevents late output; withdrawal or resnapshot evicts affected caches.
    - **Dependencies**: Task: Schedule and publish debounced generation.
  - [ ] **Task: Add the typed conversation asks selector**
    - **Description**: Add strict ask and state variants, selector combinations, writer projection, HTTP admission, SDK types, and generated OpenAPI.
    - **Acceptance criteria**:
      - [ ] New selectors return only permitted fields, including last-known permitted asks during a hold. Unselected and existing selectors decode unchanged.
      - [ ] Pending and empty require `checking: false`. A handled ask requires a valid `handledReason`; an outstanding ask rejects it.
      - [ ] Fake-model detail observes one ask, then pending without old payload after private access is revoked and before regeneration completes.
    - **Dependencies**: Task: Carry ask identities through visible merges and splits; Task: Withdraw lost ask material in the writer transaction; Task: Park model dispatch during Slack liveness holds.
- [ ] **Story: Check replies first and track which asks were handled**
  - [ ] **Task: Set checking and enqueue priority work at reply placement**
    - **Description**: Bind a live check to an accepted own-account reply version and set the flag in the same transaction.
    - **Acceptance criteria**:
      - [ ] Detail shows checking and unchanged asks within one second of reply storage; rollback leaves neither flag nor job.
      - [ ] A check starts with normal admission saturated; duplicate delivery adds no obligation and a second reply supersedes the first check.
      - [ ] A source-held check keeps its generation and marker, spends no failure attempt, and resumes on reopen without creating another check.
    - **Dependencies**: Task: Add the typed conversation asks selector; Task: Park model dispatch during Slack liveness holds.
  - [ ] **Task: Apply validated handling and restoration transitions**
    - **Description**: Run the check prompt and extend normal generation to handle or restore individual asks with witnesses.
    - **Acceptance criteria**:
      - [ ] Current check results, change entries, and marker clearance commit atomically. Stale or rejected results cannot change the asks or clear a newer marker.
      - [ ] All four reasons record evidence. An acknowledgment or question back keeps the ask; another person handling one ask doesn't clear the others.
      - [ ] Later contrary evidence restores the original ID and arrival without recording a new request.
    - **Dependencies**: Task: Set checking and enqueue priority work at reply placement.
  - [ ] **Task: Retire checks on withdrawal and recover durable work**
    - **Description**: Reconcile pending checks on restart, setup recovery, lease exhaustion, withdrawal, and topology reset.
    - **Acceptance criteria**:
      - [ ] Restart and setup unblock resume applicable checks. Terminal cleanup affects only its generation and leaves any permitted prior judgment stale.
      - [ ] Actual revocation while a check is either source-parked or held at a model barrier withdraws affected asks, clears checking, retires the generation, and schedules normal regeneration for a surviving row. Neither a late result nor reopen revives the retired check.
      - [ ] A topology reset retires old work and reassesses surviving reply evidence without checking against a pending snapshot.
    - **Dependencies**: Task: Apply validated handling and restoration transitions; Task: Withdraw lost ask material in the writer transaction.
  - [ ] **Task: Reassess edited and deleted own-account replies**
    - **Description**: Process authoritative reply edits and tombstones in intake, using the current trigger and witness dependencies to select priority work, cancellation, or normal reassessment.
    - **Acceptance criteria**:
      - [ ] Editing an acknowledgment into an answer advances a live check and handles the ask only using the accepted edited version.
      - [ ] Deleting the pending trigger clears checking in the deletion transaction. A held old result cannot handle the ask; normal regeneration uses surviving messages.
      - [ ] Deleting a published handling witness withdraws the snapshot before read. Regeneration restores the same ask if it is still needed or retains handling only when a surviving witness proves it.
    - **Dependencies**: Task: Retire checks on withdrawal and recover durable work.
  - [ ] **Task: Verify service walkthroughs and document the module**
    - **Description**: Run the synthetic service walkthroughs and document storage, contract, and worker ownership.
    - **Acceptance criteria**:
      - [ ] Service tests cover rollout answer, manager clarification, both acknowledgment cases, selective clearing, restoration, identity stability, optional invitations, idle sleep/wake, parked checks, private-channel withdrawal during a hold and during checking, and own-reply edits and deletions.
      - [ ] `context-agent/wiki/property-schema.md` lists the asks and checking definitions and fields. `context-agent/wiki/code-map.md` maps Attention and its wiring. Record durable fencing and scheduling decisions in `context-agent/decisions/`, including the separation of dispatch holds from permission loss.
    - **Dependencies**: Task: Reassess edited and deleted own-account replies.
