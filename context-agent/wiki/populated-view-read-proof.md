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
the original transport maps them. It reports permit rejection separately when
the callback never starts. No Linux baseline ran here; PR #101 run
`48890871220`'s historical directory failure remains unclassified.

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
fixture's single bulk seed transaction (not a production import page) took
10,070 ms baseline vs. 11,673 ms candidate. These single-host samples do
not certify production import page or Linux writer headroom.

The high-fan-out fixture puts 159 denied message candidates ahead of a
readable body, proves 160 reference values against paged support, renders
160 groups, and verifies the complete value and ordered occurrences. It
also models the #100 mismatch independently of the overlap: old settled
membership against a missing committed conversation row refuses with
`snapshot_unsafe_projection`; an empty reconciled view then loads normally.

## Reproduce and finish release evidence

- `view-read-populated.int.test.ts` runs the emitted fixture across authenticated
  loopback in the Common integration shard. The child logs runner/run/shard,
  real clock turn maxima, permit waits and full response times. It loads a
  snapshot and reaches `caught-up` using the unchanged SDK.
- For the baseline, export `740e378` with `git archive` into a separate temporary
  directory, copy the two `view-read-*.test-support.mjs` fixtures into its
  `apps/service/src/sources/`, and build the baseline emitted service with
  `pnpm nx run @accomplice/service:build`. Run
  `PROBE_BASELINE=1 PROBE_TCP=1 node apps/service/src/sources/view-read-process.test-support.mjs 1500`
  on the comparable runner. An expected-200 failure on All is intentional on
  the baseline. The final argument controls the sweep's conversation count.
  `PROBE_WRITER=1` additionally measures the original refresh in isolation.
- Record the Linux baseline directory result and the candidate Common
  integration run before claiming Linux or native submission timing. No CI
  was triggered from this workspace. The Mac injection evidence is not a
  substitute for either the Linux or the Mac TCP proof.
- JS traversal and copies are sliced, including JSON support and reference lists.
  SQLite still converts individual stored scalar/JSON columns to native values
  for indexed point reads, and Node owns the final single socket submission.
  The measured floor does not establish a bound at arbitrary row or payload sizes.

## Verification in the implementation workspace

- Passed: 42 focused Service unit tests, 21 Store unit tests, 12 Views unit
  tests, the existing emitted-worker Views integration, affected concept and
  Service lint/typecheck, Drizzle drift check, and released OpenAPI check.
- `pnpm verify` stopped before `static-unit`, `browser`, `integration` or
  `native-mac` due to the pnpm store operation lock (`EPERM`). The
  `packaging` group reported that packaging is not supported on this host.
  The direct populated loopback integration hit `listen EPERM` before any
  request; the injection proof does not turn that integration into a pass.
