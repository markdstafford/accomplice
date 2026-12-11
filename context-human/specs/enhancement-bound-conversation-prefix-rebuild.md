---
created: 2026-12-07
last_updated: 2026-12-07
status: approved
issue: 94
specced_by: autocatalyst
---
# Enhancement: Bound conversation prefix rebuilds

## Parent feature

[Form conversations from Slack structure](feature-slack-conversation-formation.md) defines stable viewer addresses, authorized grouping, and retirement cohorts. This enhancement changes how the background refresh rebuilds those results, not how it decides them. It also preserves the evidence and cut rules in [Conversation grouping by outcome](feature-conversation-grouping-by-outcome.md).

## What

Browse and Settings stay responsive during a conversation rebuild. Browse shows the last committed projection, subject to current access, until the next complete result is ready. A rebuild stops at a step boundary when it loses its lease or the service shuts down. After restart, it resumes from its last valid checkpoint. Ordinary history import keeps its existing speed and behavior.

## Why

On a dev installation with 1,358 conversations and 7,958 messages at `14517c8`, three refreshes held the writer for 439, 453, and 428 seconds. All three ended in `rejected-lease`, discarding their work. A `SIGTERM` sent during a rebuild did not take effect until the lease expired. At `740e378`, suffix replay already checks a 20 ms CPU budget, but replay triggered by an access or eligibility change and the final projection fallback can still read and replay the whole prefix under one writer lock. That freeze makes the app look disconnected during a large import.

## User stories

- An Accomplice user can open Browse and Settings while a large refresh runs, without a service-unavailable error.
- A user can keep using saved conversation addresses after a rebuild and loses access to withdrawn material as soon as the service commits the withdrawal.
- A service operator can stop and restart during a rebuild without forcing termination or repeating completed steps.

## Design changes

*(Not applicable — no UI or interaction changes.)*

Browse and Settings use their existing routes and states. There is no rebuild banner or new loading state. The last committed projection is not an authorization snapshot: current source, place, and evidence checks still apply.

## Technical changes

### Affected files

- `packages/conversations/src/visibility/replay.ts` — make exceptional prefix replay resumable and prepare a changed-only publication using the existing replay rules.
- `packages/conversations/src/conversations.ts` — run one rebuild step per `conversations.refresh` continuation; preserve import admission, projection readiness, and startup recovery.
- `packages/conversations/src/schema/conversations.ts` and the store migration sequence — add nullable, private rebuild progress to the existing `conversation_replay` record. Existing databases start with no in-flight rebuild; committed checkpoints remain valid.
- `packages/conversations/src/conversations.test.ts` and `apps/service/src/sources/source-prefix-rebuild.int.test.ts` (new) — prove replay equivalence and emitted-service behavior. Extend the emitted worker's fixture IPC and `sources.test-support.ts` to expose test-only writer timings.
- `apps/service/src/sources/source-history-import.int.test.ts` — unchanged (see the accepted exception on Linux CI limits below).
- `context-agent/wiki/{conversations,code-map}.md` and a matching note in `context-agent/decisions/` — record the checkpoint and publication contract in the build change.

### Changes

#### Rebuild design

**Keep the fast path.** Keep the existing refresh key, priority, debounce, 100-operation suffix page and 20 ms CPU check, first Browse prefix during import, and quiet post-import catch-up. Only background refresh takes the new path when it would reread a nonempty prefix, including legacy checkpoint hydration, historical access or eligibility transitions, and the current-projection fallback. Detect the handoff before writing projection or retirement effects from that suffix page. Do not change foreground detail replay or action admission.

**Step the same replay.** Pin the committed replay and projection positions and the target history sequence of the suffix page. Read history in sequence-keyed pages. Run replay and prepare the publication diff outside the write lock in short slices that yield to the worker event loop. For historical retirement, replay against the authority at each access or eligibility transition and record the exact before-cohort of each row that retires there. For serving at the target, apply the existing current-support and permission rules. Preserve operation IDs, order, membership ordinals, and identity rules. A long transition can span steps; never skip a transition to reach the target faster.

