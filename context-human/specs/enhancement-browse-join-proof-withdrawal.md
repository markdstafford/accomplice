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
- A Browse user whose request overlaps revocation receives a fresh result or safe recovery, never a result admitted using withdrawn proof.

## Design changes

*(Added by design specs stage — delta on the parent feature)*

Keep the existing rows, titles, chips, and recovery states. Restore original item and occurrence IDs, not placeholders. Counts follow admitted membership; the embedded directory and snapshot use the same state. All retains `catchingUp` during import. A restored ref may appear before its preview is available. Do not identify a denied witness or place in a withdrawal explanation. No new Browse controls, wire fields, or action behavior are in scope.

```mermaid
flowchart LR
    A[Read Browse] --> B{Current readable proof supports join?}
    B -->|Yes| C[Show joined row]
    B -->|No, authorized components proved| D[Show original rows and counts]
    B -->|Cannot prove safe result| E[Use existing recovery]
```

## Technical changes

### Affected files

*(Populated during tech specs stage)*

- `packages/conversations/src/identity/storage.ts`, `schema/conversations.ts`, and `packages/store/migrations/` — add rebuildable ledger routing and coverage without changing ledger identity or replacing serving placement.
- `packages/conversations/src/visibility/{replay,read-port}.ts`, `identity/proof.ts`, and `maintenance.ts` — share replay rules over a closed component and prepare routing data in bounded turns.
- `apps/service/src/{boot,database-worker,lock}.ts` and `apps/mac/src-tauri/src/connection/installed.rs` — reuse exclusive ownership and the replacement hold, add a read-only preflight before replacement, and validate private activation before admitting upgraded Browse. Preflight enforcement is proposed, not an existing installer capability.
- `apps/service/src/{view-rest,view-reads,attention-live,views-http}.ts`, `live/{transport,replay}.ts`, and store read-revision tests — share corrected membership and guard HTTP, preview, and live responses.
- `context-agent/wiki/fixtures/browse-withdrawal.patch` and the existing service diagnostic and handoff harnesses — reuse the seed for correctness and races. Add two separately discovered service integration files and fixture-only seed support for scale; do not extend `view-read-populated.int.test.ts` or either existing Slack import test file with the large seeds.

### Changes

*(Added by tech specs stage — delta on the parent feature)*

#### Operator decisions and scope

**Option B selected — design review only.** Recheck proof in the reader and reconstruct only the affected dependency component using compact routing over the existing ledger. Do not replay the workspace on a Browse read. Fencing the merged row alone loses two accessible conversations. Early writer publication puts reconstruction and view reconciliation on the path that #94 and #100 keep separate. The routing basis is not an authority store, saved view, or serving generation.

**Decision L: L2 selected — prepare before activation, design review only. L1 is rejected.** Do not enable Browse and leave requests dependent on a legacy backfill that could take hours. The bounded cutover applies only to eligible stores, not all unprepared legacy databases. Neither decision authorizes implementation, a live operator action, or rollout. Tolerance for slower background completion does not change startup or interactive budgets, authorize an outage, or permit leakage or paid work.

Trigger correction on loss of **read access to join evidence**, not edits to otherwise readable witnesses. Keep #94/#100's readable-edit assertions. Losing a witness in another place does not revoke either endpoint. A component with no readable, undeleted member contributes no row. Import actions and action-time routing belong to #96.

#### Durable routing and component closure

`currentConversationViewLookups` and the separate REST check prove readable membership, not why the row was formed. Published rows have flat explanations, not an edge-to-cohort history. Member, lineage, anchor, and support indexes locate known records but cannot prove completeness for historical place facts, tuning, neighbors, cut lifetimes, and proof changes. A tuning or proof-only delta need not have a member history row. A retired edge can still affect an earlier address. Current units, `mergeOrigin`, and saved redirects do not close that gap. The existing replay checkpoint covers a whole prefix, not the history of a keyed component.

