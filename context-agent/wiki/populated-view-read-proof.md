# Populated view read proof

## Baseline

Production baseline: `740e378554b02b57676106f3b3f53c19b05c9097`. Fixture shape
from #94's `context-agent/wiki/fixtures/browse-populated-baseline.patch`
(read from `enhancement/94-bound-the-prefix-rebuild-in-conversations-refresh-e884d3c2`).
The sweep used seven messages per conversation, 30 ordinary places and one private
witness, and a merge that reduced the starting count by one. Jobs stopped after
the projection settled. Each process made one cold and three warm authenticated
requests. The first 1,500-row probe's unchanged provider alone used 82.440 ms.

Measured on macOS 27.2.1 (26B131), arm64, Node 26.13.1, pnpm 12.23.0, locally
emitted service. The sandbox returned `listen EPERM` on IPv4 loopback, so the
samples below are from the normal Fastify routes via injection, not TCP.

| All rows | Messages | Cold HTTP | Warm HTTP |
| ---: | ---: | --- | --- |
| 100 | 707 | 200 | 200, 200, 200 |
| 250 | 1,757 | 200 | 200, 200, 200 |
| 320 | 2,247 | 200 | 200, 200, 200 |
| 360 | 2,527 | 200 | 200, 200, 200 |
| 400 | 2,807 | 503 | 503, 503, 200 |
| 420 | 2,947 | 503 | 503, 503, 503 |
| 450 | 3,157 | 503 | 503, 503, 503 |
| 550 | 3,857 | 503 | 503, 503, 503 |
| 750 | 5,257 | 503 | 503, 503, 503 |
| 1,500 | 10,507 | 503 | 503, 503, 503 |

Each 503 was `storage_unavailable` with `snapshot_work_budget_exceeded`. The
observed passing and failing endpoints were 360 and 420; the 400 sample was
mixed. Unsampled sizes in that interval are unmeasured.

With the one-row Catch up definition installed and the jobs stopped, the same
expected-200 fixture failed on unchanged All with 503 and `WorkBudgetExceeded`
at all four 1,500-row requests. The fixture measured 25.142, 25.064, 25.076 and
25.048 ms inside the permit callback up to refusal. Separate idle directory:

| Attempt | HTTP | Refusal | Reader CPU (ms) | 25 ms margin (ms) | Permit wait (ms) |
| --- | --- | --- | ---: | ---: | ---: |
| Cold | 200 | none | 7.464 | +17.536 | 0.258 |
| Warm 1 | 200 | none | 5.676 | +19.324 | 0.005 |
| Warm 2 | 200 | none | 5.684 | +19.316 | 0.004 |
| Warm 3 | 200 | none | 5.306 | +19.694 | 0.004 |

The baseline fixture observes exceptions and CPU inside the permit callback before
the original transport maps them. It distinguishes a missing directory value from
service closure and records transport errors with no HTTP status. A permit refusal
before the callback runs records only wait, not CPU or headroom. No Linux baseline
ran here; PR #101 run `48890871220`'s historical directory failure remains
unclassified.

## Candidate

On the same Mac, the emitted fixture via injection loaded the exact All body,
directory and marker at 1,500 rows. Four idle All reads used up to 12.132 ms
per turn (including assembly and submission), up to 0.651 ms for final
admission, and took approximately 209–273 ms end to end. Idle directory
reads used up to 12.158 ms per turn, up to 1.419 ms for final admission,
and took approximately 62–87 ms. Idle cumulative permit wait was at most
0.385 ms for All and 0.848 ms for the directory.

The base's real refresh job replayed the populated prefix in the writer
thread. A test-only, value-identical access fact forced the replay without
changing a serving input. In each of six requests (three directory and
three one-row Catch up), a committed nonterminal rebuild turn matched one
guarded projection row in an identical `UPDATE` after the request started.
The revision and log head stayed unchanged, no read restarted, and the
complete bodies matched the committed projection. Every trigger eventually
published its final prefix. The maximum read turn was 12.573 ms, cumulative
permit wait was at most 0.529 ms per read, and end-to-end overlap requests took
approximately 404–417 ms (including the fixture barrier and permit waits).
The sampled nonterminal writer holds were approximately 78–93 ms thread CPU.
An isolated baseline run of the same writer replay sampled 77–102 ms in
nonterminal turns, with no publication wait timeout in either run. The
fixture's single bulk seed transaction took 10,070 ms baseline vs. 11,673 ms
candidate. That transaction is not a production import page.

Round 2 repeated the Mac injection probe with separate timing for the transaction
that advanced the projection to the target prefix. Across six isolated baseline
rebuilds, the final publication held the permit for 88.66–93.35 ms of writer CPU.
Across six candidate rebuilds overlapping reads, final publication held it for
90.55–96.35 ms. The largest writer wait was below 0.03 ms in each probe, against
the existing 1,000 ms permit wait budget. This compares an idle baseline with the
candidate overlap scenario; it does not isolate trigger cost or prove Linux
writer headroom. The candidate again returned 200 on all eight idle reads and all
six overlap reads, with no restart and a maximum reader turn of 12.961 ms.

