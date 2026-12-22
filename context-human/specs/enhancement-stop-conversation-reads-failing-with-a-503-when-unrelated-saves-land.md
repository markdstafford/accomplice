---
created: 2026-12-22
last_updated: 2026-12-22
status: approved
issue: 201
specced_by: autocatalyst
---
# Enhancement: Stop unrelated saves from refusing conversation reads

**Approved decision:** Use one save-free turn from projection to response submission, on the first read and on one final attempt if needed. This replaces #201's per-dependency comparison and makes the protected read the normal path, not just the fallback. More reads briefly defer saves, but an unrelated commit cannot invalidate a result. Tests queue saves at the post-projection checkpoint to prove they cannot commit inside the turn, then separately commit changes after abandoning a projection to prove its delayed callback cannot send stale bytes.

## Parent feature

[Form conversations from Slack structure](feature-slack-conversation-formation.md#properties-and-api) defines the authenticated read, viewer projection, and retired-address choices. [Group conversations by outcome](feature-conversation-grouping-by-outcome.md#read-contract) extends the evidence the route can return. The existing [generated properties](feature-generated-conversation-properties.md), [lifecycle](feature-conversation-lifecycle.md), and [asks](feature-conversation-asks.md) selectors remain unchanged.

## What

`GET /v1/conversations/:address` returns a current, consistent result without refusing it just because other conversations are being saved. A committed edit, deletion, or withdrawal that wins the turn before submission is reflected in the result; obsolete bytes are never submitted. Missing and inaccessible addresses still have the same response, and an address with several visible destinations still returns choices. If the service cannot safely complete the read, it returns the existing temporary storage error rather than an outdated result.

## Why

The route currently treats any change-log advance as if this conversation changed. Background attention work can exhaust both attempts, and the SDK passes the resulting 503 to the caller. #201 records the failure in hosted run `51091341790` and on a Mac. Fix the service before the Mac app uses this endpoint, without losing protection against sending data after access is withdrawn.

## User stories

- A reader can open a conversation while other conversations are being saved without receiving a storage error because of those saves.
- A reader can see an edit or deletion that committed before admission without receiving a mixture of old and new content.
- A reader can reopen a saved address and see only its current, permitted destinations, even after access or membership changes.
- A person saving changes can make progress while several conversation reads are pending or a reader disconnects.

## Design changes

*Backend only; no client interaction or visual change.* Preserve the installation bearer, bounded opaque address and selector validation, `Cache-Control: no-store`, `200 row`, `200 choices`, indistinguishable `404 not_found`, and existing errors. Do not redirect, disclose a hidden choice, expand the payload, add an SDK retry, or send a response in pieces. An authorized explicit deletion may still appear as a tombstone with null text. The boundary is submission to the server socket, not receipt by the client: a later commit cannot recall bytes already queued.

## Technical changes

### Affected files

- `apps/service/src/conversation-http.ts`, `database-protocol.ts`, `database-client.ts`, `database-worker.ts`, and `boot.ts` — replace the head check and source-ID shortcut; wire a request-local writer handoff, cancellation, and shutdown cleanup.
- `apps/service/src/live/permit.ts` — reuse the existing fair FIFO and synchronous final publication. Add no general permit lease, owner stealing, or change to writer timeout or reader work guard.
- `packages/conversations/src/conversations.ts` and its projection, proof, and selector ports — keep the writer projection and assemble replies from settled inputs. If needed, add a narrowly scoped synchronous read-after-finalization hook in `packages/store/src/database.ts`. No new schema, migration, cache, or revision.
- Focused service and conversation tests, including `apps/service/src/sources/{sources.test-support.ts,source-formation.int.test.ts,source-generated.int.test.ts,source-outcome.test-support.ts}` — adapt the existing barrier and remove the temporary retry from PR #200.
- `context-agent/wiki/{code-map,conversations}.md` and `context-agent/decisions/conversation-read-admission.md` — record the ordering, timing evidence, limitations, and rejected alternative in the implementation change.

### Changes

#### Current behavior and constraints

Verified against main `78380ef`. `ConversationHttp` asks the worker for a projection, validates and serializes it, and compares the global head under the publication permit. It also checks Slack source ID, connected status, and absence of an access issue, but the worker supplies no source ID for `not_found`. Two discarded results become `StorageUnavailable`. `conversation_read` runs `Conversations.readInstallation` inside `ApplicationDatabase.transaction` on the sole writer, using the writer permit and `BEGIN IMMEDIATE`. `#resolve` projects the viewer's current rows, resolves the address, and can publish rule properties, update replay state, run observers, and advance the head itself. This cannot move to the HTTP reader connection as a read-only query.

Keep [ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), and the [publication permit decision](../../context-agent/decisions/publication-permit.md). The writer latches unhealthy only if it waits 1,000 ms to acquire the existing permit. The [view fence](../../context-agent/decisions/view-read-fence.md) is store-wide and would still reject unrelated commits. View, preview and live stream reads, the 25 ms reader work guard, SDK retries, payload changes, a new cache or global revision, and database or projection redesign are out of scope. Leave the attention, topics, and profile routes' global comparisons for separate work.

#### Admission options

| Option | Safety and writer cost | Decision |
| --- | --- | --- |
| A. Capture dependency evidence during projection and compare under the permit | Saves can proceed during encoding and IPC. Requires transactional evidence for changes, additions, removals, and absences: alternate destinations, hidden bridges that can become visible, off-row proofs, and support behind optional selectors. Still needs a writer-held fallback. Neither log head, view revision, nor returned IDs can prove this. | Rejected for this slice: more code and more ways to miss a withdrawal. |
| B. Project and submit in one save-free turn | All committed inputs stay fixed, including off-row proof and negative lookups. Existing serving paths do not withdraw content on a clock-only change. The SQLite projection already occupies the writer; settling, encoding, and handoff add time to each read. | Approved as the smaller and safer change. Measure the additional hold and writer progress before release; the handoff cap alone does not establish performance. |

#### Protected turn and last attempt

1. Admit one conversation turn at a time to the normal writer scheduler. Mark `start` when the worker takes the operation and first can delay a save, before permit acquisition and `BEGIN IMMEDIATE`; do not count time the read is merely queued behind saves. Project for the current installation in the normal writer transaction. Preserve existing seed, rebuild, and temporary-unavailability rules. No network or model call, response IPC wait, or socket operation runs inside SQLite.
2. Seal the result on the same writer stack after projection effects settle. In particular, a lifecycle observer can write in `beforeCommit`; do not send a response made stale by the read's own transaction. Keep replay, retirement, and rule publication in the mutable phase. Assemble from settled rows, access, rule values and selector values in a read-only phase after derived writes. If capture is inside the transaction, run it after mutating hooks and finalizers, and release no bytes on rollback. Any synchronous post-commit callback that can change serving inputs must run before sealing or after handoff. No open SQLite scope or handle crosses to HTTP. Discard the result if the disposition and payload cannot be shown to agree.
3. Validate against the existing route and exact selector and encode transferable bytes once, on the worker. After commit and encoding, mark `handoffStart` immediately before offering the result to HTTP. Use a private per-attempt atomic reservation with an absolute deadline on a monotonic clock shared by the threads. On the **first attempt**, allow **100 ms** from `handoffStart`. On the **last attempt**, allow `max(100 ms, 250 ms - (handoffStart - start))` from `handoffStart`, using that attempt's own `start`. This gives the last attempt more time when projection is fast but never less than 100 ms when projection is long. While waiting, the worker holds neither SQLite nor the publication permit and sets no writer wait bit. The worker independently expires the reservation and returns to dispatch even if HTTP is stalled or never receives the message. Use a bounded atomic wait and release in `finally`.
4. HTTP joins the ordinary publication FIFO with cancellation tied to the attempt. In the synchronous permit callback, verify the matching attempt, monotonic deadline, and open socket; atomically claim the still-live reservation and notify the worker. Submit the pre-encoded status, headers, and body under the permit using the existing `hijack`/`writeHead`/`end` path. The writer can leave the reservation on a claim but cannot enter SQLite before HTTP releases the permit. If expiry or cancellation wins, send neither headers nor body from that attempt. No await, socket drain, SQLite read, JSON encoding, synchronous logging, or retry of bytes in the callback. This rule is identical for `row`, `choices`, and `not_found`. Do not recheck source heartbeat clocks in HTTP.
5. Never carry forward unadmitted bytes. If the first reservation is lost or cannot be admitted, or the worker cannot seal a consistent result, allow exactly one fresh protected turn at the tail of the normal scheduling order. A save that commits before this turn is included in the new result. On final expiry or unresolved consistency, resume saves and return sanitized `503 storage_unavailable` to a still-open caller, without submitting any bytes from either discarded projection. Preserve existing mapping for seed, storage, and unexpected failures. If the socket is gone, send nothing. If submission has started and the transport throws, destroy the response; do not append an error or retry.

On cancel, disconnect, or shutdown, remove queued HTTP work, revoke any unclaimed reservation, notify the worker, and discard late messages by attempt ID. Signal shutdown before draining HTTP. The worker deadline is the backstop if HTTP cannot run cleanup. Rollback, encoding or posting failures, and HTTP exceptions must leave no reservation or waiter entry behind.

**Bound and the writer latch.** If pre-handoff work takes `P` ms, the last attempt can reach `max(250 ms, P + 100 ms)` before claim or expiry, plus the short synchronous submit/release when claimed. For the operator's long-case maxima, a 303 ms transaction plus up to 5 ms encoding gives about **408 ms** through a full handoff; the 707 ms first post-import transaction gives about **812 ms**, both before any unmeasured overhead. These are examples from measured components, not hard bounds on projection. The additional reservation itself cannot exceed 250 ms on the last attempt or 100 ms on the first. Neither projection on the active writer nor the reservation starts a writer permit-acquisition wait, so even a slow HTTP thread that exhausts the reservation cannot trip the 1,000 ms latch. After claim, only the existing synchronous enqueue/release path can overlap a waiting writer; it does not wait for HTTP scheduling, a reply acknowledgment, or socket drain. This relies on the existing nonblocking socket-enqueue assumption, not on being able to time out arbitrary native suspension. If the submission path can block, do not ship it or relax the latch. Never steal a held permit.

**Fair turns.** Keep one outstanding protected operation from this route in the worker mailbox. Between protected operations, hand control back to normal message/job dispatch so ready saves and due jobs run; do not drain a conversation-only queue on the writer or give a retry priority over a ready save. A stream of unrelated commits can delay when a turn starts, but cannot invalidate one or consume any of its handoff budget before it starts. Test save and read progress under concurrent load; do not require identical event-loop ordering on different runners.

#### Reply dependency inventory

`R` = row, `C` = choices, `N` = not found. **Turn** means the sole writer commits a change before projection and the read sees it, or commits it only after submission or abandonment. An abandoned attempt cannot resume. This covers newly present inputs and negative lookups as well as withdrawals. The log column describes current write paths; none is an admission signal.

| Input and affected forms | What changes it; does the log head move today? | How admission covers it |
| --- | --- | --- |
| Seed and replay readiness — R/C/N | Seed, reset, rebuild, checkpoint, or serving-prefix progress. Seed baseline and topology operations log; checkpoints and bookkeeping need not. | Turn. Check seeded state and use current replay guards; unready is not a definitive 404. |
| Installation viewer binding — R/C/N | Pairing, identity or viewer replacement, source removal. Public setup and health can log, but private binding writes are not an independent head fence. | Turn. Resolve the current source and Slack user, including absence; never reuse a prior viewer's projection. |
| Source connection, health, and gates — R/C/N | Disconnect, forget, access issue, hold, or renewal. `writeHealth` records `source-health-changed`; `setSourceGate` can update private state without an event of its own. Heartbeat expiry takes no write. | Turn for persisted state. Apply existing connection, health, and last-known permission rules on every form. Clock-only heartbeat loss is not a route withdrawal; see below. |
| Place access and metadata — R/C/N for visibility; R for properties and support | Grant, withdrawal, removal, type or evidence changes. Ordinary place transitions can log through CommonRecords and formation; private material access and anchor changes need not. | Turn. Use current viewer permission and material support for the row and any off-row proof place. |
| Participant permits, identities, and labels — R for author/support/selector values; C/N if proof changes topology | `source_account_access`, `participant_binding_access`, account/view joins or retirement, proof or label changes. Source or property writes can log; permit-only and private reference writes need not. | Turn. Re-run current author and proof checks where used. Labels unused by the projection do not need an independent fence. |
| Address retirement and choices — R/C/N | Exact row appears or disappears; merge/split freezes a cohort; replay catches up. Formation operations log; registry materialization is private. | Turn. Prefer an exact current row; otherwise intersect the latest retired cohort with current visible membership. Protect absence, all choices, order and counts. |
| Membership — R/C/N | Join, split, move, new or removed visible member, private bridge, or access change. Authoritative membership operations log; private projection and permission-only changes need not. | Turn. Resolve from current viewer membership and proof, not previous IDs or shared membership alone. |
| Messages, edits, deletes, and bodies — R; C for summaries; N for eligibility | CommonRecords normally logs accepted message changes. Normalization-only writes may lack a message event. | Turn. Use current display text, timestamps, and tombstones; use normalized pairs only where existing consumers use them, such as handled-ask evidence. Do not change display text format. |
| Links and proof in other conversations — R; C/N if evidence changes a destination through a merge | Link addition or retirement, endpoint access or membership, revised citation or supporting material, edited or deleted witnesses. Link and source operations generally log; private support withdrawal need not. | Turn. Resolve both endpoints from current rows and check proof access, versions, and surviving bundles even outside the requested row. |
| Merge explanations — R; C/N through join applicability | Edge revision, split, invalidated proof or access change. Merge/split/evidence operations normally log; private access can change at the same head. | Turn. Apply current merge edges and re-admit disclosed and non-disclosed support. |
| Rule properties — R | Projection publishes places, participants, first/last time and count. Published values can log; support and dirty-cache changes need not. The read itself can advance the head. | Turn. Settle the read's own rule writes before exposing permitted values and provenance. |
| Generated values — R with `generated` | Accepted job results, changed input or support, suppression and withdrawal. Value changes can log; job and support changes need not. | Turn. Use `generatedProjection` and existing Properties checks without changing stale/pending semantics. |
| Lifecycle — R with `lifecycle` | Activity, status evidence, inactivity publication, originals inventory or recovery. Published values can log; private ledger changes and a job merely becoming due need not. | Turn. Read after lifecycle hooks settle; check status evidence and inventory together. Timer-driven values change on publication, not merely because a deadline passes. |
| Asks and attention — R with `asks` | Accepted ask revision, checking state, witness/body or profile/support change. Some ask and property publications log; private job, support and generation writes need not. | Turn. Use the current ask ledger, checking marker and handled evidence. Standalone attention values are not included. |
| Clock-only events — R/C/N | Heartbeat and material freshness windows can lapse without a commit; inactivity and job deadlines can become due without a commit. | No extra content check. Last-known reads preserve permitted data across heartbeat lapse. Existing time-derived values and schedules are evaluated in projection and applied by committed writes. The handoff clock governs transport only. |

The old check could admit an obsolete participant reference or supported value after a private account/binding permit or material support withdrawal that logged nothing and left Slack ID/status/access issue unchanged. It also skipped the source check for `not_found`. `0033_view_read_fence` and `0042_preview_reference_fence` illustrate private inputs outside the public log; neither defines the conversation dependency set. Verification must prove actual changed permission and unchanged head, not just a no-op update.

#### Clock audit: no permission replay at submission

Evaluate the existing serving logic once inside each turn. `Conversations.#resolve` and `visibility/replay.ts` use stored binding, permission, membership, and ordered persisted history for all three reply forms. `packages/sources/src/records.ts:readSlackSource` reads stored health, not the time-based display projection `projectHealth`. `packages/conversations/src/links/links.ts:visibleLinks` calls `readable(..., true)` and `captureProof(..., true)`; merge explanations do the same for proof. These last-known paths do not consult `slackAccessAt` for a live heartbeat deadline. `visibility/properties.ts:ConversationProperties.publish` and `packages/participants/src/projector.ts:visibleAuthor` use last-known material and current stored participant permission.

| Selector or clock call on the route | What the clock can change; does lapse withdraw content? |
| --- | --- |
| `packages/conversations/src/generated/projection.ts:generatedProjection` → `Properties.readValue` | No current clock read for serving. It reads the `conversation` item kind registered with `readLastKnown` in `visibility/properties.ts`. `packages/properties/src/properties.ts:#read` passes that mode to `readSlotValue`, bypassing live `gateOpen` while still checking current accessibility, deletion, support and versions. Stored computation time is provenance, not expiry. |
| `packages/lifecycle/src/projection.ts:projectLifecycle` → `Recovery.inventory` in `fidelity/recovery.ts` → `missingInventory` in `fidelity/inventory.ts` | No current clock read for serving. It reads last-known conversation properties, stored originals, place access, recovery reason and permission epoch. `lifecycle/src/inputs.ts:permitted` calls `captureLastKnownMaterial`. The clock used by the recovery job's `slackAccessOpen` check is not used by inventory. |
| `packages/attention/src/asks/coordinator.ts:project` → `admitMessages`/`captureModelMessages` in `asks/inputs.ts` and `handlingEvidence` in `asks/storage.ts` | No current clock read for serving. Ask and checking slots are last-known conversation properties; author/profile resolution uses the stored checks in `packages/participants/src/projector.ts:visibleAuthor` and `askProfile`. Message capture reads last-known evidence, and handled evidence checks current stored support with `{ lastKnown: true }`. Normalized witness comparison and the accepted ask revision do not depend on clock lapse. |
| `packages/lifecycle/src/lifecycle.ts:#evaluate` → `lifecycleState` | Reads `options.now()` when the read's projection observers evaluate and publish lifecycle rules. It can change the stored active/inactive value and schedule a timer, not withdraw content. Seal after rule publication; after sealing a timer crossing changes nothing until a new commit. |
| Projection write-side timestamp and scheduling calls | `packages/properties/src/properties.ts:registerRuleProjection` uses `#time` for computation provenance; `packages/store/src/database.ts:transaction` timestamps committed log entries. On observer paths that reconcile rows, `packages/lifecycle/src/fidelity/recovery.ts:reconcile` uses `now()` for retry scheduling, `packages/attention/src/asks/coordinator.ts:reconcile` stamps ask moves, and `packages/jobs/src/queue.ts` uses its clock for enqueue, retirement and wake bookkeeping. These are recorded writes or schedules, not serving-time expiry checks. |
| Read and transport diagnostics | `packages/conversations/src/conversations.ts:readMeasurements` reads `now()` for seed and backlog elapsed time; the worker's `conversation_read` and `ConversationHttp.read` use clocks for durations and stored-event ages. The new handoff uses monotonic time to expire the reservation. None is a content permission check. |

There is no route case that requires a predicate replay or an expiry field in the payload. Do not thread freshness arguments through Properties or Conversations. Keep one regression that lets a heartbeat expire without a stored withdrawal and verifies that last-known content remains readable. Committed withdrawal tests are separate.

#### Timing and diagnostics

The operator measured main `78380ef` in process on a file-backed database with invented data, the default selector, and 25 repeats. These figures cover time inside the read's write transaction, not its full blocked interval:

| Fixture | Median | Maximum |
| --- | ---: | ---: |
| 10 messages | 6.1 ms | 9.0 ms |
| 10 messages with 1,500 other conversations | 6.7 ms | 8.3 ms |
| 1,000 messages | 279 ms | 303 ms |

The first 1,000-message read after import took **707 ms**. Validation plus encoding took at most **5 ms**. Main's long projection already exceeds the 250 ms target. These figures inform the design but do not substitute for the build's baseline or establish candidate performance.

In implementation, collect main and candidate figures on the same machine using the real worker and invented, offline equivalents of all three fixtures. Separate first-after-import and settled reads, and sample both default and `generated` selectors with a ready save. Record fixture sizes, runner, versions and sample counts. Report median and maximum from when a save first could be blocked until it can proceed, including permit acquisition, the complete write transaction with projection and hooks, encoding, handoff, and final submission. Also record actual queued-save wait and main's separate publication and repeat turns. `writer_wait` alone does not measure how long this read occupies the writer.

Record candidate handoff from offer to claim or expiry per attempt, under idle HTTP and under repeatable pressure from other reads, including large responses on HTTP. For each condition and fixture report sample count, median, p95 and max, first-attempt expiries, how many final attempts were used and how many expired, and **requests that exhausted both attempts due to HTTP handoff delay / total requests**. Include a loaded sample that exercises the last-attempt budget; label any deliberately forced fallback separately from natural exhaustion. Report zero observed events as zero out of the measured count, not as a guarantee. Count transport/queue expiry separately from storage errors. Use barriers and controlled clocks for correctness tests; do not use the timing probe as a race test.

The **250 ms** total-hold target is a recorded comparison, not a CI timing assertion. Report the long projection cost and added phases separately. If the candidate adds material delay, stalls exhaust both attempts under representative load, or writers fail to make progress, bring the measured result back before rollout. Do not redesign the projection or loosen the permit limits. No candidate measurements or verification checks were run during authoring.

Log a content-free final reason such as `handoff_expired`, `projection_unavailable`, `permit_unavailable`, or `worker_unavailable`, with attempt count and numeric phase durations. Keep logs outside protected sections. Do not log addresses, names, proof IDs, bodies, or content-bearing exception text. A disconnected socket is not a 503.

#### Deterministic verification

- At the post-projection, pre-admission checkpoint, queue more unrelated saves than there are attempts against other conversations. Exercise both first and last attempts, reaching the last through explicit first-turn abandonment, not through save traffic. Prove saves are ready but cannot commit inside a live turn and commit once it releases; assert `200` and the expected body. Also commit unrelated writes between turns, and prove time waiting behind ready saves does not spend the attempt's handoff budget. Use the emitted service's sole writer, not a second SQLite connection.
- At the same checkpoint, abandon the first reservation, commit the change, and run its callback late. Test place withdrawal, participant/account permit and material withdrawal, source-health access issue, disconnect or binding loss, membership removal, and witness withdrawal in another conversation. Include a real change with the same log head. Inspect bytes: neither the abandoned attempt nor the fresh response discloses withdrawn text, identifiers, or proof. Expire the last reservation in a separate case, commit a withdrawal, and prove a late callback sends no snapshot bytes. A write merely queued during a reservation does not count as a committed withdrawal.
- Force edit and deletion between discarded projection and final admission. Check current text or tombstone, visible IDs, counts and proof agree. Cover a retired address losing a choice, a previously valid 404 becoming visible after a grant, and the reverse. Missing and inaccessible 404 bodies remain identical.
- With a controlled monotonic clock and barriers, verify the first budget, the last attempt's remaining-budget calculation, and the 100 ms floor when pre-handoff work runs past 250 ms. Race claim against expiry; force slow HTTP, sender exception, disconnect, and shutdown during the last turn. Verify no late or duplicate submission, correct refusal for a still-open caller on expiry, save completion, and a subsequent healthy probe and read. Queue several reads with ready saves and a due synthetic job to prove progress between turns. Separately, let a heartbeat lapse without writing a withdrawal and verify last-known content remains readable.
- #173 / PR #200 is already in the inspected base. Remove `retries`, the temporary sleep loop and comments from `source-outcome.test-support.ts`, and the `5` argument and comment from `source-generated.int.test.ts`. Keep that test's last `w.client.getConversation(... properties: 'generated')` single-shot: it uses the same protected admission path and the generated support is settled within that turn. Run focused checks, the existing hosted test on its normal shard without a retry, and `pnpm verify` in implementation. List groups that could not run. Use only invented data; no live Slack/model calls, new sleeps or retries, longer timeouts, shard changes, budget increases, or slow new cases in the nearly full 600 s integration shard.

## Task list

Planning output only; this list does not authorize implementation.

- [ ] **Story: Submit only a current conversation response**
  - [ ] **Task: Capture the main timing baseline**
    - **Description**: Measure the three synthetic fixture sizes on `78380ef` with phase markers and an explicitly ready save. Keep the probe out of the normal integration shard.
    - **Acceptance criteria**:
      - [ ] Record full blocked intervals, projection and transaction times, encoding, and any separate publication or repeat turns.
      - [ ] Include the settled and first-after-import long case, even when over 250 ms; label the operator measurements separately.
    - **Dependencies**: None.
  - [ ] **Task: Seal the worker result after derived writes**
    - **Description**: Keep `readInstallation` on the writer, separate mutable preparation from final capture, and validate and encode the settled response for the exact selector.
    - **Acceptance criteria**:
      - [ ] Row, choices, and not-found use the same admission rule and a consistent viewer basis after the read's own rule and lifecycle writes settle.
      - [ ] Rollback, inconsistent projection, and validation failure produce no body for submission; last-known permission behavior and response shapes are unchanged.
    - **Dependencies**: None.
  - [ ] **Task: Connect the bounded handoff to HTTP admission**
    - **Description**: Use a 100 ms first reservation and the last attempt's remaining 250 ms with a 100 ms floor. Claim only under the ordinary publication permit; remove the global head check and source-ID shortcut.
    - **Acceptance criteria**:
      - [ ] The worker expires independently of HTTP; no async socket or IPC wait holds the publication permit or enters the writer latch.
      - [ ] The handler discards late results, releases on exceptions/disconnect/shutdown, and logs fixed content-free refusal reasons and phase times.
      - [ ] Retries rejoin normal dispatch; other read routes and permit limits remain unchanged.
    - **Dependencies**: Task: Seal the worker result after derived writes.
- [ ] **Story: Prove overlap, withdrawal, and the writer budget**
  - [ ] **Task: Force the admission and access races**
    - **Description**: Use the sealed-result checkpoint, sole-writer fixtures, raw response assertions, and controlled clocks for the planned orderings and failures.
    - **Acceptance criteria**:
      - [ ] More unrelated saves than attempts make progress without causing a 503; queued and committed saves are distinguished.
      - [ ] Each withdrawal path, a same-head change, off-row evidence, edit/delete, choice change, and negative-to-positive transition is checked.
      - [ ] Both deadline formulas and the 100 ms floor are checked; expiry, submission failure, disconnect and shutdown leave no stale output, and the worker can save, probe and read again.
      - [ ] A missed heartbeat without a stored withdrawal preserves last-known content.
    - **Dependencies**: Task: Connect the bounded handoff to HTTP admission.
  - [ ] **Task: Compare candidate holds and document the decision**
    - **Description**: Measure candidate holds against the same-machine main baseline and update the agent code map, conversation wiki and decision.
    - **Acceptance criteria**:
      - [ ] Report the full hold and its phase breakdown for all three fixture sizes against the 250 ms target; separate the baseline's long projection from added hold.
      - [ ] Report idle and busy-HTTP handoff distributions, per-attempt expiry, and the observed both-attempt exhaustion rate with denominators. Distinguish forced fallbacks from natural exhaustion.
      - [ ] Document the save-free turn, deadlines, latch isolation, last-known behavior, fairness and rejected dependency comparison.
    - **Dependencies**: Task: Capture the main timing baseline; Task: Force the admission and access races.
  - [ ] **Task: Remove the temporary retry and verify the hosted test**
    - **Description**: Remove the #200 retry and comments, keep the last generated read single-shot, and run the existing checks within current budgets.
    - **Acceptance criteria**:
      - [ ] Both reads pass in the existing hosted test without retry, sleep, raised timeout, moved shard or increased budget.
      - [ ] Report `pnpm verify` results and the reason for any unrun group accurately.
    - **Dependencies**: Task: Force the admission and access races; Task: Compare candidate holds and document the decision.