| Data | Key and contents |
| --- | --- |
| Routed replay inputs | Key by `(owner kind, owner key, operation sequence, entry ordinal)`. Route structural facts and tuning by `(source, place)`, and edges and cuts by endpoint or cohort places. Preserve operation identity, kind, order, and both ends of each edge or cut lifetime. Point to existing bounded records where possible; normalize only necessary entries from indivisible deltas. |
| Historical dependency links | Index both directions by `(place key, sequence, neighbor key)`. Use a star rather than a clique for multi-place relationships. Retain closed edges and withdrawn cuts because they can affect older identities. Resolve endpoints as of the event and route both sides of any historical move. |
| Side authority and coverage | Key latest-at-position proof facts, including removals and message versions, by `(material ref, sequence, ordinal)`. A witness-only place contributes authority lookups, not a place-history replay. Commit routes and the versioned contiguous indexed-through cursor together. An unknown format, gap, or partial build cannot prove absence. |

The ledger remains authoritative. Do not copy a delta or proof bundle per viewer or row. The proposed conservative component contains places linked by structural edges, cuts, or moves through the pinned publication. A single busy place can be large, and historic relationships can grow the closure toward the workspace. The **cold large affected-component gate** below is mandatory. If it fails, return a finer completeness-proving design to review, not an unrelated-padding test, warm cache, new production size limit, or normal-use 503.

#### Detect, reconstruct, and render

1. **Prove published candidates.** After normal view readiness admission, pin database, viewer, source, and committed publication position `P`. Page indexed placements and published rows with nonempty explanations, including rows absent from saved membership. Check each distinct row and authority input at most once per attempt. Check whole proof bundles against current access, not just disclosed witnesses. One good bundle in a flat list does not prove every edge in a chain. Missing or malformed authority grants nothing. Ordinary reads do not visit history.
2. **Close the affected slice.** Seed from the published members' places at `P`. Follow indexed historical links through `P`, paging and deduplicating places, entries, and operations. Require coverage and account for endpoints and cuts. Load only the closed timeline, including older inputs that can change birth. Fetch side proof facts and removals through `P` by key, and verify current versions and access. Do not expand through witness-only places or read unpublished `work_progress` or newer suffixes.
3. **Use existing serving rules.** Build final authority facts for the slice, then replay its ordered structural events under that authority. Preserve partitions, cuts, edge order, and the operation and anchor deriving each viewer address. Require complete disjoint coverage of still-readable live members of affected published cohorts, with no new joins across published rows. Keep independently supported connections. An original ID may equal the merged winner; equal IDs do not prove equal cohorts. Refuse incomplete refinement rather than returning a successful undercount. Use workspace replay only as an offline oracle on synthetic copies.
4. **Use one corrected membership.** Apply existing membership, suppression, ordering, and grouping before rendering or counting. Use stored values only for matching cohorts with current support. Derive safe member-based inputs and titles from replacements; never copy the merged unread bit, title, action scope, or group placement. Unknown suppression is not unsuppressed. Pending qualifying activity or last-opened makes `unread` false. Pending attention satisfies neither Catch up's `watch` nor To do's `input`; pending activity fails Catch up's activity predicate. A proved unsuppressed row can still appear in All. Use the same evaluator for items and both directory forms.

#### Bounded reads and resnapshot reuse

Cold exceptional work touches the indexed closure and side authority keys, not a prefix scan or whole ledger blobs. Page at most 32 entries at a time. Bound scalar input and slice decoding, graph work, and sorting. Yield near 12 ms under the **25 ms reader-thread CPU** guard. Keep the **2 s** HTTP deadline, cancellation, capacity, and restart allowance. No SQLite scope or publication permit spans a yield. Preview and stream admission do not reconstruct. A refusal in a required healthy cold case rejects the design, not the fixture.

Cache component plans, not responses: cohort/member IDs, covered row aliases, and dependencies. Key by database, viewer, source binding, format, `P`, and canonical component. Record even denied or absent dependencies that could affect results if restored. Recheck binding, presence, material version, epoch and visibility by paged point reads on each hit. Relevant changes force recomputation. Unrelated log or view revisions invalidate prepared bytes without forcing component replay. Coalesce work where possible without holding permits for waiters, and revalidate per waiter. Propose 16 retained plans and 8 MiB of encoded identifiers and dependencies. Eviction is a local miss, not a grant or reason to replay the workspace. The stable recovery fixture must reconstruct once, not once per replacement snapshot.

