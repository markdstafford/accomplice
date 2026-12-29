---
created: 2026-12-28
last_updated: 2026-12-29
status: approved
issue: 245
specced_by: autocatalyst
---
# Enhancement: Compare waiting conversations once the similarity model is ready

**Patch the existing grouping and embedding mechanisms; do not replace them.** Reuse grouping work rows and Jobs. No new table, migration, job type, endpoint, setting, or screen.

## Parent feature

[Group conversations by outcome](feature-conversation-grouping-by-outcome.md) finds candidate pairs from links, references, and similarity; a judge decides whether they belong together. This patch uses the serving-space readiness check from [Local embeddings](feature-local-embeddings.md) and preserves [AI check ordering](enhancement-run-ai-checks-in-a-sensible-order-and-make-fewer-of-them.md).

## What

After a restart, Accomplice compares conversations still waiting for similarity when the serving model becomes usable, without waiting for another reply. Temporary unavailability does not undo a judgment or its join. When similarity returns or changes, Accomplice reuses a valid answer to the same question, even if a previous drop in similarity withdrew the join. It still asks about newly eligible pairs that need an answer.

## Why

A pair can silently stay separate after restart because no new vector has to be written to make the stored vectors usable. Conversely, changing the similarity score or space can cause a second paid call with the same question, even for a pair already eligible through a link. A restart can cause both problems.

## User stories

- A reader can restart Accomplice and see waiting related conversations grouped without adding a reply.
- A reader can keep an existing join while the similarity model loads, without keeping access to material they have lost permission to read.
- An operator can restart or change the similarity model without paying again for an unchanged, still-valid judgment.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

Not applicable. Existing screens and interactions show the grouping results. No interface changes.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/conversations/src/grouping/writer.ts` — separate question identity from admission and proof, save the last answered question, and add a readiness mode to the existing scope job.
- `packages/embeddings/src/embeddings.ts`, `apps/service/src/embeddings-worker.ts`, and `apps/service/src/database-worker.ts` — detect usable serving vectors, pass through an optional transaction callback, and wire it only to grouping.
- `packages/conversations/src/conversations.test.ts`, `packages/embeddings/src/publication.int.test.ts`, `apps/service/src/ai-order.test.ts`, and `apps/service/src/sources/source-grouping.int.test.ts` — cover pair transitions, reopen, ordering, and service wiring. Reuse `source-outcome.test-support.ts` for the service fixture.
- `context-agent/wiki/{code-map,conversations,embeddings}.md` and `context-agent/decisions/{grouping-pending-vectors,grouping-incremental-work,embedding-startup}.md` — document the new wake, answer slot, and existing cost and startup fences.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Current behavior and scope

Verified at `ae8ca39`: `#pairInput` fingerprints `vector`, and similarity also enters `explicit.raw`, `admitted`, and `materials`. `buildPairPrompt` skips similarity observations. `#pair` treats a changed revision as new input and can overwrite a judged revision with a pending one. `#signalWork` unblocks embedding jobs when a space becomes usable, but stored vectors need no job. `#advance` publishes serving-space changes (#246), not the return of usability in the same space. The service starts with vector access disabled, and grouping recovery doesn't rescan once its seed is complete.

`callBasis` in `ai-runtime.ts` includes the pair fingerprint in the per-model send-budget identity. Score or space changes can buy fresh reservations for identical text. Returning to an earlier revision, such as the pending revision on restart, can spend the old budget and report `attempts-used-up`. Remove similarity churn from the producer's fingerprint and skip the judge altogether when the saved answer applies. Do not change send limits, retry rules, attempt counts, or spent budgets. An old-format judgment without the new answer fingerprint may be asked once on its next eligible evaluation; do not seed or backfill to convert it.

Keep the prompts, prompt versions, answer formats, thresholds, source gates, and split rules. Follow ADR-004 (SQLite and proof withdrawal), ADR-007 (optional local embeddings), and ADR-009 (durable jobs).

#### Separate the question, admission, and proof

