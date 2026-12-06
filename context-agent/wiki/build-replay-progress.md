# #87 implementation progress

## Bound replay and keep imports interactive

| Spec task | State |
| --- | --- |
| Add replay storage and upgrade cursors | Storage and warm registration implemented in 0036 and now used by emitted refresh. The worker reads normalized operation pages and resumes the durable placement-output cursor. The nested reducer itself still lacks durable substeps. |
| Split ordered replay and fence promotion | Partly built. The emitted worker no longer sends a whole replay plan to the publishing writer. Private output pages are lease- and authority-fenced, promotion flips the serving pointer, and refresh acknowledges structural work in later turns. The 1,500-conversation, 10,000-message core regression measures writer holds with CPU and wait separately; this is not the emitted load case. Large graph/proof operations and nested historical authority passes still compute as a unit on the reader. Large observer cohorts also need finer substeps. |
| Serve safe generations during bootstrap and rebuild | Partly built. A file-backed regression holds warm #86 conversion, checks unchanged scope and immediate revocation, then verifies a newer generation replaces the invalidated draft. Fresh/held-page coverage exists at 12-place scale. The authenticated timed upgrade/rebuild scenarios at the specified volume, including the cold no-receipt assertion, remain open. |
| Reserve action scope before accepting history debt | Partly built. Exact place-local checks and a separate, published frontier cover ordinary unchanged scopes; complex dirty scopes are still conservatively rejected. Private history preparation, action-root/credit reservation, the 125 ms continuation and receipt-path waiting remain open. |
| Seal finite observer cuts and admit live replies | Partly built. Refresh persists structural acknowledgements separately from the model drain. Production own replies wait for the committed refresh frontier. Fake-provider cases prove no calls while accepting, then two calls and no new claims in 60 virtual seconds after pause, block or cancel. Existing emitted gap/withdrawal and unaccepted-page tests are unchanged in intent. Comprehensive production boundary and heavy observer coverage remains open. |
| Verify shutdown and checkpoint resume | Partly built. The emitted reader test replaces its worker and re-derives the same page at the persisted placement-output cursor while a suffix is appended. It also fences a stale authority. Actual SIGTERM inside suffix and nested eligibility replay, followed by the full oracle comparison, remains open. |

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

Local focused tests covered the normalized cursor, emitted planner replacement,
warm revocation/replacement, and active-to-stopped model release. The 50 ms
writer-hold sample is recorded in [commands](commands.md#87-replay-writer-hold).
The sandbox denied creation of the current worktree's `index.lock`; the
changes require the host commit step.


The single local `pnpm verify` run passed static/unit (84.705 s), including
selector parity. Browser and common integration were blocked by IPv4 bind
EPERM. Native SQLite/launch plist unit tests passed, but two Rust native
transport tests failed at the sandbox's loopback bind (14 others passed).
Verification stopped before packaging. No hosted timing sample was taken.
