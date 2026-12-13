---
created: 2026-12-13
last_updated: 2026-12-13
status: approved
issue: 99
specced_by: autocatalyst
---
# Enhancement: Bound populated view reads

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) gives Browse an authorized, ordered snapshot and view directory, then resumes live updates from the snapshot's marker. [Grouped views, pins, and triage](feature-grouped-views-pins-and-triage.md) adds group records and occurrences to that contract.

## What

Browse loads complete built-in conversation views and accurate directory counts on a populated workspace. All loads at least 1,500 conversations through the normal HTTP route. At that scale the directory loads both while idle and during rebuild work, and a one-row Catch up view loads during rebuild work. A large response takes more turns instead of requiring a longer turn or showing a partial list.

## Why

On unchanged `main` at `740e378`, the #94 synthetic probe found that All returned 503 `storage_unavailable` on all three requests at 1,500 conversations and 10,507 messages, with jobs stopped. The provider alone took about 82–90 ms of thread CPU on arm64 macOS, before HTTP encoding. Retrying the same one-pass read could not make it fit within 25 ms.

Linux PR #101 exposed two more cases. Run `48683481398`, Integration (4/4), logged `snapshot_work_budget_exceeded` for a one-row `local-catch-up` snapshot during a rebuild. Run `48890871220`, Integration (4/4), returned 503 for `/v1/views` before a rebuild and logged only `publication_unavailable`. The directory passed on the earlier runner, and both reads passed on arm64 Mac. A small snapshot still reads the populated embedded directory, so its row count does not bound its work. The generic directory log does not establish the historical failure's cause; measure the directory separately before the fix.

## User stories

- A user with a populated workspace can open All and see every authorized row without a size-induced service-unavailable loop.
- A user can open a small Catch up view during rebuild work while the committed view remains safe to serve.
- A user can see accurate Browse counts before and during rebuild work without seeing counts from an unfinished projection.

## Design changes

*(No interface changes.)*

The current client makes one request and installs one complete result. Keep the existing loading, catch-up, error, and live recovery behavior. Do not add client pagination, partial rows, or a new retry contract. The snapshot's embedded directory is its baseline; a separately fetched directory does not replace it.

## Technical changes

### Affected files

- `apps/service/src/live/{transport,providers}.ts` — add resumable REST reads and final admission; keep the synchronous replay path and its limits.
- `apps/service/src/{attention-live,view-reads}.ts`, `packages/views/src/{projection,grouping}.ts`, and the owning read ports — share existing view semantics and add indexed, resumable row, count, proof, and group work.
- `packages/store/migrations/` and store schema/read wiring — add the private view-read revision and dependency guards using the normal migration workflow. Allocate the migration against the implementation base; do not reuse #94's migration number.
- `apps/service/src/live/transport.test.ts`, colocated `.int.test.ts` coverage, and test-only fixture support — exercise races, CPU limits, and the released HTTP and SSE contracts. Use the existing emitted-service harness and Linux Common integration discovery.
- `context-agent/wiki/{code-map,live-stream}.md` and `context-agent/decisions/` — record the fence, bounded operations, and synthetic proof in the implementation change.

### Changes

#### Scope and compatibility

Change `GET /v1/views` and `GET /v1/views/:viewId/snapshot` for built-in conversation views, including the embedded directory and grouped results. Keep authentication, owner scope, `no-store`, response schemas, row and group order, distinct and unread counts, marker encoding, unknown-view handling, and existing catch-up and error responses. Keep other providers, settings, previews, actions, conversation rebuild policy, and SSE replay out of scope. SSE keeps withdrawals first, advances checkpoints on `caught-up`, and uses the existing `snapshot-required` fallback for unsafe or over-budget replay. Do not route SSE through the REST continuation or suppress frames to fit a budget. Verify the released contract and bootstrap and resume with an unchanged SDK. Return to the spec gate if a wire or client change proves necessary.

