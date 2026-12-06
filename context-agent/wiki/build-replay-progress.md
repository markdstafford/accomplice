# #87 implementation progress

## Bound replay and keep imports interactive

| Spec task | State |
| --- | --- |
| Add replay storage and upgrade cursors | Built. Migration 0036 keeps generation zero serving when authorized. Migration 0037 adds private reducer lanes and separate outer, nested and intra-operation output cursors. Earlier unpublished output-only drafts are reclaimed without moving the serving marker. |
| Split ordered replay and fence promotion | Partly built. Production refresh commits normalized operations and retirement pages in order, including resumable nested eligibility and final serving passes. Writer pages and pointer flip remain lease- and authority-fenced. The 1,500-conversation/10,000-message wall-hold test passes locally. A single large component can still require one reader-side graph calculation; graph internals and large observer cohorts need finer substeps. |
| Serve safe generations during bootstrap and rebuild | Scaled authenticated warm and cold upgrades and authority rebuilds pass locally. Concurrent revocation fences a held generation, keeps unaffected Browse and action scope live, and replaces the old generation within 30 s. A different viewer starts cold after prior promotion and sees no old rows or premature action receipt. The new full interactive import matrix is still open. |
| Reserve action scope before accepting history debt | Partly built. Migration 0038 fences one private and one accepted page. Migration 0039 indexes installed and new model-cut dependencies; ordinary inserts can certify disconnected neighborhoods inside a place. A direct action can use a promoted row after its structural acknowledgement without waiting for other rows. A warm waiter can open its cut before debounce and temporarily lend the exact refresh and normalization keys live priority. Oversized-page prepared roots, the 16-turn reservation, complex same-place graph certification, and the fixture's 125 ms and maximum-debt assertions remain open. |
| Seal finite observer cuts and admit live replies | Partly built. Existing staged structural acknowledgements, model-release-on-stop and own-reply waits remain in use. The full backlogged boundary and heavy observer coverage is not complete. |
| Verify shutdown and checkpoint resume | Built for the focused replay fixture. Emitted SIGTERM tests stop inside committed suffix and nested eligibility operations, reacquire the lock in under five seconds, and resume the same build. Final placement, IDs, merge origins and retirement cohorts match the legacy oracle through grant, revoke, merge and split. The tests are not the shared large-load matrix. |


## Establish the shared harness and PR slice

- **Build fixture modes and readiness scenarios — partly built:** an opt-in, authenticated emitted side scenario seeds a 12-place, 1,500-conversation, 10,000-message installation. This exercises upgrade, not a history import in three model modes. Five busy checkpoints including maximum debt remain open.
- **Prove inventory coverage and stage settling assertions — partly built:** sealed types match `jobs.md`. An executable parity manifest and the full cross-mode claim/drain/quiet audit remain open.
- **Make the grouping pair regression deterministic — complete from earlier rounds:** both schedules, unrelated wake and matching claim/dispatch/effect are covered.
- **Route the Linux PR slice — partly built:** the selected hosted shard now runs the isolated writer wall check without adding it to the ordinary Mac verification path. The full interactive slice, scheduled matrix and matched timing evidence are not implemented.

## Recover model work and explain stops

- **Classify unsent calls and implement recovery allowances — existing implementation untouched this round.**
- **Recover unsettled calls without restarting — existing implementation untouched this round.**
- **Wake rejection-headroom waits on every settlement — existing implementation untouched this round.**
- **Show runtime stops and legacy holds in Settings — existing implementation untouched this round.**
- **Enable full recovery matrix and record CI cost — untouched:** no scheduled full matrix, recovered-mode settling audit or matched hosted budget result yet. These remain in scope.

## Production replay audit

The emitted database worker always installs the staging reader and generated
projection. It does not pass the legacy planner to the conversation owner.
`Conversations.#project` refuses to run with a staging reader.
`projectSuffix` is gated to non-staged fixture construction; so are the legacy
refresh/reply branches and the `#current` fallback for non-generated fixture
readers. The reader's legacy `prepareReplaySnapshot` invocation remains
available to the focused planner/oracle fixtures; the emitted refresh uses
`stage` instead. No prompt or recipe changes.

The scheduler regression drains sixteen synthetic continuations under full
shared admission, with spacing at most 125 virtual ms. This isolates the
priority lane only; it does not assert an accepted history page has sixteen
turns or fewer. A private raw page still requires a provisional action root
before oversized publication can be certified. See [commands](commands.md)
for local timing and the outstanding import throughput budget.

The single local `pnpm verify` run passed static/unit, including migration
drift, in 77.309 s. The sandbox denied IPv4 loopback in browser and integration
preflight and in two native transport tests; packaging was not reached.
Focused emitted tests ran against injected transport. The worktree Git index
is outside the writable sandbox; the host must commit the changes.

## Host regression pass (b3ce321 → next build)

The host reported 27 integration failures in 13 files at b3ce321. Do not
mark them verified until the host reruns the integration group. The fixes
address these observed symptoms without changing the existing failing tests:

| Host integration file | Expected effect of this pass |
| --- | --- |
| `lifecycle.int.test.ts` (3) | Immediate live cut scheduling and targeted reconciliation restore the fake-clock settlement window after merge and split. Missing ACL rechecks advance from the persisted due time, not dispatch jitter. |
| `source-lifecycle.int.test.ts` (2) | Detail waits for the accepted live cut; acknowledged introduction invokes reconsideration after placement; lifecycle recalculates the selected row and its still-permitted activities. |
| `source-formation.int.test.ts` (1) | After the HTTP publication fence rejects the old response, the retry waits for authorized replay before resolving the saved row again. |
| `source-grouping-fences.int.test.ts` (3) | Live detail waits through the captured cut so a temporarily invalid retained proof is not mistaken for the final address verdict. A genuinely denied address still returns 404. |
| `source-generated.int.test.ts` (2) | Address lookup waits for placement; a virtual clock advance first settles pending live placement so generated debounce windows start on the intended side of the advance. |
| `source-topics.int.test.ts` (2), `source-topic-reconciliation.int.test.ts` (6) | Direct row reconciliation restores topic proof/mapping publication and assignment enqueueing; assignment-list reads wait through in-flight live placement. |
| `source-topic-attention.int.test.ts` (2) | Direct topic and asks/policy reconciliation restores initial mapping and admitted-ask readiness. |
| `source-asks.int.test.ts` (1), `source-attention-actions.int.test.ts` (1), `source-attention.int.test.ts` (2), `onboarding.int.test.ts` (1), `sources.int.test.ts` (1) | No-import row acknowledgements run the normal asks, lifecycle and attention callbacks rather than a bulk seed; explicit history and Slack access fences still park model dispatch. |

The test report's 831 s integration includes timeouts in those files. The
276 s emitted 12-place import has a separate structural slowdown: compared
with main's batch admission and import-long replay hold, message intake now
admits one history/thread descriptor, commits a private response in one
attempt, accepts in another, then waits for normalization, a fixed-target
promotion and structural acknowledgements before accepting the successor.
Each cut still performs some work proportional to the retained state
(reader basis hydration/comparison, indexed output diff, and view
reconciliation). This is a code-path diagnosis, not a host timing profile;
none of those costs are claimed removed in this regression pass.

At that commit the known-failing warm test had been removed. The next pass
restores it with a populated, settled installation and the same availability
limits. Both upgrade checks remain opt-in for the load fixture.

Local verification: seven focused Conversations tests and the ACL cadence
test passed. `pnpm verify --only static-unit` passed in 61.335 s, including
format, migrations, OpenAPI, lint, typecheck, and units. Integration was not
run in the sandbox as directed; browser, native, and packaging were not
selected for this pass. No new migration was needed.

## Retained Browse and import overhead

Flat Browse now renders bounded pages of the persisted placement index.
Each page rechecks current permission. If a commit changes the captured
head, all rendered data is discarded before any socket bytes are sent. The
read CPU ceiling is unchanged for each turn; grouped snapshots use the
existing proof path. Sustained head churn and the scaled concurrent
authority-rebuild scenarios have not been certified.

The warm fixture installs the #86 oracle checkpoint and its saved flat
View index directly, then holds private conversion. The 5 s read/action
deadlines start at upgrade readiness. The warm test asserts all 1,500
Browse rows and a successful receipt; the cold case still checks typed
catch-up, no premature receipt, and 30 s promotion. Neither case uses an
external provider. Retrying the initial paged implementation exposed
startup publication churn from the bulk lifecycle seed and the attention
policy sweep, which now wait for the conversion cut. This does not gate
live callbacks or exact-scope actions.
Both focused emitted upgrade cases passed locally in 10.31 s including
fixture setup and shutdown; the availability assertions use their own
5 s and 30 s deadlines.

Dirty view batches now use one durable reconcile obligation and batched
survivor permission probes. The unchanged 12-place resume test passed
locally in 312.26 s with other checks running; that does not establish a
throughput improvement or a matched hosted comparison. The page-acceptance
serialization and remaining history replay cost are not removed. No change
to action-credit reservation, the three-mode harness, or CI routing. The 27
prior host integration failures still require a host rerun; narrow sandbox
emitted checks are not that run.

## Import throughput follow-up

`EXPLAIN QUERY PLAN` showed that a correlated batch visibility query could
scan the entire generation range once per address. A non-legacy root now
probes version intervals through the member-address index and still joins
current messages and place permission. Saved View ranks have gaps so small
reorders keep unaffected placements fixed; a dense installed index can
rebalance if there is no room. The replay reader encodes only changed
natural-keyed historical rows when the base is cached. With a settled
history predecessor, refresh can close the new cut and open its draft in
one commit. The accepted-page cap, authority fence and observer wake are
not relaxed.

The unchanged two-path 12-place case passed in 131.41 s locally before the
last cut-start optimization (59.444 s uninterrupted). With the final
optimization and the existing arm64 timing assertion enabled, it reached
the final assertion at 54.073 s uninterrupted and failed the 45 s limit.
This remains a throughput blocker despite the improvement. No full host
integration rerun, accepted-credit implementation, or shared matrix was
completed in this pass.