#### L2 legacy pre-activation

`lock.ts` grants exclusive account and data locks; `boot.ts` holds them before worker startup. The worker migrates the single writable store before readiness. The installed procedure in `context-agent/wiki/installed-mac.md` uses `stop-for-replacement` and `start-after-replacement` and the existing **30 s** readiness wait in `connection/installed.rs`. Grouping maintenance demonstrates an exclusive, exact-schema local tool, not a concurrent second writer; do not invoke its provider path. The incumbent has the member-only admission bug. Extended `starting` or continued use of the incumbent is not a safe legacy cutover strategy.

**Eligibility and clock.** Use fixed build-time ceilings, not a benchmark on the user's machine: at most **128 actual uncovered operation rows**, **256 KiB of encoded delta input total**, and **16 KiB per delta**, inclusive. Use a read-only keyset probe of at most 129 rows with byte lengths, without decoding oversized blobs. Count rows, not sequence subtraction. Require a supported schema and operation format and matching database and cursor boundary. Repeat under lock with the actual tail. Start one monotonic **30 s** cutover clock at locked work after verified stop. Allow at most **5 s** for locked checks, additive schema changes, preparation and certification, reserving at least **25 s** for normal boot and authenticated readiness. Boot inherits the remaining time. No longer readiness wait, calibration, or automatic retry. Stage the signed bundle before the hold and report stop-to-ready separately.

1. **Reject before replacement.** Run staged candidate preflight before hold, bundle overwrite, intent change, migration, or candidate start. For an ineligible store decline the whole bundle update with `Update not installed: this database needs a supported upgrade path`. Leave incumbent bundle, helper, registration, intent, and schema unchanged. This defers unrelated fixes and does not make the incumbent safe. The existing manual replacement path does not enforce the gate. **Release blocker:** no distribution through a path that can select the new bundle on an ineligible store; no general release to that population without a reviewed safe transition.
2. **Quiesce and pin the boundary.** On separately authorized eligible cutover, use the existing hold, verify stop, and acquire both locks. Capture actual head `H`, its operation identity, and the publication position. Include appends that raced preflight. Recheck the envelope before migration or bundle replacement. If it fails, report the hold explicitly and do not mutate the format, swap bundles, or auto-start a proof-blind helper. Safe, bounded recovery from a post-hold rejection is an installed release prerequisite. No jobs, intake, models, HTTP authority admission, or Keychain changes during preparation.
3. **Prepare and certify.** Add only routing schema and private preparation metadata. Page the immutable prefix through `H` in idempotent batches of up to 32, decode outside write turns, and commit the cursor with complete routes. Validate operation types, endpoint and cut resolution, and contiguous coverage, not count equality or negative queries. Bind certification to database ID, migration hash, format, and `H` plus its operation identity. Coverage certifies inputs, not access.
4. **Activate across a covered fence.** Recheck under exclusive ownership before normal intake or upgraded Browse. If the head moved after certification, validate a compatible tail within the same remaining preparation allowance or refuse activation. Every subsequent append writes routes atomically with its ledger event, including boot recovery and import writes. Each read checks coverage through its actual committed `P` and rechecks authority at admission. Fresh databases start with empty complete coverage; first import does not wait for background backfill.
5. **Restart and recover safely.** Verify identity, format, and boundary; resume only from committed coverage. After a crash following certification, repeat the activation check. Corruption, gaps, unknown input, restore, or allowance exhaustion refuse activation with an explicit error. Never stay indefinitely `starting`, publish partial counts, or automatically fall back to the vulnerable reader. A subsequent authorized restart may reuse committed compatible routes. Rebuild only derived routing data, never restore old ACLs or roll back source writes. Additive schema does not prove old executable compatibility. A proof-safe recovery executable and tested hold recovery are release prerequisites.

