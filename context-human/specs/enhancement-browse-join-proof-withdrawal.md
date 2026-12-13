---
created: 2026-12-13
last_updated: 2026-12-13
status: draft
issue: 98
specced_by: autocatalyst
---
# Enhancement: Withdraw unsupported joins from Browse

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) serves authorized conversations and counts in All, Catch up, and To do. This enhancement builds on [bounded prefix rebuilds](enhancement-bound-conversation-prefix-rebuild.md) (#94), [bounded populated view reads](enhancement-bound-populated-view-reads.md) (#99), and [the publication handoff](enhancement-keep-browse-available-through-rebuild-publication.md) (#100). The inspected base is `72359364f3fdd023d7371f429fb47a6779e83de3`.

## What

When the user loses access to the only proof joining two conversations, the next ready Browse directory and snapshot show the two original conversations if both are still readable, even while ordinary conversation replay is deferred. A join with another readable witness stays joined. Neither result exposes an explanation or support reference from the revoked place.

## Why

Hiding a private message does not hide the fact that it linked two public conversations. Today the connection can remain visible throughout a held history import or a stepped rebuild. Losing access to the proof should remove that connection, not the two conversations the user can still read.

## User stories

- A Browse user can see and count the two original public conversations after the sole private join proof is revoked, without waiting for replay.
- A Browse user can still see one joined conversation when another readable witness supports it.
- A Browse user whose request overlaps revocation can get a fresh result or safe recovery, never a result admitted using the revoked proof.

## Design changes

*(Added by design specs stage — delta on the parent feature)*

Use existing rows, titles, chips, and recovery states. Restore the original item and occurrence identities rather than creating placeholders. Counts follow admitted membership; the embedded directory uses the same state as the snapshot's items. All keeps its `catchingUp` indication during import. A restored ref may appear in Browse before its preview is available. No new controls, styling, explanation of the withdrawn join, client-side reconstruction, or import action behavior are in scope.

```mermaid
flowchart LR
    A[Read Browse] --> B{Join still supported by readable proof?}
    B -->|Yes| C[Show joined row]
    B -->|No, original rows proved| D[Show original rows and counts]
    B -->|Cannot prove safe result| E[Use existing recovery]
```

## Technical changes

### Affected files

*(Populated during tech specs stage)*

- `packages/conversations/src/visibility/read-port.ts`, `visibility/replay.ts`, and `identity/proof.ts` — check join evidence and expose a bounded read-only use of serving replay and identity rules.
- `apps/service/src/view-rest.ts`, `view-reads.ts`, and `live/transport.ts` — share the effective row set and fence it through submission using the existing Views evaluator and authorized field readers.
- `apps/service/src/attention-live.ts`, `live/replay.ts`, `database-worker.ts`, and `views-http.ts` — prevent stale live placements and preview payloads from contradicting a corrected snapshot without changing the marker, response, or recovery contracts.
- `packages/store/src/view-read-fence.test.ts` and, only for uncovered inputs, the existing revision-trigger machinery — cover authority changes that do not advance the log head.
- `context-agent/wiki/fixtures/browse-withdrawal.patch`, `apps/service/src/conversation-asks.int.test.ts`, `view-rest.test.ts`, `live/transport.test.ts`, and `sources/{source-prefix-rebuild,view-read-populated}.int.test.ts` — use the existing diagnostic seed and emitted-service harnesses for correctness, races, and scale.

### Changes

*(Added by tech specs stage — delta on the parent feature)*

#### Decision and scope

**Proposed approach: recheck join proof in the reader and substitute only affected Browse rows.** `currentConversationViewLookups` checks for an authorized member, not why the row was formed. Production REST has a separate member-only check; fixing just the synchronous lookup misses it. Fencing the merged row alone hides two accessible rows and gives the wrong count. Publishing withdrawal early would put reconstruction and view reconciliation on the writer path that #94 and #100 keep separate. The proposal reuses the existing ledger, proof rules, and view evaluator, with no new persisted projection, staged generation, or early write. The implementation decision is subject to the explicit human gate below.

Handle loss of **read access to join evidence**, not edits to otherwise readable evidence. Keep the #94/#100 readable-edit assertions unchanged: old count before publication, new count after reconciliation. Proof access is distinct from endpoint access. A component with no currently readable, undeleted member contributes no row. Import actions and action-time routing belong to #96.

#### Check proof and recover identities

1. **Prove the saved inputs.** After normal view readiness admission, pin viewer, source, and the committed conversation publication position. Page candidates by index. Check each distinct row and authority input at most once per attempt, including for directory-only counts. Rows without explanations need no proof lookup. For others check the full bundle, not just disclosed witnesses, against current stored source, place, and material authority. A witness need not be a member or in either endpoint's place. A denied input requires reconstruction; missing or malformed authority does not grant access. A readable version edit alone does not trigger this withdrawal path.
2. **Reconstruct at the published position.** Build prefix facts and evaluate historical operations under current authority using existing partition, cut, anchor, edge-order, and birth rules. Do not consult unpublished `work_progress`, replay through a newer ledger head, call the foreground writer, or infer identities from saved redirects. For a proof used in reconstruction, every input in a bundle must be readable at its exact version. Another complete bundle can support the same edge. The row's flat explanations list is not an edge map: one surviving bundle does not prove every link in a chain.
3. **Substitute only a proved refinement.** Map affected published rows to reconstructed components by member. Require disjoint, complete coverage of their still-readable live members, and reject new joins across published rows. Preserve independently supported connections and exact viewer addresses. A split can reuse the merged winner's address, so require matching cohorts, not just matching IDs. Recheck each component's own member access. Discover affected published candidates independently of saved view membership: a joined row may have been filtered or suppressed out. Keep unrelated placements unchanged. An inconsistent refinement is unsafe, not a successful undercount.
4. **Evaluate the corrected cohorts.** Run existing `member`, `order`, and grouping rules before rendering or counting. Reuse a stored value only with matching cohort scope and current support. Derive safe member-based inputs and fallback titles from each replacement, never from the merged row's title, action scope, unread bit, or group placement. Resolve suppression and last-opened with the existing cohort-scoped rules; unknown suppression is not unsuppressed. Use existing pending semantics for unsupported derived fields: pending qualifying activity or last-opened makes `hasActivitySinceOpened` pending and `unread` false. Pending attention satisfies neither Catch up's `watch` nor To do's `input`; pending activity also fails Catch up's activity condition. A proved unsuppressed row can still appear in All. Use one effective set for the standalone directory, snapshot items and groups, and embedded directory.

#### Reconstruction size and repeated work

**The no-new-storage proposal scans the whole committed ledger prefix. Only the substitution is component-local.** The member-history index alone does not prove completeness for earlier structural neighbors, tuning, cuts, and proof changes. Do not use it as a shortcut. Cost depends on committed history, including unrelated operations, not just how many rows split. A large unpublished suffix must not contribute to reconstruction work.

Stop exceptional work at the first of: the original **2 s** response deadline, **32,768 prefix operations**, **32 MiB of encoded delta input**, or **131,072 decoded input entries** across facts, edges, anchors, cuts, and proof inputs. These are proposed ceilings, not measured throughput. Charge logical input on the fact-building pass; the matching serving replay may visit that input once more. Charge any restarted reconstruction against the remaining request allowance and clock. Use keyset pages of at most 32 operations and bounded scalar decoding. No preflight full count, unbounded aggregate, whole-delta parse, or indivisible graph walk. Slice inner replay and sort work as well as SQL reads. A ceiling overrun returns the existing `storage_unavailable`, with a content-free reason distinct from inconsistent proof. Never publish a partial substitution.

Reuse a proved split within an attempt across views and counts. Do **not** reuse it across requests or after any fence change. The healthy small and populated cases must pass cold for either route. This leaves two separate availability costs: an oversized committed prefix can make **every** affected Browse read unavailable until replay publishes, and a supported prefix can be rebuilt repeatedly when new stale-dependent live batches force resnapshot. The existing SDK recovery backoff and #99 preparation capacity are not a cumulative reconstruction budget: a successful catch-up can reset backoff, and admission capacity only bounds concurrent work. A long deferred interval can therefore incur repeated near-ceiling work even for one client. The repeated-recovery test below checks a finite burst and contention; it does not claim a bound for an arbitrarily long stream.

#### Required human decision before implementation

**Decision status: Pending. Selected option: none.** Before approving implementation, the project owner must explicitly select an option at `spec.human_review` and have that selection recorded in this section of the canonical spec. General spec approval, silence, and passing the small fixture do not select an option. While pending, the task list is blocked.

| Option | Decision the owner must record |
| --- | --- |
| A — Accept bounded read-only reconstruction | Accept that a sole-proof revocation can make both Browse routes unavailable above the whole-prefix limits until replay publishes, and that repeated live recovery within those limits can repeat cold replay with no cumulative cap. Keep the scale and burst tests below as gates; this option does not permit a 503 in the required healthy cases. |
| B — Require a durable reconstruction design | Do not implement the whole-prefix proposal. Return a design for a completeness-proving component dependency index or equivalent persisted basis to review. It must address both unrelated-history cost and repeated resnapshot work, including migration, authority fencing, and writer holds. Selecting B authorizes design review only, not implementation. |

Neither option authorizes a staged-generation replacement, broader authorization change, or budget exception. A failure of the populated cold-read or repeated-recovery gate returns to review even if the small diagnostic passes.

#### Fences, handoff, and adjacent reads

- **Keep the #99 guard.** Yield near 12 ms under the **25 ms reader-thread CPU** guard per turn, including final admission. Release the SQLite scope and publication permit across yields. Keep the existing preparation capacity, cancellation, restart allowance, and response clock. Do not add a foreground writer turn, inline reconciliation, or a withdrawal job. The **250 ms** #94 writer hold still includes the complete final publish.
- **Fence proof through submission.** Pin database ID, log head, transactional read revision, and the serving position. Read only immutable history through that position. Inventory all mutable proof and cohort inputs and extend the existing revision triggers only for uncovered inputs. Under the final permit, recheck the fence, readiness, and import state before sending any bytes. If anything changed, discard proof, placements, counts, and encoded bytes. A wake is not an authorization check. Verify both same-head and changed-head revocation.
- **Keep #100's single wait.** Nonterminal rebuild steps leave the serving position unchanged. A qualified terminal handoff waits outside the permit for at most **750 ms** within the original **2 s**; it carries no proof or staged bytes. Revocation invalidates the handoff. If views are ready at recheck, begin a fresh fenced attempt within the remaining clock and restart allowance. If genuinely unsettled with no eligible handoff, use the existing safe response and do not wait again. The first ready read splits before a later conversation replay publishes.
- **Preview before publication.** A Browse substitution is not an installed preview or action target. In a healthy source, an original ref absent from committed placement keeps **404 `not_found`** at `GET /v1/items/:id/preview`. A restored ref that is also the stale published winner gets **503 `storage_unavailable`** instead of the merged preview. Check join access in the worker before resolving the preview and recheck the captured fence under the HTTP permit. Neither error carries a preview payload or follows a redirect, and neither triggers foreground replay to satisfy the substitution. After ordinary replay and view settlement, both refs serve their own authorized previews. Mutations are unchanged.
- **Live before publication.** The restored refs are real viewer addresses, but the substitution writes no placements or events. Keep the real snapshot marker. An empty safe delta can reach `caught-up` without changing the corrected rows. Unrelated deltas may proceed only when independent of stale placement. A batch that relies on an unproved restored ref or stale row, move, anchor, leave, count, group, or transition gets existing `snapshot-required` with `not-replayable`; do not emit the stale delta. Preserve access withdrawal ordering. Do not fabricate a split event or use stale counts to overwrite a corrected snapshot. After actual publication, existing events or resnapshot recovery converge without duplicates. Synchronous preview and live checks stay within their existing limits and do not reconstruct the prefix.

Missing or inconsistent evidence, unknown suppression, genuine unsettlement, and exhausted guards remain fail-closed. All successful and error responses exclude revoked explanations, private message and place data, and support refs. Log only route, refusal cause, reader CPU, permit wait, elapsed time, and restart counts; synthetic fixture traces may also record fence and work counters.

#### Deterministic verification

| Case | Required assertions |
| --- | --- |
| Held import, sole proof | Port `browse-withdrawal.patch` to both production Browse paths. Capture two original refs before joining; establish the expected merged public row. Revoke only the witness place and let normal view reconciliation settle. The first ready request on each route returns 200 with exactly the two original refs and occurrence IDs once each, All total and snapshot count **2**, matching embedded counts, public-only cohorts and titles, and `catchingUp` on the All snapshot. Assert public grants unchanged, the serving position unchanged, and `conversations.refresh` blocked for `conversations-history-import`. Observe this before any foreground address/detail action or held-page release. Check complete payloads for absence of private IDs, text, labels, explanations, and support refs. |
| Exact unread and filtered counts | Use the same public pair and join. Seed independently provable cohort inputs, not cached placements: no done or mute, qualifying activity for both, one opened after that activity and one never opened, and neither `watch` nor `input`. Pin `(total, unread)` to **(2, 1)** for All and **(0, 0)** each for Catch up and To do in both directory forms, plus the exact unread bit per All ref and empty filtered snapshots. Establish expectations before the merge and on a separate clean replay copy. In a separate pending case an unsuppressed replacement lacking exact-cohort attention and qualifying activity stays in All, is not unread, and satisfies neither filter. Also prove a replacement with authorized `watch` or `input` can enter the applicable view even when the merged row was absent. |
| Independent witness and chain | Remove one of two complete bundles for the same join: the same joined public ID and total **1** remain, without revoked support. In a three-row chain, remove one edge: the independently supported pair stays joined and the third original ref returns. One readable input in an otherwise denied bundle is not an alternate witness. Compare exact components and addresses with replay on a separate copy. |
| Stepped rebuild and races | Hold a committed nonterminal step by phase and cursor. Require the same split 200 while work remains pending and the serving position is unchanged, and exact identities once it publishes. For both routes, pause after preparation, commit revocation, resume, and assert no stale success bytes. Test same-head revision-only and changed-head revocations. During #100's terminal pending wait, observe waiter registration then revoke the sole proof. Prove wait invalidation, both a ready recheck with a fresh 200 and an unsettled recheck with the existing error. In the latter case the first ready read must split before subsequent replay. Keep the separate #100 endpoint-access revocation test. |
| Preview and live | Before publication assert the specified 404 and 503 without preview bodies or advancement of serving position. A safe empty delta from the corrected snapshot reaches `caught-up`. A batch depending on the stale winner, including a count or leave for the reused ref, forces resnapshot without that delta. After publication and settlement, both previews contain only their own public members and live recovery converges to the two exact refs without duplicates. |
| Cold populated withdrawal and ceiling | Add a cold emitted variant with at least **1,500** published rows and **10,507** synthetic messages, including the diagnostic join, unrelated committed history, and an unpublished suffix. Independently require the first request of each route to return exact unaffected and restored IDs and derived counts within **2 s**, with every turn below **25 ms CPU**, no writer advance, and no prefix cursor beyond the serving position. In a separate controlled-limit case cross the input ceiling; work counters show bounded refusal without partial bytes or an unbounded SQL scan. |
| Repeated recovery under load | With the populated withdrawal still deferred, start the existing SDK from a corrected snapshot. After each of **three** `caught-up` acknowledgements, commit a separate stale-placement-dependent batch that advances the head, then let the SDK recover without transport failures or test retries. Require three `snapshot-required` responses and exactly one replacement request per batch at a stable fence, with one prefix fact pass and at most one matching replay pass per replacement. Assert no extra reconstruction in stream admission, no stale delta, exact corrected counts/refs on each replacement, and no change to the serving position. Use a preparation barrier to overlap independent Browse and Settings reads with recovery; require full 200 responses within the unchanged **2 s**, no `storage_unavailable`, and every read turn below **25 ms CPU**. Record aggregate prefix visits and maximum concurrent preparations; no more than three pass pairs may be attributed to the three recovery requests. Do not infer an indefinite rate limit from this finite case. |
| Join-heavy ordinary path | Keep the original populated test and add **1,500 visible joined rows**, each with two readable bundles and distinct synthetic witness inputs across rows. Use actual join and projection paths. Cold directory, All snapshot, and a small selected snapshot with its full directory return exact counts and refs within **2 s**, all turns below **25 ms CPU**. Verify proof work runs, repeated inputs within an attempt are deduplicated, and reconstruction does not start. |

Use fake Slack transports and providers, temporary fixture databases, and authenticated loopback only. Keep live Accomplice launch agents disabled. Do not use the owner's database, real Slack data, external runtime egress, or paid model calls.

**Hosted timing gate.** Use `.github/workflows/ci.yml` job `Static, unit and browser` for unit evidence and Ubuntu jobs `Integration (1/4)` through `Integration (4/4)`, step `Common integration`, for the emitted-service timing cases. Record the candidate SHA, run, first attempt, and actual shard for each named test. `Common checks` must include integration run, not the push-to-main route that skips it. Require the unchanged `sources.int.test.ts` **“browse and setup stay usable during a held history import page”** on its first attempt, without retry or longer timeout. Preserve existing startup catch-up polling but do not retry ready withdrawal requests. Keep the original **25 ms** populated reader guard, **250 ms** maximum per rebuild writer hold including final publish, **2 s** full Browse and Settings responses without `storage_unavailable` in the existing healthy overlap, #100 handoff assertions, **5 s** SIGTERM lock release without forced kill, and **45 s** Linux 12-place import assertion and unchanged outer timeout. Add populated withdrawal, repeated recovery, and join-heavy cases through ordinary shard discovery. Measure real clocks, distinguish writer hold from permit wait, and include body receipt. No retries or job reruns count as first-attempt evidence.

**Host evidence.** After implementation, use the supported host verification in `context-agent/wiki/commands.md` to run `pnpm verify`; use that host or hosted CI for real HTTP. The deployed builder cannot bind a real HTTP port and no Autocatalyst #245 change is live. Report builder TCP evidence as unavailable, not passed. Injection can prove correctness but not socket or Linux timing. At authoring, `pnpm verify` stopped at pnpm tool-directory creation with `EPERM` before static-unit, browser, integration, or native-mac ran. Packaging was not exercised. No candidate or hosted timing is claimed.

## Task list

*(Added by task decomposition stage — conditional plan for option A only; no task is authorized while the human decision is pending. Option B requires a revised plan.)*

- [ ] **Story: Restore public conversations before replay publishes**
  - [ ] **Task: Pin the diagnostic and cohort oracles**
    - **Description**: Port the existing diagnostic to the bounded routes and seed independent exact and pending cohort inputs.
    - **Acceptance criteria**:
      - [ ] The base exhibits the stale join, and the regression requires exact restored refs, per-view total and unread counts, and public-only responses with refresh still parked.
      - [ ] Independent witnesses, chain withdrawal, and pending fields have separate assertions.
    - **Dependencies**: Recorded human selection of option A and implementation approval; no task dependencies.
  - [ ] **Task: Prove joins and reconstruct the bounded published prefix**
    - **Description**: Use current access and bounded existing replay rules to prove replacement components, without writing a serving generation.
    - **Acceptance criteria**:
      - [ ] The split preserves original addresses, surviving edges, and complete authorized member coverage.
      - [ ] Cold populated reads pass, and counters show the stated input ceilings and no use of the unpublished suffix.
    - **Dependencies**: Task: Pin the diagnostic and cohort oracles.
  - [ ] **Task: Evaluate one effective membership for both routes**
    - **Description**: Apply existing field, suppression, order, group, and count rules to the proved cohorts before encoding either route.
    - **Acceptance criteria**:
      - [ ] Exact and pending cases meet all per-view membership and unread assertions, with embedded and standalone directory parity at the same fence.
      - [ ] Unaffected and readable-edit results stay unchanged; no action or wire contract changes.
    - **Dependencies**: Task: Prove joins and reconstruct the bounded published prefix.
- [ ] **Story: Protect response admission and serving budgets**
  - [ ] **Task: Fence prepared reads and the publication wait**
    - **Description**: Cover all new mutable proof inputs under the existing fence and drive preparation, nonterminal, and handoff barriers.
    - **Acceptance criteria**:
      - [ ] Same-head and changed-head revocations discard stale proof and bytes; a ready read splits before replay.
      - [ ] An invalidated wait cannot admit or renew a response, and genuinely unsettled views fail closed.
    - **Dependencies**: Task: Evaluate one effective membership for both routes.
  - [ ] **Task: Verify preview and repeated live recovery**
    - **Description**: Fence preview placement, reject stale live batches, and run the populated three-batch recovery case with overlapping real Browse and Settings reads.
    - **Acceptance criteria**:
      - [ ] Interim preview errors withhold stale payloads; publication restores exact authorized previews and live convergence.
      - [ ] The burst meets the prefix-pass, concurrency, and latency assertions without treating SDK backoff as an indefinite work cap.
    - **Dependencies**: Task: Fence prepared reads and the publication wait.
  - [ ] **Task: Record hosted timing and verification evidence**
    - **Description**: Run supported host verification and existing Linux CI; update the agent wiki and code map with the approved boundary and observed evidence.
    - **Acceptance criteria**:
      - [ ] The named unchanged import, populated, rebuild, handoff, and shutdown checks pass alongside the new cases on the first hosted attempt, with no relaxed limits.
      - [ ] The record names each Linux shard and distinguishes deterministic checks, real HTTP timing, and unavailable builder evidence. A failed gate or need to change persistence, authorization, or a budget returns to spec review.
    - **Dependencies**: Task: Verify preview and repeated live recovery.
