# CI timings and the baseline (#182)

Cite this page for "+N s over baseline" checks. Budgets: each hosted integration shard
finishes under **600 s**; host service-integration verification on the owner's Mac takes at
most **1,000 s** alone.

## Where the baseline comes from

- **The nightly full run.** `ci.yml`'s schedule (`0 10 * * *`, 10:00 UTC daily) runs every
  group in bootstrap mode: static, browser, every integration shard (eight since #221, six since #182, four before) over every project,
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

## After #182

**Hosted (six shards).** PR #187 runs, job wall time per shard:

| Run | 1/6 | 2/6 | 3/6 | 4/6 | 5/6 | 6/6 |
| --- | --- | --- | --- | --- | --- | --- |
| 50518362750 attempt 1–2 | 409 | 392 / 405 | 451 | 312 | 351 | 309 |
| 50518362750 attempt 3 | 605 | 384 | 486 | 459 | 392 | 361 |

Attempt 3's shard 1 went over because hosted runners slowed the CPU-bound reconciliation
files up to 1.7× while other files ran at normal speed (`-deep` took 449 s against 256 s
nightly; the same tests were steady on the Mac). The record now plans from the median of three
runs, so `-deep` has a shard almost to itself. That was not enough: five runs on `d0bf3a1`
(PR run 50527354234, attempts 1–5) had shard 1 at 366 / 395 / 613 / 500 / 614 s, with `-deep`
at 463–468 s in the two slow ones. Every other shard stayed at or under 517 s. `-deep` now has a
shard alone (`solo` in `tools/verify/shards.mjs`). Five runs on `2dcc63d` (PR run 50532748879)
were all green and all under 600 s, but shard 1 reached 591 and 592 s: other packages' files
still landed on it, because each Nx project planned on its own. `shardFor` now plans across
projects. Five runs on that plan (`4c8c57d`, PR run 50539026176), all green:

| Attempt | 1/6 | 2/6 | 3/6 | 4/6 | 5/6 | 6/6 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 532 | 504 | 333 | 502 | 326 | 432 |
| 2 | 568 | 451 | 320 | 507 | 458 | 457 |
| 3 | 486 | 417 | 468 | 491 | 452 | 368 |
| 4 | 356 | 325 | 531 | 491 | 366 | 428 |
| 5 | 534 | 433 | 398 | 342 | 321 | 451 |

Shard 1 holds only `deep_targets…` (up to about 470 s) plus about 70 s of builds and empty Vitest
startups and 30 s of job setup, so about 570 s is the floor on a slow runner. Only making that
test or its reconciliation path cheaper lowers it; more shards do not.

**Owner's Mac (two concurrent shards).** `/bin/bash tools/verify/bootstrap.sh --only
integration --all`, no CI or other heavy work running, load 2.5–5 on 10 cores:

| Run (UTC, 2026-12-19) | Code | Wall time | Shards |
| --- | --- | --- | --- |
| 18:08 | `09d3f32` | 571 s | 503 / 564 s |
| 18:18 | `09d3f32` | 567 s | 508 / 558 s |
| 18:28 | `09d3f32` | 565 s | 507 / 558 s |
| 18:38 | `3855d00` (final shard record) | 552 s | 535 / 545 s |
| 20:50 | cross-project plan | 534 s | 500 / 527 s |

The build step takes 6–8 s with a warm checkout. Summed per-file time rose about 5% (985 s
to 1,039 s) from running two shards at once.

## #147 ingestion normalization

The 120-place deep reconciliation case passed locally in 231 s on Node 26.13.1. It still
made 90 edit-window reads and 240 reply reads, and the committed edit and all 240 replies
had normalized bodies. The focused read-count test adds two reads for a changed page of
one place (one identity batch and one place lookup), independent of item count, and none
for a repeat. The normal path reuses the containing-place anchor when it is already loaded.

The hosted planning weight is 289.6 s for the test; the slow-run record is about 470 s for
the test and 570 s with solo shard overhead. The local result is not a hosted comparison:
GitHub timing records for the change were unavailable from the implementation sandbox.
The placement and 600 s budget are unchanged.

## Duration refresh, 2026-12-22

Shard 3 took 514 and 613 s of job wall time on #152's last two runs. Its files had grown
since the first record (planned from 2026-12-19 runs): `source-reconciliation` 205 to 243 s,
`source-generated` and `source-history` by about 13 s each. The record is now the median of
the five newest green runs that covered all 43 files (50739274976, 50871251581, 50882052612,
50964672735, 50966715880). Planned test seconds per shard, without the 60–100 s of job overhead:

| Plan | 1/6 | 2/6 | 3/6 | 4/6 | 5/6 | 6/6 |
| --- | --- | --- | --- | --- | --- | --- |
| Old plan, old record | 290 | 313 | 313 | 314 | 313 | 313 |
| Old plan, new record | 390 | 325 | 379 | 335 | 330 | 321 |
| New plan, new record | 390 | 338 | 338 | 338 | 338 | 338 |

Replaying each of those runs' file times against both plans, the slowest shard after shard 1
falls from 514 to 457 s in the worst run (50966715880). There `source-reconciliation` alone took
356 s, against a 243 s median, so it swings with the runner as `-deep` does. A plan cannot remove
that. It now leads shard 2, so watch shard 2 rather than shard 3.

Skip PR runs that covered fewer files when refreshing: they select only affected projects.

## Shorter deep reconciliation case, 2026-12-24

`deep_targets…` took 271 to 489 s on hosted runners and had a shard to itself. Timed by part on
hosted runners, before:

| Part | Time | What it does |
| --- | --- | --- |
| First import | 107–164 s | 3,840 history reads, nearly all of days with no messages |
| Restart gap | 27–51 s | Unchanged |
| Daily cycle | 167–263 s | 447 history and 240 reply reads. Its wait gives up at 300 s |

- **Import:** a trigger records a day as read, with proof, when no fixture message falls in it. Every
  place's messages, thread hints and checkpoints still come through the normal import (480 reads).
- **Daily cycle:** about 1 s per recovered reply, and only about 0.1 s per other read. Over
  half of that is view reconciliation checking every member again when several conversations are
  dirty. New replies are now in every third place (80, not 240). All 240 threads and 90 edit
  windows are still read once each and asserted.
- **After:** six hosted runs took 134 to 245 s (median 226) with the same read counts. The longest daily
  wait measured was 109 s.

So `solo` is gone and the file packs like any other. That alone did not shorten the slowest shard: three
full runs (51646836875, attempts 1 to 3) had slowest shards of 446, 495 and 558 s, although all six were
planned at 329 s. Slow runners stretch a whole shard by about 1.5 times, so the shards had to be smaller.
There are now eight, planned at 242 to 275 s. `ai-process` (275 s) sets the floor; a ninth would
not help until that file is split. The record is the median of runs 51629058496,
51491748792, 51427754166, 51387635993 and 51383179632, except the deep file, which is the median of the
six measurements (run 51645777267).

## Integration runs only in CI, 2026-12-24

Autocatalyst no longer runs the integration group on the owner's Mac before a pull request opens. It
still runs static-unit and browser there. The hosted shards are the integration check, and `main`
requires "Common checks", which fails when any shard fails or is canceled. Keep that job's name: the
repository rule matches it. A failure that only happens on a Mac now shows up in the nightly run's
macOS job, not on the pull request.

`upgrade_bootstrap…` took 82 to 230 s over 28 hosted runs, close to its old 240 s wait. The wait is now
480 s (test limit 540 s). The test must make its 3,360 reads and is busy throughout (about 3% idle), so
the wait only catches a hang. Two ways to make it faster were measured and dropped:

- Reading the saved progress from the database instead of asking the service: 2 to 3% faster.
- Keeping the databases in `/dev/shm`: 4 to 11% faster in five of six pairs.

`liveGapFixture` now waits for the first scheduled reconciliation read before it stops the service. On a
slow runner that read used to land after the restart and be counted as a retry (#222, run 51682942348).
Do the same in any fixture that counts provider reads after a restart.

`view-read-populated` failed twice on this change's first run (51702122082): its setup gave the first
fill of 1,500 rows 30 s. Since #213, list values are saved when a conversation is first placed, not when
a list is opened, so on the owner's Mac that fill went from 3.2 s to 11.8 s (three runs each, `b6a425a`
against `70bc6c0`). #213 chose this, and its whole-import measurements did not get slower. The setup wait
is now 120 s. The 25 ms read budgets the test checks are unchanged.

`view-writer.test.ts` (unit) failed once in run 51704382205: 53 of 54 imported rows were listed. During an
import, the first refresh stops after 20 ms of thread CPU time and later ones wait for the import to end,
so a slow runner lists part of the first page. The rest arrive when it ends. The test now fixes the thread
CPU clock. Do the same in any test that expects a whole page mid-import.

## Any provider for each check (#234), 2026-12-26

No integration file got a new slow part. On the owner's Mac the integration group took 576 s in two
shards, against 534 to 571 s before, and `ai-process` 140 s, against 142 s. Two of its tests waited
about 15 s of real time for a saved retry. They now use the fixture's clock (`launch(…, true)` and
`state({ advance })`); do the same in any test that waits for a retry or a pause. The one new file,
`claude-login.int.test.ts`, takes about 5 s and has no record yet, so it is planned at the median until the next
refresh. `ai-process` still has a shard to itself, planned at 275 s. There are no hosted timings of this
change yet.