Fresh and covered stores serve normally once existing readiness holds. Eligible cutover permits only the bounded stop/start interruption; first ready reads must already be safe. Do not ship to a large unprepared database on the strength of this design. The exclusive writer cannot prepare for hours while another safe instance serves the store, and a precomputed basis alone does not repair incumbent reads. Return a compatible online preparation design with a separately proved safe admission path to review if wider rollout is needed.

Report cutover and background duration separately from HTTP timing, including batch and cursor progress, table/index and WAL bytes, entries written per import page, replay inputs, and cache hits. Store at most one normalized payload per otherwise unaddressable input and at most `2 × (k − 1)` directed links for a relation between `k` places. No component traversal or inline reconcile on append or final publication. Retain #94's **250 ms** writer hold through final publication without staged-generation replacement.

#### Fences, handoff, preview and live

- **Final admission.** Fence database ID, log head, read revision, serving position, compatible coverage, and mutable proof and cohort inputs. Under the final permit recheck readiness and import state before sending bytes. Discard prepared rows, counts, and bytes on change, and revalidate cached plans. Test same-head and changed-head withdrawal including after cache validation.
- **#100 wait.** Nonterminal steps leave `P` unchanged. A qualified handoff waits outside the permit at most **750 ms** within the original **2 s**, without retaining proofs or bytes. Revocation invalidates the authorization basis. If ready, start a fresh fenced attempt within remaining limits; if genuinely unsettled with no eligible handoff, use existing recovery without waiting again. The first ready read splits before later replay publishes.
- **Preview.** A substituted ref is not an installed action or preview target. In a healthy source a missing original ref keeps **404 `not_found`**; a restored ref that is also the stale winner returns **503 `storage_unavailable`** instead of a merged preview. Check proof before resolution and recheck the worker fence under the HTTP permit. No preview payload, redirect, or foreground replay on those errors. Normal previews resume after publication and settlement.
- **Live.** Keep the real marker and withdrawal order. A safe empty delta can reach `caught-up`. For a batch dependent on stale placement or an unproved ref, use existing `snapshot-required` with `not-replayable`, not a stale delta or fabricated split event. Replacements revalidate and reuse plans. Normal events or recovery converge after publication without duplicates.

Missing coverage or authority, inconsistent refinement, unknown suppression, genuine unsettlement, and exhausted guards remain fail-closed. Healthy deferred import and rebuild are not fallback cases. No response exposes revoked explanations, support refs, private text, or identities. Production diagnostics remain content-free.

#### Deterministic verification

