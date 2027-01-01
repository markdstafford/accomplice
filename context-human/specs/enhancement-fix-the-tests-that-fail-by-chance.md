---
created: 2027-01-01
last_updated: 2027-01-01
status: draft
issue: 280
specced_by: autocatalyst
---
# Enhancement: Fix the tests that fail by chance

## Safety rules

These rules come before every other instruction and apply to every agent, test and script. The owner uses this Mac and the installed Accomplice app every day, and the Mac CI runner is this same Mac.

1. Don't stop, restart, update, profile or read the data of the installed app. Don't touch its service, port 43127, any Keychain, login items, launch jobs, ~/Library/Application Support/Accomplice*, or ~/accomplice-installed.
2. Use temporary folders, spare ports and made-up data. Never stop a process this run did not start.
3. Keep test repetition light here: one test file at a time, no full integration run. The operator arranges the 50-run proofs.
4. Make no live model calls. Put no Slack data, names, tokens or workspace emoji names in code, tests, logs or GitHub.

**Scope:** Six checks, all test or test-support changes. If a fix needs product code, a database migration, CI settings or a change to required checks, stop and report the blocker at the top of this spec. Leave the held history import test in `sources.int.test.ts` unchanged. Its 503 is an app bug tracked in #284, outside #280.

**Question for the operator at review:** May the lab's 15 s first-run case limit change if the evidence shows that it still cuts off healthy runs or hides the operation that hung? This draft leaves it unchanged. If the evidence shows a problem, stop the lab change and bring the whole-case timings and a proposed limit back for approval. Do not treat approval of the 12 s page guard as permission to change the case limit.

## Parent feature

[Scaffold the Nx monorepo](feature-nx-monorepo-scaffold.md) establishes the shared test runner and CI checks. [One command to verify a change](enhancement-verify-command.md) defines how contributors run those checks and report results. This enhancement changes six checks, not how CI selects or runs them.

## What

Keep the six checks strict about behavior. Stop failing them for valid intermediate states, runner pauses or a refusal the fixture should handle. Give reviewers repeatable before-and-after evidence. For the toolbar, show what a stale measurement can do without claiming it caused the reported failures.

## Why

A chance failure can block an unrelated pull request, cost an Autocatalyst repair and require another CI run of about 35 minutes. A release needs a full green run. Two causes from the December 26–31 sample were already fixed by #266 and #274; do not reopen them here.

## User stories

- A contributor can rely on the checks to catch broken behavior without depending on a lucky schedule.
- A reviewer can see what each check still proves, what caused the failure or remains unknown, and what the same forced condition did before and after the change.
- The operator can budget and arrange serial proofs without interfering with the installed app or adding work to required CI.

## Design changes

*(No product design changes.)*

The toolbar and lab still exercise the same screens, controls and interactions. Only the test observation or hang guard changes. No new UI states, concept changes or ADR changes are needed.

## Technical changes

### Affected files

- `packages/conversations/src/conversations.test.ts` — wait for the saved judgment of the edit in both relation cases.
- `apps/service/src/live/permit.test.ts` — coordinate the real reader and writer with signals and a controlled clock in the targeted case.
- `packages/ui/src/lab/lab.browser.test.ts` — share one page hang guard between the two affected groups.
- `apps/service/src/sources/browse-scale-process.test-support.mjs` — pass the existing `join-heavy` or `large` mode to each probe child.
- `apps/service/src/sources/browse-scale-probe.test-support.mjs` — let diagnosed local-all deadline misses use the four-retry budget in `join-heavy` mode only. Keep the first-read check in `browse-scale-runner.test-support.ts` unchanged.
- `apps/mac/src/settings/browser.int.test.ts` — poll the existing More position check after each resize.
- `apps/service/src/sources/view-read-process.test-support.mjs` — consume the rebuild callback after a successful turn. Keep the assertions in `view-read-populated.int.test.ts` unchanged.
- `context-agent/decisions/hang-guards-not-speed-limits.md` — document the lab page guard and its enclosing limit, controlled permit timing, and the distinction between the Browse retry rules. Update `context-agent/wiki/code-map.md` only if a module changes enough to affect the map. Do not edit other `context-human/` files.

### Changes

