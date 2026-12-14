---
created: 2026-12-14
last_updated: 2026-12-14
status: complete
issue: 107
specced_by: autocatalyst
---
# Enhancement: Avoid repeat model work on unchanged conversation inputs

## Parent feature

[Generated conversation properties](feature-generated-conversation-properties.md) produces the summary and short properties batch from readable messages. This enhancement also changes when [Conversation lifecycle](feature-conversation-lifecycle.md) first evaluates outcome evidence and what causes it to run again.

## What

Accomplice reuses accepted summaries, properties, and outcome evidence when a refresh leaves the recipe inputs unchanged. Publishing the same outcome text does not request new evidence. On a new conversation, evidence waits for the first usable properties result, including an explicit empty outcome, or a bounded timeout. Once a usable properties result releases the wait, ordinary edits do not make evidence wait for properties again. Real changes to recipe inputs still update the result.

## Why

The import recorded in #88 made 885 repeat summary calls, 883 repeat properties calls, and 2,648 repeat evidence calls after a successful call. Projection maintenance can trigger model work without changing what the model sees. A new conversation can also pay for evidence before properties produces an outcome and then pay again when that outcome arrives.

## User stories

- Priya can keep using the same summary and properties after updates to records those recipes do not read.
- Enzo can get a first lifecycle assessment that uses the generated outcome when it is ready, without waiting indefinitely or routinely paying for a preliminary assessment.
- Curtis can see results update when readable inputs really change, without restoring results whose supporting material is no longer authorized.

### Acceptance

- `conversations.conversation-summary`, `conversations.conversation-properties`, and `lifecycle.evidence` persist recipe fingerprints and skip provider dispatch when the fingerprint matches and the accepted slot is not pending.
- A real participant-resolution event, a place metadata edit, and a same-members grouping commit each cause **zero** additional calls across the three jobs when the event changes no recipe input. Test each trigger separately through its normal producer.
- Publishing unchanged outcome text does not enqueue `lifecycle.evidence`, even if other properties, provenance, or support change.
- On a new conversation, evidence waits for the first usable properties result or the timeout. Count exactly one healthy evidence dispatch with stable inputs on each release path. If a later first outcome changes the evidence recipe input, count one follow-up even with identical Slack messages. If the outcome contributes identical text, count zero additional calls. Cover a source hold, queued properties backlog, and properties becoming stale after release but before first evidence.

### Out of scope

#108 owns the daily ceiling. #88 retains import-wide scheduling and aggregate call counts, structured output, shorter responses, and combining summary and properties. #91 supplies the full import harness; its readiness and timing criteria are unchanged. No #96/#97 work or timing changes, #104 subscription changes, prompt or response-schema versions, broad queue or dispatcher rewrites, live or paid calls, owner data, account or billing changes, fallback, rollout, or agent enablement.

## Design changes

*(Not applicable — no UI or interaction changes.)*

## Technical changes

### Affected files

- `packages/conversations/src/generated/{jobs,recipe,projection}.ts` — fingerprint packed inputs, reuse accepted batches, keep private metadata out of public projection, and expose an indexed check for outstanding properties work.
- `packages/lifecycle/src/{lifecycle,outcome-job,recipe,context,tuning}.ts` and `packages/lifecycle/src/schema/lifecycle.ts` — fingerprint evidence, observe outcome text changes, and persist the first-evidence gate beside the row fences.
- `packages/properties/src/{evidence,properties}.ts` — support private model-slot metadata, guarded batch revalidation, narrow outcome-publication observation, and read-only access to the existing source gate generation.
- `packages/store/migrations/` — add the nullable lifecycle gate record through the existing migration path; leave stored Jobs payloads and old property rows readable.
- `apps/service/src/database-worker.ts` — pass the existing selected route, properties-obligation check, and runtime clock to the producers. Keep the broker protocol and dispatch policy unchanged.
- `apps/service/src/sources/{model-freshness.test,source-generated.int.test,source-lifecycle.int.test}.ts`, `packages/lifecycle/src/lifecycle.int.test.ts`, and nearby recipe/Properties tests — verify normal paths with synthetic sources, a controlled clock, and fake providers.
- `context-agent/wiki/{code-map,conversations,lifecycle,property-schema,jobs}.md` and `context-agent/decisions/` — record the shipped producer, storage, and wait behavior in the implementation change.

### Changes