| Case | Required assertions |
| --- | --- |
| Held import diagnostic | Port `browse-withdrawal.patch` to both production routes. Capture original refs before joining; establish one joined public row. Revoke only the private witness and settle ordinary views. Each first ready read returns 200 with both original refs and occurrences once each, All total and snapshot count **2**, matching embedded counts, public-only cohorts and titles, and All `catchingUp`. Both public grants and `P` stay unchanged; `conversations.refresh` stays blocked for `conversations-history-import`. Observe before foreground resolution or page release. Check complete payloads for revoked IDs, text, labels, explanations, and support refs. |
| Counts, independent proof, and closure | With no done/mute, qualifying activity for both, one opened afterward and one never opened, and neither `watch` nor `input`, assert `(total, unread)` **(2, 1)** in All and **(0, 0)** in each of Catch up and To do, with the correct unread bit per ref. Test pending inputs and entry to a previously unmatched filtered view. Revoke one of two bundles and retain the joined ID and total **1**; in a chain retain its independent pair. Include closed-edge birth, changed tuning, a withdrawn cut, an older member missing from the final row, and a remote witness. Compare with full replay on a separate copy. |
| L2 eligibility and app state | Exercise **127, 128, 129** uncovered short operations, totals **262,143, 262,144, 262,145 bytes**, and individual deltas **16,383, 16,384, 16,385 bytes**, varying one limit at a time with valid inputs. Below/at qualify and above rejects. Rejection leaves incumbent bundle identity and process, registration, intent, and schema unchanged, with no hold, stop, or candidate process. No supported release path bypasses preflight. |
| L2 tail and recovery | Append the 128th operation between preflight and locked capture; require coverage. In a separate run cross to 129 and require bounded rejection before replacement or migration, explicit hold state, and no vulnerable auto-restart. Withdraw before first admission with replay held and require first-ready split 200s through actual `P`. Assert atomic boot recovery routes. Interrupt a batch, crash after certification, resume a compatible tail, and inject corrupt metadata, a gap, and unknown format. Require safe resume or refusal with no false negative lookup. A fresh first import also passes the diagnostic. |
| Rebuild and handoff races | Hold a committed nonterminal checkpoint by phase/cursor and require the same split 200 before publish and exact IDs afterward. Revoke after preparation and before submission on both routes, including same-head and changed-head variants. During #100's wait revoke after registration and verify a fresh ready 200 or genuinely unsettled refusal, without waiting again. Preserve endpoint-access and readable-edit tests. |
| Cold join-heavy scale with unrelated history | Keep the original populated test. Add **1,500 visible control joins**, two readable bundles each with distinct witness inputs across rows, plus the diagnostic sole-witness pair, at least **10,507** messages, and more than **32,768** unrelated committed operations. Before denial require zero reconstruction. After denial cold directory, All, and a small selected snapshot with full directory return exact 200s within **2 s**, all turns below **25 ms**, without publish. Compare identical affected inputs with and without padding: equal component routes, graph entries, and authority reads, and zero workspace-prefix scans. |
| Cold large affected component — release gate | Put one endpoint in a busy place with at least **16,384 committed structural fact operations**. Link it historically to **24 public places** with at least **768 structural fact operations each**, using 12 closed joins and 12 withdrawn multi-place cuts. Those links are inactive at `P`; the diagnostic keeps its distinct sole private witness until withdrawal. Use actual place-owned message/placement operations, not no-ops or access-only padding; keep the response comparable to the populated fixture. Assert at least **34,816 distinct structural operations inside the closure** and account for all 24 places in the replay oracle. Independently start each route with complete routing and empty plan cache while replay is held. Directory and All each return their first exact **200 within 2 s**, every turn **below 25 ms CPU**, original refs and counts, unchanged unrelated rows and `P`, and no revoked material. Compare with full replay on a separate copy. No warm-up, refusal, retry, smaller history, or longer budget passes. Fixture minima are not a production SLA or upper bound. |
| Repeated recovery and preview | From a corrected populated snapshot, after each of **three** SDK `caught-up` acknowledgements commit a stale-dependent batch without changing authority or `P`. Require three `snapshot-required` responses without stale deltas, three exact replacements, and **one** reconstruction including initial population. Overlap Browse and Settings: full 200 within **2 s**, turns below **25 ms**, no `storage_unavailable`. Change a dependency and prohibit stale reuse. Pin interim preview 404/503 without payload or replay, then authorized previews and convergence after publication. |

#### Linux fixture construction and shard admission

Build the new scale templates locally in temporary SQLite files **before starting the emitted HTTP helper**. Follow the existing `source-prefix-rebuild.int.test.ts` pattern of a settled template and disposable copies. Use fixture-only deterministic producers of real structural facts and joins through the existing operation, routing, and projection paths, batching commits where those paths permit it. Generate changed place-owned message/placement facts, not dummy operation rows. Do not manufacture routes, published membership, coverage, or timing counters with raw inserts. Do not build these histories by waiting for one emitted Slack ingestion request or one publish per operation. The unchanged held-import and 12-place tests, not the seed builder, prove ingestion behavior.

Verify seed shape and run the separate replay oracle in the setup allowance. Close the template writer before copying. Use independent copies and fresh emitted helper processes for cold measurements on each route, with no warm-up requests or imported plan caches. Fixture health and checkpoint barriers can establish readiness without reading Browse. The clock for a **2 s** read starts at request issue and ends after full body receipt; helper boot, template creation, and oracle work are separately timed, not subtracted from an in-flight request. The recovery case deliberately warms only the initial corrected snapshot for its cache-reuse assertion.