**Baseline:** Checked the source against local `origin/main` at `ca8a4e0`. It matches this run's HEAD and already includes #282, so no merge is needed for that change. The separate local `main` ref is older and diverged. Recheck the latest available upstream source before editing. No tests or timings ran during authoring.

#### 1. Merge judgments: wait for the saved answer to the edit

**Keep proving:** The cited messages first share a conversation. After the edit, they have distinct conversation IDs. `related` leaves reciprocal links; `neither` leaves none. Each saved address shows just its own message. The fake judge runs exactly twice.

**Change:** `#persistPair` can advance the generation when it reuses an answer. Generation 2 does not identify the edit. Read the pair's current judgment pointer and saved judgment together. Wait for a new judged answer with the requested relation and the edited message's material reference and post-edit observed version in its input manifest. Capture that version after writing the edit. Keep the separate ID, membership, link and call-count assertions; neither the fake call count nor the split is the readiness signal.

**Force:** Keep a cheap repeat evaluation before the edit in the normal fixture. Wait for it to reuse the first answer, with the generation advanced and only one model call. For the proof only, hold the edited answer at the fake judge and use a signal or controlled job tick to let the old wait reach the stale generation before releasing the answer. The old check reads the still-merged state; the new wait does not finish until the edited answer is saved. Release the hold and stop Jobs in cleanup.

**#97:** The case identified by the #113 fix, `an unchanged grouping pair waits for its own route and dispatches once`, can finish a coalesced job and park a successor. That is a job-row assumption, not the reused-generation assumption in this test. The checked evidence does not establish the same cause. Leave #97 and its test unchanged.

#### 2. Taking turns: separate order from elapsed time

**Keep proving:** Use the real worker and production permit queue. A read does not overlap a writer. Canceled head and middle waiters never acquire. Aborting the active reader does not let the writer steal its turn. Require clean worker exit and the exact trace `1, 10, 2, 11, 3, 12, 4, 13, 5`.

**Change:** Replace the two 500 ms checks with signals for reader intent and writer requeue. Keep the held reader callback synchronous: wait on shared state or a shared-memory notification before releasing it. On the async side, wait for successor intent before releasing the initial writer. Control permit time on both threads while those signals are in flight. Freezing only the main thread's clock would leave writer deadlines on wall time. Bound all waits with a real hang guard within the existing test budget. Restore clocks and terminate only the fixture's worker. Keep neighboring deadline tests and product limits unchanged.

**Force:** Park the writer after release and before its next request. Once the reader reaches its wait, advance the legacy wait clock by 600 ms while writer intent is still absent. The old 500 ms check fails. In the fixed run, acknowledge the same pause and let the writer requeue while permit time stays controlled. Require the original trace. Keep the clocks and handshakes in the normal test; keep the forced legacy clock jump out of CI.

#### 3. Design lab: use a page hang guard, not a four-second speed check

**Keep proving:** `first-run specimen` still tests keyboard navigation and focus, validation and save failure and recovery. `open overlays` still tests keyboard interaction, focus return, scoped colors and accessibility. Keep all scheme and density variants.

**Change:** Use one named `12_000` ms Playwright page default for these two groups. The brief reports ordinary loads of 0.1–0.3 s, about 3.75 s under starvation, and separate load and click failures at the old 4 s guard. Keep the 15 s first-run and 90 s overlay case limits, the setup limit, unrelated page defaults and tooltip limits. The tooltip bug in #206 is separate.

**Remaining risk:** The 12 s guard is per operation, not per case. Several slow but successful steps can still exhaust 15 s. After about 3 s into the first-run case, a stuck operation can hit the case limit before Playwright names it. No verified slowest hosted whole-case timing establishes that 15 s leaves enough headroom under the hang-guard decision. Measure the whole first-run case in the focused proof and check available hosted per-case timings. Report what those timings cover and what they do not. Refer any proposed case-limit change to the operator; do not raise it in implementation without separate approval.

**Force:** Use a proof-only gate on the first-run document response and, separately, on an overlay click target's readiness. Arm each gate after its Playwright operation starts. Release it after the old 4 s deadline but before the new one. Use a controlled driver deadline clock if it can be isolated; Chromium page timers alone do not control that deadline. If it cannot be isolated, use a single fixture gate held just past 4 s without making the machine busy. The old run must fail at the named operation; the new run must complete the existing assertions. Check that a gate which never opens still fails, and record whether Playwright or the enclosing case limit fires first.

