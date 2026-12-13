---
created: 2026-12-13
last_updated: 2026-12-13
status: complete
issue: 100
specced_by: autocatalyst
---
# Enhancement: Keep Browse available through rebuild publication

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) gives Browse an authorized view directory and ordered snapshots that can resume live updates. This enhancement closes the final-publication gap left by [bounded conversation prefix rebuilds](enhancement-bound-conversation-prefix-rebuild.md) (#94, PR #101), while preserving [bounded populated view reads](enhancement-bound-populated-view-reads.md) (#99, PR #102) and the [grouped-view contract](feature-grouped-views-pins-and-triage.md).

## What

Browse keeps answering directory and built-in snapshot requests while a conversation prefix rebuild publishes. A request admitted before publication can return the previous settled result. A request that encounters the verified gap after publication waits briefly for the existing reconciliation job, then reads the newly settled views under normal access checks. The full request still meets the existing 2-second limit in the healthy rebuild scenario.

## Why

The final rebuild commit publishes conversation rows. A later `views.reconcile` transaction applies saved view placements. During the gap, `viewSettled` rejects the combination of new conversations and old placements. Waiting for a fresh settled result keeps this check intact while avoiding a 503 in the measured handoff.

### Measured baseline

On `main` at `f278c01`, an isolated probe ran the existing 1,500-conversation, 10,507-message fixture three times on each platform. The probe used real authenticated HTTP and fixture-only timing at writer permit release. The directory and Catch up snapshot each returned 503 `storage_unavailable` in all six trials, with route-specific unsafe-projection diagnostics. Both routes recovered after reconciliation.

| Platform | Publish-to-settled gap | Final publish hold | Standalone reconcile hold | Paired holds, added |
| --- | ---: | ---: | ---: | ---: |
| macOS arm64 | 156.30–171.45 ms | 41.35–47.98 ms | 152.95–167.35 ms | 197.78–215.32 ms |
| Ubuntu x64 | 324.82–349.59 ms | 125.15–133.39 ms | 316.90–339.31 ms | 444.08–472.70 ms |

The paired holds estimate the work in the two existing transactions. They do not measure a combined implementation. On Ubuntu, standalone reconciliation alone exceeds the 250 ms budget for a rebuild turn. Keep reconciliation in its existing job. The measured reconcile cost remains outside the scope of this change. [Ubuntu baseline](https://github.com/markdstafford/accomplice/actions/runs/49054637942)

The fixture's settled All count was 1,500 before publication and 1,501 after reconciliation. Catch up stayed at exactly one row and retained the same item ref on both sides in all six trials. Keep the expected item anchored to the synthetic seed, independently of the candidate response. The isolated Mac UI test for a snapshot 503 passed. It shows “Catching up…” during startup and leaves Settings usable. The directory-only and replacement-snapshot paths still need fixture coverage.

## User stories

- A Browse user can open the directory or a settled view as a rebuild finishes without a publication-only interruption.
- A user following a live view can resume from an acknowledged checkpoint or recover through the existing snapshot flow without missing the rebuild or seeing a withdrawn item reappear.
- A user who reopens Browse after a restart can get a coherent view once the service is ready, without depending on data held in memory by the previous process.

## Design changes

Keep the current client loading, error, and access-loss behavior. The wait happens within the original HTTP request. A response admitted after reconciliation contains one fresh, complete view with matching counts and a valid marker. If the service cannot prove safe admission before the deadline, use the route's existing unavailable or catch-up behavior.

## Technical changes

### Scope

Apply the wait only to authenticated built-in Browse directory and snapshot reads that encounter the verified post-publication handoff from a successful terminal prefix rebuild. Preserve the existing response format, conversation writer, view reconciliation job, and live stream protocol. Startup, import catch-up, ordinary suffix refresh, unrelated dirty or unsafe views, storage or permit errors, other providers, stale joins (#98), and import actions (#96) keep their current behavior.

### Qualify the handoff from committed state

- Establish that the views were settled immediately before the successful terminal publish and that the committed conversation advance caused the outstanding reconciliation. Use the existing committed state and an indexed point lookup. If they cannot distinguish the handoff, record only the necessary private provenance within the existing storage and the lease-checked publish transaction. Tie it to the database and owner, the publication and the built-in view input revisions it invalidates. A phase tag, timestamp, queued job, 503, or in-memory notification alone cannot establish eligibility. A new schema or serving generation would require design review.
- Check the cause and readiness in the same committed read scope before deciding to wait. Failed or rolled-back publications, progress-only steps, unrelated invalidations, independent permission changes, and newer publications cannot reuse that eligibility. Once the views settle or the basis changes, the old handoff cannot qualify. If eligibility cannot be determined reliably without broadening scope, return to spec review.
- Apply the same classification to a request first seen in the gap and to an in-flight request whose prepared result becomes invalid at publication. Preserve the existing `view_read_invalidated` retry limit. Transitioning to the handoff wait does not reset that limit or allow a second wait for a later publication.

### Wait outside the database reservations

1. On an eligible handoff, discard any prepared payload and read proofs. Release the publication permit and close the read scope before waiting. The wait holds no writer reservation, reader reservation, SQLite transaction, or cursor. Count it on the request's original clock.
2. Set an initial **750 ms maximum wait**, within the **2-second total response limit**. The wait deadline is absolute and covers every wake and recheck. Share the existing committed-change wake signal where practical. Register the waiter before rechecking readiness to avoid missing a commit between the initial check and the subscription. If settling can occur without that signal, use a bounded shared recheck. Rechecks acquire the permit only for their own short read turn. Bound waiting requests within the existing preparation admission capacity, and clean up on cancellation, disconnect, shutdown, timeout, or success. Avoid independent unbounded polling loops and queues.
3. On wake, confirm the same handoff is still relevant and the views are settled. Read again from the current committed state using the normal #99 bounded reader. Allow only the existing retry and admission behavior for an invalidated result. Keep the deadline across permit waits, restarts, database work, encoding, and response admission. Exhaustion keeps the existing fail-closed response, with a content-free diagnostic that distinguishes handoff timeout from unsafe projection and a reader-budget overrun. Send no success bytes if safe admission fails.

### Keep authorization and consistency intact

Retain current peer and bearer checks, source and place visibility, support checks, permission withdrawals, and the existing final read fence under the publication permit. A response admitted after revocation may expose only rows, fields, groups, and counts that remain authorized. A wake only signals that committed state may have changed. Recheck access and readiness before sending the response. Apply equivalent checks if an eligible read crosses the publish boundary with bytes already prepared.

Each 200 belongs to one settled committed state. On the synthetic fixture, require the exact All count of 1,500 before publication and 1,501 after reconciliation, including the snapshot's embedded directory. Catch up must contain the one expected item identified from the seed. Under the permit, correlate a snapshot's marker or a fixture-only admission observation for the markerless directory with the state that supplied the response. Check ordered membership, distinct rows, unread counts, grouping and group occurrence counts. A separate directory request can observe a later committed state than a snapshot.

Keep the existing database identity, live markers, withdrawal ordering, `caught-up` acknowledgement, and `snapshot-required` recovery rules. On restart after publication and before reconciliation, the prior process's waiters disappear. Recovery uses the existing durable publication and pending reconciliation work and produces a correct fresh result once the service is ready. Keep #94's restart from a committed nonterminal rebuild checkpoint. Cold startup keeps its existing readiness behavior.

### Evidence and limits

- **Deterministic regression.** Hold only admission to the separate reconcile job in the fixture and let the terminal conversation publish commit normally. On `f278c01`, reproduce the unsafe-projection failure on normal HTTP. On the candidate, start the same requests after publication and show they remain pending without holding a database reservation. Release the reconcile job within the wait budget and require both requests to return an exact, fresh 200 after settlement. Separately hold reconciliation through the deadline and assert the existing fail-closed response with no success bytes. Verify completion if settlement races with waiter registration, and cleanup on disconnect, timeout, shutdown, and full wait capacity.
- **Natural overlap.** Remove #94's final-publication pause from its timed test and keep its writer-overlap assertions. With no artificial pause, observe before and after publication and keep directory, Catch up, and Settings reads within 2 seconds. Demonstrate a directory request and a snapshot request whose first read attempt straddles the commit. Both must reach an authorized 200 within their original deadline, with no `storage_unavailable` caused by this handoff. Keep the grouped snapshot case and #99's 1,500-row All coverage. Record publication and settlement boundaries, wait duration, total latency, and actual final admission state.
- **Access and recovery.** Revoke access before publication and during the wait, then verify HTTP and live payloads exclude denied content and derived metadata. Include unrelated unsettlement and independent publication as cases that cannot claim the old wait. Test old and new markers, shutdown with a waiter, and restart after terminal publish and before settlement. Verify rendered state, retries, content holdback, recovery, and Settings access for the captured 503 in the isolated Mac initial snapshot, directory, and replacement-snapshot paths.
- **Existing budgets.** Use real clocks in the emitted-service macOS and Ubuntu checks. Keep the **25 ms reader-turn CPU**, **250 ms per rebuild writer hold**, **2 s full HTTP response**, **5 s SIGTERM lock release**, and **45 s Linux import** checks. Include the wait in full HTTP latency. Report standalone view reconciliation separately. Keep the synthetic fixture size, existing assertion values, and CI discovery. Return any failed acceptance condition that would require a budget or scope change to spec review.

Use isolated fixture storage, generated data, and authenticated loopback. Run repository verification after implementation. Record which groups ran, the exact Linux candidate and CI job, and any environment restriction that prevented a check. Keep the live Accomplice service disabled.

## Task list

- [ ] **Story: Reproduce the verified publication handoff**
  - [ ] **Task: Wire the baseline and deterministic fixture**
    - **Description**: Use the measured macOS and Ubuntu baseline and extend the emitted-service fixture to hold only deferred reconcile admission.
    - **Acceptance criteria**: Reproduce the exact unsafe-projection failure on the base and assert settled All and Catch up membership independently of the candidate.
    - **Dependencies**: None.
  - [ ] **Task: Verify the Mac UI handling**
    - **Description**: Exercise the captured error in the isolated initial snapshot, directory, and replacement-snapshot paths.
    - **Acceptance criteria**: Record rendered state, retry and recovery, withheld content, and Settings access.
    - **Dependencies**: Wire the baseline and deterministic fixture.
- [ ] **Story: Return a fresh view through the handoff**
  - [ ] **Task: Identify the committed handoff and bound the wait**
    - **Description**: Add the narrow eligibility check and a cancellable, capacity-limited wait that reuses existing wake and read machinery.
    - **Acceptance criteria**: No held database reservation while waiting. No stale response, deadline reset, or retry-limit reset. A successful wake returns an authorized settled result within the original request deadline. Unrelated errors retain their current behavior.
    - **Dependencies**: Wire the baseline and deterministic fixture.
  - [ ] **Task: Verify availability, access, and restart**
    - **Description**: Remove the #94 publication pause. Run the deterministic and ungated cases, revocation races, live resume, and restart.
    - **Acceptance criteria**: Healthy HTTP reads cross publication and return the expected counts and rows. Every existing timing assertion passes. Cancellation, access denial, timeout, and restart tests pass without exposure of denied content.
    - **Dependencies**: Identify the committed handoff and bound the wait.
  - [ ] **Task: Record verification and update the code map**
    - **Description**: Record the final evidence in the project notes and describe the handoff in the live-stream wiki and code map.
    - **Acceptance criteria**: Provide the exact candidate's Ubuntu CI evidence and report any unrun verification groups. Distinguish waiting, timeout, unsafe projection, and CPU budget refusal.
    - **Dependencies**: Verify availability, access, and restart. Verify the Mac UI handling.
