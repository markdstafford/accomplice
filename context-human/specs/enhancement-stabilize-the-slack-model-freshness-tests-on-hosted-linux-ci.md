---
created: 2026-12-14
last_updated: 2026-12-15
status: complete
issue: 110
specced_by: autocatalyst
---
# Enhancement: Stabilize the Slack model-freshness tests on hosted Linux CI

## Parent feature

[Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) defines when a real Slack gap holds work and when an access check releases it. The [model-work enhancement](enhancement-avoid-repeat-model-work-on-unchanged-conversation-inputs.md) adds the first-evidence gate this fixture exercises. Keep those contracts and the [durable worker's](feature-change-log-durable-jobs-worker.md) reason-matched wake behavior unchanged.

## What

Make the two Slack model-freshness unit cases dependable in the required Linux CI check. Keep the proof that routine freshness changes leave parked work alone and that a real source release dispatches the right work. If a case fails or times out, report its own failure and let the next case run independently. No product behavior or limits change.

## Why

The gap case passed in 4.744 seconds on [PR #109](https://github.com/markdstafford/accomplice/actions/runs/49224532114/job/151433715364), then hit Vitest's 5-second limit on the [identical main tree](https://github.com/markdstafford/accomplice/actions/runs/49316211669/job/151747052602). The endpoint case then failed in teardown because fake timers were no longer active. The logs do not establish that the timed-out case caused the second failure. The [2.451-second pre-#107 result](https://github.com/markdstafford/accomplice/actions/runs/49153966425/job/151207159426) predates the expanded lifecycle fixture and does not measure a product regression. A reliable check lets maintainers evaluate unrelated changes, including #104, without confusing test infrastructure failures with behavior changes.

## User stories

- Accomplice contributors can trust the required Linux check to exercise both Slack cases on their PR.
- Maintainers can identify which phase of which case failed without a secondary teardown error masking the cause.
- Reviewers can compare matched hosted Linux measurements and verify that the fix retains the original behavior checks.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

Not applicable. This is a test-only enhancement; Slack coverage, recovery status, and client interactions stay as they are.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `apps/service/src/sources/model-freshness.test.ts` — measure the phases, reduce diagnosed fixture overhead, and give each case ownership of its cleanup. Keep any fixture helper beside the test and exercise the same helper in the fault probe.
- `context-agent/wiki/` — record durable fixture and measurement guidance in the same change; update `code-map.md` if a helper is added or a module changes substantially. Attach the written run comparison and fault evidence to the Autocatalyst review record for #110 so recording final-head results does not change the tested head.
- `.github/workflows/ci.yml`, `tools/verify/`, `nx.json`, and `vitest.config.ts` are reference points, not planned changes. Preserve required checks, their selection, and global test limits. The fault overlay is a diagnostic artifact, not a committed file.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Evidence blocker before implementation

The checked-in workflow has one Ubuntu `Static, unit and browser` job per standard PR run. Its static/unit step calls `node tools/verify/ci.mjs run static-unit`. The workflow has `workflow_dispatch`, but that dispatch also admits integration and macOS native jobs; it is not a hosted-Linux-only route. A main push after merge is not pre-publication evidence. Neither the checked-in workflow nor the supplied run evidence establishes an approved route for the additional hosted work.

**Raise this blocker at `spec.human_review` and resolve it before advancing into implementation.** The Autocatalyst lead must identify an existing authorized route, or obtain explicit authority for a supplemental hosted-Linux-only route that covers the matched static/unit baseline and candidate measurements, focused comparisons, expected-red fault probes, and remaining fresh candidate samples. The authority must explicitly cover applying the diagnostic overlay in a disposable runner checkout and retaining its results without setting required PR status. Record who can start the route, how it pins revisions and comparison selection, and how its logs reach this same run. Use the normal static/unit entry point for suite samples and retain normal exact-head PR checks. If any required hosted activity lacks authority, keep the run paused; do not substitute local results, open another Accomplice run, or use the full manual workflow as a Linux-only route.

Separately, the Autocatalyst lead must confirm the shared Mac lane and restart status before advancing any gate that can start local verification or queue native CI, including publication actions that trigger the normal PR workflow. This draft does not authorize execution.

#### Behavior that must stay covered

| Phase | Gap case | Endpoint case |
| --- | --- | --- |
| Setup and park | Put 100 distinct summary/properties jobs in the source-held state, each with one claim. Keep the real Slack hold closed for 121 virtual seconds with no model or evidence dispatch and no started evidence gate. Reconnect with one fake access-page request held open. | Prove Slack RPC freshness can be stale while otherwise runnable inference still completes: two jobs finish and make two calls. Then park 100 distinct generated jobs, each with one claim, on the scripted endpoint pause. No access-page request or source hold. |
| Ten checkpoint cycles | At both the stale and fresh checkpoint in each cycle, the parked job state, claim counts, non-Slack wake rows, and dispatch counts do not change. Evidence calls stay at zero; the hold and gap/access/connection identifiers stay stable. | Apply the same ten-cycle checks, preserving the endpoint pause without manufacturing a Slack gap or releasing that pause. |
| Release and drain | Resolve the access page, observe the committed hold release and exactly one matching `unblock` and durable wake. All 100 original parked keys finish with one additional claim each, with 100 additional summary/properties dispatches and exactly 50 lifecycle evidence dispatches. | No source-release phase. Report it as not applicable rather than changing this case to test endpoint recovery. |

Keep the in-memory SQLite store and the real intake, worker, and publication paths under test. Use synthetic Slack input and fake providers only. Keep Slack wall and monotonic time independently controllable from the job clock. Do not skip elapsed-time checks, bypass paced worker admission, shrink the fixture or checkpoint counts, or replace dispatch and publication proofs with mock scheduler calls. App deadlines, provider pacing, Browse's 25 ms service budget, #96's written 45-second criterion, and #98's approved synthetic import budget are out of scope.

#### Measure first, then change the fixture

Capture monotonic real elapsed time, independent of fake time, for setup/park proof, the ten-cycle loop, release/drain, and cleanup. Include fixture acquisition in setup and report partial or unreached phases on failures; a timed-out phase is not a zero. Log case, phase, elapsed milliseconds, and outcome without dumping payloads or secrets. Record whole-case and required-job time as well. Use the same low-overhead instrumentation on both sides: pin `0c5de62312d19a787246405f48a26d5f1c96a672` behavior as the baseline, identify any timing-only overlay by revision or patch, and do not label an instrumented baseline the identical historical tree.

On matched hosted Ubuntu runs, execute the normal static/unit entry point for the baseline and candidate. Compare each with the same built service unit target filtered to `src/sources/model-freshness.test.ts` (`@accomplice/service:test:unit`, retaining its `build` dependency). Keep the existing CI unit parallelism. Record the checkout and source head/tree, comparison base and selection, runner image/version, toolchain, cache status, and log links. Confirm the service test actually executed. Keep suite and focused data separate so reduced suite load is not mistaken for a fixture improvement. If measurements show a reproducible slowdown in representative app work, capture a matched baseline for that path and file a separate performance issue through the authorized process. Do not infer an app slowdown from the fixture's total time.

Use the timings and worker traces to choose the smallest change. If setup or drain dominates, remove redundant fixture work or replace blind advances with bounded steps that stop at an observed worker or commit barrier. Preserve the full 121 virtual seconds and the release/drain effects. Keep the default 5-second wall limit unless measured phase times show a case-specific hang guard is still needed after the fixture fix. If so, scope it to that case and document the observed worst case, added headroom, and bounded cleanup allowance. Do not change global Vitest settings or the existing 10-minute PR critical-path budget.

#### Case ownership and failure proof

Give each invocation one owner for its clock, access-page promise if present, worker, database, and spies. Register cleanup as resources are acquired so partial setup failures are covered. Make shutdown idempotent and awaited: stop the body from starting more work, settle or cancel the fake access wait if present, join any in-flight clock advancement, stop and drain the worker on its own clock, then close SQLite and dispose of the clock and spies. Do not advance one clock from two paths at once or close SQLite under running handlers. After an error, still attempt independent safe disposal steps and report cleanup errors with the originating case without replacing the primary failure.

Evaluate the pinned Vitest 5.1.2 per-case cancellation and awaited finish hooks against the actual runner: a runner timeout alone does not prove the test body stopped. If keeping global fake timers, prove that the runner waits for the body to yield ownership and for cleanup to finish before another case uses those globals. Use finite clock steps with cancellation checks between steps. If that approach cannot establish ownership, use a case-local injected clock through existing fixture seams. If work still cannot safely be joined in-process, require an isolated execution boundary that has exited before the peer starts. Do not mask failure with a timer reset in the next case or an unbounded `runAllTimers`.

Run the bounded fault probe on **hosted Ubuntu via the explicitly authorized diagnostic route**, on the same runner class and pinned toolchain as the suite evidence. Apply a reviewable, uncommitted patch to a disposable runner checkout of the final candidate. Limit the patch to fault injection, ordering, a probe-only case deadline where needed, and observations; it must not replace fixture acquisition, shutdown, or peer assertions. For each probe scenario, run a fresh, uncached invocation of `@accomplice/service:test:unit` filtered to `src/sources/model-freshness.test.ts` with both variants selected in the specified order. Run the pair in the same test worker when the candidate shares a worker; if the candidate itself isolates each case, retain that boundary and verify exit before peer startup. Record the candidate revision, patch or artifact digest, command, runner, and case results. Discard the patched checkout after the probe. Verify that the required PR check and five green samples use the unmodified candidate without the patch or fault selector. The probe is separate from normal static/unit selection, publishes no required PR status, and never counts as a stability sample.

| Injected fault | Required orders and trigger |
| --- | --- |
| Assertion failure | Both orders: gap fails then endpoint passes; endpoint fails then gap passes. Inject after the first case's worker has started, with the access page pending for gap and the endpoint jobs parked for endpoint. |
| Real Vitest per-case timeout | Both orders: gap times out then endpoint passes; endpoint times out then gap passes. Wait at a cancellation-aware fixture barrier with the first case's worker started, the gap access page still pending or the endpoint jobs parked, until Vitest reports the deadline. Do not simulate this by throwing a timeout-shaped error. |
| Partial setup failure | Gap fails then endpoint passes. Inject after clock and SQLite acquisition but before worker startup, to prove cleanup does not depend on successful startup. |

For every scenario, capture the original failure and demonstrate that there are no surviving callbacks or worker work and that SQLite has closed before the peer starts, or that the isolated process and its resources are gone. The peer must start with its own clock, worker, and database and pass its normal assertions. Check the exact failing case, failure reason, cleanup result, and peer outcome; any nonzero exit by itself is not proof.

#### Hosted acceptance

Predeclare at least five fresh hosted Ubuntu static/unit samples on the final candidate. Include the normal exact-head PR check and use only the approved route for additional samples; preserve all other normal required PR checks on that head. Record both the PR head and the resolved checkout/tree when GitHub tests a merge ref. All five must actually run and pass both cases, and normal required PR checks must meet the existing 10-minute wall-clock budget. Retain red, canceled, skipped, or cached attempts in the record; none is a passing sample. Investigate a candidate failure rather than retrying until five green results appear. If the fix changes, start a new predeclared set on the revised candidate and retain the old record. Focused runs and fault probes are diagnostic, not substitutes for suite samples.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Establish a comparable hosted baseline**
  - [ ] **Task: Resolve the hosted evidence blocker**
    - **Description**: Before the implementation gate, have the Autocatalyst lead confirm the single-run hosted evidence route and the gates that require Mac clearance.
    - **Acceptance criteria**:
      - [ ] The review record identifies an authorized route for matched static/unit measurements, focused comparisons, expected-red hosted fault probes with the disposable overlay, and five fresh hosted samples without replacing exact-head PR checks. If any authority is missing, record the blocker and leave the run paused.
      - [ ] The lead confirms the shared Mac lane and restart status before any gate that can start local verification or queue native CI.
    - **Dependencies**: None
  - [ ] **Task: Measure the current fixture**
    - **Description**: Add timing-only phase markers and collect the hosted static/unit and focused built-target baseline; compare phase costs before choosing an optimization.
    - **Acceptance criteria**:
      - [ ] Both cases have attributable setup/park, checkpoint, release/drain, and cleanup records, with explicit partial, unreached, or not-applicable phases.
      - [ ] The baseline names the revision, any instrumentation overlay, execution mode, and runner details, and distinguishes measured costs from possible cleanup overlap.
    - **Dependencies**: Task: Resolve the hosted evidence blocker
- [ ] **Story: Keep the Slack proof intact and isolate failures**
  - [ ] **Task: Bound fixture work and own cleanup per case**
    - **Description**: Change only the measured fixture work and its resource lifecycle. Use the smallest clock and cleanup change that meets the ownership contract.
    - **Acceptance criteria**:
      - [ ] Both cases retain the park and ten-cycle assertions; the gap retains the 121-second virtual hold, zero early evidence, one matching wake, and the 100 summary/properties and 50 evidence dispatches on release.
      - [ ] Advances and shutdown are bounded and awaited, including partial setup. Any hang guard is local and justified by measurements. No product limits or global test settings change.
    - **Dependencies**: Task: Measure the current fixture
  - [ ] **Task: Prove failure and timeout isolation**
    - **Description**: Use the authorized hosted Ubuntu route to run separate uncached, focused built-target invocations of an uncommitted fault overlay on the final candidate. Exercise the normal cleanup path and record the fault, disposal, and peer results.
    - **Acceptance criteria**:
      - [ ] The assertion and actual Vitest timeout probes each pass their proof in both orders: gap faults then endpoint passes, and endpoint faults then gap passes. The partial setup probe faults gap after clock and SQLite acquisition, before worker startup, then endpoint passes.
      - [ ] Each probe identifies the original failure and proves no lingering clock callbacks, workers, or open database before the peer starts, or proves the isolated boundary exited and its resources are gone. The peer passes its normal assertions.
      - [ ] The evidence identifies the candidate, overlay, runner, and invocation. The overlay never enters the candidate head or normal static/unit selection, and the probe contributes neither a required status nor a green sample.
    - **Dependencies**: Task: Bound fixture work and own cleanup per case
- [ ] **Story: Verify reliability on the publication candidate**
  - [ ] **Task: Record the hosted comparison and final checks**
    - **Description**: Compare the fixed candidate with the matched baseline in both modes, collect the predeclared hosted suite samples, and retain the evidence in the same Autocatalyst run.
    - **Acceptance criteria**:
      - [ ] The written comparison includes both cases, all four phases, matched runner and selection details, and any case-local guard rationale. A reproducible representative app slowdown has a matched baseline and a separate performance issue.
      - [ ] At least five fresh hosted Linux static/unit runs on the final candidate pass both cases without the fault overlay and without retrying away failures. Normal exact-head required PR checks pass within the existing ten-minute budget.
      - [ ] Record `pnpm verify` results for the authorized implementation verification stage, including any unrun groups and why. Record reusable fixture guidance under `context-agent/` without real Slack data or secrets.
    - **Dependencies**: Task: Measure the current fixture; Task: Prove failure and timeout isolation