One gate per case isolates the page change; it does not prove whole-case headroom. Once, outside the streak and only with operator-arranged validation, gate several successive first-run steps so each can finish within 12 s but the total crosses 15 s. Record the outer-limit failure as a known boundary, not a failed page-guard proof or a reason to raise the limit without approval. Keep these gates out of CI.

#### 4. Cold Browse: retry diagnosed deadline misses in join-heavy mode only

**Keep proving:** Unrelated join-heavy history does not change the cold results or add reconstruction work. Check the full rows, counts and marker, and reuse of the component across three recoveries. Keep the runner's check that not every cold `local-all` first attempt missed its deadline, even when retries succeed. Preserve the separate Large Browse test's first-attempt-only deadline retry; it has just one cold `local-all` read and is not one of the six fixes.

**Change:** Pass the existing mode explicitly from `browse-scale-process.test-support.mjs` to the probe child; do not infer it from the file name or probe kind. For `join-heavy`, match a `local-all` snapshot with a 409 `view_catching_up` response and a `view_request_timeout` diagnostic from that attempt. Let it use the existing four retries after the initial attempt. For `large`, keep the existing deadline predicate, including `attempt === 0`; a second consecutive diagnosed deadline miss still fails. Neither mode gets a separate budget per status. Keep the existing 503 retry rule in both modes, along with backoff, per-attempt logs, admission and reconstruction checks. Other 409s and a fifth temporary refusal still fail. The app's 2 s deadline does not change. Run 52576607317 shows two consecutive misses; why the runner missed them is not proven.

**Force:** In one join-heavy cold probe, return the exact 409 and diagnostic for attempts 0 and 1 at the fixture HTTP boundary before the real read. Keep the other probes real. The old probe fails on attempt 1; the new probe reads real data on attempt 2 and completes all assertions. In separate proof-only controls, check a mixed series of temporary 503s and diagnosed 409s against the shared cap, an unrelated 409, and one miss on every cold first read followed by successful retries. The last control must fail the unchanged first-read check. Run `browse-large-closure.int.test.ts` once normally and once with two consecutive diagnosed misses; the second miss must still fail. Keep fault injection out of routine CI.

#### 5. Browse toolbar: wait for the same position check

**Keep proving:** At both densities the active view stays selected, search stays centered, and More, View settings and the list keep their distinct focus behavior. At widths 880, 680 and 360, the active chip fits before Triage and More's left edge remains strictly inside the viewport.

**Change:** Poll More's real `boundingBox()` until `x < width`, as the adjacent chips check polls for settled geometry. A missing box does not pass. Use the existing bounded polling defaults and keep the other assertions.

**Force:** Only in the proof, supply one stale out-of-bounds sample on the first More measurement after a selected resize; subsequent samples read the real locator. The old assertion rejects the sample. The new one succeeds on the real measurement. A persistently missing or out-of-bounds box still fails. Report ordinary baseline run counts separately. This shows tolerance of a stale observation; the December failure and its cause were not reproduced.

#### 6. Populated Browse: keep the rebuild until a turn succeeds

**Keep proving:** Preserve the emitted TCP fixture with 1,500 rows, exact contents and complete counts, eight successful idle reads and six successful overlaps. Keep six nonterminal rebuild samples and six published rebuild samples, with the existing matched-turn, revision and head checks.

**Change:** Capture the pending `barrier` in `FixturePermit.run` without clearing it on entry. Leave it armed if `super.run` refuses or throws. When a turn succeeds, clear that same callback before awaiting it, so it runs once without clearing a different callback. A callback failure is still fatal, not retryable. Keep the callback outside the permit's synchronous read. Do not change retry counts or the product's 25 ms CPU limit.

**Force:** Use the fixture's access to the transport work clock to advance CPU time past 25 ms on the first work turn of two selected overlap snapshots. Disarm each injection after refusal. Leave idle and retry turns real. Confirm the actual `snapshot_work_budget_exceeded` refusals and the before-and-after result: four versus six nonterminal samples. Keep the six-sample and content assertions in CI; keep the forced clock jumps out. Launch through the integration test so the TCP fixture gets an allocated spare port. Never invoke the child with TCP enabled and its default port.

### Proof runs and CI cost

