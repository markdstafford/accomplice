---
created: 2026-12-23
last_updated: 2026-12-23
status: approved
issue: 208
specced_by: autocatalyst
---
# Enhancement: Stop attention, topics and profile reads failing when unrelated saves land

**For review:** Keep #208 as one change: batch the four slow reads first, then share one save-free publication mechanism across the three route families. No cache, stored projection, migration, or change to the save architecture is proposed. This relies on the service owning the only live SQLite writer. In tests, a raw edit means direct SQL on that writer, bypassing the normal access-change code and change log. If a second live writer must be supported, #201's reservation cannot exclude its commits; bring that requirement back to the owner before approval. Also stop for an owner decision if batching cannot meet the first-read target without a larger change, or if any family needs materially different protection.

**Performance acceptance, not a request timeout:** Every covered operation must pass the 250 ms hold limit on both required fixtures, including its first read after import. In service, slow preparation alone never causes refusal. To do acceptance uses exactly 150 eligible conversation items with one outstanding ask each in both fixtures and both read conditions. Measure the crossover separately; 150 is not a limit on the user's To do list.

## Parent feature

[Attention policy and To do](feature-attention-policy-and-to-do.md) and [Done and Mute](feature-mark-items-done-or-muted.md) define what the user owes and how they act on it. [Personal topics](feature-personal-topics.md) defines topic membership, mappings, and edits. [First-run Slack setup and attention profile](feature-first-run-slack-and-attention-profile.md) and [Participants](feature-participants.md) define profile settings, suggestions, and identity. This enhancement changes how their replies are prepared and sent, not what those features do. It depends on [#201's conversation read admission](enhancement-stop-conversation-reads-failing-with-a-503-when-unrelated-saves-land.md), already present at `9cf29d6`.

## What

Attention, Topics, and Profile return their normal replies when unrelated changes are saved while a request is in progress. A reply never includes content the reader lost access to before the service submits it, even when the withdrawal leaves no change-log entry. Each covered turn must hold up saves for at most 250 ms on the defined 1,500-person and 1,000-conversation workloads, including the first read after import. A slower reply is still offered if it is valid. A ready save does not wait for a queue of these reads to finish.

## Why

A background save can make Settings or Topics show a load error, close a timeline person card, or make Done, Mute, or Undo look unsuccessful after the choice is already saved. The same check can miss a private access change. Users should be able to read and act during an import without seeing false failures or withdrawn content.

## User stories

- A user can open Profile, search for a person, or review a topic while other items are saved, without retrying because of those saves.
- A user can mark an item Done, Mute it, or Undo a choice and get the result of the one saved action while background work continues.
- A reader can continue paging through current results without receiving a withdrawn name, assignment, or explanation, including on a replayed action reply.
- A user saving changes can make progress while Settings loads Profile and suggestions together or refreshes suggestions during import.

## Design changes

*Service behavior only; no new client interaction, copy, or visual state.* Keep loading, retry, and save feedback. Unrelated saves no longer take the error path. A genuine refusal still uses the current status and UI behavior.

| Mac surface | Covered calls found in the client | Existing failure behavior |
| --- | --- | --- |
| Profile and shared setup editors (`profile/editors.tsx`) | `getProfile`, `getProfileSuggestions`, profile-picker `listParticipants`, `putProfileManager`, `addProfileVip`, `removeProfileVip`, `addImportantPlace`, `removeImportantPlace`, `listTopicMappingOptions` | Profile shows “Could not load profile” with Retry. Suggestion errors hide suggestions; the channel editor offers Retry suggestions. Picker errors show a failed search rather than stale matches. Writes keep field failure and same-key retry feedback. |
| Topics and Mappings (`topics/settings.tsx`) | `listTopics`, `getTopic`, profile-picker `listParticipants`, `createTopic`, `updateTopic`, `archiveTopic`, `deleteTopic`, `mergeTopic`, `listTopicMappings`, `listTopicMappingOptions`, `addTopicMapping`, `deleteTopicMapping` | Lists, detail, and mappings use their existing “Could not load” states and Retry. Edits keep their existing save and conflict feedback. |
| Conversation timeline (`live/conversation-timeline.tsx`) | `getAccountParticipant` | Failure dismisses the person card without a message. Client access and dismissal checks stay in place. |
| Item actions (`live/attention-actions.ts`, `live/item-actions.tsx`) | `markItemDone`, `muteItem`, `undoAttentionChoice`, `openItem` | Done, Mute, and Undo report an error on failure. Open runs in the background; an attention scope conflict requests a refresh. |

No direct Mac callers were found for `getItemAttention`, `getAttentionTodo`, `getAttentionPolicy`, `updateTopicMapping`, `listConversationTopics`, or `setConversationTopic`. All remain in service coverage. The Mac To do view is not the standalone To do route and is out of scope.

## Technical changes

### Affected files

- `apps/service/src/{attention-http,topics-http,profile-http,participant-http,topics-writer,profile-writer,profile-suggestions}.ts` — use the protected turn, separate action execution from reply preparation, and include cursor and reply rendering in the turn.
- `apps/service/src/{conversation-reservation,conversation-http,database-client,database-protocol,database-worker,boot}.ts` — share reservation, handoff policy and publication mechanics without changing conversation behavior or the existing publication permit.
- `packages/participants/src/{projector,topology,relationships}.ts` and existing Properties read helpers — batch current directory evidence and values while retaining single-item behavior. Profile and suggestions consume the batches.
- `packages/topics/src/{topics,mappings}.ts` and `assignment/{projection,rows}.ts` — batch assignment inputs and expose the post-commit detail read. `packages/attention/src/judgments.ts` and existing attention proof helpers — separate projection preparation from the current reply read.
- Adjacent unit tests, focused service and worker tests, and `apps/service/src/sources/source-topic-attention.int.test.ts` — prove access, fairness, slow-reply admission, action replay, and bounded database work. Update `context-agent/wiki/code-map.md`, record the decision in `context-agent/decisions/`, and record offline measurements in the agent wiki.

### Changes

#### Baseline and scope

Source inspection at `9cf29d6` confirms up to three worker attempts. Ordinary successful replies compare `readLogHead` under the publication permit. Attention also checks item or action readability; Topics and Profile return error replies before the head check. For successful account identity replies, `getAccountParticipant` instead checks database ID, head and revision, current source/viewer, live Slack gate, and account permission. It uses an internal 204 result for an already gone client. Not every existing error goes through the fence.

The operator's synthetic probes found that unrelated saves exhausted the existing attempts and that service-mediated withdrawals were noticed. A private edit that did not move the log exposed withdrawn content through `getItemAttention`, `getAttentionTodo`, `getProfile` (manager and channels), `getProfileSuggestions`, profile-picker `listParticipants`, `getTopic`, `listTopicMappings`, `listTopicMappingOptions`, and `addTopicMapping`. Open, Mute, Undo, and account identity refused the tested withdrawal. Reproduce and record the baseline status and bytes before changing admission; the probe results do not establish that untested cases are safe.

Keep bearer authorization, request validation, REST contracts, and `Cache-Control: no-store`. No schema change or migration, including 0044 or 0045. Exclude views, previews, live streams, non-profile participant routes, conversation speed, Slack import code, reply shape changes, SDK retry changes, new Mac errors, and increases to reader or view work budgets. Ask before expanding scope.

#### Speed first: prepare once, load in sets, keep the same reducers

- **`getProfile`:** Start with `currentState`'s permitted account and choice grouping. Batch active views, view proof links and current facts, account/place authorization inputs, directory observations, and relationship evidence. Index them by view, account, and material reference inside the read. Compute choice destinations once, including ambiguous destinations. Use the same identity, seed/name selection, kind, joins, label and choice rules. The profile needs visible identity and labels, not full participant importance and assignment explanations. Batch important-place lookups with the current opaque-place policy. Preserve manager resolution, VIP removal entries, team, topic relationships, origins, fallbacks, and order.
- **`listParticipants?picker=profile`:** Use the same read-local inputs. Select active candidates in ID order after the supplied anchor. Apply the same visible-account, person/non-self, and locale-lowercased display-name, account-name and handle matching before taking the page. Batch importance records, labels, base/effective property slots, revisions, and supporting material for the returned candidates. Preserve pending versus absent values, revision checks, explanation order, joins, and correction precedence. Select the first `limit + 1` eligible matches and use the last returned ID for `next` only when there is an extra match. A no-match search must not read properties once per person. Keep ordinary `list`, `detail`, and `#entry` behavior unchanged.
- **`getProfileSuggestions`:** Reuse the lightweight visible roster, including alias-to-person selection and imported VIP evidence. Prepare the history selection once. Read scoring fields and authorized place and parent-author inputs. Accumulate history count and range over the full eligible window, and collect per-place DM peer evidence and scoring inputs in one ordered pass or bounded batches. Do not sample or cap the history window. Preserve the metadata-first DM peer fallback, one score per person per qualifying message, mention/reply deduplication, own channel counts, tie breaks, top 20/top 5 limits, and history status. Avoid a query per message, author, or place.
- **`getTopic` and topic writes that return detail:** In `Membership.assigned`, walk candidate addresses in ordered chunks. For the resolved topic load rows, ordered visible members, place access, topology evidence, viewer choice scopes intersecting those members, target mapping inputs, and model bases with support in sets. Index typed work-item paths, facts, targets, and authorization evidence by key; do not run `mappingProofs`, `rowProof`, `rowMessages`, or a full mapping scan once per address. Preserve off-row topology, row birth, current and accessible model support, stale model state, and the exact typed paths for work-item and grouping mappings. Reuse the basis reducer with choice/mapping/model order, original-topic lineage, and coverage/citation ordering intact. Derive the label from the first eligible member in the same member order. Stop after `limit + 1` positive, authorized assignments, not after that many candidates. Keep alias resolution, metadata, people, relationship, weight, and address order. Do not use the published membership marker to answer the read. Preserve `forRow`, `publish`, and behavior for their other callers.

Prepare fixed query shapes once per read scope, or once per batch shape where bind counts vary. Chunk keys within the SQLite bind limit. Fetch evidence and permission rows by distinct keys, including missing keys; feed the same decision logic rather than treating missing as permitted. Keep maps and statements scoped to the read. Count prepares, executions, material lookups, and visited records at two sizes. Each set fetch can scale by key chunks, not by individual people, conversations, or messages; counting visited records also rules out repeated scans hidden behind one lookup. Compare full results against the old per-item path on the same committed synthetic snapshot before wiring publication.

#### Protect the reply after speeding up the reads

Reuse #201's [`ConversationReservation` and handoff policy](../../context-agent/decisions/conversation-read-admission.md) and the [publication permit](../../context-agent/decisions/publication-permit.md). A reservation is a request-local claim: the sole writer holds its turn until HTTP claims it or the reservation is abandoned. The permit orders synchronous submission against saves. Share queue mechanics, cancellation, offer/claim and submission, while keeping separate #208 and #201 queue slots. Keep #201's selectors, statuses, attempts, diagnostics, and save behavior unchanged. Do not change the publication permit's waiting rules or latch.

| Family | What runs in the shared turn and why |
| --- | --- |
| Attention | Run existing projection preparation for detail and To do. Finish writes and hooks, then seal the currently readable effective values and To do membership in committed state. Recheck binding, membership and support, not just returned IDs. Separate preparation from the read-only seal. Policy is static but uses the same submission path. Action replies resolve the saved outcome and run `attentionActionReadable` on current evidence. |
| Topics | Settle existing projection preparation or the action transaction first. Resolve topics, assignments, mappings, retired destinations, and receipt references from current committed inputs. Keep `setConversationTopic`'s scoped-action checks; do not turn catch-up into new synchronous work. Content, errors and cursor lookahead come from the same authorized result. |
| Profile | Ordinary reads, suggestions and picker seal directly from committed inputs. Use current binding and permissions for edits on initial execution and replay. For `getAccountParticipant`, resolve identity and every returned member for the current source/viewer and requested account. Replace the global head/revision comparison only if the protected snapshot covers database generation, binding, membership, and account access through submission. Retain the final `slackAccessOpen` predicate: its time window can close without a commit. Check it under the permit before claim, or check the equivalent closing condition from sealed gate state. On lapse discard and resolve fresh. Keep not-found and the internal 204/no-send path for a gone client. Do not add a heartbeat requirement to routes that use last-known access. |

1. Post at most one #208 turn to the writer at a time; keep later #208 reads in the HTTP queue. Start the hold clock at worker dispatch, before any projection, action, or permit wait that blocks saves. A queued request does not hold the writer or set its wait bit. The sole writer does not execute another save inside the turn. Complete the route's own transaction and synchronous hooks before the committed seal. If the settled state cannot be sealed, abandon the result rather than sending its earlier body.
2. Build the complete permitted result without passing a database handle or database work to HTTP. Validate the contract, including attention's legacy/extended selection, and encode UTF-8 on the worker where possible. For a cursor reply, the worker may hand off sealed data and an unsigned anchor for the existing HTTP signer. Signing, final validation, and encoding on HTTP count against the offer's handoff window and the measured hold. No open SQLite transaction or write permit waits for HTTP.
3. While the request is live, always offer a completed, valid result, however long preparation took. Reuse #201's first offer of **100 ms** and final offer of **`max(100 ms, 250 ms - preOfferMs)`**. `preOfferMs` runs from that attempt's worker dispatch through the creation of its offer, including validation and encoding done before the offer. Time spent queued or on the first attempt does not reduce the final offer. For example, after 300 ms of preparation, the final offer still allows 100 ms to claim. Do not check a 250 ms work deadline before offering or between batches.
4. Under the publication FIFO, check that the socket is open, that any live permission predicate still holds, and that the offer is still claimable. Claim and enqueue the status, headers, and complete body synchronously. Saves can proceed after the worker releases and the permit is available. Do not wait for socket drain. If submission starts and throws, destroy the response; never append an error or repeat the bytes. The guarantee ends at socket submission, not client receipt.
5. Cancel on disconnect, worker or HTTP failure, unclaimed-offer expiry, and shutdown. Remove unstarted reads and revoke unclaimed offers. Allow at most one fresh reply turn after a recoverable seal or handoff loss, behind ready saves. If the first action offer is lost, use the saved outcome on the second turn with the same final handoff policy. An expired callback cannot claim or send its saved bytes. For a still-open caller, `503 storage_unavailable` remains only for exhausted handoff attempts, worker or permit failure, a seal that cannot settle, or shutdown. Slow preparation alone is not a refusal. A closed client gets no bytes.

#### Actions, errors, and paging

- Preserve action identity, receipt scope and retention, statuses, conflict codes, and same-key replay. The existing in-flight behavior is exclusion, not a shared response promise: a matching pending key gets `409 idempotency_in_progress`; a different request with that key gets `409 idempotency_key_reused`. These fixed errors and pre-handler validation errors disclose no stored content; do not run an action or attach receipt data. Each socket receiving stored results needs its own current admission.
- Run each action at most once per request. Commit the effect and receipt before offering the reply. Carry its outcome into a second turn: the turn may look up or reproject a receipt, but it cannot enter the action effect again, including after an error without a receipt. A new request with the same key uses existing durable receipt logic. Attention checks the recorded action proof, and Topics resolves opaque references to current visible results. Profile edits currently return bodyless 204, not detail. Reapply their current binding and target authorization, including on replay, and preserve rejection of invalid or withdrawn targets. Disconnect or publication refusal cannot undo a committed choice. Do not change SDK retries.
- Admit worker-derived `not_found`, conflict, and error replies against current state as well as successes. Missing and inaccessible targets use the same existing not-found shape where the route already resolves them that way. Preserve content-free revision/key conflicts without attempting the write again. If a reply would disclose a now-hidden target, use the existing absence/refusal shape and omit the data. A fresh read can replace a discarded 404 after a grant. Do not substitute storage errors for correctly resolved absence.
- Keep topic and profile-picker cursor formats, validation, and signing scopes. A valid supplied cursor is an exclusive ordered seek key, not proof that its anchor is still visible. Seek after a withdrawn previous anchor without echoing it or failing the token because of withdrawal. Apply current visibility and filtering before forming the page and lookahead. Discard an abandoned page and its token together; resolve again from the original input cursor, not the abandoned page's last row. Sign `next` only for the last returned item when another eligible item exists. Never use a hidden anchor or unreturned lookahead as the new token. Preserve `getTopic` scope for detail returned by a write. Paging is over current results, not a snapshot across requests; newly visible items before the input anchor do not move it backward.

#### Hold and save wait

Hold is wall time from when a save could first be blocked until it can proceed. Include permit acquisition if it delays the turn, projection, the route's own commit and hooks, seal, validation, signing, encoding, IPC, publication FIFO, synchronous enqueue, and release. Count actual release after expiry or cancellation. Exclude time the read spends queued before dispatch and time the waiting save spends doing its own write. Measure each attempt separately; count a waiting save's actual wait separately from the holds.

**250 ms is the full measured acceptance limit on both fixtures, not a runtime deadline.** Do not stop preparation between batches, suppress an offer, or truncate a result because the clock crosses 250 ms. The shared handoff floor can let a hold exceed 250 ms, including a successful hold. That is a failed measurement on a required fixture, not a reason to refuse that request. Record a content-free `hold_over_250_ms` diagnostic once per over-limit turn after release, including successful, expired, and cancelled turns. Record only the operation, attempt, outcome, hold duration and numeric phase timings. Log final refusals separately, once per request, with a content-free reason. Never log content, names, raw addresses, proof IDs, or content-bearing exception strings.

| Required fixture | People | Conversations | To do load for both settled and first-after-import runs |
| --- | ---: | ---: | --- |
| Directory-heavy | 1,500 | 200 | Exactly 150 distinct visible input-eligible conversation items, one outstanding ask each; all other conversations are non-candidates. |
| Conversation-heavy | 100 | 1,000 | The same 150-item, 150-ask load; all other conversations are non-candidates. Include the 5,000-message case. |

For both fixtures verify that the standalone To do returns all 150 items. Set up the ask evidence in the synthetic fixture before the first covered HTTP read without warming that route. Do not count a cold response with missing asks as a passing run.

The table gives planning estimates in milliseconds for complete successful holds, not candidate measurements, handoff windows, or runtime cutoffs. Each estimate takes the slower of the two fixtures and includes validation, encoding, handoff and release. Roughly 25 ms of the estimates is for those final phases; it is not a cap on them. Measure the phases, including preparation and commit hooks on the first read after import, rather than assuming that allowance is met.

| Route | Operator baseline worker time where supplied | Expected settled ≤ | Expected first after import ≤ |
| --- | --- | ---: | ---: |
| `getItemAttention` (both shapes) | ≤1 | 35 | 75 |
| `getAttentionTodo` (150 items, 150 asks) | 30 at 150 asks, ~0.2 per ask | 65 | 100 |
| `getAttentionPolicy` | Not reported | 30 | 30 |
| `markItemDone`, `muteItem`, `openItem`, `undoAttentionChoice` | Not reported | 55 | 100 |
| `listTopics`, `listTopicMappings`, `listTopicMappingOptions` | ≤1 each | 35 | 60 |
| `listConversationTopics` | Not reported | 50 | 100 |
| `getTopic` | 123 at 200 conversations; 532 median/544 max at 1,000; earlier 680 with 5,000 messages | 175 | 220 |
| `createTopic`, `updateTopic`, `archiveTopic`, `mergeTopic` | Save plus detail; not separately timed | 200 | 240 |
| `addTopicMapping`, `updateTopicMapping` | Not reported | 65 | 110 |
| `deleteTopicMapping`, `deleteTopic` | Not reported | 60 | 110 |
| `setConversationTopic` | Not reported | 75 | 125 |
| `getProfile` | 934 at 1,500 people; 64 at 100 people / 1,000 conversations | 155 | 195 |
| `getProfileSuggestions` | 848 at 1,500 people, first 1,033 | 180 | 225 |
| `listParticipants` profile picker, no-match search | 809 at 1,500 people | 140 | 180 |
| `listParticipants` profile picker, populated page | 34 at 1,500 people | 65 | 100 |
| `getAccountParticipant` | ≤1 | 35 | 60 |
| `putProfileManager`, `addProfileVip`, `removeProfileVip`, `addImportantPlace`, `removeImportantPlace` | Not reported; save and post-save authorization, no detail body | 65 | 125 |

At the operator's observed rate, To do worker work alone reaches 250 ms at about **1,250 asks**, or about **1,125** with a 25 ms allowance for final phases before any extra cold costs. This extrapolation applies to one ask per distinct candidate, not many asks on the same item: the current reader walks candidate item IDs. Run a separate synthetic sweep with one ask per item at 1,000, 1,125 and 1,250 candidates, expanding the conversation count as needed. Offer the complete permitted result throughout the sweep, including above 250 ms. Report the observed crossover interval for complete holds, or that it lies outside the range, separately for settled and first-after-import reads. Record any actual handoff or service failures separately from slow successful replies. The sweep is diagnostic; only the defined 150-item runs determine To do performance acceptance. Do not truncate To do or raise a budget.

The one-slot rule applies only to #208. Use writer mailbox order and the release acknowledgment: saves posted during a hold go ahead of the next #208 turn, including a retry. Do not post a queue of reads or count HTTP close as writer release. The added delay attributable to #208 should be at most the remainder of one #208 turn; on a larger or slower workload that turn can exceed 250 ms. **A save can still wait behind both a #208 turn and a #201 conversation-detail turn** if both precede it in the mailbox. The 250 ms acceptance figure is for the #208 hold on the required fixtures, not the combined wait. Do not merge the queues or tune the small extra scheduling wait already recorded for #201.

Record main and candidate on the same machine with the real worker and invented file-backed data. Include sparse topic matches, no-match search, populated pages, and the full first-after-import history scan. Use at least nine samples per condition and recreate first-after-import state for each cold sample. Record fixture counts, page sizes, runner versions, median and max per hold and phase, status and attempt counts, posting-to-save-handler wait, and save completion separately. Measure no-read, overlapping Profile/suggestions (including the 5-second refresh while history loads), and all #208 families. Also measure mixed overlap: place a #201 detail turn and a #208 turn ahead of a ready save, with another #208 read queued. Record mailbox order, both preceding hold contributions, and that the save enters before the next #208 turn. Keep mixed totals separate from the #208-only result. The operator observed ~37–47 ms with no reads, 1.8 s with Settings reads, and 2.8–3.3 s with all reads; those are baseline observations, not candidate hold measurements. Publish measured waits before acceptance. Do not assert elapsed timings in CI. No candidate timings or verification checks were run for this draft.

#### Verification and alternatives

- Use a test-only boundary after reply preparation and before submission. For each family queue more unrelated saves than there are attempts. Show that saves cannot land during a live hold, then land on release, and the admitted reply is normal. Force the last attempt by abandoning the first offer, not by adding unrelated writes. Inject on both attempts and let unrelated saves commit between turns. In a mixed-order barrier test, prove the save can follow both a #201 and a #208 turn already ahead of it, but precedes the next queued #208 turn.
- Add two distinct controlled-clock cases with no sleeps. For a read, advance preparation past 250 ms before the first offer; prove the offer is made, the normal reply is sent inside its 100 ms handoff, and a save queued during that hold lands after submission. For an action, commit it, force loss of the first offer, and start the final turn from the saved outcome. Advance reply preparation in that final turn past 250 ms; prove the full 100 ms minimum handoff remains, the normal reply is sent, a save queued during that final hold lands afterward, and the action effect ran only once. Confirm the over-limit diagnostics include phase timings but no content, and neither successful slow reply is logged as a refusal. Also check the shared formula on a final offer whose pre-offer duration leaves more than 100 ms.
- At the post-read boundary, abandon the offer, commit a real withdrawal, and release the old callback late. Test both service-mediated withdrawal and direct SQL on `source_place_access` / `source_account_access` on the sole writer. Prove access changed and the raw edit left the head unchanged. Inspect every byte submitted for withdrawn text, names, hidden IDs, or a cursor derived from a withdrawn page. Cover all baseline leaking routes including both Profile fields, account identity, an attention action and replay, and a topic mapping action and replay. A queued withdrawal is not a committed withdrawal. Separately prove that a withdrawal queued behind successful submission affects the next read.
- Use controlled clocks and barriers for final-offer expiry, lost claim, shutdown, and the Slack gate closing without a write. If both offers are lost, prove that the still-open caller gets the existing 503 and neither abandoned body is sent. Cover sender failure and disconnect, including after an action commits. Prove release with a waiting save and a subsequent healthy read. Check 404-to-visible and visible-to-404, in-flight same/different-key conflicts, durable replay and single effect for all writes, bodyless 204s, and the account gone-client path. Test malformed and wrong-scope tokens, hidden prior anchors, withdrawn rows and lookahead, backfilled pages, and an empty last page. Retain single-item path and #201 regression coverage.
- Remove `readWhenAvailable` from `source-topic-attention.int.test.ts` and other test retries that swallow covered storage errors. Waiting for a named background result is separate; do not catch a storage error and keep polling. Leave preview 503 waits in `source-live-recovery.int.test.ts` alone. Prefer unit and focused service tests; keep emitted-service cases few and small on existing shards. Shard 1 has reached 591 of 600 seconds. Run large timing probes separately, with invented data and no live Slack or model calls. Add no sleeps, test retries, longer timeouts, shard moves, or budget increases. Run `pnpm verify` before reporting implementation done and report any group that could not run and why.

Reject global log or view-revision comparisons: irrelevant commits can invalidate a reply and a log check can miss private changes. Reject checks of returned IDs alone: an absent result, alternative join, lost lookahead, or off-row fact can change the reply. Reject caching membership or profile data: cold import and access invalidation would need a separate design. Reject an absolute preparation cutoff: it turns slow reads into repeatable failures and can hide an already-saved action. Sharing #201's turn defers saves during preparation and limits how long an unclaimed offer waits. Speed, first-read holds, and fairness evidence are required for acceptance.

## Task list

*(Planning only. Review of this list does not authorize implementation.)*

- [ ] **Story: Establish the baseline and make the slow reads faster**
  - [ ] **Task: Capture baseline access and overlap behavior**
    - **Description**: Build the focused post-read barrier and record current replies, raw no-log withdrawals, and baseline holds and waits on invented data. Confirm Mac call sites and existing failure behavior without client changes.
    - **Acceptance criteria**:
      - [ ] Capture status and bytes for each route reported to leak, account identity, and representative action and replay cases. Distinguish queued edits from committed withdrawals.
      - [ ] Record revision, fixture sizes, route coverage and timing conditions so candidate results can be compared.
    - **Dependencies**: None
  - [ ] **Task: Batch visible profile and picker inputs**
    - **Description**: Build the scoped directory and property inputs for `getProfile` and the profile picker without changing other participant callers.
    - **Acceptance criteria**:
      - [ ] Differential tests match names, kinds, joins, labels, importance, pending properties and user corrections on mixed retired, merged and withdrawn data. Profile manager, channels and relationships match.
      - [ ] Search, populated and empty pages, order and `next` match. Two-size prepare, statement, lookup and visit counts rule out per-person SQL and rescans.
    - **Dependencies**: Task: Capture baseline access and overlap behavior
  - [ ] **Task: Batch profile suggestion scoring inputs**
    - **Description**: Reuse the scoped roster and fetch history scoring inputs in sets, without dropping history or changing ranks.
    - **Acceptance criteria**:
      - [ ] Full payload matches the earlier reader for ties, aliases, DM fallback, parents, mentions, removed places and accounts, and partial and complete history.
      - [ ] Two-size counts rule out per-message, per-person and per-place SQL. Record first and settled work times.
    - **Dependencies**: Task: Batch visible profile and picker inputs
  - [ ] **Task: Batch topic assignment evidence**
    - **Description**: Group authorized rows and membership inputs by key for detail paging, keeping the existing reducer and single-row production paths.
    - **Acceptance criteria**:
      - [ ] Differential tests match assignments, labels, ordering and `next` with sparse matches, aliases, choices, mappings, retired rows, stale model bases, and off-row access changes. `forRow` and `publish` regressions pass.
      - [ ] Two-size counts show chunk growth but no query or mapping scan per conversation. Record settled and first detail work, including after writes; raise any need for a larger redesign before adding protection.
    - **Dependencies**: Task: Capture baseline access and overlap behavior
- [ ] **Story: Admit current replies without starving saves**
  - [ ] **Task: Share the writer offer and HTTP submission path**
    - **Description**: Reuse #201's reservation, first and final handoff allowances, release acknowledgment and FIFO submission, with an independent #208 slot and no preparation cutoff.
    - **Acceptance criteria**:
      - [ ] Controlled clocks show a read prepared after 250 ms still receives its first offer and sends the normal reply before the waiting save lands. Verify the final allowance formula, including its floor and its larger allowance when preparation is short.
      - [ ] Forced first and last offers exclude queued saves. An expired offer cannot send, and a ready save beats the next #208 read, even when a #201 turn is already ahead of it.
      - [ ] HTTP error, disconnect, shutdown or worker failure releases the held turn. Content-free timing diagnostics report holds over 250 ms separately from refusals. #201 behavior and regressions remain unchanged.
    - **Dependencies**: Task: Batch visible profile and picker inputs; Task: Batch profile suggestion scoring inputs; Task: Batch topic assignment evidence
  - [ ] **Task: Seal attention reads and action replies**
    - **Description**: Separate preparation from committed attention readback and run Done, Mute, Open and Undo effects only on the initial action path.
    - **Acceptance criteria**:
      - [ ] Detail, To do, policy and all actions preserve normal replies under forced overlap. Service-mediated and same-head withdrawal do not leak through detail, To do, an action or its replay.
      - [ ] After forced loss of a committed action's first offer, a controlled-clock final reply that takes more than 250 ms to prepare still sends from the saved outcome with the 100 ms minimum handoff. The waiting save lands afterward; the action runs once.
      - [ ] Same-key replay, conflict and disconnect cases preserve one saved action and legacy and extended detail shapes.
    - **Dependencies**: Task: Share the writer offer and HTTP submission path
  - [ ] **Task: Seal topic reads and action replies**
    - **Description**: Resolve current topic evidence and logical receipts inside the turn, and sign only the admitted page's next cursor.
    - **Acceptance criteria**:
      - [ ] Every Topics HTTP operation keeps its contract. Forced withdrawal covers detail, mappings, options, an action, and its replay without sending withdrawn bytes.
      - [ ] Conflict, not-found and cursor tests preserve statuses, show no skipped eligible result or hidden anchor after withdrawal, and prove no duplicate action after a lost offer.
    - **Dependencies**: Task: Share the writer offer and HTTP submission path
  - [ ] **Task: Seal profile, picker, and account replies**
    - **Description**: Protect each Profile route, preserve edit receipts, and keep account identity's live gate and gone-client behavior.
    - **Acceptance criteria**:
      - [ ] Forced service and raw withdrawals cover manager, channels, suggestions, picker and account identity. Only current joined accounts are returned, and no account bytes are sent after gate expiry or disconnect.
      - [ ] All edits and replays retain statuses, bodyless success, authorization and one committed effect. A picker withdrawal cannot leak a cursor or lose a still-eligible result.
    - **Dependencies**: Task: Share the writer offer and HTTP submission path
- [ ] **Story: Prove the change fits the hold limit**
  - [ ] **Task: Record candidate holds and save waits**
    - **Description**: Run the offline size and overlap matrix, then run focused suites and normal verification.
    - **Acceptance criteria**:
      - [ ] Every covered operation succeeds and every measured hold meets 250 ms on both required fixtures, including cold runs. A successful over-limit hold still fails performance acceptance. To do returns all 150 items in each condition; report the separate crossover of complete holds without using the sweep as a pass/fail condition.
      - [ ] Report per-route hold and write-plus-read figures, #208-only save waits, and mixed #201/#208 waits with both preceding holds identified. The ready save enters before the next queued #208 turn.
      - [ ] Covered route-error retries are gone, preview waits are unchanged, and no shards or budgets change. Report `pnpm verify` results and any group that could not run.
    - **Dependencies**: Task: Seal attention reads and action replies; Task: Seal topic reads and action replies; Task: Seal profile, picker, and account replies
  - [ ] **Task: Record the admission decision and code map**
    - **Description**: Document the shared mechanics and handoff floor, sole-writer boundary, separate #208 and #201 slots, read-local batches, account time gate, and action replay.
    - **Acceptance criteria**:
      - [ ] The decision distinguishes the 250 ms fixture acceptance limit and over-limit diagnostic from actual refusal causes. It records that slow valid replies are still offered and a lost first action offer is resolved from the saved outcome without repeating the effect.
      - [ ] The code map links to the components and timing evidence. The decision distinguishes the wait behind both an independent #201 turn and a #208 turn from the #208-only hold, and records constraints and rejected alternatives without private data.
    - **Dependencies**: Task: Record candidate holds and save waits
