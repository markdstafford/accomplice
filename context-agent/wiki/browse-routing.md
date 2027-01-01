# Browse proof withdrawal (#98)

## Read path

The conversation ledger remains the authority for structural history.
`identity/routing.ts` appends indexed structural entries, proof lookups,
and directed place links in the operation's transaction. A coverage cursor
advances with each complete operation. Related places are linked with a star;
closing an edge or withdrawing a cut does not remove the historical link.
Neither appends nor terminal publication reconstruct a component.

`visibility/browse-routing.ts` pages projected rows that have explanations
using the partial candidate index. It distinguishes a loss of access from
a readable edit. A flat list is not enough to admit the entire row when a
bundle loses access. Resolve that component through serving position `P`,
load witness-only material by key, and use `visibility/replay.ts` for the
placement/identity recurrence. Validate that the result disjointly refines
the current readable published memberships; a reused ID is not permission
to reuse a different cohort's fields. Historic preview hints are candidates,
not redirects or access grants.

The read-side cache retains identifiers and current-authorization dependency
stamps, not bodies, titles, or explanations. Check dependencies on each use.
The transport stages directory, snapshot and preview bytes under the same
head, read revision, routing position and readiness fence; no commit scope
survives a yield. Check coverage through the pinned publication independently
of the private read revision. A covered suffix does not change the proof at
that publication, and a position-only publish changes the publication fence
without advancing the same-head input revision. Live admission does not traverse historical routes or
invent a split. It checks the changed row by key before the broader placement
check, so a known stale move can return recovery without scanning control joins.

Pure replay has checkpoints inside fact application, partitioning, cut checks,
graph construction, stable sorting, and identity assignment. The writer drives
the same rules synchronously and retains native sorting. A cold reader proves
that some tuning revisions do not change a partition by checking the adjacent
gap interval; see [the replay decision](../decisions/browse-replay-steps.md).

## Offline path

Installed boot checks the certificate under the existing locks before
credentials, worker creation or HTTP. An uncertified installation refuses
with exit 0 and writes `browse-preparation.json` beside
`background-service.json`. The negative record never activates a store.
The app and service intentionally do not share a lock for reading it.

The signed app's `background-service prepare-browse-routing` command checks
the persisted hold and stopped job before dispatching the candidate's
bundled runtime. Maintenance acquires the account and data locks, takes a
SQLite backup and checks a separate copy, then writes route batches with a
resumable cursor. It certifies the exact ledger and publication boundary
before clearing the blocker. The hold remains set. Only
`start-after-replacement` starts the helper.

`background-service restore-browse-routing-backup` requires the same hold
and verified stop. It refuses if the fence or original application tables
differ from the verified backup, preserves the failed store, and does not
clear the blocker. Prepare and certify again before starting the candidate.

The verified pair is published as one directory before any live write. Certification
sets `finished: true` atomically before clearing the blocker. The next change under
the hold rotates the finished pair (including retained failed stores) to
`browse-routing-preparation.previous`, then publishes the new verified pair and
prunes the aside. File occupancy is already counted by available space; report the
retained backup and failed-store bytes separately, and budget for the new backup
plus its verification copy before rotating. No cleanup earns credit for future free bytes.

Restore only selects the current pair. If only the aside exists, the latest
attempt has not changed the live DB. Put the earlier build back and use its usual
certification check to clear the blocker, or retry the new preparation. Never
restore the aside as a substitute. If a new unfinished pair exists after a crash,
verify its checksum and current authority, finish aside cleanup, and resume. A
certified earlier store restored from an unfinished pair closes that pair without
replaying the newer update. Restore after protected post-update writes still
refuses; the hold and blocker remain intact across the restore swap. A scratch
A-at-0046/B-at-0047 probe on main refused B with `incompatible_preparation` after a
normal read-fence write. The two-target tests now compare the pre-B protected
state after retry and restore, including the interruptions around the renames.