#### Reuse the current writer and its fences

The baseline includes #98's Browse proof-withdrawal path; do not change Browse routing, replay, or read admission. Follow ADR-004, ADR-006, ADR-009, and the existing generated and lifecycle fence decisions. `database-worker.ts` uses `canSchedule` for writer admission. `AiCalls` uses `selectRevision`, including an execution pin when present, and `callBasis` in `ai-runtime.ts` hashes task, logical key, revision, inference, and supplied `inputFingerprint`. `WriterAiDispatch.begin` checks attempt ownership, access, sequence, input freshness, holds, and target before dispatch. Publish through `JobContext.commitIfCurrent` and `registerModelBatch().notSuperseded` / `publish`. The broker does not look up conversation slots, and an equal digest is not an access check.

The existing generated guard compares message IDs and versions; lifecycle also compares the outcome property's write version. Neither comparison proves equality of the full recipe, and a broad projection clock can mark a slot stale even if the packed input is unchanged. Keep clocks and support for freshness and permissions without treating them as the recipe's identity.

#### Fingerprint the bounded recipe

Hash a deterministic tuple of task, existing recipe version, selected profile identity and revision, and exact bounded rendered input with SHA-256. Use existing route selection or the execution pin. Pass the producer fingerprint through the existing call-basis API and persist the digest of the actual dispatched inputs and route in the same transaction as the accepted result. Do not add a profile-change sweep.

| Producer | What is compared |
| --- | --- |
| Summary and short properties, independently | `packRecipe` output: ordered selected message IDs, versions, times, excerpts, author IDs, and omission markers; rendered place IDs/kinds and participant IDs/kinds. Removed, unreadable, or omitted messages affect the digest through their effect on the rendering. Captions, names, and proof revisions are not independent inputs. |
| Lifecycle evidence | The rendered outcome excerpt or its absence, and ordered selected entries as rendered, including typed IDs, times, text, actor, edits, and reactions. Save the prior witness IDs used to select entries, at most eight. Outcome write version and evidence output version are provenance, not equality keys. |

For evidence, compare first using the saved prior-witness selector so newly published witnesses do not cause a call by themselves. If external inputs change that rendering, run the existing recipe with the latest authorized prior evidence. Reuse an identical request; otherwise dispatch and store the selector actually used. Do not replay saved prompts. Keep exact dispatched manifests for audit.

Add optional private fields to the stored model-detail variants so old JSON remains valid. Summary is one slot; evidence must be readable and `set`; all five short properties must be readable, non-pending, and share the matching digest. An accepted `empty` short property is not pending. Project existing public fields explicitly; do not expose the digest or witness selector in a response or log.

#### Prove the participant-resolution case at the producer

Use a synthetic Slack account for a previously unresolved author already referenced by a message. `Participants.#projectAccounts` creates its view and calls `#authorsChanged(tx, newViews)`. The production `onVisibleAuthorsChanged` wiring calls `formation.authorsChanged`, which reaches the author-to-conversation lookup in `Conversations.#collect` and reconciles generated work and lifecycle. Require the fixture to observe that path and its row touch. An existing-account name refresh alone does not reliably exercise it: `#projectAccounts` only passes newly created views to that notification.

For the zero-call case, place the newly resolved author's only message in the omitted middle of a long conversation, outside the evidence entry limit, with no prior witness referring to it. Put enough already resolved participants ahead of it to fill the generated metadata budget before the new author would be included. Verify that `visibleAuthor` changes from absent to resolved, membership stays fixed, the new participant is excluded from packed metadata, and all three rendered inputs are identical before and after. Then assert zero additional calls. As a positive control, resolve an author whose message is packed by both generated jobs and selected by evidence; use unchanged fake outcome text to isolate the author-input change.

**Acceptance clarification for review:** `visibleAuthor` returns a view ID and kind. `packRecipe` uses both when retained, and lifecycle uses the resolved actor ID when selected. Resolving or merging an author can change input without a message edit. An unconditional zero-call rule for all resolution conflicts with exact-input equality and preserving updates. The zero-call guarantee applies to resolutions proved not to change the recipe. The #88 aggregate counts do not show what share fell into either case.

#### Skip or publish under the writer guard