1. **Question:** Fingerprint the exact rendered prompt and citation set, prompt version, viewer, ordered part membership, missing-content state, and author identity, kind, and account inputs. Include the normalized contents of the captured sides and the non-vector facts and witness identities that affect answer validity, plus their access and visibility epochs. Use substantive input values, not a message's monotonically increasing edit counter as a proxy for its text: an exact revert under the same permissions restores the same question. Use exact material versions to fence an in-flight capture and validate current proof, not to turn an identical, authorized revert into a new paid question. Keep routine source gate renewals as live authority fences. Render from the same sides and admitted explicit witnesses even when vectors are pending, without authorizing a send. Exclude similarity observations from both raw and admitted signals in this fingerprint; exclude vector-only support, recurrence proof used solely for similarity admission, score, space, vector versions, readiness, and eligibility-only guard outcomes. Keep non-vector material that the question needs even when a vector also depends on it.
2. **Admission:** Separately decide if the pair can be judged now. Preserve the explicit signals, similarity window and threshold, shared-person check, automated and recurring start rules, cuts, and witness budget. Discovery must detect admission and relevant proof changes for existing pairs even if the question fingerprint matches. Preserve the cheap vector screen for new neighbors. Do not create a pair row or judge job for an unseen neighbor merely because vectors are pending.
3. **Proof:** Store current observations and reverse dependencies separately from the question fingerprint. For an eligible pair with a matching answer, keep its judgment ID. Leave the edge or link alone if its proof is current and unchanged; otherwise apply the saved answer through the existing guarded proof path with freshly captured support. Validate its citations against the current prompt and do not rewrite the historical judgment or manifest. If the pair definitively loses its only qualifying signal, retire its owned edge or link as today without retiring an independent proof. Keep the saved answer. If the same question later qualifies again, restore the effect from that answer and current proof, with zero new sends or judge progress. A changed question or an invalid saved answer requires the ordinary judge path.

#### Store one answered question per pair

- Keep `conversation_grouping_work.input_revision` as the latest evaluated or attempted question fingerprint. Before a new call, persist it with the existing `dirty` state and input dependencies; the current Jobs claim, generation fence, and send ledger track the attempt. A parked, interrupted, or failed attempt does not turn that fingerprint into an answer.
- For **pair rows only**, store `{"answeredQuestion":"<fingerprint>"}` in the existing `cursor` column; leave similarity and split cursors unchanged. Write this cursor and `judgment` together only when a valid new answer commits. Use the pointer to read the saved decision. Preserve both through a newer dirty attempt, temporary vector unavailability, and retirement for a below-threshold or definitive no-vector result. Neither `state` nor `input_revision` is proof that the latest question was answered. An absent cursor is legacy data, not a matching answer. Keep only the last accepted answer in this slot; do not search historical judgments for earlier versions.
- When a dirty pair returns to its last answered question, settle it using the saved answer and current proof. Fence off the newer attempt and settle its queued or parked work through existing Jobs rules; an already-sent obsolete result cannot apply. An access loss still hides or withdraws the effect and scrubs derived text immediately; a scrubbed decision, changed permission epoch, or invalid citation cannot be reused. Do not restore the proof until current authority and evidence permit it.

#### Pair transitions

**Ask** means use ordinary admission and send rules. **Reuse** means apply or retain a matching, authorized answer; otherwise ask when eligible. **Continue** means keep one queued, parked, or in-flight question without resetting its retry or send allowance. The judged column includes pairs with a saved answer whose effect was withdrawn. An explicit signal is an independently admitted link, reference, or relay.

