---
date: 2026-12-19
status: accepted
superseded_by: null
---
# Integration shard durations
**Decision:** Plan the four hosted integration shards from per-file hosted durations recorded in
`tools/verify/integration-durations.json` (largest file first onto the lightest shard, keeping the
Browse scale separations), and refresh that record from the nightly run's timing artifacts with
`node tools/verify/timings.mjs --write <run-id>...`.
**Rationale:**
- The hand-tuned weight list went stale: `source-reconciliation` was missing from it, planned at the
  13 s default, and took 497 s on shard 3 alone (nightly 50503548652), putting that shard over 600 s.
- Measured records are reviewable data, not a list someone has to rebalance by eye after every suite
  change; the nightly full run (every group, bootstrap mode) produces them as artifacts.
- A file with no record is planned at the median recorded cost, so a new file is always included.
**Constraints:** Each shard runs files serially ([integration test phases](integration-test-phases.md)).
The Browse scale cases stay apart from each other and from both large imports; `parity.test.mjs`
checks that by discovery. The plan must be deterministic for a given record and file list.
**Rejected:** Reading the latest nightly durations at test time — makes the plan depend on network and
on whichever run was last, so a PR could not reproduce its own shard. Vitest's built-in hash
sharding — ignores duration, so the large files can still land together.