| New integration file | Setup wall limit | Outer limits and placement |
| --- | --- | --- |
| Join-heavy unrelated-history and repeated recovery | **75 s total setup**, including the matched padded/unpadded templates, shape checks, and oracle setup. Build each template once per child; recovery uses a separate copy of the padded template, not another full seed build. | One shared child, **120 s `execFile` timeout** and **130 s enclosing Vitest test** for setup, helper runs, reads, and cleanup together. |
| Large affected component | **90 s total setup**, including its template, scope checks, and offline oracle. Reuse the closed template for the independent cold directory and All copies. | A separate child and file, **120 s `execFile` timeout** and **130 s enclosing Vitest test**. |

Enforce each setup deadline from seed start through the ready template/oracle result and log setup, boot, request, and cleanup durations separately. Terminate a timed-out child and fail with its phase and progress; no retry, smaller seed, pre-generated database artifact, or longer timeout. The budgets are proposed gates, not measured setup times. The existing populated test retains its own unchanged 120 s child and 130 s test limits.

**Placement rule:** the join-heavy and recovery cases share one file and shard; the large affected-component file must be on a **different** shard. Neither new file may share the shard containing `sources.int.test.ts` or `source-history-import.int.test.ts`. Use normal Vitest file discovery, not a new workflow job or duplicate execution. The numeric shard IDs are determined by the complete candidate file list, not pinned independently of it. Before the hosted evidence run, capture the exact mapping for that SHA by running the existing file-list probe from `tools/verify/parity.test.mjs` with `ACCOMPLICE_VERIFY_SHARD` set to each of `1/4` through `4/4`. Require each new file to be present exactly once and the separation rule to hold; settle file placement and recheck discovery before submitting evidence. Do not waive the separation if discovery changes.

Each target shard must have evidence of **at most 560 s** for its other work, including checkout, install/build, remaining tests, and job overhead, using a comparable hosted run and the candidate file map. Reserve the new file's full **130 s** and **30 s** of slack within the unchanged **720 s** job cap. A missing comparable baseline or insufficient headroom is unverified, not a claim that co-location fits. The planned layout does not put the two large builders together or add them alongside the Slack regressions. If placement, setup, or shard headroom fails, optimize offline seeding or return the CI layout to review. Do not increase or rerun the job to turn a timeout into passing first-attempt evidence.

#### Execution evidence

Use only synthetic access changes, fake Slack transports and providers, and temporary fixture databases. Keep live launch agents disabled. No owner database, real Slack data, external runtime egress, paid calls, or new issue.

**Hosted Linux:** `Static, unit and browser` supplies unit evidence. Ubuntu `Integration (1/4)` through `Integration (4/4)`, step `Common integration`, supplies emitted authenticated-loopback evidence. Record candidate SHA, first attempt, actual shard, and the setup/serving timing breakdown. `Common checks` must include integration execution, not the push-to-main skip path. Require unchanged `sources.int.test.ts` **“browse and setup stay usable during a held history import page”** without retry or longer timeout. Retain **25 ms** reader turns, **2 s** full healthy Browse and Settings responses, **250 ms** writer hold including final publish, #100 handoff checks, **5 s** SIGTERM lock release without forced kill, and the **45 s** synthetic Linux 12-place import and its unchanged outer timeout. Use real clocks and separate writer hold from permit wait. The two scale cases and recovery add evidence, not replacements.

**Installed L2 timing — unavailable today; rollout blocked.** The `macOS native checks` job (`node tools/verify/ci.mjs run native-mac`) and packaging smoke do not exercise installed old-to-new hold/start with legacy synthetic storage. There is no verified automated job or host command for that complete fixture. Require the documented `background-service stop-for-replacement` on the incumbent and `background-service start-after-replacement` on the candidate, plus the proposed gate and preparation, in a disposable supported macOS GUI environment with isolated synthetic storage. At eligibility ceilings the first attempt must certify within **5 s** and reach authenticated readiness within the shared **30 s**, then serve the exact first covered reads. Also test preflight rejection and safe post-hold recovery. Record OS, hardware, signed artifact SHAs, and timing boundaries. Process smoke and Ubuntu cannot supply this evidence. Do not run a live replacement in this authoring step.

