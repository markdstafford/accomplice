# #87 implementation progress

## Bound replay and keep imports interactive

| Spec task | State |
| --- | --- |
| Add replay storage and upgrade cursors | Built. Migration 0036 keeps generation zero serving when authorized. Migration 0037 adds private reducer lanes and separate outer, nested and intra-operation output cursors. Earlier unpublished output-only drafts are reclaimed without moving the serving marker. |
| Split ordered replay and fence promotion | Partly built. Production refresh commits normalized operations and retirement pages in order, including resumable nested eligibility and final serving passes. Writer pages and pointer flip remain lease- and authority-fenced. The 1,500-conversation/10,000-message wall-hold test passes locally. A single large component can still require one reader-side graph calculation; graph internals and large observer cohorts need finer substeps. |
| Serve safe generations during bootstrap and rebuild | Partly built. The file-backed warm test holds conversion while exact unchanged scope remains usable and permission is withdrawn. The emitted SIGTERM fixture checks that a cold, private build writes no action receipt. Authenticated 5 s/30 s warm and cold checks at the specified volume remain open. |
| Reserve action scope before accepting history debt | Partly built. Migration 0038 stages one message page privately per run. Acceptance fences its cursor and source authority and writes one accepted-page debt; the action frontier clears it and wakes the next stage in the same commit. The emitted restart/cancel cases exercise the blocked private page. Indexed merge-anchor and proof dependencies keep disconnected rows actionable through complex changes; active model cuts retain the fallback fence. Open: preparing an oversized page's actual action root before acceptance, reserving at most 16 reducer turns, and measuring the 125 ms continuation and maximum-debt action. |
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

## Production replay audit

The emitted database worker always installs the staging reader and generated
projection. It does not pass the legacy planner to the conversation owner.
`Conversations.#project` refuses to run with a staging reader.
`projectSuffix` is gated to non-staged fixture construction; so are the legacy
refresh/reply branches and the `#current` fallback for non-generated fixture
readers. The reader's legacy `prepareReplaySnapshot` invocation remains
available to the focused planner/oracle fixtures; the emitted refresh uses
`stage` instead. No prompt or recipe changes.

The full shared harness, CI routing, and model-stall implementations were not
changed in this round. The 16-turn and staged-action-root work is not a claim
about the private raw page: it still requires a provisional action projection
from that page. See [commands](commands.md#87-replay-writer-hold) for timings.

The final local emitted selection passed seven focused cases, including the
resumed and uninterrupted 12-place imports under the existing deadlines.
Focused planner, proof-lineage, staging-codec, action-wait, and Views tests
passed. Before the final optimizations, the existing 12-place case exposed
a real timeout from replaying per-page work too often; no fixture size or
timeout was changed.

The single `pnpm verify` run stopped in static checks on an unused import in
`read-port.ts`. Removed it; the focused conversations lint and scope tests
then passed. Browser, common integration, native and packaging groups were not
reached by that verify invocation. The focused emitted tests above use the
injected transport, not a loopback listener. The sandbox denied the current
worktree's Git index lock; the host commit step is still required.
