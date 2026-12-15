# Testing

- Use Vitest for TypeScript and React. Place unit tests beside the source as `*.test.ts`
  (or `*.test.tsx` when rendering JSX). Use `*.int.test.ts` for integration tests, including the
  service subprocess test. Vitest uses the workspace config and discovers tests in each
  project's `src/`. Run a focused suite with `pnpm nx run @accomplice/<project>:test`.
- Name tests that start an emitted service or writer `*.int.test.ts` so the serial integration
  phase runs them. The integration default is 30 seconds; declare an explicit test timeout
  for multi-stage imports, restarts, and concurrency checks, larger than the sum of phase deadlines.
- Don't assert on unsettled background state. Await the commit or event when the fixture exposes
  it. Otherwise use the service's `waitFor` test helper with a named deadline and a polling
  interval; use bounded `vi.waitFor` for assertion polling or fake timers. Assert against the
  observed settled value, not a second read. Bound I/O and keep cleanup in `finally`.
- Assert behavior, never elapsed time. A test's timeout is a hang guard: set it several times
  above the slowest hosted run. Log durations, writer holds and CPU work for comparison. See
  [the decision](../decisions/hang-guards-not-speed-limits.md).
- Don't add sleeps. Reduce polling or fixture cost and use barriers for transient states.
  Drive deadline and budget logic with a controlled clock.
- Hosted macOS runners can run the whole service suite two to three times slower from one
  run to the next on unchanged code (192 s and 438 s on main on 2026-12-01). Before blaming
  a change for a macOS-only timeout, compare every test's time with a main run from the
  same hours. A deadline that guards against a hang needs that much room; measure speed
  regressions against main on one machine instead.
- When a test times out only in CI, compare the other tests in the job. If they all slowed by
  a similar factor, the runner was slow. A test that exceeds a generous guard is probably
  hung or doing far more work, so diagnose it before touching the guard.
- Once an emitted service or writer is ready, it owns the only live SQLite writer. Seed or
  edit the database directly only before launch or after stop.
- A process fixture must say why it failed. Tag IPC requests and replies with an id, report
  the child's error and exit reason, and print them with the child's stderr when the test
  fails (`onTestFailed`). The SDK's `TransportError` carries no cause.
- When probing a listener through shutdown, only `ECONNREFUSED` proves it closed. Retry
  `ECONNRESET`, `EPIPE`, and `UND_ERR_SOCKET`; they come from the pooled connection.
- Test emitted service behavior with `process.execPath`, not an import of its TypeScript
  source. Assert the complete stdout, stderr, exit status, and a bounded timeout.
  Do not pass through Nx's `FORCE_COLOR` to children whose stderr must be empty: Node warns
  when both `FORCE_COLOR` and `NO_COLOR` are set.
- The built service integration suite needs IPv4 loopback TCP. If port allocation fails
  with `listen EPERM`, rerun `pnpm nx run @accomplice/service:test:integration --parallel=1 --skip-nx-cache` on a runner
  that permits `127.0.0.1` binds. Injected HTTP or worker tests do not replace that run.
- Policy cases use `*.ts.fixture` files under the importing project's
  `src/__boundary_fixtures__/`. Keep fixture-only imports out of normal lint, builds,
  type checks, test discovery, and coverage. Run these cases with
  `pnpm nx run boundary-check:test`. Actual type errors or unreadable fixtures must fail,
  not count as successful policy enforcement.
- To collect coverage without reusing the task cache, run
  `pnpm nx run boundary-check:test --coverage --skip-nx-cache`.
- When trying a cache regression by editing and reverting the same file, make the writes
  land in different timestamp ticks. In the local Nx 21.1.2 trial, two quick writes could
  reuse a file hash from before the revert.
- Run native tests on macOS through `pnpm nx run @accomplice/mac:rust-check`. It builds the
  web assets first. If you run `cargo test --locked` directly from `apps/mac/src-tauri`,
  build the web assets yourself. Smoke-test the native window separately with the unsigned
  bundle. The React test cannot verify the native title.

## Unrelated test failures

Before editing, identify the exact case and failure signature. Check the PR diff, including
dependencies, fixture inputs, shared configuration and ordering effects. Require both
evidence that the change cannot affect the failure and independent evidence of the same
failure on main or another PR, or mixed results on an identical revision. A green retry
alone proves neither. Runner acquisition errors have no test result. Keep plausible races
and regressions required. Fix a faulty assertion when both outcomes can be proved valid,
as in #113's one-model-call case. Leave #97 open for wider coverage.

For a confirmed unrelated failure, remove just that case from required checks **that day**.
File an issue with the signature, failing and comparison runs, diff analysis, owner, UTC
deadline and restoration criteria. Add a project-local `quarantine.json` entry in the same
change. For example, with a real issue number and future date substituted:

```json
[{"file":"src/example.test.ts","name":"suite > case","issue":123,"until":"2026-12-22"}]
```

Use the exact project-relative Vitest file and full test name including parent suites.
No patterns, whole files or silent skips. Confirm the adjacent tests still fail when broken.
The nightly and manual Quarantined tests workflow runs the isolated cases and reports
passes, failures and missing cases. Fix the cause, exercise both outcomes and remove the
entry before its deadline. At midnight UTC on that date the case is required again and
the separate nightly report flags overdue entries. Run the restored test uncached locally. Do not extend an entry to get a green run.
This mechanism covers the shared Node Vitest configuration. Never use it for an entire
job, an unavailable runner or an unclassified failure.