The operator runs proofs only after approval, in a safe test checkout with pinned tools, prepared dependencies and test Chromium. Build the service and workspace dependencies once with the existing Nx build targets. The permit worker and Browse probes need emitted files. Keep fixture data and logs temporary, clear inherited shard and live-model opt-ins, and confirm that the browser fixtures use their own assets and children and the service fixtures bind spare loopback ports. Do not create artificial load on the owner's Mac.

From the repository root, set `dir`, `project`, `file` and `pattern` for one row. Use `n=1` on both sides with the same forced condition. Record the intended failure signature on the old side, not just a nonzero exit. The toolbar's result is a controlled demonstration, not a historical reproduction. Run negative controls once and outside the streak. Collect a small ordinary baseline sample where safe and report how many runs it covers.

| Proof | `dir` | `project` | `file` | `pattern` | Seconds per run for planning only |
| --- | --- | --- | --- | --- | ---: |
| Merge judgments | `packages/conversations` | `unit` | `src/conversations.test.ts` | `a current (related\|neither) judgment replaces an earlier merge` | 5, estimate |
| Taking turns | `apps/service` | `unit` | `src/live/permit.test.ts` | `continuous saves alternate with FIFO reads through cancel and release races` | 3, estimate |
| Design lab | `packages/ui` | `unit` | `src/lab/lab.browser.test.ts` | `first-run specimen\|open overlays` | 45, estimate with browser setup and gates |
| Cold Browse | `apps/service` | `integration` | `src/sources/browse-join-heavy-recovery.int.test.ts` | `cold Browse ignores join-heavy unrelated history` | 85, hosted proxy, not a Mac measurement |
| Browse toolbar | `apps/mac` | `integration` | `src/settings/browser.int.test.ts` | `Browse keeps the active view, search center and distinct focus` | 10, estimate with browser setup |
| Populated Browse | `apps/service` | `integration` | `src/sources/view-read-populated.int.test.ts` | `emitted Browse serves 1,500 rows and complete counts` | 50, estimate based on historical 46 s Mac file time plus startup |

Quote each shell pattern and use `|` for alternation without the Markdown escape.

```sh
(
  set -eu
  unset ACCOMPLICE_VERIFY_SHARD VERIFY_INTEGRATION_SHARD ACCOMPLICE_LIVE_AI_SMOKE
  cd "$dir"
  i=1
  while [ "$i" -le "$n" ]; do
    printf 'Proof run %s of %s\n' "$i" "$n"
    /usr/bin/time -p pnpm exec vitest run --config ../../vitest.config.ts \
      --project "$project" --maxWorkers 1 "$file" -t "$pattern"
    i=$((i + 1))
  done
)
```

**Measure before scheduling:** Record `/usr/bin/time` wall time for one fixed forced run of each row on this Mac, including process startup but not build time. Record the command, selected variants, revision and forcing steps. Use those six measurements, not the numbers above, to calculate the operator's budget: 50 times each measured duration, with build time separate. The roughly 165 minute total is only a rough scheduling guide. The historical references are `context-agent/wiki/ci-timings.md` and `tools/verify/integration-durations.json`.

Once the operator has the measurements and approves the schedule, use `n=50` on the fixed side, one file at a time. Check that every invocation ran the intended variants, including both relation and toolbar density variants and both lab groups. A wrong or empty selection does not count. The loop stops at the first failure. Do not add retries to complete a streak. Save both SHAs, exact replay steps, results and timings; remove proof-only forcing before normal verification.

**CI cost:** No repeat proofs, added slow cases, shard moves or new build steps in required CI. Expect no material increase on successful first attempts. A longer lab guard does not delay successful operations; toolbar polling ends when the existing check passes. Cold Browse still backs off at most 1.5 s in total for four retries, plus the time spent on retried requests. Report the slow path separately. Compare focused durations and affected CI job and shard times with a comparable main run. Integration shards must fit 600 s. Report a shortfall instead of moving work or raising limits. No whole-test retries, skips or changes to required checks.

Report each confirmed cause or uncertainty, ordinary run counts, before-and-after proof, unchanged assertions and timings in the eventual PR. Run `pnpm verify` before reporting implementation done, with operator-arranged coverage for checks that cannot run safely under the Mac rules. Report unrun groups and why; do not run the full integration suite on this Mac. Close #280 only after one full CI run on `main` has every job green. This draft does not authorize tests, implementation or handoff.