Preparation accepts the known migration hashes in `priorBrowseSchemas` (0034 to
0036 and 0043 to 0046) as well as the current schema. Do not use a relative
"previous migration" check. **Every new migration must add the index before it to
that list and to its test**, or an installed store on the previous version cannot be
prepared. #95 added 0047 without 0046, and nothing failed.

Restore's comparison does not open `vec0` search-vector tables, because that needs
the sqlite-vec extension. It compares each one's definition and every row of its
ordinary companion tables, which hold all of its data. Any other virtual table is
still opened, so an unknown kind stops the restore.
When restoring at 0036 or later, migrate only the verified comparison copy
through the live database's recognized journal index. Comparing every original
table at the same schema lets a newly added, still-null `evidence_gate` or
empty Team evidence table match while refusing to erase any recorded gate or
grant. The restored bytes still come from the untouched backup.

## Scale fixtures and release evidence

The scale fixtures build closed synthetic stores before HTTP. They use the
ledger append, route generation, serving projection, and view writer. They
run full replay on a separate oracle copy and do not start intake or a replay
worker for the probes. A settled view and authenticated health check are the
barriers; neither performs a Browse read.

| File under service `src/sources/` | Setup and probes | Shard on 2026-12-19 |
| --- | --- | --- |
| `browse-join-heavy-recovery.int.test.ts` | 1,500 control joins, 10,507 source messages, and 32,769 unrelated tuning revisions. Compare three cold reads to an unpadded template, then exercise three SDK recoveries and a changed authority epoch on a separate copy. | 5/6 |
| `browse-large-closure.int.test.ts` | 34,895 structural operations across 26 places, including 12 closed joins and 12 withdrawn cuts. Four fresh processes first request directory, All, preview A, or preview B. | 6/6 |

