# Slack live intake and recovery

- The service process owns Socket Mode, the app-token slot, and ack handles. The
  worker sees normalized attributed events and a hash of the active slot pair.
  A validated hello starts coverage; a replacement hello during refresh keeps
  the original opening. The setup validator's probe is separate.
- Receipt, common records, identifier-only changes, and follow-up jobs share a
  synchronous write. The transport sends an ack only after that writer returns
  committed or duplicate (or for an explicit terminal reject). Pending events
  hold normalized data only, with byte and row caps; connection-local handles
  are not persisted. Thirty-day receipt expiry is indexed and maintained by its
  own recurrence; order evidence and tombstones are independent.
- A new-place check runs at live priority through the existing user-token
  method gate. A positive page may release its staged deliveries; absence
  requires a complete traversal. Its flag comes from durable pending work and
  never changes the live start, access to another place, or stream snapshots.
- A true gap closes the source-wide access gate and persists a run before
  returning Behind. Boot holds an existing source before exposing the reader.
  The worker checkpoints both wall and monotonic time; committed readers and
  publication guards reject expired or skewed anchors. A new opening anchors
  the end of the actual interval. The default overlap is two minutes on either
  side, and the default recent-thread lookback is seven days.
- The live-priority access scan stages pages under a membership fence. It
  records losses and gains in batches before releasing the gate in the same
  commit as the resnapshot signal. Properties materials carry their source and,
  where applicable, a place-visibility parent. Ordinary reads and FTS omit
  inaccessible support; temporary holds do not erase values. In-flight
  computation evidence captures source and place epochs. Consumers building
  #21 views must resolve source-supported values through these committed gates
  before projecting rows, events and counts.
- The recovery run loads visible history, expands recent threads and searches
  for older ones. Steps save cursor/reset state, exact job IDs, place epochs and
  bounded absence proof. A partial scan never proves absence. Inferred deletes
  can be corrected by later provider observations; explicit deletes are final.
  New interruptions fence prior gap runs; accepted page effects remain durable.
- Completion requires the same generation and an open socket, trailing overlap
  elapsed, accounted-for recovery steps, and no staging tied to that gap run.
  Scope-only staged events do not block it. The live start stays at the trusted
  opening. Search-only evidence always leaves an older-replies limit.
  Edit/deletion and transient activity limits describe the actual gap, not the
  overlap. Existing provisional limits remain in the coverage table. Initial
  thread discovery is keyed separately to the one fixed initial import.
- The emitted-worker tests use synthetic Web API data and the Socket Mode wire
  adapter with an injected socket. They do not contact Slack or read Keychain.
  See [discovery compatibility](../decisions/slack-thread-discovery.md) and
  [Socket Mode transport](../decisions/slack-live-transport.md) for release checks.

## Regression fixtures

- The writer mapping tests send synthetic Slack envelopes through attribution
  and the real intake transaction. A failed withdrawal insert must roll back
  the place loss, receipt, and property changes together.
- Receipt expiry tests drive the registered job with a fake clock, reopen a
  real SQLite file between batches, and skew wall time independently of the
  monotonic clock. The change log has its own, independent retention.
- The emitted-worker recovery fixture starts with a synthetic old durable
  point, completes the initial scan first, and then stalls specific provider
  calls. A process restart forces fresh access evidence; effects already
  committed from the earlier run keep their IDs and are not republished as new.
  The two live rollback tests arm connection-local triggers through the emitted
  writer's opt-in `slack_test_fault` IPC. A test must not install or drop triggers
  from an inspector connection while the writer runs.
  The gap-held test pauses only the staging disposition transaction; the
  scoped-only test pauses the independent membership request instead.

### Model-freshness fixture

- `apps/service/src/sources/model-freshness.test.ts` uses a local
  `WorkerClock` per case. Each clock step runs one scheduled callback, then
  yields a real event-loop turn so promise continuations settle and Vitest can
  deliver cancellation. It does not replace or accelerate Jobs' token
  admission. Inject its time into the store, generated work, and AI pause
  scheduling; advance Slack freshness separately across the checkpoint loop.
- Advance the full 95-second virtual release window before checking exact
  claims, wakes, provider calls and evidence commits. Stopping at the
  expected commits can hide delayed duplicate dispatches. Keep the
  121-second hold and all ten stale/fresh pairs.
- The gap case scripts the provider at `AiJobs`' call port, after destination
  pacing. Count only calls that pass `AiDispatchWriter.begin`; that step
  still checks the source, inputs, attempt and endpoint, and records the
  dispatch. Keep structured output validation, settlement and publication
  real. The endpoint case uses the broker and a fake HTTP 402 because it
  needs actual provider failure classification to park on the endpoint.
- The Vitest `test.for` signal cancels further test-body clock steps. The
  awaited `onTestFinished` hook resolves the fake access page, joins the body,
  and only then pumps the bounded Jobs stop on that clock. Close SQLite only
  after stop succeeds. Clock and spy disposal are independent of SQLite
  disposal. A timeout by itself does not prove a body or worker has exited.
- Only the gap case gets a 7,000 ms body hang guard; endpoint uses the
  5,000 ms default. The finish hook has its own deadline and pumps Jobs
  within its existing virtual drain and clock-turn bounds. See the
  [decision](../decisions/model-freshness-fixture-clock.md) for the censored
  Linux measurements that justify the first bound. Record actual successful
  phase times and whole-case margin before deciding that the guard is adequate.
- Compare `SLACK_MODEL_FRESHNESS_PHASE` records separately for affected
  static/unit and the uncached built service target filtered to this file. The
  [#110 hosted baseline](https://github.com/markdstafford/accomplice/actions/runs/49428159083/job/152145938941)
  hit the five-second deadline during gap release/drain in both modes, not in
  the checkpoint loop. It did not establish a slowdown in the application.
  Unreached phases are null, not zero. Keep the matched Linux timing and
  expected-red fault receipts in the run record, not in the tested tree. Fault
  runs must check original failure, cleanup and the peer's normal result, not
  merely the exit code.

The transport observes validated hello, real frames and pongs, not timer-generated
coverage. It closes on an observation/clock discontinuity and carries the last
covered time into the fenced gap command. Writer checkpoint delay alone does not
open a gap. A connection generation names a trusted coverage epoch; handover
preserves it while continuity holds. The access generation changes on an actual
break. `slack.live-access:<sourceId>` resumes the scan's persisted phase and cursor.
