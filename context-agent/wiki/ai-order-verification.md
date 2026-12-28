# #88 synthetic verification

## Handoffs and holds

The in-process trace in `apps/service/src/ai-order.test.ts` starts with synthetic imported
membership and seeded carrier rows in two channels. It runs Jobs and the real
`AiDispatchWriter` permit with a fake provider and a one-place destination. The nine
handoffs, on enable, daily-limit raise, and the next day, are:

1. Newer channel's no-change grouping check.
2. Newer conversation: asks, attention rule, combined details, outcome.
3. Older conversation: asks, attention rule, combined details, outcome.

This trace has **one judge handoff**. That is not an estimate of judge volume on the
retained import, and the trace does not exercise Slack's HTTP import transport.

Separate synthetic cases cover the live/legacy bid, a stalled destination alongside a
healthy one, due retries with a two-row release batch, pair holds in both channels,
the two 101-conversation stalls, a 49-minute moving import, and Settings at bypass and
when a hold returns. The front test suspends and restarts the clock; a separate
monotonic-time test simulates host sleep. The visible-order test verifies live and
front-credit transfers at a join and split.

## 10,000 pending jobs

In-memory SQLite on arm64 macOS, Node 26.13.1, 1,000 invented conversation rows,
9,999 check carriers and one grouping scope carrier. No provider work or service
process. Five warm-up passes followed by 31 observations per operation. A row count
is rows returned to the application plus rows changed, not SQLite's internal row
visits. Times include the query/row counters.

For the worker pass the jobs become due one millisecond after the frozen clock,
so the sample measures scanning and readiness but not execution. “Before” uses the
worker with no AI ordering overlay; “after” has the production overlay and runtime
gates. Settings uses the pre-Group-2 reader from `1ae2e3c` and the current reader, as
of the due time. Enable measures the configuration writer and its runtime readiness
and daily reconciliation, without executing the subsequent worker turn.

| Operation | Queries before → after | Rows before → after | Median ms before → after | p95 ms before → after |
| --- | ---: | ---: | ---: | ---: |
| Worker pass | 3 → 24 | 10,000 → 11,021 | 13.02 → 19.72 | 13.35 → 21.52 |
| AI enable | 412 → 412 | 399 → 399 | 10.84 → 10.41 | 11.27 → 11.17 |
| Settings count | 66 → 22 | 65 → 2,021 | 1.99 → 6.74 | 2.64 → 7.23 |

No measured p95 increased by both 25% and 20 ms. The worker reads additional batches
for route/authority, grouping obligations, and elapsed clocks. Settings groups due
jobs by type and address in SQLite before fetching rank facts, so several waiting
checks do not multiply the number of conversation facts returned.

## Verification environment

`pnpm verify` selected static/unit, browser, integration, and native Mac checks but
could not install dependencies: the sandbox denied pnpm's store-operation lock.
Packaging also could not run because the verifier requires CI for that selected group.
Integration checks remain CI-only for this build. The operator's capped comparison
requires private cases and was not run with a real provider.

With the existing installed packages, direct unit runs passed for Jobs (40), Conversations
(105 passed, one skipped), Slack (97), Contract (29), the focused service suites (59), and
Mac AI Settings (38). Direct TypeScript, generated OpenAPI, and Drizzle snapshot checks
also passed. These checks are not a substitute for the verifier's unrun groups.

The follow-up runs the real send permit with two occupied places on one provider and
one shared conversation. Details sends on the healthy provider in one claim, including
when the stalled check is an ask that first gets its normal debounce turn. Attention
still waits for the ask. Direct reruns passed Jobs (40), Conversations (112 passed,
one skipped), focused service (58), and type checks for those three projects. The new
writer cases cover seed restart, channel coverage and paged work, join and outcome
follow-ups, and judge/vector progress. `pnpm verify` hit the same store lock and local
packaging limits.