## Task list

*(Planning only. Autocatalyst pauses for human review.)*

- [ ] **Story: Make state and order checks independent of scheduling**
  - [ ] **Task: Wait for the edited judgment**
    - **Description**: Replace the generation wait with a check of the current saved answer and edited material version. Repeat the unchanged evaluation before writing the edit.
    - **Acceptance criteria**:
      - [ ] The controlled repeat exposes the old early read. Both fixed cases keep the membership, links and two-call assertions.
      - [ ] The report distinguishes #97's job coalescing and leaves its test unchanged.
    - **Dependencies**: None
  - [ ] **Task: Coordinate permit turns by signal**
    - **Description**: Use real worker coordination and a shared test clock. Bound cleanup independently from the turn assertions.
    - **Acceptance criteria**:
      - [ ] The forced 600 ms legacy jump fails the old wait. The fixed case proves the exact trace, mutual exclusion and all existing cancel cases.
      - [ ] No unconditional wait or wall-clock speed check is added. Other permit cases and limits are unchanged.
    - **Dependencies**: None
- [ ] **Story: Keep browser behavior checks strict**
  - [ ] **Task: Share the lab page hang guard**
    - **Description**: Apply the 12 s page guard and test it separately from the 15 s whole-case limit.
    - **Acceptance criteria**:
      - [ ] Old code fails at the intended operation. Fixed code completes the original assertions, and a gate that never opens still fails with the firing guard identified.
      - [ ] Whole-case timing and the one-off cumulative gate result are recorded separately from the single-gate streak. No other limit changes without separate operator approval.
    - **Dependencies**: None
  - [ ] **Task: Poll More geometry after resize**
    - **Description**: Poll the same strict inequality and preserve the existing geometry, selection and focus checks.
    - **Acceptance criteria**:
      - [ ] A stale sample fails before and passes after a real settled measurement. A persistent bad or missing sample fails.
      - [ ] The report distinguishes the controlled result from the unproven historical cause.
    - **Dependencies**: None
- [ ] **Story: Keep emitted Browse coverage through temporary refusals**
  - [ ] **Task: Bound diagnosed cold snapshot retries**
    - **Description**: Pass the fixture mode to the probe so only join-heavy can retry a diagnosed deadline miss beyond the initial attempt.
    - **Acceptance criteria**:
      - [ ] Two forced misses break the old join-heavy probe. The fixed probe returns and checks real content on attempt 2.
      - [ ] The fifth refusal, unrelated 409 and all-cold-first-reads-late controls still fail.
      - [ ] The ordinary large-mode check passes, and two consecutive diagnosed misses still fail it on the second response.
    - **Dependencies**: None
  - [ ] **Task: Preserve the pending rebuild through a refused turn**
    - **Description**: Consume the callback once after a successful permit turn. Force two first-turn CPU refusals in the proof.
    - **Acceptance criteria**:
      - [ ] The same two refusals give four nonterminal samples before and six after. All six publication samples and complete contents and counts stay required.
      - [ ] The callback cannot run twice or be lost on refusal, and a callback failure remains fatal. No budget changes.
    - **Dependencies**: None
- [ ] **Story: Give reviewers repeatable evidence**
  - [ ] **Task: Measure and repeat proofs and update the decision**
    - **Description**: Measure one fixed proof run per row on the Mac before scheduling serial streaks. Update the existing hang-guard decision with the test rules that actually land.
    - **Acceptance criteria**:
      - [ ] Each proof has a measured Mac run time, replay steps and 50 consecutive fixed passes. The toolbar caveat is explicit. No proof-only fault runs in required CI.
      - [ ] The decision distinguishes the join-heavy deadline rule, the unchanged large-mode rule and the populated fixture's rebuild handling. Verification lists any unrun groups and why.
      - [ ] Comparable CI evidence shows no new slow path on successful first attempts and affected integration shards fit 600 s. A full main run is green before closing #280.
    - **Dependencies**: Task: Wait for the edited judgment; Task: Coordinate permit turns by signal; Task: Share the lab page hang guard; Task: Poll More geometry after resize; Task: Bound diagnosed cold snapshot retries; Task: Preserve the pending rebuild through a refused turn.