| Signal path | Vector result now | Never judged | Has a saved answer | Waiting for an answer |
| --- | --- | --- | --- | --- |
| Explicit only so far | Pending | Ask on explicit evidence | Reuse; keep existing proof while vectors are pending | Continue on explicit evidence |
| Explicit only so far | Ready below | Ask on explicit evidence | Reuse | Continue |
| Explicit only so far | Ready above | Ask once; both qualify | Reuse; record current similarity | Continue |
| Explicit only so far | No vector | Ask on explicit evidence | Reuse | Continue |
| Similarity only; no independent signal | Pending | Wait at the part; retain a wait on an existing unjudged pair only | Keep the verdict and any existing effect and proof; mark for recheck. Do not restore a withdrawn effect yet. | Do not hand off an unsent question; apply the in-flight rule below |
| Similarity only; no independent signal | Ready below | Do not ask | Withdraw the effect; retain the answer; do not ask | Do not send or apply |
| Similarity only; no independent signal | Ready above | Ask once on first qualification | Reuse, including restoring a withdrawn effect | Continue if the question still needs an answer; otherwise reuse |
| Similarity only; no independent signal | No vector | Do not ask | Withdraw the effect; retain the answer; do not ask | Do not send or apply |
| Both previously qualified; explicit still qualifies | Pending | Ask on explicit evidence | Reuse; keep existing proof while vectors are pending | Continue on explicit evidence |
| Both previously qualified; explicit still qualifies | Ready below | Ask on explicit evidence | Reuse; keep the effect on explicit proof | Continue |
| Both previously qualified; explicit still qualifies | Ready above | Ask once | Reuse | Continue |
| Both previously qualified; explicit still qualifies | No vector | Ask on explicit evidence | Reuse; keep the effect on explicit proof | Continue |

Use the current path after each change. Losing the explicit signal moves a pair to the similarity-only path; gaining one permits evaluation without waiting for vectors. Adding or removing a witness can change the question. `No vector` is a definitive current result, not a missing or stale entry that can still arrive. Existing unreadable, vanished, cut, and witness-budget rules take precedence. Recapture changes to text, membership, authors, or access while pending; do not count a changed question as answered. Ask once it qualifies unless it exactly matches the saved, still-authorized answer.

For an existing pair with a saved answer and unresolved similarity, retain its judgment, effect, and proof; do not demote it to `pending_vectors`. Store the recheck marker in `conversation_grouping_support` as `role = 'input'`, `material_ref = 'grouping:similarity-readiness-recheck'`, with null version and access epoch. This is an indexed scheduling reference, not evidence; never pass it to proof, signal, material capture, or access checks. Since `#depend` replaces role rows, preserve the marker across generic `input` rewrites. Remove it only when that pair's unresolved vector check settles or the pair itself is retired; later per-input publication can still reach the pair through normal dependencies. Access withdrawal does not wait for marker cleanup.

At handoff require current admission, a matching question, current authority, and the job lease. At publication check the current question and proof, not equality of scores or space IDs. An already-sent answer may finish while vectors are temporarily unavailable only if the question is unchanged and the previously confirmed admission proof and authority still check out; mark the resulting judgment for recheck. A definitive ineligible result, stale question or proof, cut, or lost access rejects publication. Coalesce by pair key; similarity changes alone neither duplicate a valid in-flight send nor wake a parked provider retry.

#### Serving readiness and bounded wake

