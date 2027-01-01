---
created: 2027-01-01
last_updated: 2027-01-01
status: complete
issue: 284
specced_by: autocatalyst
---
# Enhancement: Keep the view list available during a Slack import

**Stop condition:** This fix needs no database change or migration, no change to the 25 ms limit on a reader turn, and no change to how imports save their work. If implementation needs any of these, stop and return to review.

**Review first:** A parked read must not hold up an import commit. A wake must not authorize a stale or unauthorized response.

## Safety rules

The owner uses this Mac and the installed Accomplice app every day, and the Mac CI runner is this same Mac. These rules apply to every agent, test and script.

1. Don't stop, restart, update, profile or read the data of the installed app. Don't touch its service, port 43127, any Keychain, login items, launch jobs, ~/Library/Application Support/Accomplice*, or ~/accomplice-installed.
2. Use temporary folders, spare ports and made-up data. Never stop a process this run did not start.
3. Run one test file at a time, with no full integration run. The operator arranges the 50-run proof.
4. Make no live model calls. Put no Slack data, names, tokens or workspace emoji names in code, tests, logs or GitHub.

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) gives users view buttons, snapshots, and previews that reflect current access. [Keep Browse available through rebuild publication](enhancement-keep-browse-available-through-rebuild-publication.md) covers a gap after a conversation rebuild publishes. This enhancement covers delays after ordinary saves, during and outside Slack imports.

## What

When built views are briefly behind a saved change, the service gives them time to catch up instead of immediately refusing the view list, snapshot, or preview. If the views settle in time, the service can return a fresh response. If not, it keeps the existing error responses. All conversations still shows “Catching up…” during history import.

## Why

A brief service refusal can leave the Mac app without view buttons after its two retries or leave To do catching up longer than necessary. Neither effect has been reported by a user. In the held-history test, refusals lasted up to about 410 ms on a busy Mac. The operator's December 28–30 aggregate counts also show the same cause outside imports: 173 of 175 refusals were outside an import, 150 followed a saved attention judgment, and all involved built views applying newer input. The refusals affected 104 directories, 39 snapshots, and 32 previews. The counts do not show that the client retries ran out or how often this happens during a real import.

## User stories

- A user connecting Slack can switch views while history loads, including just after an attention judgment is saved.
- A user working in To do can open a snapshot or preview without a brief delay after a background save immediately failing the request.
- A user browsing All conversations can see that history is still catching up without mistaking the available prefix for the full history.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

Keep the existing view buttons, loading states, and error states. Change when the service answers, not what the client displays. A settled, authorized directory can populate the buttons while the selected view is held. Do not fall back to an older directory. An unready All snapshot during an import still returns `409 view_catching_up`; a settled All snapshot still carries `catchingUp: true`. Keep the Mac directory's two retries (100 ms and 200 ms), snapshot recovery, and live stream behavior unchanged. The Mac's 5 s attempt deadline already exceeds the service's 2 s deadline.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `apps/service/src/live/transport.ts` — extend the existing REST wait, share wake probes, and restart preparation after an invalidating save.
- `apps/service/src/live/providers.ts` — use the same provider for REST readiness and built-state checks. Reuse the `reconciling` hook that `attention-live.ts` backs with `viewsBuilt`. Leave stream callers unchanged.
- `apps/service/src/live/transport.test.ts` and `apps/service/src/view-rest.test.ts` — cover wait transitions, clocks, and guarded HTTP responses.
- `apps/service/src/sources/sources.int.test.ts` and fixture support — add a small emitted-service regression for the judgment and import commit. Leave the existing held-history case and its checks unchanged. Keep `source-prefix-rebuild.int.test.ts` as compatibility coverage; do not add another large rebuild case.
- `context-agent/decisions/` and `context-agent/wiki/` — record the new wait boundary and update routing, live-stream, and code-map notes.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Checked baseline and scope

Source inspection at `666ae25` confirms two blockers. `ready()` skips the handoff check during an import, and `waitForHandoff()` can refuse a still-unready request when an import starts. Outside an import, a wait starts only on a pending `readViewHandoff` proof. `beforePrefixPublication` can create that proof, and reconciliation can extend it. A saved attention judgment makes the views lag without creating the proof and can displace an existing proof at the log head. Test the prediction that removing only the two import checks still leaves the judgment regression failing. PR #103 (`7235936`) kept imports outside the original policy. Its decision record gives no separate safety or speed reason for excluding imports from a parked wait. The recorded Ubuntu cost concerns moving reconciliation into publication, which this spec does not do.

