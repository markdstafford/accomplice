---
created: 2026-12-05
last_updated: 2026-12-05
status: approved
issue: 87
specced_by: autocatalyst
---
# Enhancement: Keep Accomplice usable during large imports

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) owns model routing, readiness, and usage. This enhancement implements the deferred “Interactive-read starvation” and “Job inventory and shared load harness” sections of [#86: Let model work settle, stop, and recover](enhancement-model-work-churn-provider-failures-invalid-output.md), and closes the remaining model waits. It builds on [Slack history backfill](feature-slack-history-backfill.md) and [durable jobs](feature-change-log-durable-jobs-worker.md). The baseline is #86 as merged at `740e378`.

## What

Browse, Settings, and first run stay usable during a large Slack import. Once Browse has its first safe snapshot, the owner can act on committed conversations without waiting for the rest of the import. The service shuts down promptly and resumes interrupted replay. Model work resumes when its dependency is ready or reports why it stopped. A shared load test checks that every registered job type settles when its inputs stop changing.

## Why

On a fresh development database, refresh held the writer for 428–453 seconds at a time and lost its lease without publishing the work. #86 bounded parts of suffix replay but left whole-prefix rebuilds and whole-checkpoint writes. It also replaced inline action replay with import-long refusals, except for an inline replay on the owner's live reply. Large live imports still find loops and silent waits that the tests miss.

## User stories

- An owner can browse permitted conversations during import without a false service-unavailable screen.
- An owner can act on a committed conversation during import without waiting for unrelated messages or a model call.
- An owner can open Settings or first run while Browse catches up.
- An owner can stop and restart the service during replay without losing committed progress.
- An owner can see why model work stopped and which configuration changes can release it.
- A maintainer can catch job churn, stranded waits, and slow reads without real Slack data or paid calls.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
  A[Open Browse] --> B{Authorized snapshot available?}
  B -->|Not yet| C[Show Still catching up and retry the view]
  B -->|Yes| D[Show permitted rows and separate import progress]
  C --> B
  D --> E[Act on a conversation]
  E --> F{Current access and scope match?}
  F -->|Yes| G[Confirm using the existing action result]
  F -->|No| H[Refresh or withdraw using the existing action error]
  I[Open Settings or first run] --> J[Load independently of Browse]
  J --> K[Settings AI shows the reason and next step]
```

Treat `409 view_catching_up` as view loading, not lost transport. An ordinary upgrade keeps showing the last authorized snapshot. During a rebuild, keep showing any retained snapshot that still passes current authorization; only return to catch-up if no safe snapshot remains. Withdraw a row, preview, or action target immediately if it no longer passes. Use the existing action pending state, confirmation, Undo, and conflict behavior. Import progress alone is not an action error. Do not suggest an action succeeded until its receipt commits.

In Settings › AI, reuse existing endpoint status and Routing notices. For an unsettled call, say “Model work paused while Accomplice checks an interrupted request.” Show the next check or “Checking…”, not an estimated completion time. On affected Routing rows, distinguish “N inputs are waiting for this endpoint to recover” from “N inputs stopped after requests whose billing couldn’t be confirmed. Changing the model or its request settings, or routing this task to a different model, lets Accomplice evaluate them again.” Show only applicable recovery choices. In Profiles, show “N inputs are held because earlier billing is unknown. Changing this profile’s model or request settings releases them for re-evaluation.” Do not imply that a rename, configuration check, or reconnection releases either stop. Refresh open AI Settings within two seconds of a committed transition. Use existing notices, text as well as color, and keyboard-accessible links; add no tokens or controls. No user action, including a profile save, runs inference on the action path.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/conversations/src/{conversations.ts,visibility/replay.ts,visibility/read-port.ts,schema/conversations.ts}` — stage replay and index current action scope.
- `packages/conversations/src/generated`, `packages/{views,attention,topics,lifecycle}/src`, `apps/service/src/{database-worker.ts,view-reads.ts,live,boot.ts}`, and Slack history intake — consume committed projection data, pace history acceptance, and drain bounded observer work.
- `apps/service/src/{ai-jobs.ts,ai-runtime.ts,ai-broker.ts,ai-recover-dead.ts,ai-writer.ts,schema/ai-recovery.ts}`, `packages/ai/src/{clients,schema.ts}`, and `packages/jobs/src` — classify transport outcomes, recover settlements, and own exact waits.
- `packages/contract/src/ai` and `apps/mac/src/{ai,live,connection}` — expose safe status and counts and preserve independent view loading.
- `apps/service/src/sources/{source-history-import.int.test.ts,history-process.test-support.mjs,sources.int.test.ts}`, `apps/service/src/database-client.int.test.ts`, `packages/conversations/src/conversations.test.ts`, `.github/workflows/ci.yml`, and the verification selector — share emitted fixtures, enforce CI routing, and make the grouping test deterministic.
- Store migrations and `context-agent/{wiki,decisions}` — migrate durable data and record changed storage, wait, and verification contracts with the build.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Boundaries and departures from #86

Keep the SQLite writer, committed reader, publication permit, job leases, and Keychain broker in ADRs 004, 005, 006, 009, and 011. Follow [job rules](../../context-agent/wiki/jobs.md), [model-work rules](../../context-agent/standards/model-work.md), and the existing identity, attention-scope, and grouping-proof decisions. Do not lengthen leases, relax read guards, change a prompt or recipe version, change grouping or action semantics, or replay old paid requests. Use fake Slack, remote providers, local models, and credentials only. No public job or fixture API. Migrate durable data; do not add a legacy Settings compatibility path.

Keep #86's staged replay, independent permission fence, early Browse milestone, and shared matrix. Replace the shipped import-long refresh hold with continuous promotion and bounded history acceptance. Resolve actions by exact scope, not global ledger equality. Separate read promotion from model admission. Structural observers follow finite committed cuts. Model observers keep today's ordering: they run after the import finishes, or once it is paused, blocked or cancelled, never on a per-page or timed cut while history is still arriving. Import ordering for model work beyond that belongs to #88. Replace inline own-reply replay with a durable live obligation. Keep existing rejection, invalid-output, and quota policy except for the explicit accounting changes below.

**Issue #87 catch-up exception for human review:** The issue allows a catch-up 409 only before the first promotion. This spec also permits it after a prior promotion if an upgrade or authority change leaves no safe serving generation for the current viewer and binding. Serving the old snapshot or acting on its scope in that state could leak withdrawn data or mutate the wrong owner. This exception is bounded to 30 wall-clock seconds on the upgrade/rebuild fixture, as defined below. It does not apply to ordinary import lag, a warm rebuild, or a format change alone. An ordinary upgrade from a coherent, still-authorized #86 checkpoint is **warm**: serve the existing indexed rows while converting in the background, with no bootstrap 409. Cold upgrade is reserved for a missing, unusable, or no-longer-authorized checkpoint when no safe retained snapshot can serve.

**Issue #87 accounting exception for human review:** “Failure while paused” is free if the pause stopped the send or there is independent proof that the provider could not bill. A request already sent before a pause can still be billed even if it fails after the pause. Keep its reservation if the outcome is ambiguous. This deliberately narrows the literal “any failure while paused” criterion to preserve the same issue's ambiguous-failure rule and prevent repeated spending on one basis.

#### Durable staged replay

A generation is a coherent viewer projection through a committed history sequence. The ledger head, action-ready frontier, and Browse serving marker are separate. Neither a generation nor an action certificate grants authorization.

| Logical storage | Keys and fields |
| --- | --- |
| Viewer head | `viewer` primary key; binding and authority revision; serving generation and sequence; action-ready frontier and reserved replay credits; active build ID. Only a fenced commit changes a frontier or pointer. |
| Build and cuts | `(viewer, buildId)` or `(viewer, cutId)`; base generation, binding and authority revision, fixed target sequence, phase, last completed sequence, operation sequence, substep and last stable key. Keep the historical authority cutoff separate from the scan cursor. Persist the oldest pending model cut's close deadline and each observer's progress. |
| Replay data | Versioned facts, memberships, placements, merge origins, ordered transitions and retirement cohorts. Use existing natural IDs under the staged version; index address, member, place, and proof references in both required directions. Retirement members use address, retirement sequence, and member. Never derive product IDs from the generation. |
| Operation parts and obligations | Immutable operation parts keyed by sequence, kind and stable part key. Index dirty scope, including old and new endpoints and place/proof invalidations, by viewer, reference and sequence. Key pending observer work by viewer, cut, consumer and address; keep transition IDs for structural consumers and exact fingerprints for model consumers. |

1. **Capture a cut.** Capture seeded topology, binding, authority and an eligible ledger sequence. For fresh import, start with the first committed history page containing permitted conversations with seeded topology. Appends beyond a cut become a suffix; they do not restart a build. A suffix starts from a saved basis. Reuse unchanged indexed data with bounded copy-on-write changes; readers never walk a chain proportional to earlier promotions. Full-prefix rebuilds page history by sequence from an empty basis or a valid compatible basis.
2. **Apply operations in order.** Preserve historical lineage under the authority appropriate to each transition and serving rows under current binding, access and support. When an eligibility change affects past projection, freeze that operation's authority cutoff, suspend the outer scan and replay the prefix in a nested durable phase. Compare indexed before/after sets by address, record retirements, then resume the outer scan. Do not replace distinct eligibility transitions with a final diff. If authority changes again, fence invalid staged work and restart only the invalid work from a valid basis. Immediate denial does not wait for replay.
3. **Split a single large operation.** Store ordered parts under one logical operation and commit marker. Convert legacy large deltas by streaming bounded slices of immutable ledger data outside the writer, checkpointing normalized parts; do not parse an arbitrary blob or read the whole prefix on the writer. Page member and proof edge discovery, component traversal, winner and placement reduction, merge-origin writes, and retirement membership independently. Keep provisional data private; complete the sequence only after all substeps. Use the existing birth/anchor ordering, merge winner, proof ownership, placement, and last authorized before-cohort rules. Page boundaries do not affect those decisions.
4. **Commit and yield.** Start at most 100 work records per step and stop starting work at 20 ms of writer-thread CPU. Subdivide indexed queries or writes that can overrun by themselves. Commit the unit, cursor and continuation together through `commitIfCurrent`. Check cancellation before bounded computation and before the next writer turn; check lease and build identity at commit. A handler that loses its lease stops resuming steps and cannot advance progress, publish, or enqueue a continuation.
5. **Promote and reclaim.** Stage Browse read indexes before a short, fenced pointer/marker flip. That transaction enqueues a bounded drain obligation, not a full observer sweep or one enqueue per row. Readers use one coherent generation. Checkpoint observer apply, acknowledgement and continuation together. Reclaim retired or abandoned staging in indexed pages once no pointer or reader needs it. Startup repairs missing continuations from committed cursors. Migration preserves the ledger, saved addresses, retirements and action receipts and builds new structures in pages. For a warm #86 upgrade, register the coherent existing `conversation_projection_generation` marker and indexed serving rows as the retained generation after checking the current binding and authority. Keep the indexed scope data needed for exact actions on covered rows; do not require conversion of the replay basis before using those indexes. Do not load the legacy checkpoint blob or run synchronous legacy replay to serve a read or action.

**Writer measurement.** The 50 ms ceiling is elapsed monotonic **wall time per turn**, from writer acquisition through transaction close and release, including synchronous callback, SQLite commit, rollback and GC while the writer is owned. Record queue/permit wait before acquisition separately; also record thread CPU and phase, sequence, subcursor, fixture counts and available GC/event-loop evidence. Apply the same limit to attributed rebuild, promotion, observer and cleanup turns, even when scheduled under a separate key. Run the marked 1,500-conversation large-operation case on the hosted Linux PR integration shard and repeat it in the scheduled matrix. Fail any hold over 50 ms; use CPU versus elapsed time and runtime evidence to diagnose overshoot, I/O, GC, or suspected host scheduling. Do not subtract suspected noise, average out maxima, retry an outlier, or change the threshold.

#### Read and action availability

**Permissions and loading.** Recheck source binding, place membership, deletion, support and publication fences at every read, action and dispatch boundary. Apply denial and withdrawal immediately, without waiting for generation promotion. Do not keep a cached row or reveal hidden merge evidence from a retained placement. Keep the existing Browse reader CPU guard (including the 25 ms snapshot guard), page only indexed placement data, and keep Settings and first run independent of replay. Preserve genuine storage and access errors.

| State | Required behavior in the fixture |
| --- | --- |
| Fresh import | Before the first safe snapshot, Browse returns `view_catching_up`. Within five wall-clock seconds of the first eligible committed history page, serve a permitted nonempty snapshot and leave bootstrap. |
| Warm upgrade or authority rebuild | This is the default for a coherent, still-authorized #86 checkpoint. Serve a coherent retained generation restricted by current authority. Browse loads within five seconds and an action with provably unchanged exact scope completes within five seconds while conversion or rebuild is held. Withdraw affected data immediately; a changed scope follows the existing conflict or not-found path. Do not return a global catch-up 409 while a safe serving generation remains. |
| Cold upgrade or authority rebuild | If no retained generation is safe for the current binding or authority, enter bootstrap under the explicit exception above. Browse returns `view_catching_up`; actions use their existing typed retryable catch-up response without a receipt. On the 1,500-conversation/10,000-message fixture, promote a new safe generation within 30 wall-clock seconds of storage readiness on upgrade or of the authority change commit on rebuild. Once promoted, exercise Browse and one valid action within five seconds each. |

The 30-second rebuild budget also applies to replacing a retained generation on the same fixture, measured at a stable authorized ledger cut. It is not an extension of the first-history-page deadline. Test a single concurrent invalidation and measure from the invalidating commit for the replacement build; do not restart the timer on ordinary appends. If current permissions allow no rows, return a safe empty view once bootstrapped or the genuine access error; nonempty is required when the seeded fixture has permitted rows. Do not serve old-binding content to meet a timer.

**Action scope and bounded lag.** `prepareActionScope` resolves the exact current viewer/address set, including Undo and batches, using the indexed action frontier and newer dirty markers. It never replays. Scope is current only after all relevant member, owner, predecessor, transfer, retirement and proof effects are covered. Check place/proof invalidations even before their reverse-index expansion finishes. If scope is covered, authorize and execute through the existing owner/receipt transaction even when Browse or model observers lag. If it is not covered, capture the required sequence and wait outside the writer and publication permit for the already reserved action-frontier checkpoint. Revalidate authority, any newer intersecting invalidation and the normal scope token at commit. Preserve idempotency; no invalid action writes a mutation or receipt. Do not wait for unrelated future history, and do not fall back to scanning the full gap between Browse and ledger head.

**Enforce the fallback bound at history acceptance.** After bootstrap, allow at most **one accepted history page ahead of the action frontier per viewer**, and at most **16 remaining bounded writer turns** of action-scope work across that gap, counted in actual reducer substeps, not history rows. Before accepting a page, stage it privately, enumerate its action-relevant dependencies through the indexes, and reserve credits against the current action root and binding. If the dependency closure cannot be certified to fit, finish preparing the action root in bounded steps *before* accepting the page, then commit the prepared root pointer with page acceptance. The same applies to oversized scope effects first encountered during planning. Private staging is not accepted history: it does not advance the public history checkpoint or expose messages. Fence handoff by page/checkpoint, predecessor root and authority revisions; if live changes invalidate preparation, restage or reuse the valid parts, never undercount the residual. Publish the action frontier and return credits in the same commit. Pause additional history acceptance when credits are full; provider fetches and staging cannot reserve unlimited accepted debt. Do not defer security invalidations: apply denial at once, keep certified unaffected scopes actionable, and use the warm/cold rebuild rules for changed authority. A dirty flag or a running rebuild is not by itself evidence of a real scope conflict.

Schedule the reserved frontier continuation without background debounce. While it has debt and an action waits, provide a writer turn at least every 125 ms in the busy fixture, including queue delay and hold, interleaving bounded read, intake and live work. Sixteen such turns give a two-second checkpoint allowance; reserve the remaining three seconds of the five-second end-to-end deadline for validation, any overlapping already-running bounded step, final commit and transport. A scope-ready fast path does not wait for the whole page. A deadline miss from ordinary backlog fails the fixture; it is not an acceptable catch-up 409. Instrument outstanding credits and turn spacing. Test the old unchanged target, the just-committed target, and a current-token action that must wait for the reserved frontier **at the maximum admitted debt** while the next history page is blocked on credits. Also exercise an oversized page that cannot be published ahead of its scope root. A scope token that actually became stale still conflicts without a receipt.

#### Observer and live-reply readiness

`prepareProjection` and `prepareActionScope` use indexed readiness and scope checks only. Generated capture, view reconciliation, read paths and `acceptedOwnReply` also cannot call synchronous replay. Add a regression that installs a throwing whole-replay spy or equivalent assertion at these production call boundaries, exercises each with replay behind, and checks that bounded refresh is the only path advancing the cursor.

Record ordered structural transitions for footprints, placement and retirement; coalesce model notifications by address and exact input basis. Sealing is for a **bounded committed replay cut**, not for completion of a Slack import. In the transaction accepting eligible history, the replay owner records pending cut work and gives the oldest pending cut a non-sliding two-second close deadline. Close earlier when its bounded collection capacity is reached, import is paused, blocked or cancelled, or there is no next page ready. **The deadline and capacity closes release structural consumers only.** A cut releases model consumers (generated summary and properties, evidence, asks, attention, topic assignment) only when it closes because the import finished, paused, blocked or was cancelled, or when no import is running. While history is still arriving, their obligations carry forward to the next cut without a dispatch, so an import makes no model call for a state that a later page replaces. Pin the last eligible committed sequence at closure. The cut seals only after its ordered work and indexed change reduction through that sequence commit; no per-page call or half-applied operation is eligible. Committed corrections to the same scope already known at admission supersede its candidate; carry the obligation to the next covering cut rather than dispatch a stale basis. Future, not-yet-committed input opens a later cut. It does not prevent the earlier cut from closing.

`conversations.refresh` owns the persisted cut deadline and continuation, restores missing work on startup, and wakes/enqueues its bounded observer drain in the seal commit. Replace observer and seed waits that use `history-finished` only as a proxy for safe projection, including generated and background attention/asks readiness, with this cut/checkpoint signal, under the model-consumer release rule above. The change for model work is the wake owner, not the timing: a model wait is now owned by the cut that will release it, so a paused, blocked or cancelled import releases or retires it instead of leaving it parked. Keep each recipe's actual required evidence, route and access guards. A history page waiting for access cannot hold already committed *permitted* scopes. Revoked scopes withdraw and retire pending work; cancellation closes the committed cut and discards unaccepted pages. An explicit coverage gap keeps the existing barrier for jobs it covers: its durable gap owner supplies the wake on barrier commit or retires the obligation on access/binding loss. An unrelated ready scope does not wait on that gap; if the existing barrier applies to a whole source, do not bypass it for that source. No observer waits on a generic import-complete flag with no owner. Use the normal wait watermark for seal-before-park races.

On an accepted live own reply, atomically record its message ID and required sequence. Prioritize exact scope readiness and release that one live obligation without waiting for a bulk cut or import completion; recheck currently committed input and explicit-gap/access guards before dispatch. No whole replay in the message transaction. A fake provider must see zero calls while history pages are still being accepted (the live own reply excepted), zero for unchanged final fingerprints, and the expected calls only for final eligible changes. Include an import that never emits `history-finished`: hold a later history page waiting for access so the import is blocked, let the committed eligible cut release its model work and drain, then cancel a separate run without publishing staged pages. Also inject revocation and a true gap: prove immediate withdrawal, only the exact gap wait while the barrier is held, and one matching wake or terminal retirement. A merely held import must produce neither repeated claims nor orphaned model waits.

**Stop and recovery.** On SIGTERM stop admission, cancel pending waits and provider work, finish or roll back at most the current bounded replay turn and release the data lock within five wall-clock seconds without SIGKILL. Test a large suffix and an eligibility rebuild, including interruption inside an operation. Reacquire the lock, verify restart uses the committed subcursor, and compare final row IDs, merge origins, placement, retirement, split/merge results and permission withdrawal against the pre-change reducer as a test oracle only.

#### Shared emitted-service import harness

Extend the existing 12-place emitted history fixture using the actual service, worker, SQLite file, authenticated transport and client read path. Isolate fresh data per mode and use a reproducible seed with at least 1,500 conversations and 10,000 messages. Include threads, an own reply, a real gap, revoked membership, topic candidates, merge/split, projection rebuild, and restart. **Ready** supplies usable fake language and embedding results. **No model** verifies formal fallback and no configured-model dispatch. **Reject then recover** parks on a failing fake endpoint, observes its scheduled probe and then supplies usable inference on the matching operation. No external egress. Drive the jobs and provider clock virtually, processing due work before advancing it. Measure client latency, writer hold and shutdown with monotonic wall time.

Reuse exact equality between sealed worker registrations and the machine-parseable inventory in `jobs.md`; also require equality with the executable scenario manifest. For each type declare its real trigger, mode or side scenario, expected disposition/wake and claim allowance. Execute every type, including timing/maintenance, missing-original, upgrade, embedding rebuild/cleanup/withdraw, probes and fixture registrations. A no-op with absent prerequisites does not count. Use private test composition for fixture types, never a debug API. Assert expected alternative disposition or non-admission in other modes. Keep #86's standalone 1,000-key outage and five-rejection escalation tests, and the focused two 100-job freshness cases and isolated provider/invalid-output cases.

- **Claims:** Count by canonical logical key, trigger or due occurrence, and checkpoint/wake epoch. Allow one per non-paged trigger or expected page/substep; allow at most one final empty page per scan and one recheck per genuine matching dependency transition. Derive the bounds from declared fixture cardinalities and configured batch sizes, including large operations. Declare injected retries and scheduled deadlines up front. Fail unchanged checkpoint or readiness churn and report the first key, phase and epoch.
- **Drain and quiet:** Freeze inputs after the latest eligible trigger or recovery. Runnable reactive work drains within 120 virtual seconds. Then observe zero claims for 60 virtual seconds with no declared deadline due. While rejection continues, only scheduled probes and declared clock work can claim after parking. In the recovered fixture, require zero model waits without a verifiable next wake; terminal outcomes are not parked jobs. Exercise intentional legacy holds separately or release them by the matching edit before the final audit. Verify zero outage-attributed dead jobs and no extra calls on unchanged inputs. For the never-finished import, apply the same drain and quiet rule to eligible work and separately verify the owning dependency of each remaining explicit gap wait.
- **Interactive checks:** Before bootstrap, start cold Browse and measure from the first eligible page commit. After bootstrap, use at least five distinct busy checkpoints per mode, including early and late page acceptance and maximum action debt. Hold the import open without holding a SQLite transaction. At each checkpoint, cold and existing-client Browse load within five seconds, Settings and first run within two seconds, and valid actions within five seconds. Zero `storage_unavailable`; catch-up, cached empty data and a health ping do not count as loaded Browse. At the same scale, test a normal warm upgrade from a populated #86 checkpoint of the same binding, holding conversion and requiring Browse and an unchanged-scope action within five seconds with no catch-up 409. Test a warm rebuild that retains unaffected rows after revocation, and cold upgrade/rebuild cases with no safe snapshot. For cold rebuild after a prior promotion, verify old data is withheld, the catch-up response records no action receipt, and the 30-second promotion ends catch-up. Keep `browse and setup stay usable during a held history import page` on Linux PR runners with its original timeout and no retry.

**Grouping test verdict.** The reported two-row shape is consistent with a queue coalescing race in the test, not a second judgment. `Jobs.finalize` can mark the claimed row done as `coalesced` and park the same-key successor with zero claims. Replace the historical row count and stable row-ID assertions with canonical pair key and input revision, park disposition, claims, dispatches and effects. Use barriers and an injected clock to force park-first and concurrent-successor schedules. Require one parked obligation, zero extra claims or calls after an unrelated wake, and one new claim, wire dispatch and effect after the matching wake. Verify the exact `coalesced` outcome where applicable. If this test exposes another key, an extra same-basis claim, or a duplicate call/effect rather than the reported coalescing shape, fix that producer race, not grouping selection or identity.

**CI placement, cost, and build stages.** The new harness does not exist at the authoring baseline; its added seconds on CI are **unmeasured**, not zero. The documented owner-Mac sample for the old fixture is 61.1 s for two paths, including 22.7 s uninterrupted; that is not a Linux sample or a measurement of the new matrix. Allocate at most **+30 s on the selected hosted Linux PR integration shard** for the new harness slice, reusing emitted artifacts and replacing overlap. Include early Browse, the held-page read regression, Settings/first run, maximum-debt action, and the wall-hold case with at least 1,500 conversations and 10,000 messages in the shared slice. Budget **+0 s of new matrix execution** on static/browser, other integration shards, native and packaging checks; measure any separate focused-test changes there. Run the full three-mode matrix and its side scenarios on scheduled and explicitly requested Linux runs. Neither new hosted load slice runs in ordinary owner-Mac `pnpm verify` (**+0 s of new harness execution** there). Keep all existing Mac checks, including existing history tests, and the new focused portable regressions. Do not claim that the owner's measured 13.6-minute baseline is now below ten minutes.

Land replay with its focused regressions, then the fixture controls, parity, ready/no-model settling and Linux interactive slice. Before the stall fixes, the rejecting/recovering scenario can collect diagnostics and show its first pause, but recovered-mode claim/drain/quiet/wait assertions are pending and the full scheduled job is not enabled. After all stall fixes, enable those assertions and the full scheduled matrix together. Do not suppress failures or leave an expected-failure exception in the final suite.

Before accepting the build, record baseline and candidate seconds per check on matched hosted runner/cache conditions, including all four shards and nightly per-mode, side-scenario and total seconds. Compare five non-packaging PR runs using verifier timings and Actions elapsed steps on the required critical path. Both limits must pass: the PR slice adds at most 30 s and end-to-end required checks stay under 600 s. If either limit fails, remove duplicated setup or move only optional non-interactive cases out of PRs and remeasure. **If the required slice alone still adds more than 30 s, the build is blocked on verification even if the shard and end-to-end path have time left.** Do not borrow headroom, shrink the fixture, remove a required check, add retries, or extend timeouts. A baseline already at or above 600 s also blocks acceptance. Record the exceeded limit and measured breakdown instead of declaring the build verified. Record observed seconds per check and Mac selection evidence in `context-agent/wiki/commands.md`.

#### Model-work stalls

**1. Kept reservations and silent input stops.** Preserve documented pre-inference HTTP statuses in `knownFree`; add typed transport proof for DNS failure, refused connection, or TLS failure before sending inference bytes. A paused admission denial never reserves spend; if already reserved but proven unsent or unbillable, release exactly once. A sent sibling that times out after a pause is still ambiguous. Keep reservations for 5xx, unclassified disconnects/timeouts, and indeterminate sends. No error-text billing heuristic and no erasing usage.

On the second ambiguous reservation for an exact input basis, persist `ambiguous-budget`, scoped to binding, operation and current basis, and a wait owned by the matching endpoint recovery. A usable matching probe after the stop grants one further call through an indexed, paged wake, without resetting the two-call budget. Consume that allowance on admission; restore it only with proof of no send or no charge. If that call is ambiguous, record a terminal stop rather than leaving a job parked. No restart, reconnect, subsequent healthy probe, rename, or unchanged enqueue grants more on that same basis. Keep separate limits for refusal, truncation, schema errors and request rejections. Migrate exhausted rows with no reason conservatively using available outcome evidence; do not infer old calls were free. Every `ai-failed-input` park has a recorded reason and an explicit wake owner; a terminal stop without a wake is not a parked job.

Retain an indexed re-evaluation marker for a terminal ambiguous stop. A new relevant input or a material model/request-settings or routing change that produces a different effective request basis permits normal evaluation of that new basis. On such a committed edit, the route owner pages affected markers and enqueues current work through its producer, not the old saved payload. Preserve all original spend and the consumed bit for the old basis, including if the owner switches back to it. Do not re-evaluate completed unrelated inputs or release a stop on a revision-only change that yields the same effective request. Recheck access, current owner, fingerprint and route before dispatch. Test two definitely unsent offline periods on the same input; paused denial versus a pre-pause sent sibling settling late; two ambiguous failures and one matching recovery attempt; ambiguous recovery exhaustion through later restarts and probes; and a cosmetic edit, real edit, and switch back. Assert wire counts, reservations, Settings counts/copy, scoped re-evaluation, and zero calls inside the edit action.

**2. Settlement failure leaves an in-memory gate.** Before wire dispatch persist an intent keyed by call ID with basis/usage reference, binding, operation, admission generation and a deadline no earlier than the cancellation horizon. Index unresolved intents by binding/deadline. Normal idempotent settlement resolves the intent with usage, budget and runtime changes in one transaction. On settlement rollback, fail closed for that binding and schedule a writer recheck independent of parked jobs. Retry settlement, not inference. The committed intent is the restart fallback; if the result cannot be recovered by its deadline, mark it indeterminate, retain the reservation, and commit a `settlement-unconfirmed` pause with the existing single-flight probe. A probe cannot wait on its own gate. Verified settlement or matching probe owns the wake. Stale bindings cannot change readiness. While writes are temporarily unavailable, a successful Settings read reports the binding's scheduled recheck, not `ready`; if the read cannot reach storage, preserve the genuine storage error. Back off and use existing supervision for unrecoverable storage. Fault-inject settlement and wake-write rollback; restore writes without restart and require visible pause/recheck, no repeated parked claims or duplicate wire call, and resumed work. Also test restart on a durable intent, an obsolete binding and a late result.

**3. Rejection-streak headroom misses some outcomes.** Keep the destination cap and five-distinct-rejection escalation. Replace the streak guard's endpoint-pause wait with a binding- and operation-fenced wait owned by the specific admitted call occupying headroom. Record it before parking and retire/wake it whenever that admission leaves the in-flight set, including usable, non-growing, invalid, obsolete, cancelled, crash and rejected outcomes. Run release on early settlement returns; recover it with the durable intent recheck if the finalizer cannot commit. A woken job encountering escalation parks on the real endpoint probe. Use the claim watermark for wake-before-park. Test each outcome under a full guard, crash recovery and the race; require one matching recheck, no premature dispatch, no unrelated wake and unchanged escalation behavior.

**4. Unknown legacy billing has no Settings signal.** Index effective legacy holds by logical key, task and profile revision using the dispatch uncertainty predicate, not the count of usage rows or dead jobs. Backfill in bounded pages from #86 audit and usage evidence without re-driving stored payloads. Deduplicate active held keys; exclude retired, superseded and released work. A committed effective revision change releases only matching holds through a paged wake. Unrelated edits, provider recovery, and cosmetic changes do not. Recheck current access, route and basis on admission. Test duplicate historical rows, multiple routes, restart, unrelated edit and matching profile edit; verify the exact count, copy, scoped release and zero inference on the Settings path.

**Read contracts.** Keep authenticated endpoint, route, readiness and profile GET methods and existing errors. Extend the nullable runtime summary with `settlement-unconfirmed` and its paused/checking state and next check. Add nonnegative per-task counts for ambiguous inputs waiting for a recovery allowance and terminal exhausted inputs to route/readiness responses, and a deduplicated nonnegative legacy count per current profile revision to profile reads. Read indexed counts or committed counters, not the usage ledger or a provider/Keychain request. Expose no keys, call IDs, raw provider errors or credentials. Preserve server-side validation and action receipts.

#### Observability and alternatives

Report replay phase, subcursor, action debt, turn spacing, permission fence, CPU, hold and wait separately, plus safe model stop reasons, settlement and wake outcomes. Give the harness enough private phase and timing evidence to reproduce a failure without logging Slack content, prompts, credentials or provider text. Longer leases would leave readers blocked. Inline replay would move the stall onto the user path. A whole-import gate with no owner strands permitted work, so the gate stays but gains an owner that releases it on pause, block or cancel; per-page or timed dispatch buys temporary answers. Resetting spend on every recovery makes outages an unbounded retry mechanism. Keep finite cuts, bounded writer turns and one-use recovery; use the fixture gates, not weaker thresholds, to expose inadequate margins.

## Delivered and deferred

This spec was written as one build. The owner closed it after the first part and moved the rest to follow-up issues. The sections above still describe the full design.

**Delivered in #87:**

- Durable staged replay with bounded writer turns, shutdown inside a replay turn and checkpoint resume.
- Safe serving generations during cold upgrade and authority rebuild at 1,500 conversations and 10,000 messages.
- The model-work stall fixes.
- The deterministic grouping pair regression.

**Deferred:**

- Action-scope debt reservation, the prepared action root, the 125 ms turn guarantee and full observer-cut coverage: #90.
- The three-mode import harness, the inventory parity and settling audit, and the warm-upgrade Browse test: #91.
- The Linux PR slice, the scheduled matrix and the hosted timing evidence: #92.

**Accepted behavior changes:**

- A conversation read caught during the regroup after an access revoke returns 404 for under 250 ms, then serves the regrouped row.
- A source identity change sends `snapshot-required` on the topic stream, as access loss and disconnect already do.

## Task list

*(Added by task decomposition stage)*

Planning and review order only; this list does not authorize implementation.

- [ ] **Story: Bound replay and keep imports interactive**
  - [ ] **Task: Add replay storage and upgrade cursors**
    - **Description**: Add viewer frontiers, normalized operation parts, versioned indexes and restart cursors; retain historical addresses and receipts.
    - **Acceptance criteria**:
      - [ ] Upgrade and restart resume paged normalization and replay without whole-history writer work or exposing staged generations.
    - **Dependencies**: None
  - [ ] **Task: Split ordered replay and fence promotion**
    - **Description**: Page the prefix, checkpoint large operations and observer records, and publish by fenced pointer flip.
    - **Acceptance criteria**:
      - [ ] Oracle tests match IDs, origins, placement and retirement across merge, split, restart and permission loss; stale leases stop before further work.
      - [ ] The 1,500-conversation writer test checks every attributed wall-time hold against 50 ms and reports separate CPU and wait evidence.
    - **Dependencies**: Task: Add replay storage and upgrade cursors
  - [ ] **Task: Serve safe generations during bootstrap and rebuild**
    - **Description**: Keep a coherent authorized #86 checkpoint serving during ordinary upgrade; use cold bootstrap only when no retained generation is safe.
    - **Acceptance criteria**:
      - [ ] Fresh Browse bootstrap meets five seconds from the first eligible history page. An ordinary same-binding #86 upgrade serves Browse and an unchanged-scope action within five seconds without catch-up while conversion is held.
      - [ ] An authority change with no safe retained generation permits catch-up after prior promotion without a receipt or any old-binding data; cold upgrade/rebuild promotes within the specified 30 seconds. Permission withdrawals are immediate in every state.
    - **Dependencies**: Task: Split ordered replay and fence promotion
  - [ ] **Task: Reserve action scope before accepting history debt**
    - **Description**: Add indexed exact-scope checks, page credits, pre-staged action roots and the priority frontier continuation.
    - **Acceptance criteria**:
      - [ ] At maximum admitted debt, a current-scope action completes within five seconds with no inline replay or inference; an oversized page cannot commit ahead of its prepared root.
      - [ ] Warm-rebuild unaffected actions work; real stale scope, withdrawal, Undo and duplicate receipts keep existing semantics without incorrect mutations.
    - **Dependencies**: Task: Serve safe generations during bootstrap and rebuild
  - [ ] **Task: Seal finite observer cuts and admit live replies**
    - **Description**: Add the durable cut deadline and wake owner, remove completion-only projection gates, and resolve own-reply scope through bounded work.
    - **Acceptance criteria**:
      - [ ] Backlogged tests prove `prepareProjection`, `prepareActionScope`, generated capture, view reconciliation, reads and `acceptedOwnReply` cannot run synchronous whole replay.
      - [ ] Fake calls are zero while history pages are still being accepted, apart from the live own reply, and exclude unchanged states; eligible committed work drains once an import that never finishes is blocked or cancelled, while gap and withdrawal fences hold.
    - **Dependencies**: Task: Reserve action scope before accepting history debt
  - [ ] **Task: Verify shutdown and checkpoint resume**
    - **Description**: Send SIGTERM during suffix and prefix-rebuild substeps in the emitted service and reopen the same database.
    - **Acceptance criteria**:
      - [ ] The lock releases within five seconds without SIGKILL; restart resumes the committed subcursor without duplicate effects.
    - **Dependencies**: Task: Seal finite observer cuts and admit live replies
- [ ] **Story: Establish the shared harness and PR slice**
  - [ ] **Task: Build fixture modes and readiness scenarios**
    - **Description**: Extend the emitted fixture with fake transports, provider states, deterministic clocks, busy barriers and side scenarios.
    - **Acceptance criteria**:
      - [ ] Each mode uses 12 places, at least 1,500 conversations and 10,000 messages, no external egress, and at least five busy checkpoints including maximum debt.
      - [ ] Read/action, upgrade/rebuild and never-finished import scenarios enforce their stated bounds without `storage_unavailable`; the rejecting scenario can observe its pause and probe.
    - **Dependencies**: Task: Verify shutdown and checkpoint resume
  - [ ] **Task: Prove inventory coverage and stage settling assertions**
    - **Description**: Match exact registrations to inventory and executable scenarios and count claims by logical key and progress.
    - **Acceptance criteria**:
      - [ ] Missing execution coverage or an unchanged checkpoint claim fails. Ready and no-model scenarios enforce the 120-second drain and 60-second quiet window.
      - [ ] Recovered-mode claim, drain, quiet and wait assertions are ready but gated until the stall fixes. Existing parity, outage and escalation tests stay green.
    - **Dependencies**: Task: Build fixture modes and readiness scenarios
  - [ ] **Task: Make the grouping pair regression deterministic**
    - **Description**: Force both park/coalesce schedules and assert canonical key, revision, claims and effect.
    - **Acceptance criteria**:
      - [ ] An unrelated wake does not claim or dispatch; the matching wake yields one dispatch and one effect. Any actual unchanged duplicate found by the test is fixed at its producer.
    - **Dependencies**: Task: Prove inventory coverage and stage settling assertions
  - [ ] **Task: Route the Linux PR slice**
    - **Description**: Run the interactive shared slice and focused writer-hold test on the selected Linux shard and exclude new hosted load runs from ordinary Mac verification.
    - **Acceptance criteria**:
      - [ ] The held-page Browse and setup test keeps its existing timeout and has no retry; hosted timings and Mac selection are visible. The full scheduled matrix remains disabled until the final recovery task.
    - **Dependencies**: Task: Make the grouping pair regression deterministic
- [ ] **Story: Recover model work and explain stops**
  - [ ] **Task: Classify unsent calls and implement recovery allowances**
    - **Description**: Carry typed no-send evidence, migrate stop records and add the one-use probe allowance and material-edit re-evaluation path.
    - **Acceptance criteria**:
      - [ ] Two unsent offline periods, paused admission and a late ambiguous sent sibling produce the specified distinct outcomes.
      - [ ] Matching recovery permits one further call. A material edit re-evaluates only the affected new basis; cosmetic edits and switching back do not reset old spend.
    - **Dependencies**: Task: Route the Linux PR slice
  - [ ] **Task: Recover unsettled calls without restarting**
    - **Description**: Persist intents and recheck failed settlements without retrying the provider call.
    - **Acceptance criteria**:
      - [ ] Injected rollback yields a visible pause or recheck and automatic recovery with no duplicate dispatch. Restart, lease and binding races preserve settlement fences.
    - **Dependencies**: Task: Classify unsent calls and implement recovery allowances
  - [ ] **Task: Wake rejection-headroom waits on every settlement**
    - **Description**: Tie the headroom wait to a specific admitted call and retire it through finalizer and recovery paths.
    - **Acceptance criteria**:
      - [ ] Invalid, obsolete, cancelled and crashed calls each wake the matching waiter, including wake-before-park; escalation and unrelated waits are unchanged.
    - **Dependencies**: Task: Recover unsettled calls without restarting
  - [ ] **Task: Show runtime stops and legacy holds in Settings**
    - **Description**: Backfill indexed legacy holds, expose safe counts and runtime reasons, and add recovery copy using existing notices.
    - **Acceptance criteria**:
      - [ ] Counts deduplicate old rows and update after matching edits; copy distinguishes waiting, terminal ambiguous, and legacy states. Settings reads and saves make zero inference calls.
    - **Dependencies**: Task: Wake rejection-headroom waits on every settlement
  - [ ] **Task: Enable full recovery matrix and record CI cost**
    - **Description**: Enable all recovered-mode assertions and scheduled runs together, compare hosted timings, and update durable agent docs with the build.
    - **Acceptance criteria**:
      - [ ] All three modes and side scenarios pass claim, latency, drain and quiet bounds; recovered mode ends with zero unscheduled model waits.
      - [ ] Record measured added seconds per check, nightly costs, and Mac selection. The required PR slice adds at most 30 seconds and the critical path stays under 600 seconds. If either limit is still exceeded after removing overlap and optional work, report verification blocked; do not accept a slower or smaller required slice.
      - [ ] Update `jobs.md`, code map, commands and relevant decisions; run `pnpm verify` and report actual outcomes and any unrun groups with reasons.
    - **Dependencies**: Task: Show runtime stops and legacy holds in Settings; Task: Route the Linux PR slice
