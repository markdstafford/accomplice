# #87 implementation progress

## Bound replay and keep imports interactive

| Spec task | State |
| --- | --- |
| Add replay storage and upgrade cursors | Built. Migration 0036 keeps generation zero serving when authorized. Migration 0037 adds private reducer lanes and separate outer, nested and intra-operation output cursors. Earlier unpublished output-only drafts are reclaimed without moving the serving marker. |
| Split ordered replay and fence promotion | Partly built. Production refresh commits normalized operations and retirement pages in order, including resumable nested eligibility and final serving passes. Writer pages and pointer flip remain lease- and authority-fenced. The 1,500-conversation/10,000-message wall-hold test passes locally. A single large component can still require one reader-side graph calculation; graph internals and large observer cohorts need finer substeps. |
| Serve safe generations during bootstrap and rebuild | Partly built. The file-backed warm test holds conversion while exact unchanged scope remains usable and permission is withdrawn. The emitted SIGTERM fixture checks that a cold, private build writes no action receipt. Authenticated 5 s/30 s warm and cold checks at the specified volume remain open. |
| Reserve action scope before accepting history debt | Partly built. Warm action misses can wait up to two seconds outside the writer and publication permit for indexed dirty scope (or a conservative complex marker) and the serving frontier, then retry the normal token and receipt transaction. A waiter can pull forward the open cut's deadline. Private history preparation, one accepted page, 16 actual replay-turn credits, complex-scope certification and a proven 125 ms priority bound remain open. |
| Seal finite observer cuts and admit live replies | Partly built. Existing staged structural acknowledgements, model-release-on-stop and own-reply waits remain in use. The full backlogged boundary and heavy observer coverage is not complete. |
| Verify shutdown and checkpoint resume | Built for the focused replay fixture. Emitted SIGTERM tests stop inside committed suffix and nested eligibility operations, reacquire the lock in under five seconds, and resume the same build. Final placement, IDs, merge origins and retirement cohorts match the legacy oracle through grant, revoke, merge and split. The tests are not the shared large-load matrix. |


## Establish the shared harness and PR slice

- **Build fixture modes and readiness scenarios — partly built:** the existing 12-place emitted fixture and focused 1,500-row/10,000-message SQLite writer regression are separate. There is no full emitted three-mode fixture or maximum-debt checkpoint yet.
- **Prove inventory coverage and stage settling assertions — partly built:** sealed types match `jobs.md`. An executable parity manifest and the full cross-mode claim/drain/quiet audit remain open.
- **Make the grouping pair regression deterministic — complete from earlier rounds:** both schedules, unrelated wake and matching claim/dispatch/effect are covered.
- **Route the Linux PR slice — partly built:** the selected hosted shard now runs the isolated writer wall check without adding it to the ordinary Mac verification path. The full interactive slice, scheduled matrix and matched timing evidence are not implemented.

## Recover model work and explain stops

- **Classify unsent calls and implement recovery allowances — existing implementation untouched this round.**
- **Recover unsettled calls without restarting — existing implementation untouched this round.**
- **Wake rejection-headroom waits on every settlement — existing implementation untouched this round.**
- **Show runtime stops and legacy holds in Settings — existing implementation untouched this round.**
- **Enable full recovery matrix and record CI cost — untouched:** no scheduled full matrix, recovered-mode settling audit or matched hosted budget result yet. These remain in scope.

This round did not change the shared harness, CI routing, or model-stall
implementations. Current measurement evidence is in
[commands](commands.md#87-replay-writer-hold).

Focused verification passed the two emitted SIGTERM oracle cases, the emitted
held-page Browse/setup/action regression, both planner tests, and the portable
conversation/replay suites. In the single local `pnpm verify`, static/unit
passed in 76.350 s. Browser and common integration were blocked by IPv4 bind
EPERM. Native SQLite/launch-plist units passed; two native Rust transport tests
failed on the sandbox's loopback bind (14 others in that suite passed).
Verification stopped before packaging. Hosted timing remains unmeasured.
The sandbox denied the worktree's `index.lock`; the host commit step is needed.