Capture the current authorized row, recipe, and accepted slots in the writer. If the digest and current proof match, finish without a call or rewrite. If an equivalent touch made a readable result stale or changed its proof, revalidate it through an owner-only extension of `registerModelBatch`. Check the same lease, sequence, topology, and access fences; validate current support; and keep accepted values, the dispatched manifest, and original compute time. Replace support with the newly checked proof and clear staleness only when current. A pending, revoked, retired, or superseded result is not a hit.

On a miss, keep the existing model job and validator. `inputsUnchanged` protects the capture through material, row, and route checks, including the consumed outcome excerpt or its absence. Recheck at publication. For input drift with intact access, retain ADR-009's stale-with-successor behavior; the successor can revalidate a matching digest without calling again. A lost lease, changed topology, revoked support, or newer accepted sequence cannot publish a current result. A skip must not swallow a successor if inputs change between capture and commit. Keep current keys, priorities, debounce, retry, admission, and withdrawal; do not pack recipes in source writes.

#### Only changed outcome text requests new evidence

Observe the short batch's committed publication in the writer and compare previous and new authorized, stored outcome text after the existing trim. Pending and empty both contribute no text. A changed text value refreshes evidence through its existing key; if only text outside the excerpt changes, the handler can still skip dispatch. An unchanged value does not enqueue evidence, directly or through `Lifecycle.#check` reacting to provenance-only staleness. The first current `empty` publication releases the gate and wakes existing work without creating a second obligation. Keep real withdrawal and pending recovery on their existing paths.

For new evidence, retain the outcome property and inherited support as access dependencies when text was used. Check freshness against the consumed excerpt rather than the property write version. Old direct support links still enforce withdrawal until a legitimate publication replaces them. Newly unreadable text is not an unchanged outcome.

#### Start the timeout when the source opens; give queued properties time

Apply the first-evidence gate only when the generated-outcome dependency is enabled and the current row lifetime has not already passed it. A first current, authorized `set` or `empty` properties result passes the gate; a stale reply cannot pass it for the first time. A row that already has readable accepted evidence bypasses the gate. Do not start the clock on enqueue, at history start, or during a recorded Slack hold. Start the window at the first otherwise eligible evidence handler turn with `slackModelOpen` true. This is a dependency timeout, not a deadline for the provider to begin a call.

- **At 120 seconds in the source-open window:** If there is no current properties result and no outstanding configured properties work, release the evidence job. Ask the generated producer, using `Jobs.hasObligation` on the same address's short-properties key and the existing generated seed key if that seed may not have reached the row. Do not query an import-wide backlog or enqueue extra properties jobs. A missing properties route cannot qualify for an extension.
- **If properties work is outstanding:** Grant one extension to **30 minutes total** in that window. Pending, running, or parked configured work can qualify. A first current result releases immediately; at the hard limit release even if the job or seed remains outstanding. Do not poll, rank, or promote jobs. The existing 60-second properties quiet period and 600-second max-wait govern eligibility, not drain time, and remain unchanged. For sizing, 1,500 summary and 1,500 properties requests sharing a destination at two per second take about 25 minutes even without other work. Thirty minutes gives that example room but does not guarantee completion under load, rate limits, or competing work.
- **If the source closes again before first dispatch:** An old timeout cannot authorize a call. At the next eligible turn after a real coverage barrier, start a new window only if the gate has not been durably released. Fence the active window with the existing source gate generation and Slack access generation. Compare at timeout, on wake, and at the existing dispatch guard so a hold that starts and ends between checks still invalidates the old window. Heartbeats, restart, repeated enqueue, and other rows' wakes do not reset it. Normal source, provider, and scheduling holds still apply after release.

Persist a private, nullable gate record in `lifecycle_rows`. `NULL` means not initialized. `initial`, `extended`, and `timeout-ready` retain the source-open start time, source gate/access generations, and applicable deadline. `released` is a distinct durable state that needs no timer fields. Validate the shape and nonnegative epoch times. A current authorized properties result records `released` in the same writer transaction, even if evidence has not run or started its timer. If the evidence handler finds current authorized properties or readable accepted legacy evidence, it likewise records `released` before bypassing the wait. An accepted first evidence publication also records `released` after the timeout path. A timeout wake alone is only `timeout-ready` and stays fenced to its source-open window.