Apply the change to built-in conversation reads using `#boundedRead`: `GET /v1/views`, `GET /v1/views/:viewId/snapshot`, `GET /v1/items/:id/preview`, and the read-only `POST /v1/items/:id/preview/emoji`. Keep request validation, response shapes, visibility and not-found behavior, other providers, and all writes unchanged. Other flaky tests (#280), import progress (#252), changes to `view_request_timeout`, and the live stream's own wait are out of scope.

#### Decide when to wait

Use one REST wait mechanism. Classify from committed state, not from the change kind or the wake itself. Check current source access first. A closed access gate still refuses. A ready request takes the normal fenced read path. An unready All snapshot during import still returns 409, including when the import starts while that request is parked. Coverage and placement failures, invalid input, and permit errors do not qualify for a wait.

- **First park:** Outside import, a valid pending prefix handoff wins when both rules match. Capture its database and publication identity. Otherwise, wait only if every built-in view is built and the provider is merely applying newer input. A missing or rebuilding view does not qualify under the ordinary rule. Startup keeps its existing gate.
- **During a prefix wait:** Continue on the same valid pending proof while eligible. If a judgment or other save removes the proof, a new publication replaces it, the proof says settled but views are still behind, or an import disqualifies the proof, apply the ordinary rule to that same committed state. If the views are all built, keep waiting under that rule. If any is missing or rebuilding, refuse without waiting for settlement. Source access denial and the unready All import case still take precedence. A settled result goes through fresh preparation even if the proof disappeared.
- **After switching or settling:** A request can use the prefix exception only on its first park. Do not follow a replacement handoff or switch back from ordinary to prefix. If a judgment lands after the prefix wake, including during preparation, the request may park again under the ordinary rule with time left on the same cutoff. If the logical database changes while parked, end the wait rather than carrying the request across databases.

Keep the existing prefix proof and its writer unchanged. The proof preserves the narrow #103 exception for a specific post-publication gap even when the ordinary built-state check cannot qualify it. It controls eligibility to wait, not eligibility to serve. Once there is no valid proof, built-state eligibility is sufficient on its own. A judgment that leaves all views built is not a reason to refuse an already parked request when a new request could wait in the same state.

#### Park, wake, and retry

1. Release the publication permit and close the read scope before parking. Discard the staged response, cursor, and any placement or access proof from that attempt. A parked request holds only one of the existing 16 preparation slots, cancellation state, deadline, and small eligibility metadata. It holds no permit, place in the permit queue, read scope, or transaction.
2. Register with the existing committed-change wake before the first recheck. Coalesce notifications into one scheduled metadata probe for built-in REST waiters. Like the heartbeat's committed read, the probe does not take the publication permit. Use one short synchronous scope for access, import, settled and built state, and the current handoff if any prefix waiter needs it. Close the scope before acting on the result. Do not read rows, calculate counts, or scan recent changes in this probe. Keep the 25 ms reader-turn limit. Preserve a pending wake if another change arrives before the probe observes it; do not poll or queue one probe per commit.
3. Each coalesced wake costs at most one metadata probe and 16 in-memory eligibility checks. If the views are still behind and eligible, readers stay parked and do not join the publication queue. When they settle, readers join the normal queue. Keep the 16-read cap across waiting and preparing. Disconnect, expiry, and shutdown remove waiters and cancel queued turns; preserve the shutdown refusal's connection-close behavior.
4. Both modes share one absolute wait cutoff: `min(firstPark + 1,300 ms, requestStart + 2,000 ms)`. This replaces the old 750 ms prefix wait; there is no separate allowance for either mode. Switching modes, waking, preparing, and parking again do not reset it. The observed 410 ms busy-Mac gap scales to about 1,230 ms at three times slower, so 750 ms does not cover that planning allowance. An early park that uses the full allowance leaves about 700 ms of the original request window. Neither number guarantees completion under sustained writes. Do not change the request deadline or preview optional-work limit. At the wait cutoff, fail still-parked reads or refuse a later attempt to park again: `503 storage_unavailable`, or `409 view_catching_up` for All. A request already back in normal preparation may finish under the original 2 s deadline if it does not need to park again and passes admission.
5. After settlement, prepare from scratch. If another save invalidates preparation or the final turn, discard that attempt. Return to the same wait only if ordinary eligibility and both limits still permit it. Keep two restarts after the initial preparation attempt. Wakes and time parked without a prepared attempt do not spend restarts. This lets a request survive a burst that settles within its budget without guaranteeing success under continuous churn.

#### Admit only current, authorized results

Keep `readBrowseFence` / `sameFence`: database identity, log head, serving revision (including same-head changes), conversation publication, routing coverage, and import state. Prepare only from a covered, settled committed state with the existing membership, placement, visibility, and preview checks. At final submission, under the publication permit, recheck the fence, readiness, access, import state, plan expiry, connection, and original request deadline. Keep preview finalization and its access checks in that turn. A mismatch discards the response; send no success headers or bytes before the checks pass. A wake cannot substitute for any of these checks, including when access changes without a log-head change.

Distinguish ordinary wait expiry, prefix handoff expiry, and the unchanged request-timeout path for requests that never parked. On ordinary expiry, keep the existing content-free lag fields (`behind`, `dirtyItems`, `recent`, and the observed head) with route class, import state, duration, and restart count. Sample lag once in a short committed diagnostic read for a batch of expiries for the same provider, not on each wake. Label it as the state observed at or after expiry, not proof of what caused the delay. The error response must not await that sample. If shutdown, storage failure, or the diagnostic budget prevents sampling, record the expiry without lag detail. Do not log item paths or content.

#### Verification and tradeoffs

Use controlled gates and clocks, not sleeps. Do not add a scale fixture or raise a timeout or the 600 s shard limit. Do not replace the fix with client retries, wait on arbitrary unready views, or run reconciliation in a reader or import transaction.

All files in the table are relative to `apps/service/src/`. Extend the existing handoff fixture with a built-state hook and parameterize the shared wait tests rather than copying them.

| Behavior | Existing test and file | New coverage |
| --- | --- | --- |
| Startup | `guards startup and ready requests, including unknown paths, methods, and invalid URLs` — `app.test.ts` | Keep the existing `starting` check. |
| Actual rebuild | `an opening stream refuses at once while a view is rebuilding` — `live/transport.test.ts` | Leave the stream case unchanged. Add REST refusal for a mixed built/rebuilding state at entry and while parked. Adapt the REST changed-eligibility refusal case to remove the proof with a not-built view. |
| Prefix publication | `Browse waits for deferred reconciliation and returns only a fresh grouped result` — `sources/source-prefix-rebuild.int.test.ts` | Keep the fresh grouped-result check. Add a small controlled test that starts with both rules eligible, observes prefix precedence, saves a judgment that removes the proof, and returns a fresh 200 after ordinary settlement. Cover import start the same way. |
| Slack access loss | `revocation while waiting never serves denied rows or their grouped metadata` — `sources/source-prefix-rebuild.int.test.ts`; `preview retries when %s access is revoked after preparation` — `view-rest.test.ts` | Keep the revocation checks. Add access closure during an ordinary park and a same-head access change before final admission. |
| Cap, disconnect, shutdown | `waiters share the preparation capacity, release it on disconnect, and cancel on shutdown` — `live/transport.test.ts` | Extend for ordinary and mixed waiters. Check a 17th refusal, a freed slot, no late success, and connection close on shutdown. |
| Subscription race | `rechecks after registering even if settlement wins the subscription race` — `live/transport.test.ts` | Run in both modes. |
| Wait expiry | `the absolute handoff timeout sends no bytes and a later settled read succeeds` — `live/transport.test.ts` | Run in both modes with a controlled clock. Add prefix-to-ordinary expiry while parked and after prefix settlement followed by another judgment during preparation. Move past 750 ms but not 1,300 ms to prove continuation; reach the original cutoff to prove no reset. |
| Restart limit | `continued invalidation is limited to three attempts` — `live/transport.test.ts` | Retain the check and add repeated judgments showing wake-only checks do not spend restarts. |
| All during import | `browse and setup stay usable during a held history import page` — `sources/sources.int.test.ts` | Keep the existing case unchanged. Add guarded HTTP coverage for 409 when unready, `catchingUp: true` when settled, and 409 if import starts during an unready All wait. |

#### Time the unchanged history test and prove the streak

**One-run time here: not measured.** The authoring checkout is read-only and has no installed workspace dependencies. No build or test ran. Before handing off the streak, implementation must run the command below with a count of `1` on an isolated, prepared checkout and report both invocation wall time and Vitest case time. The operator then arranges 50 consecutive runs on a busy machine with the candidate commit and load conditions recorded. Use only the synthetic fixture, not the installed service. List verification groups that could not run under the safety rules; do not report them as passed.

Use the repository's Vitest JSON report pattern from `tools/quarantine/report.mjs`. Require a fresh report with exactly one executed assertion, the specified case, and a passing status. Exit status alone is not proof. Validate the command during the single-run check: an intentionally unmatched filter must fail the report check even if Vitest itself exits zero. Do not count that negative check in the streak.

```bash
# Run from the repository root in Bash. Set runs=1 for the timing check.
(
  set -eu
  runs=50
  unset ACCOMPLICE_VERIFY_SHARD
  NX_DAEMON=false pnpm nx run @accomplice/service:build --parallel=1
  work=$(mktemp -d "${TMPDIR:-/tmp}/accomplice-284.XXXXXX")
  trap 'rm -f "$work/result.json"; rmdir "$work"' EXIT
  name='browse and setup stay usable during a held history import page'
  for ((run=1; run<=runs; run++)); do
    printf '\nRun %s/%s\n' "$run" "$runs"
    rm -f "$work/result.json"
    time pnpm --dir apps/service exec vitest run --config ../../vitest.config.ts \
      --project=integration --reporter=json --outputFile="$work/result.json" \
      src/sources/sources.int.test.ts -t "^${name}$"
    node --input-type=module - "$work/result.json" "$name" <<'JS'
import { readFileSync } from 'node:fs';
const [, , file, name] = process.argv;
const report = JSON.parse(readFileSync(file, 'utf8'));
const ran = report.testResults.flatMap(r => r.assertionResults)
  .filter(t => ['passed', 'failed'].includes(t.status));
if (ran.length !== 1 || ran[0].title !== name || ran[0].status !== 'passed') {
  console.error('Expected exactly one pass of the held-history case');
  process.exit(1);
}
if (!Number.isFinite(ran[0].duration)) throw new Error('Missing case duration');
console.log(`Case duration: ${ran[0].duration} ms`);
JS
  done
)
```

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Reproduce the refusal after a judgment**
  - [ ] **Task: Pin the failing schedules**
    - **Description**: Gate reconciliation after a real synthetic judgment commits, with and without active history import. Request the directory before releasing the gate.
    - **Acceptance criteria**:
      - [ ] Both base cases return `503 storage_unavailable` from built-view lag with no pending handoff. On the candidate both requests stay pending without success bytes, then return a fresh 200 with the expected directory and counts after the gate opens.
      - [ ] Run the red import case with only the two import checks removed and record whether it still refuses. If it does not, explain the observed eligibility before implementing the policy.
    - **Dependencies**: None
- [ ] **Story: Serve current views without holding back imports**
  - [ ] **Task: Extend the bounded REST wait**
    - **Description**: Share the existing wait and committed wake across both eligibility modes. Keep the response fence, access checks, fixed cutoff, and restart limit.
    - **Acceptance criteria**:
      - [ ] The red cases pass. Built-in snapshot, preview, and preview emoji reads pass through the same wait and return through their normal response path after settlement.
      - [ ] While 16 reads remain parked, a real import commit completes before any reader is released. Assert commit order and no permit owner or queued turn from parked readers. Several commits cause at most one metadata probe per coalesced wake, not one check per reader.
      - [ ] A judgment during a prefix wait and an import starting during that wait both fall back to ordinary eligibility when views stay built. A second judgment during preparation discards the old result. Assert prefix precedence at entry, fresh results after settlement, and one unchanged cutoff before and after switching modes.
      - [ ] A stuck ordinary wait fails clearly with no success bytes. Expiry emits the content-free lag detail when available, without waiting for diagnostics or scanning lag on ordinary wakes. A later settled request succeeds.
    - **Dependencies**: Task: Pin the failing schedules
  - [ ] **Task: Prove the unchanged boundaries**
    - **Description**: Run and extend the tests in the verification table using controlled schedules. Run one file at a time.
    - **Acceptance criteria**:
      - [ ] Startup, rebuild, All import, access loss, registration race, restart, and capacity/cancellation cases in the table pass. No stale counts, groups, rows, or preview bytes cross final admission.
      - [ ] Deadline, 25 ms turn-budget, and existing prefix grouped-result checks pass. No full integration run or shard-limit increase is needed for this task.
    - **Dependencies**: Task: Extend the bounded REST wait
- [ ] **Story: Record isolated proof and the new decision boundary**
  - [ ] **Task: Collect history and preview evidence**
    - **Description**: Validate the exact-one-pass check and report one-run timing before handing the command to the operator. Test the Mac experience on a separate test machine or isolated preview with fake Slack and synthetic data.
    - **Acceptance criteria**:
      - [ ] The operator has the measured single-run wall and case times, exact command, and tested commit before the streak. The unchanged test then records 50 consecutive single-case passes under busy conditions. Report any verification groups that did not run.
      - [ ] View buttons remain available before, during, and after the held import and synthetic judgment in the isolated Mac check. All still shows “Catching up…”. Client retries are unchanged.
      - [ ] The verification note for the eventual PR states that the same refusal occurs outside import and names the shared routes fixed. Do not open a PR during authoring.
    - **Dependencies**: Task: Prove the unchanged boundaries
  - [ ] **Task: Update agent decisions and navigation**
    - **Description**: Update `browse-prefix-handoff.md` for fallback and the shared cutoff, and `stream-opening-waits-for-views.md` to distinguish shared built-state classification from the unchanged stream wait. Update `view-read-fence.md` only if its contract changes.
    - **Acceptance criteria**:
      - [ ] Mark replaced decisions superseded and link their replacements. Update the unresolved refusal entry in `browse-routing.md`, the wait description in `live-stream.md`, and the code map for changed modules.
      - [ ] Do not edit other `context-human/` files. No concept or ADR change is expected; propose one for separate review if needed.
    - **Dependencies**: Task: Prove the unchanged boundaries