**Commit progress, not partial results.** Store one versioned work checkpoint per viewer in `conversation_replay`: binding and input fences, base and target, phase and completed sequence or sub-step, accumulated facts and row state, and pending retirement effects. Encode the checkpoint outside the writer. Each nonterminal step uses one short `commitIfCurrent` to validate the fences and commit progress with `continueWith({})`. Resume after the saved cursor using the saved state. Recheck binding, committed base, stored permissions, and relevant eligibility/support inputs, including at final publication. A topology-only append can wait for the next suffix page without moving the pinned target. If a relevant input changes, discard the work that depends on it and keep only progress whose fences still match. Never reuse invalid progress after disconnect, rebind, or Forget.

**Publish once into the existing tables.** Prepare the differences in rows, members, and origins, plus retirement and observer inputs, before taking the writer. Apply changes in SQL batches in one final transaction without rewriting unchanged rows. The same transaction writes the normal replay basis, runs the existing projection observers, advances the existing projection position, and clears work progress. Intermediate steps neither advance readiness nor notify projection observers. Readers see the previous committed result or the complete new result, with existing permission withdrawal and publication checks throughout. No new serving-generation model, projection tables, or read-path change is needed because only private work progress spans commits. The final write still counts as one turn against the 250 ms limit. If it cannot meet the limit within that boundary, or existing reads cannot meet the access and latency requirements without changing the read path, stop and report the blocker rather than widening the design.

**Accepted exception: the stale-join window (owner decision, 2026-12-06).** The Browse reader admits a row when a member is in an authorized place and does not recheck join proof. This gap exists on unchanged `main` and lasts for a whole import; it is tracked as #98 and is not fixed here. For this build, a join whose only witness was revoked may stay visible in Browse until the stepped rebuild publishes. This is not a reason to stop, and it overrides any sentence in this spec that requires the join itself to be withdrawn before publication. Three things still hold with no exception: the revoked message and its place are hidden at once and are never served at any step; no merge explanation or support from the revoked place is added to any response by this build; and a prepared result computed before the revocation is never published. After publication the join is gone. Do not change the read path to close the window.

**Accepted exception: the large view snapshot (owner decision, 2026-12-10).** On unchanged `main`, the snapshot route builds a view in one pass with a fixed 25 ms thread-CPU budget, so the All view's snapshot returns 503 `storage_unavailable` at 1,500 conversations even with no background work. This is tracked as #99 and is not part of this change. This change must not alter the snapshot route, its budget, or the read path. The responsiveness checks here cover the view directory on the full fixture, Settings, and the snapshot of a small view; the rebuild fixture itself stays at full size.

**Accepted exception: reads right after publication (owner decision, 2026-12-10).** Between a conversation publish and the next view reconcile, the existing reader fails closed with 503 `storage_unavailable` (`snapshot_unsafe_projection`). That code is unchanged here and the gap is tracked as #100. The responsiveness checks in this change cover the rebuild up to final publication; the timing test pauses publication through a fixture-only gate until its reads finish.

**Accepted exception: Linux CI limits (owner decision, 2026-12-11).** The first Linux run of this change (CI run 48683481398) failed two of its own checks without showing a defect in the rebuild. The 12-place import took 47,566 ms against the 45,000 ms budget; on an arm64 Mac under full test load the same import took 12.2 to 12.7 s on this change and 13.3 to 14.4 s on `main`, so the change is not slower and the budget has too little headroom for hosted Linux. The small view's snapshot returned 503 with `snapshot_work_budget_exceeded` during the rebuild, which is #99 at one row. This change therefore leaves the 45 s assertion as it is on `main` (opt-in, arm64 only; enforcing it on Linux belongs to the load harness in #91) and its timing test reads the view directory and Settings only. Where the sections below still mention the Linux import assertion or a small view's snapshot, this paragraph takes precedence.

