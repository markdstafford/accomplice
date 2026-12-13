---
created: 2026-12-13
last_updated: 2026-12-13
status: approved
issue: 98
specced_by: autocatalyst
---
# Enhancement: Withdraw unsupported joins from Browse

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) serves authorized conversations and counts. This enhancement builds on [bounded prefix rebuilds](enhancement-bound-conversation-prefix-rebuild.md) (#94), [bounded populated view reads](enhancement-bound-populated-view-reads.md) (#99), and [the publication handoff](enhancement-keep-browse-available-through-rebuild-publication.md) (#100). The inspected product-code base is `72359364f3fdd023d7371f429fb47a6779e83de3`.

## What

After the only readable proof of a join is revoked, the next ready Browse directory and snapshot show the original public conversations separately without waiting for ordinary replay. Both restored rows open their own authorized contents. A join with another readable witness stays joined. No response exposes an explanation or support reference from the revoked place.

## Why

Hiding a private message does not hide the fact that it linked two public conversations. Today Browse can show that link throughout a held import or stepped rebuild. Losing access to the proof should remove the link, not the conversations the user can still read.

## User stories

- A Browse user can see, count, and preview the original conversations while replay is deferred.
- A Browse user still sees one joined conversation when another readable witness supports it.
- A Browse user whose request overlaps revocation receives a fresh result or safe recovery, never a result admitted using withdrawn proof.

## Design changes

*(Added by design specs stage — delta on the parent feature)*

Keep existing Browse controls, rows, chips, previews, and recovery states. Restore original item and occurrence IDs. Both directory forms count the same admitted set as the snapshot. All retains `catchingUp` during import. Selecting either original row opens only its authorized cohort, even if its ID was also the winner of the merge. A withdrawal explanation must not identify the denied witness or place. Action behavior is unchanged.

An installed app whose helper cannot start on an unprepared or stale store shows **Database preparation required** in the existing offline Background Service surface. It explains that Browse is unavailable until offline preparation completes and offers the ordered maintenance commands below. Retry checks status; it does not keep restarting a blocked helper. A successful preparation does not start the service on its own.

```mermaid
flowchart LR
    A[Read Browse] --> B{Current readable proof supports join?}
    B -->|Yes| C[Show joined row]
    B -->|No, original cohorts proved| D[Show original rows and counts]
    D --> E[Open selected authorized cohort]
    B -->|Cannot prove safe result| F[Use existing safe recovery]
```

## Technical changes

### Affected files

*(Populated during tech specs stage)*

- `packages/conversations/src/identity/{storage,proof}.ts`, `schema/conversations.ts`, `visibility/{replay,read-port}.ts`, and store migrations — route ledger inputs, prove complete local replay, and share current authority checks without changing serving generations.
- `apps/service/src/{boot,database-worker,lock}.ts` and a local maintenance entry point — prepare legacy stores offline and certify activation. Classify installed preparation refusal before the HTTP listener starts.
- `apps/mac/src-tauri/src/connection/installed.rs`, native status/error types, and the existing offline Background Service surface — report preparation-required state out of band and dispatch the offline command. Do not change launchd policy or extend readiness time.
- `apps/service/src/{view-rest,view-reads,attention-live,views-http}.ts`, `live/{transport,replay}.ts`, and read-revision tests — share exact membership and preview resolution and fence submission.
- `context-agent/wiki/fixtures/browse-withdrawal.patch`, service diagnostic, handoff and installed-process fixtures, two scale integration files, and `tools/verify/parity.test.mjs` — add synthetic correctness, offline preparation, and cold timing evidence with maintained shard separation.

### Changes

*(Added by tech specs stage — delta on the parent feature)*

#### Decisions and scope

**Option B — component-scoped proof reconstruction, selected for design review.** Recheck proof in the reader and reconstruct affected components from compact routing over the existing ledger. Fencing only the joined row loses two authorized conversations. Early writer publication puts reconstruction and reconciliation on the path #94 and #100 keep separate. The routing basis is not a second authority store, saved view, or serving generation. Do not replay the workspace on a Browse request.

**Decision L — offline preparation before activation.** Mark accepts planned downtime for large upgrades. Use one operator-initiated, resumable offline path for unprepared databases, not an installer fast path, online preparation release, extended `starting` wait, or automatic retreat to a proof-blind binary. Fresh and certified stores still boot normally. This is design review only; it does not authorize implementation, rollout, an installed replacement, or work on an owner's account.

Trigger correction on loss of **read access to join evidence**, not edits to otherwise readable witnesses. Preserve the #94/#100 readable-edit assertions. Witness and endpoint access are distinct; a component with no readable, undeleted member contributes no row. Import actions and action-time routing remain #96.

#### Durable routing and component closure

`currentConversationViewLookups` and the separate REST check prove membership access, not why a row was joined. Published rows have flat explanations. Member, lineage, anchor, and support indexes locate known records but cannot prove completeness for historical place facts, tuning, neighbors, cuts, and proof changes. Tuning and proof-only deltas need not have member history rows; a retired edge can affect an earlier address. Current units, `mergeOrigin`, redirects, and the workspace-prefix checkpoint do not close the gap.

| Data | Key and contents |
| --- | --- |
| Routed inputs | `(owner kind, owner key, operation sequence, entry ordinal)`. Route facts and tuning by `(source, place)` and edges/cuts by endpoint or cohort places. Preserve operation identity, kind, order, and lifetimes. Point to bounded existing records where possible; normalize necessary entries from indivisible deltas without copying whole deltas per viewer or row. |
| Historical links | Index both directions by `(place key, sequence, neighbor key)`. Use a star for multi-place relationships. Retain closed edges and withdrawn cuts. Resolve endpoints as of each event and route both sides of any historical move. |
| Proof lookups and coverage | Key facts, versions, and removals by `(material ref, sequence, ordinal)`. A witness-only place supplies authority, not its structural timeline. Commit routes and the versioned contiguous coverage cursor together. Partial coverage cannot prove absence. |

A component contains places historically linked by structural edges, cuts, or moves through the published position. A busy place or old network can make the closure large. If the mandatory cold large-component gate fails, return a finer completeness-proving design to review. A warm cache, unrelated-padding result, production size limit, or normal-use 503 does not pass it.

#### Detect, reconstruct, and render

1. **Check candidates.** After ordinary view readiness, pin database, viewer, source and committed publication position `P`. Page indexed placements and published rows with nonempty explanations, including candidates outside saved membership. Check each distinct row and authority input once per attempt. Check complete bundles under current access; one good bundle in a flat list does not prove every edge. Ordinary reads do not visit history.
2. **Close the slice on denial.** Seed from published member places, follow indexed historical links through `P`, and deduplicate places, entries, and operations. Require compatible coverage and account for all endpoints and cuts. Read the closed timeline, including historical facts that can change birth. Fetch side facts or removals by key through `P` and check current version and access. Do not expand through witness-only places or read newer suffixes or unpublished `work_progress`.
3. **Apply existing replay rules.** Replay ordered events under final authority. Preserve partitions, cut compatibility, edge order, and the operation and anchor deriving each address. Require complete disjoint coverage of still-readable live members of affected published cohorts, without new joins across published rows. Retain independent surviving proof. Equal IDs are not proof of equal cohorts. An incomplete refinement is not a successful undercount. Compare with full replay only on a separate synthetic oracle copy.
4. **Render one corrected membership.** Apply existing membership, suppression, sort, and grouping rules before rendering or counting. Derive member-based inputs and title fallback from the replacement. Reuse stored values only for matching cohorts with current support. Do not copy the merged title, unread bit, action scope, or placement. Unknown suppression is not unsuppressed. Pending qualifying activity or last-opened makes `unread` false; pending attention satisfies neither Catch up's `watch` nor To do's `input`, and pending activity fails Catch up's activity predicate. An independently proved unsuppressed row can still appear in All.

#### Work, caching, and response admission

Cold repair uses indexed routes and side keys, not workspace-prefix scans or whole delta blobs. Page at most 32 entries, bound scalar inputs, and slice decoding, graph work, and sorting. Yield near 12 ms under the **25 ms reader-thread CPU** guard. Keep the **2 s** HTTP limit, capacity, cancellation, and restart allowance. Do not hold a scope or permit across yields. Fresh and prepared stores append routes atomically with each ledger event, including boot recovery and import. Do not traverse components, reconstruct, or run inline view reconciliation on append or final publish. Keep #94's **250 ms** complete writer hold.

Cache component plans, not response data: exact cohort/member IDs, covered aliases, and authority dependencies. Key by database, viewer, source binding, format, `P`, and canonical component. Record even denied and absent dependencies that could change the result if restored. Recheck binding, presence, versions, access epochs and visibility by paged point reads on each hit. Relevant changes invalidate the plan; unrelated revisions can invalidate prepared bytes without replaying it. Coalesce where possible without reserving the permit for waiters, and revalidate per waiter. Propose 16 plans and 8 MiB of encoded IDs and dependencies. Eviction is a component-local miss, and stable recovery reconstructs once.

Under the final publication permit check database ID, head, transactional read revision, `P`, routing compatibility and coverage, readiness, and import state. All mutable authority, membership, preview, and property inputs must invalidate that fence, including same-head changes. Discard prepared output if it changed and revalidate before a new attempt. Missing coverage or authority, inconsistent refinement, genuine unsettlement, and exhausted guards remain fail-closed; none justifies a blanket refusal in a healthy deferred fixture.

**#100 wait.** Nonterminal steps leave `P` unchanged. Keep the single qualified wait outside the permit, at most **750 ms** within the original **2 s**, with no proofs or bytes retained. Revocation invalidates the old basis. If ready, make a fresh fenced attempt within remaining limits; if genuinely unsettled, use existing safe recovery without waiting again. The first ready read splits before later replay publishes.

**Preview.** Use the bounded read-side proof resolver for `GET /v1/items/:id/preview` on affected rows. A restoration alias identifies a candidate plan, not permission. When cold, try exact placement and keyed historical address-member hints; on a miss use the same paged joined-candidate discovery as Browse. Do not follow a historical hint as a redirect. Only return the exact authorized requested component. Read its currently authorized member bodies in bounded pages, derive safe title, place and links, and include pins, asks or attention only with exact-cohort scope and current support; otherwise use existing pending, empty or null fields. Never read the stale merged body or run foreground writer replay to resolve a restored ref. Apply the full fence, including view definition and body inputs, instead of the member-only final check. A missing ref uses normal not-found after safe resolution; deferred replay alone is neither 404 nor 503. Keep the existing wire shape and mutations.

**Live.** Keep the real marker and withdrawal order. An empty safe delta can reach `caught-up`. A row, move, anchor, leave, count, group, or transition depending on stale placement or an unproved ref uses existing `snapshot-required` with `not-replayable`, not a stale delta or invented split. Do not reconstruct in stream admission. Replacement snapshots revalidate plans; normal events or recovery converge after publication without duplicates. Payloads and production diagnostics exclude revoked explanations, private content, and support refs.

#### Offline preparation, installed refusal, and readiness

**Operator entry point.** The proposed signed installed CLI subcommand is `accomplice-mac background-service prepare-browse-routing`, invoked from the staged or installed candidate at its documented app path. The offline state displays the full trusted executable path for this command and the existing `background-service stop-for-replacement` and `background-service start-after-replacement` commands. The sequence is stop, verify persisted `MaintenanceHold` and the old or candidate job stopped, prepare, then explicitly start after certification. The prepare command requires the hold and a stopped job, refuses if missing, and never stops, registers, or starts a service by itself. It dispatches only the candidate's private local routing maintenance process, not grouping maintenance or a provider path. After acquiring both existing account and data locks, recheck hold, ownership, path, and supported format. Without both locks and those checks, do not mutate the database. The process owns the store through backup, preparation, certification or restoration, with no HTTP, jobs, intake, model, or Keychain work.

1. **Preflight and backup.** Identify the exact private database, source schema hash, database ID, operation head `H` and its identity, published `P`, and committed authority revision. Use SQLite page count/size and bounded dry-run route/byte accounting to present space needed for a backup, separate restore-check copy, and routing/index/WAL growth on their respective volumes. Include a reserve and recheck free space per batch; fail cleanly rather than promising a precise allocation forecast. Use a consistent SQLite backup including committed WAL content, not a main-file-only copy. On a separate restore-check copy verify integrity, schema, database identity, authority revision, `H` and `P`. Record a checksum; leave the verified backup untouched. Fail before schema mutation if checks fail.
2. **Prepare progressively.** Apply additive routing schema only. Pin `H` and `P`. Use idempotent keyset batches of at most 32 routed entries, bounded decode outside write turns, and cancellation between batches. Split oversized decode work and do not mark an operation covered until all its entries are durable. Commit routes with cursor progress. Validate supported event types, endpoints and cuts, and contiguous traversal of the ledger, not counts or negative lookups. Preserve placement, publication and authority. On SIGTERM finish or roll back only the current bounded transaction, close SQLite, and release locks without a forced kill. Resume only after rechecking format, identity, boundary and last committed cursor. Report content-free phase, progress, terminal cause, and elapsed time.
3. **Certify and transfer.** Atomically certify database ID, schema/migration identity, routing format, exact `H` and its operation identity, actual `P`, and contiguous coverage through `H` including `P`. Certification proves coverage, not permission. Close SQLite before releasing both locks; keep the hold until explicit start. At boot compare exact current boundary and format to certification under both locks before binding HTTP or starting writers. Fresh stores start empty and covered. A changed tail or publication across lock transfer is a refusal, not a hidden boot-time backfill. After certification, recheck `P` and current authority on every Browse admission.
4. **Recover without undoing access.** For transient failure retain the hold and resume compatible committed progress. To restore, require verified stop and both locks, verify backup checksum and boundary, and prove no authoritative writes or access changes since backup. Preserve the failed store privately and install the consistent verified copy without mixing WAL files. If authority diverged, keep current data and return a reviewed recovery plan. Restoration does not authorize an incumbent restart: reprepare and certify with the safe candidate. No automatic fallback after partial cutover.

**Installed boot refusal.** `boot.ts` currently owns both locks before binding HTTP; run the bounded read-only certification check at that point for an existing store. On missing, partial, stale, or incompatible certification, write a versioned, account-private `preparation_required` blocker atomically through the existing private-directory conventions, and log only the fixed code. Do not bind a socket, start the database worker or intake, apply migrations, read credentials, or report readiness. Close the check handle, release both locks, then exit **0** as an intentional refusal. `KeepAlive: { SuccessfulExit: false }` therefore does not relaunch the helper because of this exit. `RunAtLoad` may still invoke it on an independent login or load; a latched blocker causes the same successful terminal refusal without attempting preparation. An enabled candidate reached by manual bundle swap, direct start, or login gets the same guard even if no replacement hold was set. This does not unregister or change supervisor policy. Unexpected errors retain their existing treatment; failure to persist this blocker still refuses with exit 0 and reports a content-free diagnostic instead of restarting or claiming the store is ready.

Use the blocker as local **negative status only**, never as activation or permission. Keep it separate from the native intent/control lock so boot cannot deadlock with stop. Native installed status reads the trusted, owner-private record and exposes `preparation_required` to the offline app; it must not override removed/disabled or registration-approval states, and during a maintenance hold it still explains the preparation step. Native start and Retry do not kickstart a latched refusal. `start-after-replacement` returns a typed non-success `preparation_required` if the blocker already exists, before releasing the hold. If the helper detects refusal after a start was issued, `wait_for_ready` observes the record and returns the same typed result early rather than waiting for a generic timeout. **Do not extend or rebase the deadline.** There is no `/health` refusal payload because the helper does not listen. The UI shows **Database preparation required** and directs the operator to enter the documented hold if not already held. Clear the blocker only after the maintenance process has committed and revalidated compatible certification under both locks; if interrupted after certification but before clearing, a rerun verifies and clears it. The subsequent boot still compares the actual boundary. Invalid status metadata does not grant access. Failure after an attempted start requires verified stop and explicit hold before maintenance; a readiness timeout is not proof of stop.

**Clocks and costs.** Measure offline time from locked start through backup, certification or failure, and separate active time from pauses. No offline duration is charged to readiness and no production migration SLA is implied. The existing **5 s** shutdown check remains distinct. After offline certification, `maintain(true)` calls `agent.start()`, releases native control, then calls `wait_for_ready`; its existing **30 s** deadline still starts there. Only early typed refusal is new. Report total planned downtime separately. Record route entries, table/index and WAL bytes, cursor progress and routes per import page; store at most one normalized payload per otherwise unaddressable input and `2 × (k − 1)` directed link entries for a relation between `k` places. Missing installed evidence, unsafe recovery, or a need for a new budget or authorization rule goes back to review.

#### Deterministic verification

| Case | Required assertions |
| --- | --- |
| Held import and exact previews | Port `browse-withdrawal.patch` to both routes. Capture both original IDs, establish one joined public row, revoke only the private witness, and settle ordinary views. Each first ready read gives 200 with both original refs and occurrences once each, All total and snapshot count **2**, matching embedded counts, public-only titles and All `catchingUp`. Both public grants and `P` stay unchanged and refresh remains blocked for `conversations-history-import`. Before release or foreground resolution, preview both exact cohorts, including the reused winner, also with an empty plan cache. Race a dependency revocation after preview preparation and reject stale bytes. Inspect complete responses for private IDs, text, labels, explanations and support refs. |
| Counts, independent proof, and closure | Seed no done/mute, both qualifying activities, one prior open after activity, and neither `watch` nor `input`. Assert `(total, unread)` **(2, 1)** in All and **(0, 0)** in Catch up and To do with exact unread placement. Test pending values and entry to a previously unmatched filtered view. Revoke one of two complete bundles and retain the joined ID and total **1**; in a chain retain the independently supported pair. Include closed-edge birth, changed tuning, a withdrawn cut, an older absent member, and a remote witness; compare with full replay on a separate copy. |
| Offline preparation and recovery | Use a synthetic legacy store with more than **32,768** real ledger operations and a diagnostic join. Cover low space, invalid and restorable backups, competing lock owner, interruptions inside and between batches, committed cursor resume, and a stale `H` or `P` across transfer. Require SIGTERM lock release within **5 s** without forced kill. Restore an unchanged-authority copy and refuse overwrite of a diverged store. After certification withdraw the witness before first Browse with replay parked and require exact first directory, snapshot and preview 200s. Fresh and already prepared starts do not backfill. |
| Installed refusal and operator recovery | Boot the candidate separately on a never-prepared legacy store and a stale-certified store, with enabled intent, including a direct login/manual replacement path. Assert one successful exit per invocation, no listener or HTTP admission, no worker/migration, both locks available within **5 s** without forced kill, and an owner-private `preparation_required` record. Exercise the actual `SuccessfulExit: false` and `RunAtLoad` semantics in a deterministic supervisor fixture: no restart from exit 0, and a second explicit load with a blocker does not start work. Assert native start returns typed refusal without a generic 30 s timeout and the offline view shows preparation guidance; UI Retry never kickstarts. Require prepare without hold to reject and verified hold plus prepare to clear only a valid blocker, without starting the helper. Exercise actual launchd on the installed synthetic host as a separate release gate. |
| Rebuild and #100 races | Hold a committed nonterminal checkpoint by phase/cursor; require the same split and exact previews before publication and unchanged IDs afterward. Revoke after preparation and before submission with same-head and changed-head variants. During the #100 wait revoke after registration; verify a fresh ready 200 or genuinely unsettled refusal with no second wait. Preserve endpoint-access and readable-edit tests. |
| Cold join-heavy unrelated history | Preserve the original populated test. Add **1,500** visible control joins with two readable bundles each and distinct witnesses across rows, the diagnostic pair, at least **10,507** messages, and more than **32,768** unrelated operations. Before denial require zero reconstruction. After denial each cold directory, All, and small selected snapshot with full directory gives exact 200 within **2 s**, turns below **25 ms**, no publish. Affected routes, graph entries and authority reads are identical with and without padding. No workspace-prefix scan. |
| Cold large affected component — release gate | Put one endpoint in a busy place with at least **16,384** committed structural operations and connect it historically to **24 public places** with at least **768** each via 12 closed joins and 12 withdrawn multi-place cuts. These links are inactive at `P`; revoke the diagnostic's distinct sole private witness with replay held. Assert at least **34,816** real structural operations in the closure and account for all 24 places in the separate full replay oracle. From the same closed seed use **four independent fresh helper processes** with complete routing and empty plan caches: first request is respectively directory, All, preview of original A, or preview of original B, one of which reuses the merged winner. Each must give exact **200 within 2 s** through full body receipt and every read turn **below 25 ms CPU**. Directory and All assert exact restored refs and counts; each preview asserts its own exact authorized member IDs and bodies, safe fields and no members from the other cohort. All four assert unchanged `P`, no foreground replay and no revoked material. No preparatory Browse or preview request, refusal, retry, reduced history, or longer budget passes. |
| Repeated recovery | Commit three stale-dependent batches after SDK caught-up acknowledgements without changing authority or `P`. Require three `snapshot-required` responses and exact replacements without stale deltas, with one reconstruction total including initial population. Overlap Browse and Settings and require full 200s within **2 s**, turns below **25 ms**, and no `storage_unavailable`. Change authority and reject stale reuse. |

#### Linux construction and shard placement

Build temporary settled SQLite templates before HTTP startup using real structural operations through the existing operation, routing and projection paths in supported batches. Do not insert fake routes, placement, coverage, or counters. Do not wait for Slack ingestion or publication per operation; unchanged import tests prove ingestion. Run the offline oracle in setup. Close the writer before copying to disposable paths. Use health and checkpoint barriers, not warm-up reads. Each cold request's clock starts at issue and ends after the full body; setup, boot and cleanup are separately logged.

| Integration file | Setup cap | Child/test cap |
| --- | --- | --- |
| Join-heavy and repeated recovery | **75 s**, including both templates, shape checks and oracle; recovery reuses a separate copy | **120 s** child, **130 s** Vitest |
| Large affected component | **90 s**, including template, shape checks and oracle; all four cold probes reuse copies of this one template | **120 s** child, **130 s** Vitest, including the four helper launches and cold requests |

Do not relax either cap to add preview probes. A setup, boot, or read miss reports the phase and returns to review rather than rerunning or reducing the seed. Keep the original populated and Slack regressions unchanged. The new scale files must be on different existing Vitest shards and neither may share a shard with `sources.int.test.ts` or `source-history-import.int.test.ts`. Extend the four-shard `vitest list` assertion in `tools/verify/parity.test.mjs` to enforce unique discovery and these separations on every static verification run. Discovery changes that break separation fail with file names and shard numbers. No duplicate workflow job or pinned numeric shard independent of discovery.

Record each candidate's actual map. Require comparable hosted evidence of **≤560 s** for each target shard's other work including setup/build and overhead, reserving **130 s** for its new file and **30 s** of slack under the unchanged **720 s** cap. Missing evidence is unverified; optimize seed or return placement to review, not timeout extension.

#### Execution evidence

Use only synthetic data and access changes, fake Slack transports/providers, and temporary stores. Keep live launch agents disabled. No owner database, real Slack data, external runtime egress, paid calls, new issue, or live replacement here.

**Hosted Linux:** `Static, unit and browser` supplies unit and parity evidence. Ubuntu `Integration (1/4)` through `Integration (4/4)`, step `Common integration`, supplies emitted authenticated loopback evidence. Record candidate SHA, first attempt and actual shard. Require integration under `Common checks`, not the main push skip path. Require unchanged `sources.int.test.ts` **“browse and setup stay usable during a held history import page”** without retry or longer timeout. Keep **25 ms** reader turns, **2 s** full HTTP, **250 ms** writer holds including final publication, #100 handoff checks, **5 s** shutdown without forced kill, and a **60 s** synthetic Linux 12-place import budget with its original outer timeout. Report the measured import time in the review evidence. Use real clocks and distinguish writer hold from permit wait.

**Installed evidence is unavailable today.** `macOS native checks`, packaging smoke and Linux supervisor fixtures do not prove a real launchd refusal or installed stop/prepare/start. Require a signed candidate on a disposable supported macOS GUI host with synthetic storage for both refusal paths, real `KeepAlive` behavior, lock handoff, explicit operator recovery and the unchanged **30 s** installed readiness check after successful preparation. Record offline duration separately. Installed rollout remains blocked without that evidence; no live replacement is authorized in this step.

**Host verification:** After approved implementation use the supported `pnpm verify` setup in `context-agent/wiki/commands.md` and host or CI for real HTTP. The builder cannot bind a real HTTP port and no Autocatalyst #245 change is live. Builder TCP evidence is unavailable. At authoring, `pnpm verify` hit `EPERM` creating its tool directory before static-unit, browser, integration, or native-mac ran. Packaging was not exercised. No candidate timing or installed result is claimed.

## Task list

*(Added by task decomposition stage — design review only; no task authorizes implementation or rollout.)*

- [ ] **Story: Restore authorized rows from covered history**
  - [ ] **Task: Establish diagnostic and cold scale oracles**
    - **Description**: Port the diagnostic and build bounded scale seeds and independent replay oracles.
    - **Acceptance criteria**:
      - [ ] Original IDs, exact counts, independently supported joins and historical births have deterministic assertions.
      - [ ] The large component uses four independent cold probes, including both exact previews, under the unchanged setup and outer limits.
    - **Dependencies**: None.
  - [ ] **Task: Route inputs and certify offline preparation**
    - **Description**: Add transactional routes, exclusive local preparation, backup checks, durable progress and bounded boot certification.
    - **Acceptance criteria**:
      - [ ] Large preparation resumes safely, refuses contention and stale certification, and restores only a verified, eligible backup.
      - [ ] Fresh and covered starts do not backfill; first served `P` is covered and offline work is outside readiness timing.
    - **Dependencies**: Task: Establish diagnostic and cold scale oracles; human approval of offline design.
  - [ ] **Task: Surface installed refusal and maintenance recovery**
    - **Description**: Implement intentional boot refusal, private blocker propagation, offline guidance, and the hold-gated preparation command.
    - **Acceptance criteria**:
      - [ ] Unprepared and stale stores exit 0 without HTTP, migrations, a restart loop, or retained locks, including on a manual or login load.
      - [ ] Native status/start and the offline UI expose `preparation_required` without extending readiness; only successful preparation clears the blocker and it never starts the helper.
    - **Dependencies**: Task: Route inputs and certify offline preparation.
  - [ ] **Task: Reconstruct and reuse exact cohort plans**
    - **Description**: Close the indexed slice and apply serving replay under current authority; validate cached dependencies on reuse.
    - **Acceptance criteria**:
      - [ ] Scoped replay matches the oracle without unrelated history.
      - [ ] Stable recovery reuses the plan and relevant changes invalidate it.
    - **Dependencies**: Task: Route inputs and certify offline preparation.
- [ ] **Story: Serve corrected Browse and preview responses within existing guards**
  - [ ] **Task: Serve and fence membership and previews**
    - **Description**: Share exact cohort proof, final fencing, #100 handling and live recovery across affected reads.
    - **Acceptance criteria**:
      - [ ] Both cold restored refs preview only their authorized contents while replay is deferred.
      - [ ] Same-head and changed-head races cannot admit stale bytes; live recovery converges without duplicates.
    - **Dependencies**: Task: Reconstruct and reuse exact cohort plans.
  - [ ] **Task: Enforce shard parity and collect timing evidence**
    - **Description**: Check headroom, run first-attempt hosted and supported host verification, and document the observed behavior in the agent wiki and code map.
    - **Acceptance criteria**:
      - [ ] Persistent parity enforces the separation and all four large cold reads pass the 2 s and 25 ms gates alongside existing guards.
      - [ ] Installed refusal and readiness evidence is distinguished from process tests; unavailable synthetic host evidence blocks rollout.
    - **Dependencies**: Task: Serve and fence membership and previews; Task: Surface installed refusal and maintenance recovery.