Prove a support floor of 1,500 authorized conversations in All with the #94 fixture shape; do not add a row-count ceiling. This applies to healthy storage and settled, authorized projections, including the previous committed projection while a rebuild prepares a replacement. It does not promise success through access uncertainty, #100's reconcile window, or continuous input changes that prevent a consistent read. Neither the support floor nor the old measured failure range is a universal limit.

#### Read and assemble in bounded turns

1. In a short `PublicationPermit.run` and `readCommitted` callback, capture the database identity, log head, view-read revision, readiness and import/catch-up inputs, and the grouping time basis where applicable. Keep plain request-local continuation state. Do not hold a transaction, cursor, prepared statement, or provider scope across a yield.
2. Traverse membership by indexed `(viewId, ordinal)` keyset, starting with pages of at most 32 candidates. A page is a ceiling, not a unit of time: yield between candidates and within variable-cost subordinate traversals, saving the completed key and partial state. Prove visibility before adding a member to an unread or total count. Do not query raw counts, silently drop an unsafe member, or render other views' rows to count them. Share proofs only within the same request and read basis.
3. Keep existing row-property, title, attention/action, and visibility rules. Bound single-row work as well as top-level loops. Page candidate members before variable-cost filtering, use indexed point reads where possible, and split large support lists, reference lists, and value encoding into resumable operations. A SQL `LIMIT` after an unbounded scan or sort is not a bound. Verify query plans and test a high-fan-out row as well as many short rows. Do not truncate existing contract values to fit the timer.
4. For grouped results, derive buckets incrementally from current authorized values using the existing comparator and a fixed grouping time basis. Compare the derived order and member sequences with indexed traversal of stored group and occurrence order. Preserve finite empty buckets and multi-valued occurrences. Sort and compare large collections in resumable steps rather than sorting or serializing them in one turn. Recheck the applicable local date boundary before admission and restart if the grouping basis expired.
5. Validate with the existing component schemas and check envelope invariants during assembly: exact counts, no missing or duplicate rows, correct group references and order, and one basis for rows, directory, and marker. Encode bounded fragments and assemble a single response buffer in bounded copies. Do not depend on whole-result validation, serialization, buffer concatenation, or a loop of socket writes in the final turn. After the last fence and budget check, submit the assembled buffer once under the permit with the existing headers. Count synchronous submission in the measured turn; do not wait for socket drain under the permit. No success bytes go out before validation.

Use `process.threadCpuUsage()` for every synchronous REST read turn, including assembly outside the permit. Start a new budget only after yielding to the event loop, not after a function call or microtask. Aim to yield by 12 ms of thread CPU, leaving headroom for the next bounded primitive and cleanup. Check before and after operations that can consume headroom. Synchronous native calls cannot be preempted by the clock; bound candidate ranges, byte copies, and other primitive inputs and measure the largest supported units, including the final send. A post-call check alone is not a bound. If a unit cannot fit, split or replace it before claiming support. Keep the 25 ms threshold; do not move an unsliced pass to another thread or count only permit-held work.

Release the permit and close the read scope before yielding. Rejoin the normal reader FIFO so writers, streams, and unrelated requests can make progress. Preserve existing per-acquisition queue and wait limits. Bound simultaneous preparations with the admission policy or an equivalent private preparation queue. Release preparation slots and discard request-local bytes and proofs on abort, close, shutdown, or failure. Keep no durable payload or cross-request cache.

#### Publish one consistent result

Each read turn checks the captured database identity, log head, and view-read revision before adding data. The final turn reacquires the publication permit and rechecks those fences, readiness, time-sensitive inputs, and socket availability immediately before submission. A writer cannot commit between that check and submission. The snapshot marker is the captured committed log head, not the private revision or a page cursor. The directory returns a complete unmarked result from one read basis.

Use a private monotonic SQLite revision updated in the same transaction as changes to read inputs. Inventory the actual transitive dependencies: saved definitions, membership, group placements and projection state; source binding and permissions, messages and conversation placements; property values, reference names, support/withdrawal and attention state; and relevant history and time-zone configuration. Track every column on a dependency table unless its exclusion is proved irrelevant. Inserts and deletes on guarded tables advance the revision. An update advances it only when at least one tracked value changes. Use null-safe OLD/NEW value comparisons, with exact text/blob comparison where needed; SQL naming a tracked column in `SET` is not evidence of a change. Test identical values, unchanged NULLs, both directions of a NULL transition, actual value and key changes, and rollback. A delete followed by insert is conservatively invalidating even if it restores the same values; do not treat it as an identical-value `UPDATE`.