- **Detect and commit:** In `Embeddings.#signalWork`, use the existing usability predicate: vector storage is enabled and the serving space has a selectable embedding revision. Track the last observed usable serving space separately from building work. Emit once on the first usable serving observation in a process and on each later return to usability. A reconciliation that observes loss clears the observation; it does not wake grouping. Repeated probes and unrelated commits do not emit. Invoke the callback in the same SQLite transaction as the embedding unblocks, and record the observation in memory only after commit. Rollback leaves both wakes uncommitted. A stop before commit leaves the waits for the next process's first usable observation; a stop after commit leaves the durable job and cursor. Keep per-input publication and #246 promotion publication unchanged. A usable observation of a newly promoted space may drain remaining waits, never start a second seed.
- **Page:** Reuse `conversations.grouping.scope` with a distinct readiness payload and key; keep old payloads readable. Check for work with the state/kind index and the reverse-support index on the marker. Enqueue nothing if both are empty. Page only pending similarity rows, existing `pending_vectors` pairs, and pairs with the marker. Select the page in a committed read outside the writer permit, newest operand unit end time first, with ascending work key as the tie-breaker. A pair uses its newer operand. Include missing parts for cleanup. In the write step, recheck each selected key and enqueue its existing discover or pair handler without replacing a current same-question obligation. Commit the continuation at the last key actually processed. A later readiness edge can reset the cursor; ordinary intake, access changes, and vector publication still deliver changes during the drain.
- **Bound writer time:** The readiness callback adds indexed existence probes, at most one scope enqueue, and at most one clock update. Each scope commit processes at most 32 keys and writes at most one continuation. Use a **10 ms soft budget** for the scope work under the writer permit: after at least one key, check elapsed monotonic time before each next key and yield when the budget is spent. Finish an already-started key and commit; SQLite stalls and commit time are not preemptible, so this is not a hard 10 ms latency guarantee. No sorting, pair preparation, neighborhood comparison, or reverse fan-out in that step. Downstream discovery keeps its existing limits of 256 screened neighbors and 32 prepared pairs per page. A still-missing vector waits for ordinary publication or the next readiness edge, not a loop. Measure permit hold time on a synthetic backlog during implementation and report p95 and max for the readiness transaction and scope commits separately; don't use machine timing as a CI pass/fail threshold.
- **Order:** Reset `vector_ms` to zero and increment `vector_progress` once in the readiness transaction if genuine `pending_vectors` grouping rows exist. No change to either field for empty, marker-only, per-page, or loss events. Leave `vectorChanged` and the front and judge clocks unchanged. The coordinator and the marker aren't new channel or vector waits; genuine pending rows still count until checked, and downstream jobs carry only their normal scoped work. Reusing an answer isn't judge progress. Do not reopen a seeded channel or change another check's front clock.
- **Topics:** `completeScores` can return no ranking until stored vectors in the serving space become usable. Topics can make choices without a ranking, so the same readiness notification is missing, but topics do not share grouping's durable waits. Do not call `Topics.vectorPublished` for this edge: without a ref it can scan all conversations and prompt new paid questions. Preserve existing topic publication and promotion behavior.

#### Safety and observability

Use existing job, grouping-work, and send-ledger records to inspect wakes, accepted results, and `attempts-used-up`. Do not log prompt text, vector contents, or source data. Calling `published(tx)` without a ref is simpler, but seeds all grouping and scans topics on an ordinary restart. Polling in grouping adds work while unavailable and still needs crash recovery. The scoped transaction wake avoids both.

#### Testing plan

Use made-up data, fake providers and vectors, and controlled time or explicit barriers. Count sends by exact question text; also assert state, effect, proof, and clock changes. No model calls, downloads, sleeps, or CI limit increases.

| #245 acceptance criterion | Regression test |
| --- | --- |
| Compare waiting conversations after restart, however late readiness arrives | Service case: persist two waiting parts and current stored vectors. Reopen, observe startup settle with vectors disabled, then enable the fake model. Assert one comparison and the join, with no new intake, vector publication, or manual seed. |
| Do not send an already judged pair again | Replay the linked and similarity-only sequences in `groupingFixture`. Assert one send of the original text and preservation of judgment, join, and proof during pending. Repeat with `neither` so the skip isn't keyed to a join. |
| Readiness and model changes do not resend the same question | Change score, space, and vector versions. Assert one send for a linked pair across below/above and for a similarity-only pair across above-to-above. In separate cases drive a similarity-only pair above → below → above and above → no vector → above. Assert withdrawal and then restoration using the same judgment ID with one total send. Hold a fake answer across readiness and check no duplicate or stale application. |
| Send a pair newly made worth asking about | Drive a never-judged pair from pending/below to qualifying similarity. Assert no row for the merely pending neighbor, and one first send when admitted. |
| Do not compare every conversation on an empty restart | With seed complete and settled rows present, assert no seed, scope job, discovery, comparison, judge, or clock reset from an initially usable startup. With a backlog, assert newest-first paging, the 32-key cap, early yield using a controlled elapsed clock, and recovery from the last processed key without touching unrelated settled rows. |
| Cover a model becoming ready after the startup scan | In `publication.int.test.ts`, close and reopen a temporary database with stored serving inputs. Finish startup reconciliation while unusable, flip the fake gate, and assert one readiness signal independent of `published`. Reopen a third time initially usable and assert one initial signal and no repeat. Cover live loss/return and rollback. The service case above verifies the late edge reaches grouping. |

