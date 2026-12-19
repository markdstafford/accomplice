# CI timings and the baseline (#182)

Cite this page for "+N s over baseline" checks. Budgets: each hosted integration shard
finishes under **600 s**; host service-integration verification on the owner's Mac takes at
most **1,000 s** alone.

## Where the baseline comes from

- **The nightly full run.** `ci.yml`'s schedule (`0 10 * * *`, 10:00 UTC daily) runs every
  group in bootstrap mode: static, browser, every integration shard (six since #182, four before) over every project,
  and the Mac job's full service rerun. A manual `workflow_dispatch` run is the same.
  PR runs select affected tests and main pushes skip browser and integration, so only these
  runs are comparable with each other.
- **Records.** Every verification job keeps `verify-<phase>-<group>.json` as a
  `timings-*` artifact (90 days; the Mac job only on GitHub-hosted runners) and writes a
  short table to its job summary. Each record has every command's time and every Vitest
  file's time with its Nx project; integration records also carry the shard.
- **Reading them.** `node tools/verify/timings.mjs <run-id>...` prints the job wall times
  and per-file hosted integration seconds. Find recent nightly runs with
  `gh run list --workflow CI --event schedule`.
- **Shard plan.** `node tools/verify/timings.mjs --write <run-id>...` rewrites
  `tools/verify/integration-durations.json` from the median per file across those runs.
  Refresh it from a few nightly runs when a shard nears 600 s or files move; commit the
  diff. See [the decision](../decisions/integration-shard-durations.md).

Job wall time includes about 25–40 s of checkout, install and builds on top of test time.

## Baseline before #182

Nightly 50503548652 on `c424d55` (2026-12-19), all jobs green:

| Job | Wall time |
| --- | --- |
| Static and unit | 213 s |
| Browser | 388 s |
| Integration 1/4 | 344 s |
| Integration 2/4 | 592 s |
| Integration 3/4 | 740 s |
| Integration 4/4 | 424 s |
| macOS native checks (hosted `macos-15`, full service rerun) | 1,383 s |

Hosted integration test time summed to about 1,760 s. `source-reconciliation` took 497 s
of shard 3's 714 s (its old weight list omitted it). Earlier PR runs: shard 3 took 813 s
on #169 (run 50223250620) and 816 s on #174 (run 50378731567).

Slowest hosted files: `source-reconciliation` 497 s (`deep_targets…` 256, `multi_day…`
92, `upgrade_bootstrap…` 89, `sync_now_burst…` 43), `ai-process` 234, `source-prefix-rebuild`
95, `view-read-populated` 90, `source-live-recovery` 86, `browse-join-heavy-recovery` 82,
`main` 72.

Owner's Mac, `/bin/bash tools/verify/bootstrap.sh --only integration --all` at `fc603fd`,
quiet machine (load about 2–3 on 10 cores, nothing else heavy): **1,044 s**: install 16 s,
integration tests 1,028 s (file time 985 s: `source-reconciliation` 279, `ai-process` 142,
`source-prefix-rebuild` 54, `source-live-recovery` 53, `view-read-populated` 46).
Autocatalyst host verification reported 1,130–1,350 s on recent runs, partly under load.

## Where the time goes

The slow reconciliation and Browse files are CPU-bound in the database worker, not waiting
on timers. Profiles of `upgrade_bootstrap` and `deep_targets` (2026-12-19) found the worker
idle under 10% of the time. The work is the reconciliation pump re-reading the Slack
binding and source on each provider read, job queue publishes, Drizzle query building, and,
in `deep_targets`, view membership reconciliation re-reading properties per item (about
47 s of 100 s). Making those cheaper is product work on the ingestion and view paths.
