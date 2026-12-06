# #87 implementation progress

## Bound replay and keep imports interactive

| Spec task | State |
| --- | --- |
| Add replay storage and upgrade cursors | Storage and warm migration implemented in 0036: generation zero, viewer heads, versioned basis/rows/members/retirements, operation-part and build cursors, private drafts, fenced promotion and paged cleanup. The schema upgrade, reopening mid-build, stale authority, and the 1,500-row storage continuation have focused tests. End-to-end staged replay acceptance depends on the next task. |
| Split ordered replay and fence promotion | Partly built. Refresh and live-reply planning now run on separate committed readers off the writer thread. The staged storage adapter matches the legacy oracle through merge, split and revocation, including origins and retirement members. Production still uses the legacy reducer and publisher. Next: drive the indexed per-operation and nested authority phases from the persisted cursor, drain staged observer work, and run the 1,500-conversation 50 ms gate on the real refresh path. |
| Serve safe generations during bootstrap and rebuild | Partly built. Generation-zero registration preserves coherent warm storage, and the prior held-page test covers fresh reads/actions at the 12-place fixture size. Real warm and cold rebuild promotion and the fixture-scale deadlines and receipt assertions remain open. |
| Reserve action scope before accepting history debt | Partly built from earlier rounds: ordinary place-local certification and indexed scope checks. Exact complex scopes, reserved page/turn credits, pre-acceptance roots, and the priority continuation are not implemented. |
| Seal finite observer cuts and admit live replies | Partly built from earlier rounds: durable close deadline, pause/cancel/block release, structural/model checkpoints, exact gap wake tests, and durable own-reply obligations. The production bounded reducer and structural drain, and full backlogged boundary coverage, remain open. |
| Verify shutdown and checkpoint resume | Partly built. Existing emitted tests stop within five seconds at a Slack page and an operation conversion subcursor; this round exercises replay storage cursor recovery and off-thread cancellation. SIGTERM during placement suffix and nested eligibility replay at scale remains open. |

## Establish the shared harness and PR slice

- **Build fixture modes and readiness scenarios — partly built:** existing emitted 12-place fixture and smaller readiness cases. The full scale, three modes, and maximum-debt checkpoints are not implemented.
- **Prove inventory coverage and stage settling assertions — partly built:** registered types match `jobs.md`; executable scenario parity, epoch claim bounds and drain/quiet assertions remain open.
- **Make the grouping pair regression deterministic — complete from earlier rounds:** both schedules, unrelated wake, and matching claim/dispatch/effect are covered.
- **Route the Linux PR slice — untouched:** no new hosted slice, timings, or selection changes.

## Recover model work and explain stops

The existing unsent/recovery-allowance, settlement, rejection-headroom, and Settings/legacy-hold implementations were not changed or re-audited in this round. Enabling the full recovery matrix and recording hosted CI cost remain untouched. These tasks remain within the approved scope.

Focused verification passed (62 conversation tests and one emitted planner unit test). The single local `pnpm verify` passed static/unit. Browser, common integration and native-mac were blocked by IPv4 loopback policy; packaging was blocked by host policy. The sandbox denied creation of the worktree's `index.lock`, so the files were left for the host commit step.