**Stop between steps.** Use one Jobs attempt per step. Honor `ctx.signal` before reading or computing and after yielding; keep the existing lease checks before and after writes. A rejected or rolled-back step advances neither the cursor nor the projection and cannot schedule work under a lost claim. The existing shutdown path stops Jobs from claiming the next step and releases the service lock after the worker closes. Startup recovery must recognize valid unfinished progress even if the published position equals the ledger head, as on a permission-only rebuild. Do not unblock `conversationProjectionHold` until the existing readiness conditions hold and the rebuild has published.

#### Scope and diagnostics

Follow [ADR-004](../adrs/adr-004-persistence.md) and [ADR-009](../adrs/adr-009-background-work.md). Keep progress private and content-free: no message text, prompts, tokens, or new public log events. Keep existing Jobs outcomes for production diagnostics; use the fixture trace below for per-turn timing, phase, and cursor evidence. Actions during import, the load harness, CI routing, and model-work stalls are out of scope. Do not port #93: its 50 ms limit on every writer turn and staged generations slowed Linux import several-fold. Moving the whole-prefix callback unchanged outside the lock is also insufficient: it would neither checkpoint work nor let the worker handle shutdown reliably.

#### Verification

**Existing correctness coverage.** Keep these tests unchanged:

| Contract | Existing coverage |
| --- | --- |
| Exact placement and split rules | `conversations.test.ts`: “exact gaps, provisional classification, thread extraction, DMs and duplicate shuffled delivery converge through the writer”; “a split keeps new replies with their root and rolls back together with source writes”. |
| Row identity, merge, retirement, and restart | `conversations.test.ts`: “keep the earliest identity, freeze an unread-intermediate cohort, and resolve it after restart”; “later grants do not add messages that were hidden at retirement”; “a restarted writer advances both projections from the durable replay basis”. `source-formation.int.test.ts`: “conversation addresses follow the saved cohort through writer-only merge and split”. |
| Permission and proof withdrawal | `conversations.test.ts`: “a hidden proof cannot combine public rows; gain/revoke does not widen a captured scope”; “access loss clears all consumed results and search and fences an in-flight summary across regain”. `source-formation.int.test.ts`: “emitted conversation reads preserve a rollout split and hide private destinations and property inputs”. |
| Import publication | `conversations.test.ts`: “history pages can publish a Browse prefix but defer generation to the quiet refresh”. |

**New correctness coverage.** Run the existing synchronous replay and the stepped refresh on separate copies of the same synthetic history. Compare addresses and birth order, ordered membership and merge origins, exact retirement sequences and cohorts, saved-address outcomes, and observer effects across merge, split, restart, and concurrent permission loss. Revoke between steps and verify that the revoked message and place are hidden before publication. For a join supported only by withdrawn proof, assert that the join is gone after publication and that a prepared result from before the revocation is never published; the join may remain visible until publication under the accepted exception above. Test a same-head permission rebuild, a topology-only append, and a legacy checkpoint. Use a controlled Jobs clock to expire a claim before step admission and during publication. Assert that the lost claim starts no further work, commits no progress or effects, and the next valid attempt starts from the last committed cursor. Inject a final-transaction failure and verify that the old projection and checkpoint survive intact.

**Linux import baseline.** The reviewer recorded this baseline on unchanged `main` (`740e378`), from the `12-place uninterrupted import` line of the Ubuntu `Integration (3/4)` shard: 30,437 ms in CI run 47684767891 and 34,962 ms in CI run 47554016231. Both are under 45,000 ms, with 10 to 15 s of margin. Use these as the baseline; the lookup below is needed only if they are disputed. Report the candidate's Linux time against them in the pull request. Before changing replay, record the commit, CI run, and `12-place uninterrupted import: … ms` result from a recent Ubuntu integration run on unchanged `main` with the same test and fixture. If no comparable log is available, obtain a baseline for the unchanged base from the existing Linux CI environment with the assertion enabled; do not switch branches or change CI routing to get it. If the baseline exceeds 45,000 ms, stop and report it as a pre-existing blocker without changing the budget, fixture, or timeout. If no baseline can be obtained, report it as unverified rather than assuming that Linux already passes.