Unchanged guarded `UPDATE`s, job leases, and private rebuild progress that change no read inputs must not bump the revision. The log head is an independent fence: if an otherwise identical rewrite appends a change-log entry, the head still invalidates the attempt. Test both cases; do not suppress real log entries or exempt a serving input to make the overlap test pass. The private revision carries no payload, adds no live position, and does not replace a readiness check. Measure the guards' writer cost on import and rebuild publication against existing budgets.

On a changed fence or expired grouping basis, discard the whole attempt. If the new state is ready, restart at most twice within the same request and honor cancellation. If churn prevents a stable read, return the existing unavailable response with a separate content-free read-invalidation diagnostic. Keep existing unsafe, unsettled, and import/catch-up responses. A genuine overrun before admission aborts without success bytes or an internal overrun retry: retain `snapshot_work_budget_exceeded` and add `directory_work_budget_exceeded`, both with the existing public 503 `storage_unavailable` mapping. Do not label permit expiry, stale attempts, or projection rejection as CPU overruns. Once socket submission starts, do not try to replace a success response with a 503; a native submission exceeding the bound fails the real-clock proof and must be addressed before release.

**#100 is separate.** A rebuild can commit a changed conversation projection before Views reconciles it. Preserve the existing fail-closed outcome in that window, including `snapshot_unsafe_projection` where that is today's result. Do not send the old payload or treat this outcome as budget exhaustion. Test the window independently and show a fresh read succeeds after reconciliation. Do not fix the handoff or the separate stale-join problem here.

#### Verification and evidence

