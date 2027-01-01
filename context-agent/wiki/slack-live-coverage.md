# Slack live intake and recovery

- In `source-live-recovery.int.test.ts`, terminal Slack history can precede
  publication of All. Poll the SDK snapshot itself and keep its first success.
  A separate readiness probe can race another publication. Only initial
  409 `view_catching_up` responses are excluded from the snapshot count.
  The post-`EvRich` preview is different: seeing the targeted reply in
  `source_messages` does not settle its newly anchored author. The deferred
  participant singleton triggers another view reconciliation. Check singleton
  publication and view settlement in the same committed read, then read the
  private preview, retrying only a temporary 503 (`storage_unavailable`).
  Deferred property or embedding commits for the reply can land after that
  read and briefly unsettle the views; a single-read assertion failed 1 in 20
  on hosted Linux (#180).
  The "sparse #124 locale" stream used to fail about 1 in 3 runs on CI when
  deferred property and embedding commits landed between the All snapshot and
  the stream opening; the service now waits for reconciliation rather than
  rejecting the first batch (#180), so the test needs no extra barrier.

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
- `user_change` and `team_join` apply `mapMember` after stripping custom
  `profile.fields` before the writer boundary. The live account projection
  retains identity, deactivation, label and email validation. Only directory
  reads consume custom manager fields and preserve their stricter schema.
- An unedited, channel-typed `message_changed` can be a link unfurl or an
  identical broadcast, or a language annotation. Both wire copies must match
  outside `attachments` and `language`. The latter is distinct from `locale`.
  The decoder sends the address only. The [replies API](https://docs.slack.dev/reference/methods/conversations.replies/#usage-info)
  returns the addressed message itself for a root with no replies. The
  writer stages it behind existing access checks and commits a receipt plus
  one live-thread operation per event identity for visible places. Delivery
  time never orders message edits. A denied place gets a receipt without a read.
  The live-thread and scheduled readers accept ordinary provider rows only:
  hidden or deleted rows, mutation envelopes, mismatched places and unrelated
  threads cannot update material. Missing results never imply deletion here.
  A stale original cannot replace a newer edit.
- A missing edit on `message_changed` is not a revision. The live decoder
  also admits the closed plain-text locale pair (including outer `hidden: true`),
  with exact nested identity and paired presence for files, reactions and reply
  count. Paired omission does not mean empty. The writer compares the ordinary
  mapping against the current authorized original, source references, live
  reactions and both message and separate thread evidence. A verified candidate
  writes only a receipt, not a message or an observation. History and replies
  still use the strict shared parser.
- A locale candidate awaiting access uses normal bounded pending intake and
  does not restart a traversal. At drain, a confirmed denial needs no content
  proof. Failed proof can also settle without content only if the pending
  payload names the same current gap run and callback time is inside its
  actual interval (`from..to`, not the overlap). Reassigning a pending row for
  recovery accounting does not transfer that eligibility. This terminal receipt
  settles the delivery, not the message or the coverage limit. Otherwise drain
  stops and starts recovery without a receipt. Pending removal and receipt
  insertion are atomic; the coordinator's staged receipt lookup is the only
  source of staged wire acks.
  When failure opens a gap in the drain job's publication transaction, that
  transaction finishes its own lease; retiring the attempt inside the write
  would make the job framework reject and roll back the transition.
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
- The writer registers `live-gap-opened` with `SlackSession.afterCommit` only
  when starting a source-wide hold. A repeated break during the same hold, an
  obsolete command, an aborted write, or a place-only loss does not count.
  The worker's existing history callback reaches `sources/history-log.ts`
  at boot. Only this history code logs at `info`; the others stay at `debug`.
  Count local records with `stage: slack-history` and `code: live-gap-opened`.
  The fixed message is `Slack history`. Beyond logger metadata those fields
  and `reason` are the whole record unless the reason is `rejected-known-event`.
  The six reasons are `malformed-envelope`, `rejected-known-event`,
  `writer-failure`, `queue-overflow`, `transport-loss`, and `unknown`
  (including startup). Known-event rejects also name the `rejectionSite`:
  `decoder`, `normalized-validation`, `future-time`,
  `immediate-locale-corroboration`, or `staged-locale-corroboration`.
  Only `decoder` adds `eventFamily`: `changed-message` or
  `other-known-event`. Neither field carries Slack values. The record is
  best-effort and describes the opening check, not recovery progress.
- A decoder rejection reaches the writer as a `rejected` command. The writer commits the gap
  and a receipt for the event ID together, without touching `lastAcceptedAt`. The gap drops the socket, so
  the first copy is never acknowledged and Slack resends it about 1 and 6 minutes after the first
  delivery. The resend finds the receipt and is acknowledged without another gap. Before this, each
  rejected event opened three. Writer-side rejections (future time, locale proof) keep no
  receipt, because a later copy can succeed.
- With Settings › Sources › Log events Accomplice can’t read on (off by default), every
  rejected known event also logs `code: live-event-rejected` at `info`, whether or not a hold is already
  open. It names the event and message types and up to 20 `problems` (`field`, `code`), all from
  the closed lists in `live/rejection.ts`; anything unlisted is `other`. Find them with
  `grep live-event-rejected ~/Library/Logs/Accomplice/service.log`.
- Which edit Slack sends that the decoder can't read was still unknown on 2026-12-31. A decoder probe
  rejected the invented shapes for a deleted thread root, a deleted reply, a huddle ending, an
  unedited bot text change and a pin. Turn the setting on and read the log before widening the decoder.
- The live-priority access scan stages pages under a membership fence. It
  records losses and gains in batches before releasing the gate in the same
  commit as the resnapshot signal. Properties materials carry their source and,
  where applicable, a place-visibility parent. Ordinary reads and FTS omit
  inaccessible support; temporary holds do not erase values. In-flight
  computation evidence captures source and place epochs. Consumers building
  #21 views must resolve source-supported values through these committed gates
  before projecting rows, events and counts.
  The built-in Browse transport checks the source gate before publishing even
  a new snapshot, preview or subscription whose checkpoint already includes the
  hold. A replay fence alone cannot reject that checkpoint. The access scan
  commits confirmed losses before releasing this boundary.
- The recovery run loads visible history, expands recent threads and searches
  for older ones. Steps save cursor/reset state, exact job IDs, place epochs and
  bounded absence proof. A partial scan never proves absence. Inferred deletes
  can be corrected by later provider observations; explicit deletes are final.
  A same-session intake or transport interruption retires the exact job and
  parks the scan with pending steps. Renewed access resumes its original
  bounds under the new access generation. Only the newest gap owns staging.
  That successor has no steps until its predecessor finishes. A further
  interruption replaces only the unstarted successor. `gapStart` advances to
  the shared boundary atomically with seeding the successor. The gate remains
  independent of history completion. Restart discards parked scans even if
  the socket had not reopened. Accepted page effects remain durable.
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
  Rollback tests arm connection-local triggers through the emitted writer's
  opt-in `slack_test_fault` IPC. This includes a pending-delete fault after
  terminal receipt insertion. A test must not install or drop triggers from an
  inspector connection while the writer runs.
  The gap-held test pauses only the staging disposition transaction; the
  scoped-only test pauses the independent membership request instead.
- `source-live-recovery.int.test.ts` asserts the serialized gap records from
  the emitted writer and the same logging helper as boot. Its malformed
  normalized command goes directly through worker IPC; a malformed wire event
  would never reach that validation. `live-writer.test.ts` aborts a transaction
  after registration. `main.int.test.ts` checks the actual `service.log` at
  default level on compiled boot, without Slack credentials.
- The All regression uses the normal SDK against Fastify's streaming injection
  (`payloadAsStream: true`), so the authenticated routes, committed reader and
  SSE publication permit run without a TCP listener.

### Model-freshness fixture

- `apps/service/src/sources/model-freshness.test.ts` uses a local
  `WorkerClock` per case. Each clock step runs one scheduled callback, then
  yields a real event-loop turn so promise continuations settle and Vitest can
  deliver cancellation. It does not replace or accelerate Jobs' token
  admission. Inject its time into the store, generated work, and AI pause
  scheduling; advance Slack freshness separately across the checkpoint loop.
- The endpoint case returns HTTP 402. The endpoint stays paused, but the
  generated jobs park on per-input waits backed by durable quota slots so
  recovery can release them in batches. The checkpoint loop proves that
  both the Jobs rows and these waiting slots remain unchanged.
- Advance the full 95-second virtual release window before checking exact
  claims, wakes, provider calls and evidence commits. Stopping at the
  expected commits can hide delayed duplicate dispatches. Keep the
  121-second hold and all ten stale/fresh pairs.
- The Vitest `test.for` signal cancels further test-body clock steps. The
  awaited `onTestFinished` hook resolves the fake access page, joins the body,
  and only then pumps the bounded Jobs stop on that clock. Close SQLite only
  after stop succeeds. Clock and spy disposal are independent of SQLite
  disposal. A timeout by itself does not prove a body or worker has exited.
- Both cases have a 60 s hang guard. See the
  [decision](../decisions/model-freshness-fixture-clock.md) for why tighter
  guards failed.

The transport observes validated hello, real frames and pongs, not timer-generated
coverage. It closes on an observation/clock discontinuity and carries the last
covered time into the fenced gap command. Writer checkpoint delay alone does not
open a gap. A connection generation names a trusted coverage epoch; handover
preserves it while continuity holds. The access generation changes on an actual
break. `slack.live-access:<sourceId>` resumes the scan's persisted phase and cursor.

## Background API coverage
Settings › Sources shows four things separately: socket status, the last accepted event, known delivery
gaps, and checked API history. None proves another: a connected socket or no known gap doesn't show that
every event arrived. Checks recover new messages and sample older edits and replies that Slack still
exposes. Queued or unreadable history isn't checked history, and the checks can't find missed deletions.

The reconciliation ledger is independent of known-gap recovery. Open access and a
terminal import are required. A waiting gap or pending gap seed/history step parks all
scheduled reads. Finishing the thread seed wakes scheduled history and discovery.
The scheduled replies pump yields until all known gaps finish. Every dispatch and
commit rechecks access and method eligibility. Only receipt insertion advances the binding-scoped accepted-event
time; duplicates, staging, heartbeat and reconciliation reads do not.
