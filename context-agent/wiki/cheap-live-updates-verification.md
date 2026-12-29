# #258 verification evidence

Do not treat a successful focused run as a release pass.

- Local pinned tools: Node 26.13.1 and pnpm 12.23.0, Apple silicon. Read-only
  `origin/main` at `d806b3c` ended at migration 0051; the new migration is 0052.
- Focused service: 103 tests passed across the Browse basis, preparation,
  permit, replay, transport and REST suites. After the group admission change,
  59 focused Browse/permit/replay/transport tests passed. The Jobs suite passed
  40 tests, including a pre-transaction publication contention with no repeated
  external call. Affected build, type checking and lint passed in focused runs.
- The 5,000-ID synthetic group tests validate the emitted frame with the
  released schema, check exact order, and reach `caught-up`. Initial local CPU:
  disjoint 7.092 ms group / 10.850 ms batch; overlapping 4.463 ms group /
  5.847 ms batch. These test buckets are not the operator's real AI move or
  overlapping reference fixture. The disjoint smoke exceeded the 5 ms group
  target; keep the performance gate open rather than relaxing it.
- `pnpm verify --only static-unit` ran. The runner denies IPv4 loopback and
  nested `sandbox-exec` used by the verification parity fixtures. The verification
  run passed its unit phase (764 service tests on that iteration) and found lint
  errors subsequently fixed and rechecked with the affected build/lint/typecheck
  targets. Static-unit is not a green release result. Integration is CI-only.
  Browser, native Mac, and packaging were not run; no installed app or
  workspace Slack data was used.
- The import and rebuild cases log uninterrupted import wall time and maximum
  writer hold for comparison with main. They do not assert the runner-dependent
  45,000 ms and 250 ms thresholds. The actual open, incoming-message, and AI
  result input traces are wired into the existing synthetic integration
  walkthrough. The unit padded-store test is not that trace.

## Round 2

- Clean focused runs: 82 service tests (permit, replay, transport, REST,
  Browse basis and AI settlement), 42 Jobs tests, and 2 embeddings tests.
  The contention fixtures cover six refusals at the Jobs boundary and five
  after an AI reply; no extra external call is sent. The permit race suite
  uses real workers and shared-state barriers. The access table checks live
  placement against the complete predicate and compares row payloads with
  uncached snapshot presentation. G5 requires an initially visible,
  supported summary to disappear from both the snapshot and the preview
  after silent support loss.
- The latest clean synthetic group run was 5.261 ms group / 6.708 ms batch
  for disjoint buckets and 3.459 ms / 4.508 ms for overlapping buckets.
  Exact frames and order passed. The disjoint case still missed 5 ms;
  the budget was unchanged.
- Checked timer-started writes: the Jobs pump/timeout and embeddings wake now
  recover contention; the model probe, local batch admission, daily-limit
  wake and AI storage retry already have error boundaries. Other scheduled
  source/secret work goes through guarded database requests.
- Format, migration drift, OpenAPI drift, build, lint and type checks passed
  in the final static-unit run. `pnpm verify --only static-unit` was not green:
  the verification parity fixtures require IPv4 loopback and nested
  `sandbox-exec`, both denied by this runner. All unit targets passed,
  including 773 service tests. An earlier run of Conversations'
  `an impossible prompt finishes one guarded generation and retries only
  changed inputs` received generation 3 instead of 1; it also reproduced
  with the checked-in Jobs worker, then passed in the final static-unit run.
  Integration is CI-only; the
  browser, native Mac and packaging groups and the operator trials did not run.

## Round 3

- The reply-check regression refused the original save and its first retry,
  edited another message without changing the reply, and refused another retry.
  Before the fix, the old job finished but still owned the pending check. With
  the fix, its rejection creates the successor in the same commit. The successor
  sees the edit and clears the marker without a seed or restart; the old
  result never publishes. Jobs also tests access and supersession separately,
  refusing any second permit acquisition after the rejection is detected.
- The clean `pnpm verify --only static-unit` run passed format, drift, build,
  lint and type checks and the Jobs (45), Attention (205), Lifecycle (7) and
  Service (773) unit suites. Static-unit was not green: parity fixtures were
  blocked by IPv4 loopback and nested `sandbox-exec` restrictions, and the
  previously reproduced Conversations test for an impossible prompt again
  observed generation 3 instead of 1. That case passed in the focused rerun.
  Use the declared typecheck target or `tsc --noEmit`; building package test
  configs with bare `tsc -b` can leave JavaScript beside TypeScript and give
  Vitest mixed module instances. Those local outputs were removed before the
  clean run. Integration is CI-only; browser, native Mac and packaging were
  not run for this backend change.

## Repair

- The ungated rebuild still requires an HTTP snapshot read that starts on the
  old head and returns the reconciled head. The directory is still probed over
  HTTP, but its crossing is tested deterministically in `live/transport.test.ts`:
  park the prepared read outside the permit, advance the head, and check that
  the same request succeeds with fresh bytes at the newer head.
- Operator open and AI answer timings passed without reloads. At 0, 100, and
  300 joined, open p50 was 4.3–4.7 ms, max 6.4 ms. For 86 AI answers, p50 was
  3.2 ms, max 8.2 ms. The operator accepted the 5.26 ms large-group result;
  the budget is unchanged.
- Other operator evidence not recorded here: real reference-group replacements,
  cold and paced full loads, restart catch-up through SSE, and the matched
  20-save writer CPU/hold/wall comparison.