**Host verification:** After approved implementation run `pnpm verify` through `context-agent/wiki/commands.md`; use the supported host or CI for real HTTP. The deployed builder cannot bind a real HTTP port and no Autocatalyst #245 change is live. Builder TCP evidence is unavailable, not passed. At authoring `pnpm verify` stopped at pnpm tool-directory creation with `EPERM` before static-unit, browser, integration, or native-mac ran. Packaging was not exercised. No candidate timing, shard headroom, or live upgrade evidence is claimed.

## Task list

*(Added by task decomposition stage — options B and L2 are selected for design review only; no task authorizes implementation or rollout.)*

- [ ] **Story: Recover exact identities from covered component history**
  - [ ] **Task: Pin the diagnostic and bounded scale fixtures**
    - **Description**: Port the diagnostic to both routes, establish replay and count oracles, and build two bounded offline seed templates using real structural operations.
    - **Acceptance criteria**:
      - [ ] Exact restored refs, counts, independent proof, and historical birth cases have replay-backed assertions.
      - [ ] Both scale shapes meet the fixed setup caps, measure cold serving from disposable copies, and leave the existing populated and import tests unchanged.
    - **Dependencies**: None.
  - [ ] **Task: Route ledger inputs and certify bounded cutover**
    - **Description**: Index missing inputs, append routes atomically, and use a read-only update gate and exclusive ownership for approved L2 preparation.
    - **Acceptance criteria**:
      - [ ] Eligibility boundaries, tail appends, restart, rollback, and corrupt coverage cannot produce false activation. First served `P` is covered.
      - [ ] Ineligible preflight leaves incumbent bundle, helper, intent, and database unchanged. The release path cannot bypass the gate, and post-hold failure has safe bounded recovery.
    - **Dependencies**: Task: Pin the diagnostic and bounded scale fixtures; human approval of L2 design and rollout boundary.
  - [ ] **Task: Reconstruct and reuse only affected components**
    - **Description**: Close the indexed slice, replay with current authority, and cache dependency-validated plans.
    - **Acceptance criteria**:
      - [ ] Scoped replay matches the full oracle and does not visit unrelated history.
      - [ ] Stable resnapshots reuse the plan; relevant authority or publication changes invalidate it.
    - **Dependencies**: Task: Route ledger inputs and certify bounded cutover.
- [ ] **Story: Serve corrected Browse within unchanged privacy and timing guards**
  - [ ] **Task: Admit corrected membership and fence adjacent reads**
    - **Description**: Share Browse evaluation and enforce activation, final submission, the #100 wait, preview, and live recovery.
    - **Acceptance criteria**:
      - [ ] First ready reads agree on identities and counts; same-head and changed-head withdrawal cannot admit stale bytes.
      - [ ] Preview and live paths disclose neither stale placement nor withdrawn support and converge after publication.
    - **Dependencies**: Task: Reconstruct and reuse only affected components; human approval of L2 design and rollout boundary.
  - [ ] **Task: Verify shard placement and hosted serving budgets**
    - **Description**: Validate the candidate file-to-shard map and headroom, then collect first-attempt Linux results for scale, recovery, and unchanged regressions.
    - **Acceptance criteria**:
      - [ ] Distinct builders are on separate eligible shards with the specified reserve; setup, outer timeouts, and the 12-minute job limit are unchanged from this plan.
      - [ ] The cold large affected component returns exact 200s within 2 s and below 25 ms CPU per turn, and all existing gates pass without retry. A setup, headroom, or serving miss returns to review.
    - **Dependencies**: Task: Admit corrected membership and fence adjacent reads.
  - [ ] **Task: Obtain installed L2 release evidence**
    - **Description**: Exercise signed incumbent and candidate in a disposable supported macOS GUI environment using the installed replacement procedure and isolated synthetic storage.
    - **Acceptance criteria**:
      - [ ] The eligible first attempt at the ceilings certifies within 5 s and reaches authenticated readiness within the shared 30 s, with exact first reads.
      - [ ] Rejection preserves the incumbent before any change and post-hold recovery is proved safe. Missing installed evidence or an unenforced update gate blocks rollout.
    - **Dependencies**: Task: Verify shard placement and hosted serving budgets; approved isolated macOS replacement fixture and enforced update gate.