The high-fan-out fixture puts 159 denied message candidates ahead of a
readable body, proves 160 reference values against paged support, renders
160 groups, and verifies the complete value and ordered occurrences. It
also models the #100 mismatch independently of the overlap: old settled
membership against a missing committed conversation row refuses with
`snapshot_unsafe_projection`; an empty reconciled view then loads normally.

## Import page budget

Round 2 ran the existing 12-place emitted Slack history regression on the same
arm64 Mac with `ACCOMPLICE_VERIFY_IMPORT_BUDGET=1`, the pinned runtime,
synthetic Slack responses, and no model work. Production was unchanged from
`740e378` for baseline and `5ef6036` for candidate. Both imports used the real
history page publication transactions, not the populated fixture's bulk seed.
All three runs per revision passed the existing 45 s wall-clock cap: the
reported uninterrupted run took 13.997 s baseline and 13.503 s candidate.

The opt-in preload samples writer-thread CPU around the production transaction
for each `page-committed` event, including commit and synchronous notifications
but not provider I/O. Each range below is over three runs.

| Import | Pages per run | Baseline total CPU (s) | Candidate total CPU (s) | Baseline page p95 (ms) | Candidate page p95 (ms) | Largest page, baseline / candidate (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Resume, with publication permit | 716 | 8.429–8.528 | 8.578–9.192 | 15.12–15.38 | 15.15–18.38 | 40.50 / 35.44 |
| Uninterrupted budget run | 730 | 8.700–9.293 | 8.739–8.871 | 15.22–18.33 | 15.34–16.01 | 40.04 / 41.85 |

This compares the guarded candidate with the base as shipped, not an isolated
trigger microbenchmark. The 25 ms REST read limit is not a writer page limit.
These samples do not establish Linux or contended import headroom.

To reproduce, build the emitted service in the candidate and the baseline export,
copy `view-read-import-profile.test-support.mjs` into the export's same source
directory, then run from `apps/service` in each tree with a new absolute scratch
output path:

```sh
ACCOMPLICE_VERIFY_IMPORT_BUDGET=1 \
  ACCOMPLICE_IMPORT_PAGE_PROFILE="$PROFILE_PATH" \
  NODE_OPTIONS="--import=$PWD/src/sources/view-read-import-profile.test-support.mjs" \
  node ../../node_modules/vitest/vitest.mjs run --config ../../vitest.config.ts \
  --project=integration --reporter=default src/sources/source-history-import.int.test.ts
```

## Reproduce and finish release evidence

- `view-read-populated.int.test.ts` runs the emitted fixture across authenticated
  loopback in the Common integration shard. The child logs runner/run/shard,
  real clock turn maxima, permit waits and full response times. It loads a
  snapshot and reaches `caught-up` using the unchanged SDK.
- For the baseline, export `740e378` with `git archive` into a separate temporary
  directory, copy `view-read-{process,writer}.test-support.mjs` into its
  `apps/service/src/sources/`, and build the baseline emitted service with
  `pnpm nx run @accomplice/service:build`. Run
  `PROBE_BASELINE=1 PROBE_TCP=1 node apps/service/src/sources/view-read-process.test-support.mjs 1500`
  on the comparable runner. An expected-200 failure on All is intentional on
  the baseline. The final argument controls the sweep's conversation count.
  `PROBE_WRITER=1` additionally measures the original refresh in isolation.
- Record the Linux baseline directory result and the candidate Common
  integration run before claiming Linux or native submission timing. No CI
  was triggered from this workspace. The Mac injection evidence is not a
  substitute for either the Linux or the Mac TCP proof. A reproducible non-budget
  directory refusal on the baseline requires returning to review.
- JS traversal and copies are sliced, including JSON support and reference lists.
  SQLite still converts individual stored scalar/JSON columns to native values
  for indexed point reads, and Node owns the final single socket submission.
  The measured floor does not establish a bound at arbitrary row or payload sizes.

## Verification in the implementation workspace

- Round 2 passed all 91 Service, 21 Store, and 12 Views unit tests,
  lint/typecheck for those projects, the emitted-worker Views integration,
  and the emitted history-import regression with its arm64 budget enabled.
  Round 1 passed the Drizzle drift and released OpenAPI checks; round 2 did
  not change the production schema or contract.
- Round 2 `pnpm verify` still could not run `static-unit`, `browser`,
  `integration`, or `native-mac` because the pnpm store operation lock failed
  with `EPERM`. The `packaging` group is unsupported on this host. The
  direct populated loopback integration again hit `listen EPERM` before
  any request. The focused checks and injection runs do not replace these
  groups or the Linux release evidence.