- **Measure the pre-fix All failure range.** Before changing production behavior, use `740e378` on main with only synthetic test support. Read the #94 fixture or `context-agent/wiki/fixtures/browse-populated-baseline.patch` from its existing ref without switching to it. Vary the conversation count while keeping message/row shape, definitions, and access mix comparable. Settle each view, stop jobs, and probe normal HTTP with the real clock. Sweep from a known pass through 1,500, then refine between the highest consistently passing and lowest consistently budget-failing size. Run at least three warm requests per size, record first requests separately, and report any mixed range. Record runner/OS/architecture, runtime, build and fixture revisions, row/message counts, job state, HTTP status and diagnostic. Measure on arm64 macOS and on comparable Linux CI where available; label any unmeasured range. Count only confirmed CPU overruns toward the range. The same 1,500-row expected-200 test must fail on unchanged main production behavior with 503 `storage_unavailable` and `snapshot_work_budget_exceeded`, not a setup error.
- **Measure and classify the pre-fix directory on Linux.** On the same type of Ubuntu Common integration runner used for the candidate, run the normal authenticated `GET /v1/views` at 1,500 settled All rows before triggering a rebuild. Use the real work clock, unchanged 25 ms budget, and existing permit and request behavior. Add fixture-only observation at the point a refusal is produced, before `listViews` or the permit collapses reasons into `PublicationUnavailable`. Distinguish `WorkBudgetExceeded`, unsafe/unready or missing projection, service/socket closure, permit queue rejection or wait expiry, and other errors. For each cold and repeated warm attempt record the status, cause if refused, reader-thread CPU used up to completion or rejection when admitted, and signed margin `25 ms − CPU used`; record permit wait separately and leave CPU/margin unavailable if work never started. Publish the samples beside the All failure range with Linux runner, shard/run, SHA, fixture and job conditions. If the directory does not fail, record the observed headroom and that run `48890871220`'s cause remains unconfirmed. If a reproducible non-budget failure remains, report the cause and return to review rather than claiming this work fixes it or weakening the fixture. The observation must not affect admission or the public response.
- **Prove normal HTTP in Linux PR CI.** Run the existing emitted-service Common integration shard over authenticated loopback with real clocks. Use the #94 data shape: at least 1,500 All rows, about 10,500 synthetic messages, and one settled Catch up row. Require 200 for All and the directory while idle, and for the directory and `local-catch-up` snapshot during active rebuild work while the committed view remains safe. Validate the released schema and the exact ordered distinct refs, counts, group records if configured, directory entries and snapshot marker against the expected committed projection. For both during-rebuild routes require repeated successful requests with proven overlap, not retries that hide failures. Record CI run, shard, SHA, real per-turn CPU maxima including assembly and admission, separate permit wait, and full response time.
- **Prove actual rebuild overlap and no-op stability.** Reuse #94's synthetic seed and phase/permit tracing. If #94 is in the base, gate only final publication until the measured reads finish, require overlap with a nonterminal active rebuild turn, and confirm eventual publication. Otherwise run the base's real rebuild on the populated prefix with inputs that leave the admitted view settled during the read, and prove the rebuild ran. Check #94's exact checkpoint scenario in an isolated test composition if needed; do not land its production changes in #99 or write to its branch or PR #101. In addition to the active rebuild proof, use a fixture barrier to commit actual value-identical `UPDATE`s to guarded projection rows during a nonterminal rebuild turn, after each route starts and before admission. Exercise these on the real writer without changing the serving state or emitting a new log position. Assert SQL matched rows, the revision and head stayed unchanged, neither request restarted, and both returned 200 with the full expected body. A queued job, synthetic load loop, idle wait at the final gate, or success only after #100 clears does not prove concurrency.
- **Exercise failure and compatibility deterministically.** Use a controlled clock to test normal yields and genuine overruns in row and directory work and before final submission. Assert the exact diagnostic, public error mapping, and absence of success bytes. Force a withdrawal and a same-head read-input mutation across yields and after encoding but before admission. Test rollback, an irrelevant checkpoint commit, a changed head, changed definition/order and group reference, and an expired grouping date basis. Cover empty settled views, import catch-up, grouped fan-out, disconnect/shutdown cleanup, writer progress between turns, and snapshot-to-SSE resume with `caught-up`, withdrawals and resnapshot fallback. A controlled clock proves the failure branches, not Linux timing.

Use only generated data, temporary isolated service roots, fixture credentials, and fake transports and providers. Do not use live Accomplice, owner data, or real Slack/model credentials. Diagnostics carry bounded reason codes and timings, not refs, payloads or tokens. Keep #94's branch and PR #101 read-only. Future authorized commits use the repository-approved identity. No new timings were measured at the spec gate. The authoring attempt at `pnpm verify` stopped before any group ran because the sandbox denied pnpm's bootstrap directory; run it during implementation and report any unrun groups separately from passes.

#### Alternatives and risks

Raising the ceiling trades a size failure for longer turns. Client paging would change the snapshot/resume contract and could expose partial results. A global commit fence avoids a dependency inventory but can discard every attempt during job-only checkpoints. Unfenced reads can mix revisions or publish withdrawn content.

A dedicated read-only connection could pin one WAL snapshot across yields, giving consistent assembly without writer triggers. It would pin WAL history until the slowest read finishes and require its own connection, lifetime, cancellation, and WAL growth limits. It would not make an old snapshot safe to publish: final admission must still prove current permissions, bindings, readiness and time-sensitive inputs. Checking only a log head can miss a same-head change; rechecking all affected rows in one permitted turn reintroduces unbounded work. A narrower final fence could reduce writer scope, but only with a proved inventory of every input that can make the pinned result unsafe. Prefer short existing read scopes and a transactional view-input fence. If its dependency coverage or measured writer overhead cannot be justified, bring that tradeoff back to the spec gate instead of loosening the guard.

## Task list

*(Planning output for human review; not authorization to implement.)*

