---
created: 2026-12-13
last_updated: 2026-12-13
status: draft
issue: 98
specced_by: autocatalyst
---
# Enhancement: Withdraw unsupported joins from Browse

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) serves authorized conversations and counts in All, Catch up, and To do. This enhancement builds on [bounded prefix rebuilds](enhancement-bound-conversation-prefix-rebuild.md) (#94), [bounded populated view reads](enhancement-bound-populated-view-reads.md) (#99), and [the publication handoff](enhancement-keep-browse-available-through-rebuild-publication.md) (#100). The inspected product-code base is `72359364f3fdd023d7371f429fb47a6779e83de3`.

## What

After the only readable proof of a join is revoked, the next ready Browse directory and snapshot show the original public conversations separately, without waiting for ordinary conversation replay. A join with another readable witness stays joined. Neither result exposes explanations or support references from the revoked place.

## Why

Hiding a private message does not hide the fact that it linked two public conversations. Today Browse can show that connection throughout a held history import or a stepped rebuild. Losing access to the proof should remove the connection, not the conversations the user can still read.

## User stories

- A Browse user can see and count the two original public conversations after the sole private join proof is revoked, even while replay is deferred.
- A Browse user still sees one joined conversation when another readable witness supports it.
- A Browse user whose request overlaps revocation receives a fresh result or safe recovery, never a result admitted using the withdrawn proof.

## Design changes

*(Added by design specs stage — delta on the parent feature)*

Keep the existing rows, titles, view chips, and recovery states. Restore original item and occurrence IDs, not placeholders. Counts follow admitted membership, and the embedded directory and snapshot items use the same state. All retains `catchingUp` during import. A restored ref can appear before its preview is available. Do not identify the denied witness or place in a withdrawal explanation. No new controls, wire fields, or action behavior are in scope.

```mermaid
flowchart LR
    A[Read Browse] --> B{Current readable proof supports join?}
    B -->|Yes| C[Show joined row]
    B -->|No, authorized components proved| D[Show original rows and counts]
    B -->|Cannot prove safe result| E[Use existing safe recovery]
```

## Technical changes

### Affected files

*(Populated during tech specs stage)*

- `packages/conversations/src/identity/storage.ts`, `schema/conversations.ts`, and `packages/store/migrations/` — add rebuildable ledger routing and coverage, without changing ledger identity or replacing the serving projection.
- `packages/conversations/src/visibility/{replay,read-port}.ts`, `identity/proof.ts`, and `maintenance.ts` — share replay rules over a closed component, recheck current authority, and prepare legacy routing data in bounded background turns.
- `apps/service/src/{view-rest,view-reads}.ts`, `live/transport.ts`, and the store read-revision tests — share corrected membership across the two routes and fence it through submission.
- `apps/service/src/{attention-live,database-worker,views-http}.ts` and `live/replay.ts` — guard live placement and preview without changing the wire or recovery contract.
- `context-agent/wiki/fixtures/browse-withdrawal.patch`, `apps/service/src/conversation-asks.int.test.ts`, `view-rest.test.ts`, `live/transport.test.ts`, and `sources/{source-prefix-rebuild,view-read-populated}.int.test.ts` — reuse diagnostic and emitted-service harnesses for migration, races, and both scale cases.

### Changes

*(Added by tech specs stage — delta on the parent feature)*

#### Operator decisions and scope

**Selected option: B — design review only.** Mark rejected whole-workspace replay on Browse reads and requested a durable or equivalent component-scoped design. This does not approve the proposed schema, legacy rollout, or implementation. A slower first real import or initial background preparation may be acceptable, potentially hours. That flexibility is for background completion, not a production SLA, permission to leak a withdrawn join, or a change to interactive, test, or spend limits.

**Decision L — legacy upgrade cutover: Pending. Selected option: none.** The project owner must explicitly select and record an option in this section before approving this design. General approval of option B, silence, and passing fresh-database fixtures do not resolve this choice. The migration and serving tasks are blocked on it.

| Option | Consequence the owner must review |
| --- | --- |
| L1 — Accept the transient preparation window | Install the safe reader and backfill on the upgraded database. Until coverage is proved, a read that depends on an unproved withdrawal returns `storage_unavailable`. Because the directory aggregates the affected cohort, this can make the directory and snapshots with embedded counts unavailable even if other rows are readable. The window can last as long as legacy preparation; there is no measured duration bound. This exception would apply only to legacy cutover, not ordinary deferred import or rebuild. |
| L2 — Require preparation before cutover (recommended) | Return a concrete legacy rollout plan to review before implementation approval. It must specify how to prepare and verify coverage through the first served position, catch up concurrent appends, and recover from restart or rollback without an uncovered interval in the upgraded reader. Do not count continuing to serve a known stale join, withholding a revocation, or blocking healthy Browse behind an unbounded startup wait as a cutover solution. |

If neither option is acceptable, revise the design before approval. Do not use the operator's background-duration flexibility to select L1 by implication. The backfill mechanism below is common groundwork; it does not itself settle when to cut over.

**Proposed approach:** recheck proof in the reader and reconstruct only the affected dependency component using a compact routing basis over the existing ledger. Fencing the merged row alone loses two accessible conversations and gives the wrong count. Early writer publication puts reconstruction and view reconciliation on the path that #94 and #100 keep separate. The basis is not a second authority store, saved view, or serving generation.

Trigger correction on loss of **read access to join evidence**, not an edit to an otherwise readable witness; keep the #94/#100 readable-edit behavior. Member access and join proof are separate. Loss of a witness in a third place does not revoke either endpoint, and a component with no currently readable, undeleted member contributes no row. Import actions and action-time routing belong to #96.

#### Why the existing indexes are not enough

`currentConversationViewLookups` and the separate REST check establish readable membership, not why a row was joined. Published rows have flat explanations, not an edge-to-cohort history. Member, lineage, edge-anchor, and support indexes locate known members, joins, and bundles. They do not establish that a slice includes every historical source-place fact, tuning change, structural neighbor, cut lifetime, and proof change that could affect identity. A tuning or proof-only delta need not have a history-member row, and a retired edge can have affected an address before it closed. Current units, `mergeOrigin`, and saved redirects do not close that gap. The replay checkpoint covers a whole prefix rather than providing a point-addressable history of a cohort's birth.

#### Minimal durable routing basis

Keep the existing operation ledger authoritative. Reuse existing edge, anchor, and bundle records where they reproduce the original ledger event and order. Do not copy a delta or proof bundle per row or viewer.

| Data | Key and contents |
| --- | --- |
| Routed replay inputs | Key by `(owner kind, owner key, operation sequence, entry ordinal)`. Route structural facts and tuning by `(source, place)` and edge and cut events by endpoint or cohort places. Preserve original operation ID, kind and order, and both ends of each edge/cut lifetime. Point to existing bounded records where possible. Normalize only a replay entry whose sole copy is in an indivisible JSON delta, not the whole delta. |
| Historical dependency links | Index both directions by `(place key, operation sequence, neighbor key)`. Use a star rather than a clique for a multi-place edge or cut. Retain links for closed edges and withdrawn cuts because they can affect older identity decisions. Resolve endpoints and cohorts from facts at the event, not current placement. Route both sides of any historical place move the ledger admits. |
| Side authority and coverage | Use `(material ref, sequence, ordinal)` for latest-at-position proof facts, including removal and message versions. A witness-only place is an authority lookup, not a reason to replay its history. Record format and contiguous indexed-through legacy cursor. Publish coverage atomically with each chunk. Partial or unknown-format data does not prove absence. |

The proposed conservative component includes source places linked by structural edges, cuts, or moves at any point through the pinned publication. A place is the smallest unit this proposal treats as independently replayable without proving finer historical boundaries. The closure can grow toward most of a workspace, and even one busy place can be large. Do not narrow it to current members, open edges, or recent time windows without proving equivalent identity and placement. The **large affected-component Linux gate** below is mandatory for this design, not just a measurement. If it fails, this coarse closure is not fit for implementation under the existing guards: return a finer, completeness-proving design to review. Do not replace that gate with an unrelated-history test, a warm cache, a new production size limit, or normal-use 503s.

#### Detect, reconstruct, and render

1. **Prove published candidates.** After normal view readiness admission, pin database, viewer, source, and committed conversation publication position `P`. Use indexed placement traversal and indexed enumeration of published rows with nonempty explanations, including rows absent from saved membership. Check each distinct row and authority input at most once per attempt. Check whole bundles, not just disclosed witnesses, against current stored access. One good bundle in a flat row explanation cannot prove every edge in a chain. A denial requires reconstruction; malformed or missing authority grants nothing. Ordinary work is the normal output traversal plus current join proof probes, with zero history reads.
2. **Close the affected slice.** Seed from the published members' places at `P`. Follow indexed historical links through `P`, paging by key and deduplicating places, entries, and operations. Require coverage at `P` and resolve all referenced endpoints and cuts. Read only the routed timeline for the closure, including older facts that can change identity. Use point lookups for side proof facts or removals through `P` and check current version and access. Do not expand through witness-only places or read unpublished `work_progress` or newer ledger suffixes.
3. **Run existing serving rules.** Assemble final authority facts for the closed slice, then replay its ordered structural events under that authority. Preserve partitions, cut compatibility, edge order, and the operation and anchor deriving each viewer address. Require a disjoint refinement covering every still-readable live member of affected published cohorts, with no new joins across published rows. Keep surviving independently proved connections. One original ID can equal the merged winner; ID equality is not cohort equality. Refuse an incomplete refinement rather than returning a successful undercount. Compare scoped results with full replay on an isolated synthetic copy, not on a Browse request.
4. **Use one corrected membership.** Apply existing membership, suppression, sorting, and grouping rules before deriving rows or counts. Reuse a stored value only with matching cohort and current support. Derive member-based inputs and fallback titles from the replacements; never copy the merged title, unread bit, action scope, or group placement. Unknown suppression is not unsuppressed. Pending qualifying activity or last-opened makes `unread` false; pending attention satisfies neither Catch up's `watch` nor To do's `input`, and pending activity fails the Catch up activity predicate. A proved unsuppressed row can still appear in All. Selected items, embedded counts, and standalone counts use the same evaluator.

#### Bounded work and reuse across resnapshots

A cold exceptional read touches affected indexed links, routed inputs, and side authority keys, not workspace-prefix scans or entire ledger blobs. Page by key in batches of at most 32 entries. Bound scalar inputs and slice inner decoding, graph work, and sort work. Yield near 12 ms under the existing **25 ms reader-thread CPU** guard; retain the original **2 s** HTTP deadline, cancellation, preparation capacity, and restart allowance. No SQLite scope or publication permit spans a yield. Preview and stream admission do not start reconstruction. If a specific result cannot be proved within the guard, fail closed with no partial result. A refusal on either required cold scale fixture rejects the proposed design; no total-history cap is introduced.

Use a bounded process-local cache of component plans: reconstructed cohort/member IDs, covered row aliases, and proof dependency inputs, not response bytes, titles, or policy values. Key by database, viewer, source binding, format, publication position, and canonical component. Record every authority dependency, including denied or absent inputs whose return could change the result. Revalidate material versions, presence, binding, access epochs, and visibility by paged point reads on every hit. A relevant change forces recomputation. A new log head or unrelated view revision invalidates a prepared response but need not invalidate the component plan. Coalesce in-flight work for the same component where possible; revalidate separately for waiters and never hold a read scope or permit while waiting. Propose a 16-entry, 8 MiB retained-plan budget charged to encoded identifiers and dependency records. Eviction or oversized cache entries do not grant access or require full-prefix replay. A stable recovery burst must rebuild once, not once per snapshot; no global rate bound is claimed when authority or publication changes.

#### First run, migration, and writer cost

- **New databases:** Start with empty complete coverage. Index the facts already enumerated by the operation writer in the same transaction as the append. No component walk, replay, view reconciliation, or Browse fan-out in that transaction. Revocation updates ordinary authority; it does not rewrite every joined row. New joins must be reconstructible as soon as published, including during first import.
- **Existing databases:** Install additive schema and capture a legacy high-water mark. Index new operations in their append transactions. A resumable local job walks the immutable legacy range once, normalizes bounded chunks outside the write permit, and commits idempotent batches with the coverage cursor. Never claim coverage across a gap. Test restart, rollback, concurrent append, and format mismatch. Do not use an HTTP request or a single migration transaction to backfill. Ordinary checkpoints and final publication use their existing serving tables. Activation and actions on incomplete legacy coverage must follow the reviewed resolution of Decision L.
- **Accounting:** Record visited ledger operations, route records and side refs, closure places, replay entries, cache rebuilds and validated hits, and cursor/batch work across restart. Storage grows with indexed inputs, not views or possible split outcomes: one normalized payload per otherwise unaddressable input, routing keys only where needed, and at most `2 × (k − 1)` directed entries for a relation connecting `k` places. Record actual table, index, and WAL byte deltas on matched synthetic databases, plus rows added per import page and backfill batch. Report preparation duration, writer-hold distribution, and HTTP latency separately. Keep #94's **250 ms** complete writer hold including final publication, with no inline reconcile or staged-generation replacement. If index maintenance cannot meet existing import or writer guards, return to review.

#### Fences, handoff, and adjacent reads

- **Fence authority through submission.** Use database ID, log head, transactional read revision, and serving position. Cover routing format and coverage plus mutable authority and cohort inputs; extend invalidation only where needed. Under the final permit recheck fence, readiness, and import state before sending bytes. On change discard prepared rows, counts, and bytes, and validate the cached plan anew. Test same-head and changed-head withdrawal, including revocation of the last remaining proof of a cached result.
- **Keep #100's single wait.** Nonterminal steps do not advance `P`. A qualified terminal handoff waits outside the permit for at most **750 ms** within the original **2 s**, retaining no proofs or body. Revocation disqualifies the old handoff. If ready on recheck, begin a fresh fenced attempt within remaining limits. If genuinely unsettled with no eligible handoff, use existing recovery without waiting again. The first ready read must split before later replay publishes.
- **Preview before publication.** A substituted ref is not an installed preview or action target. A missing original ref in a healthy source retains **404 `not_found`**; a restored ref that is also the stale published winner gets **503 `storage_unavailable`**, not the merged preview. Check join access before resolving preview and recheck the captured fence under the HTTP permit. Neither response includes preview data, follows a redirect, or triggers foreground replay. Normal previews resume after replay and settlement. Mutations stay unchanged.
- **Live before publication.** Keep the real marker and withdrawal order. A safe empty delta can reach `caught-up`. If a row, move, anchor, leave, count, group, or transition depends on a stale placement or unproved ref, emit existing `snapshot-required` with `not-replayable` instead of that delta. Do not fabricate a split event. Replacement snapshots revalidate and reuse component plans. Normal events or recovery converge after publication without duplicates.

Missing coverage or authority, inconsistent refinement, unknown suppression, genuine unsettlement, and exhausted guards remain fail-closed. Healthy deferred-import and rebuild cases are not fallback cases. No response exposes revoked explanations, support refs, private text, or identities. Keep production diagnostics content-free; synthetic fixture traces can report scope and work counters.

#### Deterministic verification

| Case | Required assertions |
| --- | --- |
| Held import diagnostic | Port `browse-withdrawal.patch` to both production routes. Capture the two original IDs before joining; establish the expected single public joined row. Revoke only the private witness and settle ordinary views. The first ready read of each route returns 200 with both original refs and occurrence IDs once each, All total and snapshot count **2**, matching embedded counts, public-only cohorts and titles, and All `catchingUp`. Assert both public grants unchanged, `P` unchanged, and `conversations.refresh` blocked for `conversations-history-import`. Observe before any foreground resolution or page release. Check entire payloads for absence of revoked IDs, text, labels, explanations, and support refs. |
| Counts and independent proof | Seed exact-cohort inputs: no done/mute, qualifying activity for both, one opened afterward and the other never opened, and attention neither `watch` nor `input`. Assert `(total, unread)` **(2, 1)** in All and **(0, 0)** in each of Catch up and To do, in both directory forms, with the correct unread bit on each ref. Test pending inputs and admission of a replacement to a filtered view where the merged row was absent. Revoke one of two complete bundles and require the same joined ID and total **1**. In a three-row chain retain the independent pair. Compare addresses and cohorts with full replay on a separate copy. |
| Closure and migration | Exercise closed-edge birth, changed tuning, withdrawn cut, a member missing from the final cohort, and a remote witness with unrelated place history. Compare the indexed slice with complete replay. Pause, roll back, and restart legacy preparation while new operations append. Prove no false completeness, no denied join from uncovered data, and correct ready split once covered while conversation replay remains parked. Run the held diagnostic on a fresh database during first import. Add the approved Decision L cutover assertions: for L1 prove the refusal is limited to responses depending on an uncovered denied join and ends at coverage; for L2 prove coverage at the first served position and the approved restart and cutover protocol. |
| Rebuild and handoff races | Hold a committed nonterminal checkpoint by phase/cursor; require the same split 200 before publication and the same identities afterward. On both routes revoke after preparation and before submission; verify both same-head and changed-head cases with no stale bytes. During #100's wait, revoke after waiter registration and verify a fresh ready 200 or a genuinely unsettled refusal with no second wait. Keep the separate endpoint-access and readable-edit tests unchanged. |
| Cold join-heavy scale with unrelated history | Keep the existing populated test. Add **1,500 visible control joins** with two readable bundles each and distinct witness inputs across rows, plus the diagnostic sole-witness pair, at least **10,507** synthetic messages, and more than **32,768** committed operations in unrelated components. Before denial require exact joined results and zero component replay. After denial require cold directory, All snapshot, and small selected snapshot with its full directory to return 200 and exact corrected results within **2 s**, with all read turns below **25 ms CPU** and no publish. Compare identical affected inputs with and without unrelated padding: equal closure routes, graph entries, and side authority keys visited; zero workspace-prefix scans. |
| Cold large affected component — release gate | Put one public endpoint of the diagnostic in a busy place with at least **16,384 committed structural fact operations**. Link it historically to **24 other public places** with at least **768 structural fact operations each**; use closed historical joins for 12 and withdrawn multi-place cuts for 12. Leave those historical links inactive at `P`, apart from the active diagnostic join through its distinct sole private witness. Pad with place-owned message/placement history through actual ledger operations, not access-only or no-op events; keep the visible payload comparable to the populated fixture. Before measuring, assert at least **34,816 distinct structural operations inside the affected closure** and account for all 24 historical places in the scoped replay oracle. Hold replay and revoke only the witness. With complete routing but an empty plan cache independently for each route, require the first directory and All snapshot **200 within 2 s**, all turns **below 25 ms reader CPU**, exact original refs and counts, unchanged unrelated rows, unchanged `P`, and no revoked material. Compare with full replay on a separate copy and report actual closure and replay counters. No warm-up, 503, retry, smaller history, or longer budget can pass this gate. These are fixture minima, not a production SLA or maximum supported size. |
| Repeated recovery and preview | At a populated split, start the SDK from a corrected snapshot. After each of **three** `caught-up` acknowledgements commit a stale-dependent batch at a new head without changing component authority or `P`. Require three `snapshot-required` responses, three correct replacements, no stale deltas, and **one** reconstruction total including initial population. Overlap Browse and Settings via a barrier and require full 200 responses within **2 s**, every read turn below **25 ms CPU**, and no `storage_unavailable`. Then change a recorded authority dependency and prove no stale cache reuse. Pin interim preview 404/503 without replay or preview data, then authorized previews and live convergence after publish. |

Use synthetic access changes, fake Slack transports and providers, and temporary fixture databases. Keep live launch agents disabled. No owner database, real Slack data, external runtime egress, paid calls, or new issue.

**Hosted timing gate.** Use `Static, unit and browser` for unit checks and Ubuntu `Integration (1/4)` through `Integration (4/4)`, step `Common integration`, for emitted-service timings over authenticated loopback. Record the candidate SHA, first-attempt run, and actual shard for each case. `Common checks` must include integration execution, not the push-to-main skip path. Require unchanged `sources.int.test.ts` **“browse and setup stay usable during a held history import page”** without retry or longer timeout. Keep the **25 ms** reader-turn guard, **2 s** full healthy Browse and Settings reads, **250 ms** writer hold including final publication, #100 handoff checks, **5 s** SIGTERM lock release without forced kill, and **45 s** synthetic Linux 12-place import guard and its existing outer timeout. Both new cold scale gates and the recovery burst are additions, not substitutes. Use real clocks, separate writer hold from permit wait, and time through full HTTP body receipt. Do not count retries or reruns as first-attempt evidence.

**Host evidence.** After any approved implementation run `pnpm verify` through the supported host setup in `context-agent/wiki/commands.md` and use that host or hosted CI for real HTTP. The deployed builder cannot bind a real HTTP port and no Autocatalyst #245 change is live. Builder TCP evidence is unavailable, not passed; injection is not a timing substitute. At authoring, `pnpm verify` stopped on `EPERM` creating the pnpm tool directory before static-unit, browser, integration, or native-mac ran. Packaging was not exercised. No candidate timing is claimed.

## Task list

*(Added by task decomposition stage — option B design for review only; no task authorizes implementation.)*

- [ ] **Story: Recover exact published identities from a complete local slice**
  - [ ] **Task: Pin withdrawal, closure, and scale oracles**
    - **Description**: Port the diagnostic to both production paths and establish independent replay, count, and component-size expectations.
    - **Acceptance criteria**:
      - [ ] The base reproduces the stale join and the fixed result requires the exact two original refs before replay publishes.
      - [ ] The scale fixtures separately prove unrelated-history independence and actual replay over the specified busy place and 24 historically linked places.
    - **Dependencies**: None.
  - [ ] **Task: Add bounded ledger routing and resumable coverage**
    - **Description**: Index the missing historical inputs, append routes transactionally, and prepare legacy coverage in idempotent local chunks under the approved cutover plan.
    - **Acceptance criteria**:
      - [ ] Restart and concurrent append cannot create false completeness; newly published joins are covered during fresh import.
      - [ ] The recorded Decision L option has matching cutover tests, and preparation and storage accounting are separate from request work.
    - **Dependencies**: Task: Pin withdrawal, closure, and scale oracles; explicit recorded resolution of Decision L and approved cutover plan.
  - [ ] **Task: Reconstruct and reuse only affected components**
    - **Description**: Close the historical slice, apply current authority and existing identity rules, and cache only dependency-validated plans.
    - **Acceptance criteria**:
      - [ ] Scoped replay matches the full replay oracle, and unrelated history adds no component reads.
      - [ ] Stable resnapshots reuse the plan; relevant authority or publication changes prevent stale reuse.
    - **Dependencies**: Task: Add bounded ledger routing and resumable coverage.
- [ ] **Story: Serve corrected views within existing privacy and timing guards**
  - [ ] **Task: Admit corrected membership and fence adjacent reads**
    - **Description**: Share view evaluation across both routes and enforce the final fence, approved legacy cutover, #100 wait, and existing preview and live recovery.
    - **Acceptance criteria**:
      - [ ] Counts and items agree; same-head and changed-head withdrawals cannot admit stale bytes, including during cutover.
      - [ ] Preview and live responses never expose stale placements or revoked support and converge after publication.
    - **Dependencies**: Task: Reconstruct and reuse only affected components; explicit recorded resolution of Decision L and approved cutover plan.
  - [ ] **Task: Prove large affected components and unchanged budgets on hosted Linux**
    - **Description**: Run supported host checks and first-attempt hosted CI for both cold scale shapes, the recovery burst, and all unchanged import, serving, and rebuild regressions. Record evidence and update the agent wiki and code map.
    - **Acceptance criteria**:
      - [ ] The large affected-component fixture returns a cold, exact 200 on both routes within 2 s and below 25 ms CPU per turn while replay remains deferred. A miss rejects the coarse closure and returns the design to review.
      - [ ] Evidence names actual shards and distinguishes real HTTP, background completion, and unavailable builder checks; existing import, writer, handoff, and shutdown guards pass without retries or relaxed limits.
    - **Dependencies**: Task: Admit corrected membership and fence adjacent reads.
