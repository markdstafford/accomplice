# #87 implementation progress

## Bound replay and keep imports interactive

| Spec task | State |
| --- | --- |
| Add replay storage and upgrade cursors | Built. Migration 0036 keeps generation zero serving when authorized. Migration 0037 adds private reducer lanes and separate outer, nested and intra-operation output cursors. Earlier unpublished output-only drafts are reclaimed without moving the serving marker. |
| Split ordered replay and fence promotion | Partly built. Production refresh commits normalized operations and retirement pages in order, including resumable nested eligibility and final serving passes. Writer pages and pointer flip remain lease- and authority-fenced. The 1,500-conversation/10,000-message wall-hold test passes locally. A single large component can still require one reader-side graph calculation; graph internals and large observer cohorts need finer substeps. |
| Serve safe generations during bootstrap and rebuild | Partly built. Warm registration now precedes startup readiness. The scaled authenticated cold upgrade passes typed loading/no-receipt, 30 s promotion and post-promotion Browse/action checks. A retained warm action passes, but full warm Browse hits the unchanged 25 ms snapshot CPU guard. Scaled warm/cold rebuild with concurrent invalidation remains open. |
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
for local timing and the outstanding warm snapshot CPU failure.

The single local `pnpm verify` run passed static/unit, including migration
drift, in 77.309 s. The sandbox denied IPv4 loopback in browser and integration
preflight and in two native transport tests; packaging was not reached.
Focused emitted tests ran against injected transport. The worktree Git index
is outside the writable sandbox; the host must commit the changes.