In `groupingFixture`, judge question A, edit to B and park its attempt before send, then revert A under unchanged permissions. Assert the dirty attempt records B while the cursor and judgment still identify A; the revert reuses A with no second send of its text. Cover both later rejection of an obsolete B result and an input-dependency rewrite that preserves the marker until recheck settles. Test substantive text, membership, author and access changes while pending, including immediate access withdrawal and a fresh eligible check after restoration. In `ai-order.test.ts`, put a true wait and a marker-only pair in separate channels with grace already spent. Assert only true waits drive readiness progress and a settled pair neither creates a vector hold nor releases another channel early.

Keep the existing vector-publication, pending-neighborhood, and recurrence tests: they assert `pending_vectors` on similarity obligations, not settled judgments. Keep the synthetic pending pair in the AI-order grace test, since an existing unjudged pair can still wait. The existing access-race test still requires a fresh judgment on restored access. No existing test requires an identical repeat on model readiness.

The existing “serving similarity” service walkthrough tests late initial publication and start guards, not same-space readiness after reopen. Keep it and add one small restart case beside it to catch a missing composition callback. Reuse the fake judge/vector fixture, worker restart, and `startEmbeddings` barrier. Prepare two eligible stored vector entries and matching support in the stopped fixture without jobs that would republish them. Assert completed seed and pending rows before enabling embeddings. Don't repeat the unit matrix in CI. Run focused unit tests and applicable `pnpm verify` groups during implementation; leave integration to CI and report unrun groups. No implementation or verification runs were performed for this draft.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Reuse a valid grouping answer**
  - [ ] **Task: Separate pair question identity from admission**
    - **Description**: Build the stable question fingerprint and compare admission and proof independently. Keep prompts, guards, send limits, and retry rules unchanged.
    - **Acceptance criteria**:
      - [ ] Similarity changes do not resend unchanged eligible questions or supersede valid in-flight answers.
      - [ ] A never-judged pair sends once on first qualification; a definitive loss of its only signal retires its effect without a call.
    - **Dependencies**: None
  - [ ] **Task: Preserve and reuse the last answered question**
    - **Description**: Write the answered-question cursor with its judgment. Preserve both through dirty attempts and vector-only withdrawal. Keep pending proof and the indexed input marker until reevaluation settles.
    - **Acceptance criteria**:
      - [ ] Edit, interrupted attempt, and exact revert restore the last answered question without a second send; an obsolete result cannot apply.
      - [ ] Threshold and no-vector withdrawal paths restore the join on unchanged requalification with one total send.
      - [ ] Marker survives input rewrites until settlement; access withdrawal remains immediate; discovery creates no speculative pending neighbor rows.
    - **Dependencies**: Task: Separate pair question identity from admission
- [ ] **Story: Resume waiting comparisons after restart**
  - [ ] **Task: Page the grouping readiness wake**
    - **Description**: Add the scoped payload and durable continuation to the existing job. Drain only waiting or marked rows and reset the vector clock once for genuine waits.
    - **Acceptance criteria**:
      - [ ] Empty wake does no discovery or clock reset. A backlog drains newest first with the stated work cap and soft time budget; synthetic writer hold measurements are reported.
      - [ ] AI-order tests distinguish true waits from markers; no seed or topic scan starts on readiness.
    - **Dependencies**: Task: Preserve and reuse the last answered question
  - [ ] **Task: Wire serving readiness to grouping**
    - **Description**: Pass the usable-serving signal to grouping in the embedding-unblock transaction, without changing publication callbacks.
    - **Acceptance criteria**:
      - [ ] Delayed restart, ready restart, live loss/return, and rollback produce the specified signals and durable handoff.
      - [ ] The service restart case compares stored vectors after startup without vector publication, source mutation, or manual seed.
    - **Dependencies**: Task: Page the grouping readiness wake
  - [ ] **Task: Record the new wake and verify the patch**
    - **Description**: Update the listed agent decisions and code map. Run applicable verification and use CI for the integration cases.
    - **Acceptance criteria**:
      - [ ] Docs distinguish the last answered fingerprint, attempted input revision, deferred proof review, and serving-space promotion.
      - [ ] Verification reports actual results and names unrun groups; fixtures use no real source data or models.
    - **Dependencies**: Task: Wire serving readiness to grouping
