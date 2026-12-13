---
created: 2026-12-13
last_updated: 2026-12-13
status: approved
issue: 100
specced_by: autocatalyst
---
# Enhancement: Keep Browse available through rebuild publication

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) gives Browse an authorized view directory and ordered snapshots that can resume live updates. This enhancement closes the final-publication gap left by [bounded conversation prefix rebuilds](enhancement-bound-conversation-prefix-rebuild.md) (#94, PR #101), while preserving [bounded populated view reads](enhancement-bound-populated-view-reads.md) (#99, PR #102) and the [grouped-view contract](feature-grouped-views-pins-and-triage.md).

## What

Browse keeps answering directory and built-in snapshot requests while a conversation prefix rebuild publishes. When the views start settled and access stays valid, each read returns a complete, authorized result from before or after publication, with counts that agree with its contents. Publication alone does not make Browse unavailable or require the user to retry.

## Why

The final rebuild commit can publish new conversations before the next job updates saved view placements. Browse correctly refuses to mix those states, but a user opening a view at that moment can be left waiting even though the service is reachable. Issue #100 reports three local directory failures during #94 development. The shipped overlap test avoids the gap by pausing publication, so it does not establish the duration on current main, the Linux result, or what the Mac app shows.

## User stories

- A Browse user can open the directory or a settled view as a rebuild finishes without a publication-only interruption.
- A user following a live view can resume from an acknowledged checkpoint or recover through the existing snapshot flow without missing the rebuild or seeing a withdrawn item reappear.
- A user who reopens Browse after a restart can get a coherent view once the service is ready, without depending on data held in memory by the previous process.

## Design changes

*(Added by design specs stage — delta on Live views.)*

No new screen, status, banner, retry action, or styling. A healthy request at the handoff loads the view as it does before the rebuild. If live replay cannot safely apply the transition, the app still holds content back and reconciles a replacement snapshot before showing it. Keep the existing loading, error, and access-loss behavior. Settings stays reachable under the current rules.

## Technical changes

### Affected files

- `packages/conversations/src/conversations.ts` — identify a successful terminal prefix step to the view writer without changing replay phases, identities, or suffix/import policy.
- `apps/service/src/view-writer.ts` and `packages/views/src/projection.ts` — settle built-in projections in the terminal transaction using existing owner ports and reconciliation rules.
- `apps/service/src/sources/source-prefix-rebuild.int.test.ts`, its emitted-service launcher, and private worker trace/fixture wiring — prove the base gap, publication overlap, access races, and restart over normal HTTP and SSE. Remove the old final-publication pause and remove its dedicated command and hook if unused elsewhere.
- `apps/mac/src/app.test.tsx` and colocated live/SDK tests as needed — verify existing behavior with the exact error response; no production client change is planned.
- `context-agent/wiki/live-stream.md`, `context-agent/wiki/code-map.md`, and `context-agent/decisions/` — record the accepted publication boundary and how to reproduce the proof, including the unchanged-main Catch up expectations.

### Changes

#### Current behavior and scope

The final `conversations.refresh` transaction writes conversation rows, advances the replay basis, and runs projection observers. `attachConversationViews` records invalidations and queues `views.reconcile`; a later transaction applies membership and settles the built-ins. `viewSettled` requires the views to be ready and their input and applied revisions to match. Built-in REST checks that readiness through `attention-live.ts` and the bounded reader in `live/transport.ts`.

On this base, a readiness refusal can log `directory_unsafe_projection` for the directory or `snapshot_unsafe_projection` for Catch up. Both map to 503 `storage_unavailable` with `publication_unavailable` at the service boundary. The issue's log does not establish the exact directory diagnostic on this SHA. `local-all` has a separate not-ready `view_catching_up` branch; record it separately if probed. Distinguish readiness refusal from #99's `directory_work_budget_exceeded` and `snapshot_work_budget_exceeded`, permit or storage failures, and `view_read_invalidated`. The last diagnostic means a read lost its admission fence or grouping-date basis and exhausted its two allowed restarts after the initial attempt. The public 503 alone cannot distinguish these causes.

Change only the handoff at successful final publication of the stepped prefix rebuild. Keep authenticated `GET /v1/views` and `GET /v1/views/:viewId/snapshot`, including the embedded directory and groups where configured. The required through-publication proof covers the full fixture directory and the existing `local-catch-up` snapshot, which starts with one row, plus a grouped snapshot case. Keep `GET /v1/settings` in the timed overlap test and retain #99's populated All coverage. Do not promise 200 during unrelated startup, import catch-up, storage failure, independently unsettled inputs, or permission uncertainty. Ordinary suffix refresh, the first import prefix, attach-time seeding, unrelated providers, stale joins (#98), and import actions (#96) are out of scope.

#### Decision for review: publish conversations and views together

Reuse the existing writer transaction, view tables, and change log. Do not serve stored old response bytes, add a serving generation or migration, bypass readiness, or change REST or SSE admission limits. The smallest candidate runs existing writer reconciliation at successful terminal publication and leaves the ordinary jobs path alone. Its fit within the writer limit is unproven. Before changing production code, use the baseline procedure below to estimate the available writer time on each platform.

1. Qualify the inline path by the step's successful publish result, not its phase tag alone. Keep the lease, binding, source permission, log/head, and replay-basis checks. Progress, retry, discard, and early import steps do not run inline settlement. For the healthy path, the views start settled. If independent work already left them dirty, let ordinary reconciliation handle that work and reprepare against the new basis. Do not clear pending work, call it settled prematurely, or defer a separately committed access invalidation.
2. Within the lease-checked publish callback, apply the conversation diff and collect the existing observer obligations. Drain transaction-local view invalidations, including pending reference/group and access work that would normally flush before commit. Apply existing membership, order, unread, grouping, withdrawal, and edit-script rules against the post-write owner ports. Keep the work inside the lease-checked callback, not in a late hook beyond the lease check. Account for invalidations produced during reconciliation, including grouped rule materialization, or roll back. Consumed hooks cannot dirty the views again. Mark a revision applied only after its work completes. A leftover duplicate job must recheck the inputs and exit without dirtying the views, replaying the transition, or advancing the read fence for already-applied work. Preserve later independent obligations.
3. Commit the replay checkpoint, placements, applied state, and identifier-only live obligations together. If settlement fails, roll back the entire terminal publication and use existing fenced recovery or retry. Verify that failure cannot advance the checkpoint or cause an unbounded retry loop. Keep withdrawal and resnapshot obligations even when the new projection is settled; do not turn an access invalidation into an ordinary move or leave.

Measure the candidate's full reservation, including existing observers, view evaluation and writes, log writes, and commit. A full scan, regrouping, or per-row updates may not fit. A narrow optimization can reuse the existing changed, retired, reshaped, and dirty refs and batch changed placements, but only if the current definition, grouping inputs, reference names, and access obligations justify leaving other placements alone. Compare the result with normal reconciliation on the same final inputs. If correct settlement cannot fit within the existing bounds, return the measured tradeoff to spec review. Do not loosen a budget, shrink the fixture, preserve the gap as a fallback, or introduce staging or a serving-generation mechanism under this spec.

#### Authorization, bodies, markers, and restart

- **Admission.** Preserve peer and bearer checks, current source and place visibility, property support checks, and #99's committed read fence: database ID, log head, private read revision, readiness/import basis, and grouping date. Recheck under the permit before sending bytes. On invalidation, discard proofs and encoded bytes and use the existing restart limit. A restart that yields a coherent 200 is expected for a read that crosses the terminal commit. A `view_read_invalidated` 503 caused by this handoff or its duplicate work fails the healthy acceptance test; it is not an allowed substitute for the old readiness 503. Keep the existing fail-closed response when a separate revocation, access uncertainty, or unrelated input churn prevents safe admission. A response admitted after revocation commits cannot expose the denied row, fields, group occurrence or label, or counts derived from it. Do not extend #94's prepublication stale-join exception past publication or use it to serve revoked content.
- **Coherence.** Every 200 must decode against the existing schema. Check ordered, distinct rows, total and unread counts, and the selected entry in the embedded directory against the same committed state. Group counts match occurrences; an item in several groups counts once in the view total. Empty settled views remain valid. Never attach newer counts or a newer marker to an older body. A separate directory request can see a later commit than a snapshot.
- **Exact fixture expectations.** For the unchanged, non-revocation fixture, the All total is exactly **1,500 before** the terminal commit and **1,501 at and after** that commit. Assert it in both `/v1/views` and the snapshot's embedded directory. For `local-catch-up`, retain the exact one-row prepublication check and pin that item's ref. Derive the exact postpublication count and ordered refs independently from unchanged main after ordinary reconciliation, as specified below. The witness edit can contribute to `lastActivityAt` and pass the fixture's `after (at - 1)` filter, so neither a postpublication count of one nor unchanged membership is assumed. For each admitted state, assert the pinned Catch up count in the snapshot and its corresponding directory entries, and the pinned ordered refs in the snapshot. Do not change the fixture, filter, or edit time to preserve the one-row expectation.
- **Classify each response.** Compare the snapshot marker with the traced committed terminal log head. For the markerless directory, correlate the particular response with fixture-only final admission evidence under the permit and compare that head with the terminal commit. Classify the attempt that supplied the response, not its request start, response arrival, or a subsequent database read. Missing classification fails the proof. Do not accept either count or either set of refs without proving which state the response represents. In grouped or revocation variants, use independently specified expectations for that variant.
- **Live resume.** Keep the existing database-ID and committed-log-position marker. A fresh snapshot's marker describes its body; a stream started there must not replay the publication twice and must apply a later authorized change. An existing stream or reconnect from an older acknowledged marker either applies the transition to the same result as a fresh snapshot or takes the existing `snapshot-required` path. An applicable `views.fenced` or unsafe/over-budget replay still requires resnapshot. Deliver withdrawals first where required, including off-view refs, and apply them immediately; neither they nor heartbeats advance the saved checkpoint. Only acknowledged `caught-up` advances it. Test safe replay and resnapshot recovery separately.
- **Restart.** Stop before the terminal commit to prove the previous projection and valid rebuild checkpoint survive. Stop after that commit but before a queued view job can repair anything to prove the persisted conversation and view projections already agree. Restart on the same database, keep ordinary startup readiness checks, and verify the first settled HTTP result and resume from a saved marker. Recovery can use existing resnapshot rules; it must not duplicate final publication, restore a revoked ref, or depend on memory from the old process. There is no new promise of immediate 200 on cold startup.

#### Evidence and verification

**Measure unchanged main before modifying production code.** The checked-out base and `origin/main` were both `f278c01c8c081c4dcfa71770d1f964abf36f8f24` at authoring. Use #94's emitted-service seed: 1,500 initial conversation rows, exactly 10,507 generated messages, settled built-ins, and the existing synthetic witness edit that splits a merged row. Use temporary isolated roots, fixture credentials, real clocks, and normal authenticated loopback HTTP. No live Accomplice, owner database, model calls, or real Slack data or traffic. Use a shared monotonic clock domain or record a verified mapping between trace producers.

- **Pin the Catch up expectation.** On unchanged main, capture a successful settled `local-catch-up` snapshot before triggering the rebuild and another after the traced terminal commit and its ordinary `views.reconcile` have settled the views. Record both exact counts and ordered refs, along with the snapshot markers and matching directory totals. Use the same seed for the comparison; if synthetic refs vary by run, pin the expected members by stable seed keys and resolve those keys independently of the candidate's REST bodies and saved view membership. Record the observed base values in the spec's verification evidence and pin them in the regression test before modifying production behavior. Confirm repeatability on macOS and Ubuntu. If the settled baseline cannot be established or differs across runs, report it rather than guessing, changing the fixture, or using the candidate response as its own expected result. The candidate's first postpublication response must already match the post-reconcile baseline without waiting for a deferred job.
- **Natural window.** Run at least three fresh fixtures per platform on macOS and Ubuntu Linux without either test pause. Correlate the committed terminal publish, the first reconcile commit that actually settles the views, and individual HTTP admissions or refusals. Report the publish-to-settled duration, refusal interval or sampling bounds per route, cadence, raw status and body code, exact diagnostics, first recovery, and CPU and permit wait where available. Classify unsafe projection, `view_read_invalidated`, work-budget refusal, and permit or storage failure separately. Record the SHA, runtime, OS/architecture, and runner or CI run/shard. Use commit-boundary times, not IPC arrival. If polling misses a refusal, say so rather than reporting a zero-duration gap.
- **Writer feasibility before the candidate.** Reuse the committed #94 trace to measure the terminal permit hold, and trace acquire-to-release for the standalone `views.reconcile` transaction that settles that publication on the same run. Use fixture-only tracing if the existing trace does not capture that job. Report both times, the remaining `250 ms − terminal hold`, and the paired sum on both platforms. Job wall time and queue wait are not writer hold time. Separate transactions have different overhead and may do different work; the sum is neither a pass nor an upper bound. Use the estimate to guide simple reuse, a narrow optimization, or another review. The candidate must still pass the measured full-reservation limit.
- **Deterministic base/candidate check.** At the terminal boundary, hold only admission of a separate `views.reconcile` in the fixture. Do not hold the conversation publish, a transaction, the writer permit, or inline settlement; do not alter HTTP admission. Wait for a committed terminal step with the expected split, advanced position, and cleared progress. Complete both normal HTTP reads before releasing the barrier. On unchanged production logic, the expected-200 check fails with each route's unsafe-projection diagnostic and `storage_unavailable`, not an exhausted restart or budget refusal. The routes recover after reconcile. On the candidate, both responses are 200 with exact new-state bodies before any separate reconcile can repair them.
- **Ungated overlap and crossing read.** Run the regular #94 polling test without either pause. Keep the nonterminal writer overlap checks, and prove reads continue through the committed terminal step and observe the new state. Use trace correlation or a test-only yield outside the permit to prove that a directory request and a snapshot request that begin preparing before the terminal commit can finish correctly after it. Do not pause publication or keep a read transaction open. Require a coherent 200 within the existing restart limit, with no `storage_unavailable`, including no exhaustion logged as `view_read_invalidated`. Check exact membership and counts by admitted state for every measured Browse response. Do not count success only after deferred repair as proof of the handoff.
- **Mac evidence.** `use-live-view.ts` gives `view_catching_up` explicit catch-up treatment. Initial snapshot `storage_unavailable` instead follows `retryContentRead` in `connection/async.ts`; the existing refused-snapshot test shows held content and `Catching up…`, not necessarily a service-unavailable screen. The held directory query in `app.tsx` allows two retries after the initial attempt and withholds unavailable directory data. The SDK treats the error as temporary on replacement snapshot reads while held back. Feed the captured HTTP error shape into isolated app/SDK fixtures for all three paths. Record rendered text, withheld rows/counts or directory, retry and recovery, and Settings access. Prove recovery with a valid result and acknowledged catch-up where applicable. Do not change client behavior to hide the failure.
- **Access and recovery cases.** Through the emitted fixture, revoke a place supplying an otherwise visible row after terminal preparation and before commit; prove obsolete work cannot publish. In a separate case, revoke after a read starts and before final socket admission. Test full HTTP and live payloads for denied content and derived metadata, withdrawal or resnapshot behavior, and availability for provably safe remaining data after settlement. Cover a grouped result, rollback, old and new markers, and stop/restart on either side of publication.
- **Unchanged budgets.** Keep #99's 25 ms reader-thread CPU limit, including encoding and submission, and use real clocks for performance proof. Keep #94's trace coverage for every tagged writer reservation, at most 250 ms per turn including terminal publication; the 2 s full HTTP read bound without test retries; normal exit and lock release within 5 s of SIGTERM plus checkpoint resume; and the 45 s 12-place import assertion on Ubuntu Linux. Keep existing fixtures, assertions, timeouts, and discovery. Report overruns separately from unsafe projection, exhausted read restarts, and permit wait.

No runtime timing, postpublication Catch up baseline, or new client fixture result was measured during authoring. `pnpm verify` stopped at bootstrap because the read-only sandbox denied directory creation; no verification group ran. Collect the evidence after review and before claiming a pass. Run `pnpm verify` during authorized implementation, list unrun checks and why, and use the repository-approved commit identity, Mark Stafford `<1216569+markdstafford@users.noreply.github.com>`, for authorized commits.

## Task list

*(Added by task decomposition stage. This list is for spec review, not implementation authorization.)*

- [ ] **Story: Establish what fails today**
  - [ ] **Task: Reproduce and time the publication gap**
    - **Description**: Run the synthetic prefix fixture on unchanged main with real HTTP and fixture-only observation. Separate natural timing from the deterministic proof that holds only deferred reconciliation.
    - **Acceptance criteria**:
      - [ ] On macOS and Ubuntu, record commit-aligned gap durations and sampling bounds, exact status and reason per route, and post-reconcile recovery. Classify unsafe projection, `view_read_invalidated`, reader-budget refusal, and permit/storage failures separately.
      - [ ] On both platforms, record the paired terminal and standalone reconcile writer holds, remaining terminal headroom, and rough combined cost before modifying production code.
      - [ ] The deterministic expected-200 check fails on the base after terminal commit and before reconciliation for the exact unsettled-projection reason, not setup, budget, or restart exhaustion.
    - **Dependencies**: None
  - [ ] **Task: Pin settled Catch up membership on the base**
    - **Description**: Capture normal HTTP snapshots of the unchanged fixture before the rebuild and after ordinary reconciliation following the final commit. Use them to establish expected membership independently of the candidate.
    - **Acceptance criteria**:
      - [ ] Keep the exact one-row prepublication assertion and record its ref. Record the exact observed postpublication count and ordered refs, and the corresponding directory totals, for both states.
      - [ ] Confirm the expectations on macOS and Ubuntu and pin them in verification evidence and regression assertions before changing production behavior. Do not alter the fixture, assume the edit is excluded, or accept arbitrary output if the baseline is unstable.
    - **Dependencies**: Task: Reproduce and time the publication gap
  - [ ] **Task: Prove the Mac response to the refusal**
    - **Description**: Replay the captured failure through isolated Mac app and SDK fixtures for the held directory, initial snapshot, and replacement snapshot.
    - **Acceptance criteria**:
      - [ ] Tests pin rendered state, retry and recovery, content holdback, and Settings access without a live app backend or production client change.
    - **Dependencies**: Task: Reproduce and time the publication gap
- [ ] **Story: Publish one coherent Browse result**
  - [ ] **Task: Settle views in the terminal publish transaction**
    - **Description**: Wire the existing view writer into successful terminal publication and consume relevant invalidations within the guarded transaction. Use the baseline hold measurements to guide the smallest candidate.
    - **Acceptance criteria**:
      - [ ] The terminal commit includes reconciled placements and live obligations. Progress and ordinary refresh/import are unchanged. A failed or rejected terminal attempt cannot advance either projection or lose pending work.
      - [ ] Settlement agrees with ordinary reconciliation and the measured complete reservation fits within 250 ms. If it cannot fit, return the measured tradeoff to spec review without changing budgets or architecture.
    - **Dependencies**: Task: Reproduce and time the publication gap; Task: Pin settled Catch up membership on the base
  - [ ] **Task: Prove reads through final publication**
    - **Description**: Run the deterministic check on the candidate, remove the old final-publication pause, and extend #94's ungated timed reads across publication.
    - **Acceptance criteria**:
      - [ ] Directory and scoped snapshots return 200 before deferred repair. Ungated polling retains proven nonterminal overlap, observes the committed terminal result, and keeps Browse and Settings within 2 s per read.
      - [ ] Each response proves its admitted state: the All total is exactly 1,500 before and 1,501 after, including in the embedded directory. Catch up matches the exact count and ordered membership pinned independently for that state. No either-count assertion is used.
      - [ ] Deliberately straddling reads restart safely and return coherent 200s. Any `view_read_invalidated` 503 in the healthy handoff proof fails the test. Grouped results and #99's populated-view and 25 ms read-turn coverage stay intact.
    - **Dependencies**: Task: Settle views in the terminal publish transaction; Task: Pin settled Catch up membership on the base
  - [ ] **Task: Verify revocation, live resume, and restart**
    - **Description**: Race synthetic access revocation against preparation and HTTP admission, exercise markers across publication, and restart around the commit.
    - **Acceptance criteria**:
      - [ ] No post-revocation response or replay discloses denied content or derived metadata; existing withdrawal and fail-closed rules still apply.
      - [ ] Fresh-marker bootstrap, retained-marker resume, and unsafe replay recovery reach the correct state without missed or duplicate changes, including after restart. The 5 s shutdown/lock-release and checkpoint assertions remain intact.
    - **Dependencies**: Task: Settle views in the terminal publish transaction
  - [ ] **Task: Record verification and update the code map**
    - **Description**: Collect platform evidence and update the agent wiki and decision note with the final publication boundary and reproduction procedure.
    - **Acceptance criteria**:
      - [ ] Report `pnpm verify` results, any unrun checks and why, and comparable timing for the unchanged 45 s Ubuntu import assertion. Return unresolved budget or scope tradeoffs to spec review.
      - [ ] The code map and live-stream wiki no longer describe the final-publication pause as current behavior and distinguish readiness refusal, budget refusal, and exhausted read restarts.
    - **Dependencies**: Task: Prove the Mac response to the refusal; Task: Prove reads through final publication; Task: Verify revocation, live resume, and restart