**Writer timing trace.** In emitted-service fixture mode only, wrap the existing `ApplicationDatabase.beforeWrite` permit acquire/release pair in `apps/service/src/database-worker.ts`. Take a monotonic timestamp immediately after permit acquisition, before `BEGIN IMMEDIATE`, and another at release after commit or rollback. This measures the full writer reservation, including the SQLite transaction, observers, and before-commit hooks. Mark each rebuild write synchronously at its `commitIfCurrent` call with its phase and a step ordinal; include handoff, checkpoint, and final-publication writes. Send timestamp pairs and their tags to the parent test after release through the private emitted-worker and fixture-child IPC, not a public route or log. Assert that the trace accounts for every tagged turn, contains intermediate commits and the final publication, and has no missing samples. Do not use the existing `writer_wait` diagnostic, which measures time waiting for the permit rather than time holding it.

**Linux pull request timing.** Use the existing Ubuntu Common integration shards and normal `.int.test.ts` discovery. Build a deterministic emitted-service fixture with at least 1,500 conversations and 10,000 messages, a populated committed Browse view (the view directory lists every conversation), a second view small enough that its snapshot succeeds on unchanged `main`, and an eligibility change that forces a full prefix replay and real row/member changes. Assert that the prefix path ran and published. Use fake Slack transports and fake providers only. The added seconds below are estimates, not measured results or new budgets.

