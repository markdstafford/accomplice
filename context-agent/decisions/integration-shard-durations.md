---
date: 2026-12-19
status: accepted
superseded_by: null
---
# Integration shard durations
**Decision:** Run eight hosted integration shards and plan them from per-file hosted durations recorded in
`tools/verify/integration-durations.json` (largest file first onto the lightest shard, keeping the
Browse scale separations), and refresh that record from the nightly run's timing artifacts with
`node tools/verify/timings.mjs --write <run-id>...`.
**Rationale:**
- The hand-tuned weight list went stale: `source-reconciliation` was missing from it, planned at the
  13 s default, and took 497 s on shard 3 alone (nightly 50503548652), putting that shard over 600 s.
- Measured records are reviewable data, not a list someone has to rebalance by eye after every suite
  change; the nightly full run (every group, bootstrap mode) produces them as artifacts.
- A file with no record is planned at the median recorded cost, so a new file is always included.
- Four shards had no headroom: about 1,770 s of hosted test time is about 445 s each plus
  30–40 s of setup, and runner speed swings file times by 40% (PR run 50517002110: shard 2
  took 601 s). Six put about 290 s of tests on each, leaving room for #147 and #171.
- A file larger than one shard's share cannot be balanced, so `source-reconciliation`'s
  `deep_targets…` and `multi_day…` cases each moved verbatim into their own file.
- `deep_targets…` is CPU-bound and runs 1.7× slower on some hosted runners (256–468 s) while other
  files keep normal speed. Sharing a shard pushed it to 613 s twice in five runs on `d0bf3a1`
  (PR run 50527354234), so with four or more shards `solo` gives it a shard alone. On the Mac's two
  shards it packs normally, since running it alone would leave every other file on one shard.
  Superseded 2026-12-24: the case is now about half as long, so `solo` is gone and it packs normally
  everywhere (see [CI timings](../wiki/ci-timings.md)).
- Eight shards since 2026-12-24 (#221). With six balanced at 329 s, a slow runner still took one to
  558 s. Integration is due to leave the Mac, so CI's slowest shard sets the wait.
- Every Nx project runs its own Vitest process with the same shard index, so `shardFor` plans all
  recorded files across projects together and returns each project's share. Per-project plans
  put every package's files on the same low shard numbers: in PR run 50532748879 they added
  about 30 s to the deep file's shard, which reached 592 s.
**Constraints:** Each shard runs files serially ([integration test phases](integration-test-phases.md)).
The Browse scale cases stay apart from each other and from both large imports; `parity.test.mjs`
checks that by discovery. The plan must be deterministic for a given record and file list.
**Rejected:** Reading the latest nightly durations at test time — makes the plan depend on network and
on whichever run was last, so a PR could not reproduce its own shard. Vitest's built-in hash
sharding — ignores duration, so the large files can still land together. Keeping four shards and
rebalancing — the average shard is already within runner variance of 600 s.