**Release is one-way for the row lifetime.** After properties has passed the gate, a subsequent message edit, projection touch, stale or pending properties slot, retry, or restart cannot make the row wait again before its first evidence result. Take a fresh, authorized recipe capture: use last-known outcome text only if still readable, otherwise use no outcome text. Do not reuse the capture that released the gate or bypass the normal access and publication guards. Retire the timer on `released`; clear the marker only on actual row retirement. Fence old jobs and results against row replacement and topology changes so an obsolete publication cannot release a different row.

Use one row-keyed deadline handler with `jobs.replaceDeadline`. Evidence parks with `blocked(reason)` on the scoped properties/deadline dependency. If a deadline handler observes a source hold, park on the existing source reason so the existing barrier wake resumes it. Timer and properties transactions use `jobs.unblock` on the scoped reason, including a wake that races park finalization. Recheck the row, topology, and gate state before scheduling or releasing; a stale timer must not overwrite `released`. A timeout makes the existing evidence work eligible, not a direct dispatch. Add no per-row scheduling work to source intake or the barrier commit. Use `LifecycleOptions.now` and the Jobs `WorkerClock`, driven by `advanceConversationFixtureClock` / `advanceWork` in tests.

Use the described 120-second initial wait and 30-minute hard limit only for the first evidence dependency. A configured but stuck properties job can delay first evidence until the hard limit. Mark approved one reassessment when the first late outcome changes the consumed excerpt, even without a Slack message change. A late empty or equivalent excerpt adds zero calls. For example, if evidence initially ran from messages about a ready patch and a pending sign-off, a later outcome of “Ready for review, blocked on sign-off” changes the inputs and can trigger one reassessment. Re-publishing those words does not trigger another. The deadline does not predict #88’s full-import drain time.

#### Upgrade cost, privacy, and verification

Do not infer digests from old manifests or enqueue settled legacy slots solely because metadata is missing. Keep permitted legacy values readable. Where the existing producer's accepted-slot check would skip an unchanged legacy result, preserve that behavior as a compatibility path without certifying a new digest. Pending and stale slots still use the normal job path. When a legitimate call publishes an accepted result, record its digest. A later equivalent touch skips dispatch. Prove with a current-main comparison that missing digest metadata alone does not convert an existing skip into a paid call.

For **1,500** legacy conversations, boot adds **zero** calls solely because fingerprints are missing. If existing inputs or obligations genuinely require new outputs for all three jobs on all rows, their first successful publications can learn up to **4,500** digests from those already-needed calls. Up to **1,500** first-time evidence reassessments could additionally arise if every properties job completes late with a different consumed outcome. Report genuine changed-input calls separately from any increment caused by missing metadata, which must be zero. These figures are conditional upper bounds on healthy first results, independent of retries and interruptions. Do not run a paid backfill or present the historical #88 counts as post-upgrade measurements.

Use synthetic data and fake transports/providers. Count actual requests per task; Jobs and AI usage events are diagnostics, not the acceptance counter. Wait for projection and job barriers before reading a zero. Do not log prompts, outcome text, participant data, or digests. Use a held fake response for an in-flight change, withdrawn support, or superseded attempt. Restart with persisted waits and accepted data, including a released gate before first evidence. Record legacy boot, first-touch, and second-touch counts. Run `pnpm verify` during implementation and report unrun groups and reasons. No implementation checks are claimed at this gate.

A timer from enqueue would run out during a shared source hold or properties backlog. Waiting forever would fail on missing or stuck routes. Reuse the existing barrier, per-row obligation, and bounded deadline rather than changing queue ordering. Revalidating accepted slots avoids both proactive regeneration and falsely certifying old results from incomplete manifests.

## Task list

*(Planning only; this list does not authorize implementation.)*

- [ ] **Story: Reuse accepted generated results**
  - [ ] **Task: Add private fingerprints and guarded batch revalidation**
    - **Description**: Extend stored model-slot variants and the owner API so writers can atomically accept a digest or revalidate a matching batch with current support.
    - **Acceptance criteria**:
      - [ ] Legacy rows decode without a digest; generated responses expose no new provenance fields.
      - [ ] A matching readable batch refreshes support without altering its result or original compute time. Pending, revoked, incomplete, and superseded batches cannot be revalidated.
    - **Dependencies**: None
  - [ ] **Task: Fingerprint and reuse generated recipes**
    - **Description**: Wire both generated jobs to the packed input digest and existing route and publication guards. Expose the generated owner's indexed properties and seed obligation check.
    - **Acceptance criteria**:
      - [ ] Summary and short properties persist independent digests and skip an equal touch after restart; a changed consumed input dispatches.
      - [ ] Guarded reuse does not swallow a successor; an unauthorized or superseded reply cannot overwrite the current result.
    - **Dependencies**: Task: Add private fingerprints and guarded batch revalidation