**Probe retries (#182).** The probe retries a read up to four times, only for a 503 with a work-budget or `view_request_timeout` diagnostic,
or a `local-all` snapshot 409 `view_catching_up` that carries
`view_request_timeout`. That 409 is how the transport answers a `local-all`
snapshot that misses its 2 s request deadline (`viewRequestMs`); other
routes answer 503. Hosted cold `local-all` snapshots took 1.85–1.97 s and
failed at 2,006 and 2,014 ms after #170. Forcing the miss by skewing
`performance.now` in the probe process (the deadline's clock; reader CPU
budgets use `readerCpuMs`) reproduced the 409, and the retry against the
same store returned 200 in about 460 ms. A 409 without the diagnostic still
fails. Only a first attempt retries that 409, and the runner fails
when every cold `local-all` snapshot in a run with more than one missed, so a
cold-read regression cannot hide behind the warm retry. Do not raise the 2 s deadline or the test timeout for this; whether
cold snapshots slowed is a separate follow-up. This is stricter than the real
clients: the SDK's REST client never retries reads (only writes), while the SDK
stream and the Mac's `retryContentRead` retry any `storage_unavailable`.

**History service warnings in test failures.** The forked history service
(`history-process.test-support.mjs`, used by `launchHistory`) sends each
warning's `code` to the parent over IPC, and a failing test prints them as
`History service warnings: …`. A Browse refusal names its cause there:
`directory_unsafe_projection` / `snapshot_unsafe_projection` (views not settled
or routing coverage behind publication, or a member failing proof),
`*_work_budget_exceeded`, `view_request_timeout`, `view_read_invalidated`,
`view_handoff_timeout` (prefix wait) and `view_reconciliation_timeout` (ordinary wait).
`views_unsettled` means there was no eligible first park; `wait_ineligible`
means the wait lost eligibility before the views settled. Initial readiness
refusals use the refusing read's snapshot for lag. Ordinary expiries
record route, import state, duration and restarts, and share a separate
sample (`lagObserved: at_or_after_expiry`) per provider batch when storage
and the diagnostic budget allow it. Lag fields (`readViewLag`):

- `behind`: each unsettled built-in view with `ready`, `input` and `applied`. `ready: false`
  is a rebuild; `ready: true` with `input` above `applied` is newer input not applied yet.
- `dirtyItems`: how many conversations wait to be applied. 0 with `ready: true` means only
  grouping was invalidated.
- `recent`: the kinds of the last 32 change-log rows, newest first, with runs counted. This is
  evidence of what else committed, not proof that it caused the delay. A time zone change
  writes no row.
- `head`: the observed log position. Initial readiness refusals also include
  `importing`, `waitedForHandoff`, and `firstHead`.

Without a `reason`, the read failed a member, placement or routing-coverage proof instead.
The line never holds item ids or content.
Every one of them reaches the client as 503 `storage_unavailable` (only a
`local-all` snapshot gets 409 `view_catching_up`).

**Held-history-page directory 503 (#284).** `sources.int.test.ts` ›
"browse and setup stay usable during a held history import page" failed 2 times
in CI (PR #187 heads, 2026-12-19) and 2 of 20 throwaway shard loops the next
evening; then 0 of 100 a day later, including the same code. Both captured
failures were `listViews` refused with `directory_unsafe_projection` from
`refuseReadiness`. Locally, about 110 ms after the import holds, the first
publication leaves all three views behind for about 8 ms, and a directory read
in that window is refused. But the test's own snapshot only succeeds once views
settle, and nothing reopens a gap after it, so that window alone does not
explain the CI failures. Slowing the views job (200 ms, 2 s) does not reproduce
them, and the failing jobs were not on slow runners. Mark paused the
investigation and wants a real cause before changing the refusal rule.
The next failure prints the fields above; read `reason`, `behind` and `recent` first.

**It now reproduces locally (2026-12-26).** That one test alone, run repeatedly on a fast Mac,
failed 14 of 80 times on `be0230b` and 3 of 52 on the #234 branch, always with the same line:
`views_unsettled`, `importing: true`, `waitedForHandoff: false`, one dirty item, and
`attention.judgment.changed` as the newest change after two `property.changed`. So a judgment that
commits after the test's snapshot reopens the gap that was thought to stay closed, and during an
import the old transport refused at once. The same gap can occur outside
import: a judgment does not create a prefix proof. The bounded REST reader
now waits for those built views to settle and prepares a fresh response,
without holding back the next import commit.

**#284 implementation evidence (2026-12-31).** On base `b9420f2` with the
new synthetic fixture, both the in-import and outside-import judgments
produced `503 storage_unavailable` with built, behind views and no handoff.
The import case still produced that 503 after removing only the two old
import exclusions. The candidate passed both; the import case committed
its terminal history page while all 16 directory reads remained parked.
It then released reconciliation and received 16 fresh directories.

The unchanged held-history case passed once on the isolated build-round-1
working tree based on `b9420f2`: **8.484 s** invocation wall time and
**7,053.521 ms** Vitest case time. The exact-one-pass JSON validator rejected
an intentionally unmatched filter even though Vitest exited zero. To
repeat, build with `NX_DAEMON=false pnpm nx run @accomplice/service:build --parallel=1`,
unset `ACCOMPLICE_VERIFY_SHARD`, then run:

```sh
pnpm --dir apps/service exec vitest run --config ../../vitest.config.ts \
  --project=integration --reporter=json --outputFile="$work/result.json" \
  src/sources/sources.int.test.ts -t '^browse and setup stay usable during a held history import page$'
```

Use a fresh report and the validator in the approved #284 spec. The
operator still needs to record the candidate commit and busy-machine
conditions for the 50-run streak, and check the view buttons and All's
catching-up state in an isolated Mac preview. The installed app was not used.

The service build, type check, focused lint, and the transport (53),
guarded view REST (18), and app (15) unit cases passed. The isolated
judgment cases and the held-history timing case are not a full integration
pass. The existing prefix grouped-result, revocation and timeout cases
and the integration verification preflight were blocked by IPv4 loopback
`EPERM`. The full static-unit, browser, native-mac and packaging groups
were not run; this round used one test file at a time and did not run an
installed or native service.

**Build round 2.** The saved-judgment fixture now freezes the bounded REST
elapsed clock and both expiry timers while it holds the gates. The real
writer and permit still run; production retains both deadlines. The two
judgment cases passed, as did the transport (54), guarded view REST (18)
and app (15) unit cases, service build, type check and focused lint.
On the round-2 working tree based on `81df473`, the unchanged held-history
case passed the exact-one-pass report check in **5.875 s** invocation wall
time (**5,059.922 ms** case time). The prefix integration file was still
blocked at loopback bind (`EPERM`). The full static-unit, browser,
integration and native-mac groups were not run under the single-file
verification rule; `pnpm verify --only packaging --all` reported the host
packaging safety block. The busy-machine streak and isolated Mac check
remain operator work.

**Held-history fixture wake on `bab84a6`.** In the reviewer's runs on a
10-core Mac with 14 copies at a time, the fixture without a committed-change
wake lost 9 of 112 directory reads to `view_reconciliation_timeout` at
about 1,302 ms. Several already had `behind: []` at expiry. Wiring
`DatabaseWorker` to call `LiveTransport.wake()` as in service boot brought
that to 0 of 112; the old transport refused 7 of 112 with
`views_unsettled`. The All snapshot had a separate refusal under the
same load: 18 of 112 on the old transport and 5 of 112 with the wake
connected. That is the 1 s permit queue limit in `live/permit.ts`,
logged only as `publication_unavailable`. It is outside #284; leave
the limit and the test's retry behavior unchanged.

With the fixture wired, the unchanged held-history case passed the
exact-one-pass check in **7.480 s** invocation wall time (**5,252.420 ms**
case time); the unmatched filter was rejected. The separate emitted-views
and history-resume cases passed, as did service build, type check and format
check. Direct lint with Node globals declared passed; default direct lint
reported the same `no-undef` errors in the history script as on
`bab84a6`. Full static-unit, browser, integration and native-mac groups
were not run under the single-file rule; the packaging verifier reported
its host safety block. The operator still needs to repeat the busy streak.

Shards are planned from recorded durations since #182
([decision](../decisions/integration-shard-durations.md)), so these numbers move
when the record is refreshed. `tools/verify/shards.mjs` keeps the two scale
files apart from each other and from `sources.int.test.ts` and
`source-history-import.int.test.ts`; `tools/verify/parity.test.mjs` checks
that by discovery. The
required hosted headroom of at most 560 s of other work on each target shard
is not verified. Do not infer it from this map or extend the job cap.

- The in-process held-import tests in `conversation-asks.int.test.ts` still
  exercise exact original rows, counts and previews, unchanged publication,
  independent support, and safe live recovery. `replay-browse.test.ts`
  exercises a real tuning boundary, a late bridge, an absent older fact,
  and checkpoints within a single bulk placement.
- Supplementary local checks with pinned Node and cached dependencies passed
  the focused service and conversation tests, shard parity, and six native
  installed-control tests. The native tests assert that a latch stops
  supervisor commands and ends a readiness poll with the typed refusal.
  The deterministic supervisor fixture reads the shipped plist and exercises
  legacy and stale-certified boot. It is not real launchd evidence.
- The two scale templates and full replay oracles completed within their setup
  caps locally. The real HTTP tests stopped at `listen EPERM` during probe
  boot. Separate fresh-process Fastify injection exercised the cold directory,
  All, and both exact previews for the large slice. All four returned exact
  200s locally (under 460 ms injected elapsed, maximum measured reader turn
  16.5 ms CPU, rounded). The original populated fixture also completed
  in injection mode, with a 56.7 ms maximum measured rebuild writer hold.
  Its assertions are unchanged; its worker now routes the synthetic
  no-op ledger entries so it exercises valid coverage. Neither run
  establishes the full-body TCP gate or hosted writer and reader timing.
- `pnpm verify` could not run static-unit, browser, integration, or native-mac
  because the sandbox denied the pnpm store operation lock. Packaging is
  CI-only on this host. The supplementary tests do not replace those groups.
- Obtain first-attempt hosted loopback results under Common checks and the
  existing writer, import, and shutdown limits. A failed cold large-component
  gate goes back to review, not to a smaller seed or larger budget. No
  installed synthetic launchd gate has run. Do not roll out or replace a live
  installation on the basis of this build.