| Criterion | CI proof | Expected added time |
| --- | --- | ---: |
| Writer holds for **at most 250 ms per turn** | `source-prefix-rebuild.int.test.ts`, “bounds every prefix rebuild turn while Browse and Settings respond”. Assert the maximum of all timestamp pairs in the writer timing trace, including handoff, checkpoint commits, and final publication. | ~10 s, shared with the reads below |
| Browse and Settings each respond **within 2 s**, with **zero `storage_unavailable`**, up to final publication (#100) | Same test. Exercise the Browse view directory on the full fixture and `GET /v1/settings` through normal HTTP. Do not request any view snapshot (#99). Verify successful typed responses before the trigger, then make repeated requests from the parent while rebuild work is pending. Confirm request overlap with writer turns using the fixture trace. Time each full request, including body reads, with no retries. | ~0 s additional |
| The 12-place import remains **within 45 s** (not enforced on Linux in this change; see the accepted exception) | “Emitted service imports the 12-place workspace newest first, resumes the exact held page, and retrieves originals” in `source-history-import.int.test.ts`. Set the assertion's condition to `process.platform === 'linux' \|\| (process.env.ACCOMPLICE_VERIFY_IMPORT_BUDGET === '1' && process.arch === 'arm64')`. Linux runs the assertion without the opt-in variable; the original arm64 clause remains intact. Leave the timer, fixture, `elapsedMs <= 45_000` assertion, and outer timeout unchanged. | ~0 s additional; the test already runs on Linux |
| **SIGTERM releases the lock within 5 s** without `SIGKILL`; restart resumes | `source-prefix-rebuild.int.test.ts`, “stops on SIGTERM and resumes the committed rebuild step”. On the same size fixture, signal the emitted child after a committed nonterminal step while work is pending. Measure from the parent's `SIGTERM` send to successful acquisition of the service locks; require normal exit and no forced kill. Restart on the same database and assert that the first resumed step uses the last persisted phase/cursor, skips completed prefix work, and reaches the expected projection. | ~10 s |

No existing test's expectations, timeout, budget, or assertion value changes. If a read in scope (the view directory or Settings) fails on unchanged code before rebuilding, or permission loss exposes a gap other than the accepted stale-join window, report it rather than loosening the reader's limit or changing the read path. The full All view's snapshot is out of scope under the accepted exception above. The builder must attempt `pnpm verify` and list the checks it could not run in each build result. The builder sandbox cannot run integration tests or establish Linux timing; report those checks as unrun there and use Linux pull request CI for timing evidence.

## Task list

*(Added by task decomposition stage. This list is for spec review, not implementation authorization.)*

- [ ] **Story: Resume a prefix rebuild without blocking service work**
  - [ ] **Task: Check the unchanged Linux import baseline**
    - **Description**: Find comparable Ubuntu CI timing for the unchanged 12-place import before changing replay.
    - **Acceptance criteria**:
      - [ ] Record the base commit, CI run, and uninterrupted import time, or report that no comparable baseline was available.
      - [ ] If the baseline exceeds 45,000 ms, stop and report the pre-existing blocker without changing the budget, fixture, or timeout.
    - **Dependencies**: None
  - [ ] **Task: Add resumable prefix replay**
    - **Description**: Extract the exceptional rebuild into a stepper in `visibility/replay.ts`. Add the nullable private checkpoint and preserve the ordering and separate eligibility rules of historical and current replay.
    - **Acceptance criteria**:
      - [ ] Page the prefix and persist the phase, cursor, and state needed to resume at the next step, including on legacy hydration and across historical eligibility transitions.
      - [ ] Intermediate steps do not change served rows, serving position, retirement records, or projection observer state.
      - [ ] Ordinary suffix and first-import-prefix work keep their fast path.
    - **Dependencies**: Task: Check the unchanged Linux import baseline
  - [ ] **Task: Fence and publish a rebuild**
    - **Description**: Connect the stepper to the existing refresh job and startup recovery. Prepare changed-only publication and apply it atomically to the existing tables.
    - **Acceptance criteria**:
      - [ ] Lease loss, shutdown, or invalidated inputs prevent obsolete work from advancing. Valid committed progress survives restart, including when the ledger and published positions match.
      - [ ] The final transaction publishes rows, retirements, the replay basis, and observer effects together or rolls them all back.
      - [ ] No new serving generation, projection table, endpoint, or read-path change is introduced. Stop and report if the final write or existing reads cannot meet the contract within scope.
    - **Dependencies**: Task: Add resumable prefix replay
- [ ] **Story: Prove correctness and responsiveness on Linux**
  - [ ] **Task: Compare stepped and synchronous replay**
    - **Description**: Add deterministic equivalence and fault tests using the current synchronous path as the reference.
    - **Acceptance criteria**:
      - [ ] Merge, split, restart, and concurrent withdrawal preserve address identity, membership order, merge origins, retirement cohorts, saved-address outcomes, and observer effects.
      - [ ] Permission loss hides withdrawn material and unsupported grouping before final publication. A lost lease or failed transaction cannot commit stale effects.
    - **Dependencies**: Task: Fence and publish a rebuild
  - [ ] **Task: Add Linux service timing checks**
    - **Description**: Exercise the large synthetic rebuild through the emitted writer and normal service routes. Capture full writer reservations through fixture-only IPC without changing CI routing.
    - **Acceptance criteria**:
      - [ ] The parent receives a complete writer trace from permit admission through release, including checkpoint and final-publication turns.
      - [ ] Linux PR CI checks every rebuild writer turn against 250 ms, overlapping Browse and Settings reads before final publication against 2 s with zero `storage_unavailable`, and SIGTERM lock release against 5 s without `SIGKILL`.
      - [ ] Restart resumes at the last committed step. The existing opt-in arm64 import assertion is unchanged.
    - **Dependencies**: Task: Fence and publish a rebuild
  - [ ] **Task: Record replay wiring and verification**
    - **Description**: Update the agent code map, replay notes, and decision record in the build change. Report verification outcomes and sandbox limitations.
    - **Acceptance criteria**:
      - [ ] The build commits the relevant `context-agent/` updates and leaves no uncommitted files.
      - [ ] The build reports `pnpm verify` outcomes and identifies unrun integration and Linux timing checks without claiming they passed.
    - **Dependencies**: Task: Compare stepped and synchronous replay; Task: Add Linux service timing checks