- [ ] **Story: Evaluate lifecycle evidence once for stable inputs**
  - [ ] **Task: Fingerprint evidence and observe outcome text changes**
    - **Description**: Store the dispatched digest and witness selector. Observe committed outcome text while keeping support and recipe equality separate.
    - **Acceptance criteria**:
      - [ ] A same-text publish changing provenance or other properties does not enqueue evidence, including with legacy evidence stored. A changed consumed excerpt refreshes it.
      - [ ] New witnesses alone do not cause another call. Real input changes remain observable, and revoked support still withdraws the value.
    - **Dependencies**: Task: Fingerprint and reuse generated recipes
  - [ ] **Task: Gate first evidence on the result or bounded source-open wait**
    - **Description**: Persist the active window and the one-way released marker. Use existing source wakes, a row deadline, and a properties commit to release existing evidence work.
    - **Acceptance criteria**:
      - [ ] A hold before initialization accrues no wait. A subsequent hold invalidates the old timeout window even if it starts and ends between checks; heartbeat and restart do not reset an open window.
      - [ ] Without outstanding properties, release at 120 seconds; with outstanding work, release on a current `set` or `empty` result or at the 30-minute hard limit. Repeat triggers cannot extend that limit within one window.
      - [ ] Publish current properties, prevent the evidence handler from running until a normal edit stales properties, and keep replacement properties pending. Evidence then dispatches on its normal job path before the first timeout, with current authorized inputs and no new deadline. Repeat across restart to prove the released marker survives before first evidence is accepted.
      - [ ] A wake racing park finalization is not lost. An obsolete timer cannot overwrite `released`, release a replacement row, or admit a call under a closed source.
    - **Dependencies**: Task: Fingerprint evidence and observe outcome text changes

- [ ] **Story: Prove dispatch savings on normal paths**
  - [ ] **Task: Verify the three no-op producers and changed-input controls**
    - **Description**: Drive new-author directory resolution, an unused place metadata edit, and a committed same-members grouping change through the writer and fake broker path.
    - **Acceptance criteria**:
      - [ ] Each fixture proves its row touch and reports a separate zero delta across all three jobs. The participant case proves absent-to-resolved identity and identical bounded inputs.
      - [ ] Resolving a selected author and editing a consumed message give positive dispatch controls. A held reply cannot publish a current result after revoked access or supersession.
    - **Dependencies**: Task: Fingerprint evidence and observe outcome text changes
  - [ ] **Task: Count first evidence calls across holds and backlog**
    - **Description**: Use a controlled clock, normal job keys, a real writer source hold and barrier release, and a finite fake properties backlog. Hold the source past 120 seconds, keep queued properties unresolved past the first 120 source-open seconds, and release properties before the hard limit. Also exercise both timeout paths.
    - **Acceptance criteria**:
      - [ ] Count zero evidence calls while held and zero before each row's properties result, including after the soft boundary. Then count exactly one evidence call per stable row with nonempty properties outcomes. Prove at least one properties job was queued, not just in flight, at the soft boundary.
      - [ ] Stable timeout cases count one call after the applicable limit. Late changed input gives exactly one guarded follow-up; late empty or equivalent text gives none. Restart preserves an open window and its extension.
      - [ ] Record fake counts and observed windows without claiming the full #88 import or changing another feature's timing threshold.
    - **Dependencies**: Task: Gate first evidence on the result or bounded source-open wait
  - [ ] **Task: Report the upgrade bound and verify the implementation**
    - **Description**: Run legacy fixtures through boot, first normal touch, and the next equivalent touch. Record call counts, verification results, and agent context.
    - **Acceptance criteria**:
      - [ ] Settled legacy rows make no missing-digest-only boot calls. First touches that current main would skip remain free, legitimate new publications learn their digest, and the next equal touch sends zero calls. Report per-task fake counts and compare them with current-main behavior and the stated conditional bounds.
      - [ ] Report `pnpm verify` and any unrun groups accurately; update the code map, decisions, and relevant wiki notes.
    - **Dependencies**: Task: Verify the three no-op producers and changed-input controls; Task: Count first evidence calls across holds and backlog