- [ ] **Story: Establish the pre-fix baseline**
  - [ ] **Task: Reproduce and measure All on main**
    - **Description**: Adapt the #94 synthetic fixture or probe and run the normal All HTTP regression and count sweep before changing production behavior.
    - **Acceptance criteria**:
      - [ ] The same 1,500-row expected-200 assertion fails on main with 503 `storage_unavailable` and `snapshot_work_budget_exceeded`.
      - [ ] Evidence records the passing/failing range, mixed results if any, counts, runner and runtime, revisions, and cold/warm conditions.
    - **Dependencies**: None
  - [ ] **Task: Classify and measure the main directory read on Linux**
    - **Description**: Add fixture-only cause observation before the generic publication mapping and measure the idle populated directory on comparable Ubuntu integration CI.
    - **Acceptance criteria**:
      - [ ] At 1,500 rows the baseline records per-attempt status, underlying cause where applicable, admitted thread CPU and signed 25 ms margin, and separate permit wait beside the All range.
      - [ ] Evidence distinguishes reproduced causes from the unconfirmed historical failure without changing the clock, permit, or response.
    - **Dependencies**: Task: Reproduce and measure All on main
- [ ] **Story: Serve complete view reads in bounded turns**
  - [ ] **Task: Fence view read inputs**
    - **Description**: Add the private revision and value-change guards; verify the read basis during traversal and final admission.
    - **Acceptance criteria**:
      - [ ] Same-head value and NULL changes advance the revision and invalidate prepared results; identical-value updates and rollback do not. An independent head change still invalidates an attempt.
      - [ ] Withdrawal before send cannot leak stale rows or counts. The revision stays private and writer measurements preserve existing budgets.
    - **Dependencies**: None
  - [ ] **Task: Bound directory and row traversal**
    - **Description**: Add indexed, resumable membership, proof, count, and rendering operations. Share directory work between the REST routes.
    - **Acceptance criteria**:
      - [ ] Pages and large single-row lookups resume without gaps or duplicates; counts match authorized settled projections, including empty views.
      - [ ] A yield releases the permit and lets a writer progress without retaining a database scope.
    - **Dependencies**: Task: Fence view read inputs
  - [ ] **Task: Bound grouped results and response admission**
    - **Description**: Slice grouping, validation, encoding, and assembly. Submit one complete response under the final fence and handle cancellation and genuine overruns.
    - **Acceptance criteria**:
      - [ ] Group order, multi-valued placements, counts, import behavior, and date boundaries match the existing contract.
      - [ ] Forced overruns produce the correct diagnostic and existing public error with no success bytes. Ordinary yields and #100 are not mislabeled.
      - [ ] An unchanged SDK installs the result and resumes SSE from its marker with unchanged withdrawal and recovery behavior.
    - **Dependencies**: Task: Bound directory and row traversal
- [ ] **Story: Prove populated Browse on Linux PR CI**
  - [ ] **Task: Run real-clock scale and contention tests**
    - **Description**: Run the #94 synthetic fixture shape on the normal integration shard; record active rebuild overlap, no-op rewrite results, and real-clock turn samples.
    - **Acceptance criteria**:
      - [ ] Normal HTTP returns the complete All snapshot at 1,500 or more rows and a correct idle directory. The directory and one-row Catch up both return 200 during proven rebuild overlap, with every read turn below 25 ms thread CPU.
      - [ ] Identical guarded rewrites during both reads leave the revision and head unchanged; neither request restarts, and both bodies remain complete and correct.
      - [ ] The independent #100 case fails closed as before and serves a fresh response after reconciliation.
    - **Dependencies**: Task: Classify and measure the main directory read on Linux; Task: Bound grouped results and response admission
  - [ ] **Task: Record support evidence and run repository verification**
    - **Description**: Update agent docs with the read fence, reproducible synthetic baseline, and Linux proof; run the repository's verification command.
    - **Acceptance criteria**:
      - [ ] Notes state the proven size floor, old All failure range, and pre-fix directory CPU and cause evidence under named conditions.
      - [ ] `pnpm verify` results distinguish passing and unrun groups; neither #94's branch nor PR #101 was changed.
    - **Dependencies**: Task: Run real-clock scale and contention tests
