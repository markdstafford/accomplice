---
created: 2026-12-23
last_updated: 2026-12-23
status: approved
issue: 204
specced_by: autocatalyst
---
# Enhancement: Keep the database small when one conversation gets long

## Parent feature

[Form conversations from Slack structure](feature-slack-conversation-formation.md) groups accepted source messages, continues conversation identities, and records the facts needed to replay what each viewer can see. This enhancement changes the cost of formation, not its grouping or visibility rules.

## What

Storing one long, unbroken conversation takes roughly proportional space, whether messages arrive newest first on import or oldest first in live delivery. Structural intake also takes roughly proportional processor time. Grouping, attention and lifecycle rereads after each live message are outside this issue. The same messages still form the same conversations. Saved links and personal choices keep working through later regrouping, and restarting an interrupted import does not change its result.

## Why

In the #172 rehearsal, 1,500 made-up messages one minute apart wrote 1,109,333 member-history rows, used 484 MB, and consumed 137 processor seconds. A separate 10,000-message rehearsal with short bursts across 12 places used 109 MB. The operator reproduced quadratic member-history growth in both orders on `53672ef` and found that removing the extra rows alone still left processor time growing much faster than message count. This needs to land before the trial profile is reimported, not merely make the database smaller afterward.

## User stories

- A user can import a busy Slack channel without one unbroken conversation dominating profile storage and import work.
- A user can keep receiving live messages in a long conversation without structural placement or reply history repeatedly copying the messages already in it.
- A user can resume a stopped import and continue using saved conversation links and choices after the rest of the messages arrive.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

None. This is a backend change. Keep conversation, preview, view and attention read routes, saved-address behavior, and access rules unchanged. Keep the existing channel and DM gaps and exact comparison: `partition` starts a new run or segment when the gap is **greater than** the configured limit, not when equal. Do not change split or join checks, use clean text for grouping (#151), or shrink, repair, or rewrite old history. Existing databases must still open and serve the same answers. Use #172's rehearsal tooling and do not run this work concurrently with #151.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/conversations/src/identity/{storage,mutations,grouping}.ts` and `units/placement.ts` — distinguish current membership writes, property invalidation and durable history; reuse a unit ID on a proven extension.
- Colocated tests under `packages/conversations/src/` — cover history, unit identity, replay, resume and stored growth. Reuse existing attention and view fixtures for their own choices if the conversation fixture cannot exercise them.
- **Part B:** `units/placement.ts`, `maintenance.ts` and `conversations.ts` for bounded end extensions; `grouping/{inputs,writer}.ts` for the synchronous part wake; `schema/conversations.ts` and `packages/store/migrations/0044_conversation_membership_extension_indexes.sql` for the two required proof indexes. `0044` is the next number at the pinned baseline; use the next available number if it is taken before implementation.
- **Part C:** `packages/attention/src/actions/`, `judgments.ts` and migration 0045 — batch due replies and share unchanged historical membership and judgment evidence. Add unit coverage for compact and original replies.
- `tools/reingestion/` — record or add a repeatable synthetic CommonRecords driver for both delivery orders; keep the made-up Slack rehearsal for the import check.
- `context-agent/decisions/conversation-member-history.md` and `context-agent/wiki/{code-map,conversations,clean-reingestion}.md` — record the amended history contract, changed wiring and measured growth. Leave the frozen parent spec unchanged.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Part A — Record only useful member history and keep the unit on a simple extension

**Evidence at `53672ef`.** `place()` reads all members of affected units, reads shared-conversation members again to find external members, partitions and builds components, then continues identities. Its `audit` set includes prior members of affected identities even when nothing about those members changed. `recordAssignments` writes member history for `changed || audit.has(messageId)`. On a prepend, `partition` also changes the first-message structural key. The exact-key lookup in `place()` allocates a replacement unit row and `recordAssignments` rewrites every member's current `unit_id`. Oldest-first does not need the rekey, but still repeats the reads, partition and audit.

The operator's one-message-per-transaction CommonRecords probe, with jobs off, produced 31,375, 125,250 and 500,500 member-history rows at 250, 500 and 1,000 messages in either order: exactly `n(n+1)/2`. The database sizes were 16.5, 57 and 218 MB. Only `n` rows marked first placement; none marked moves. At 1,000 messages a history-only experiment cut the database to 6.8 MB in either order. These are operator measurements, not new runs or results from the service with jobs enabled.

##### Reader inventory and compatibility

The tracked-source search at `53672ef` covered the table name, the Drizzle name and both spellings of `before_conversation`, including raw SQL, tests and tools. The following are the direct readers and the behaviors that might otherwise be mistaken for readers. Schema and migration snapshots declare the table; no checked-in tool has a separate reader.

| Reader or behavior | What it needs and what stays unchanged |
| --- | --- |
| `Conversations.latestSourceCommit`, called by the service database worker after sealing a detail read | Maximum change-log commit time for first placements of the returned visible message IDs. It filters `before_conversation IS NULL`. This is telemetry, not permission or response admission. |
| `visibility/projection.ts::growthSince`, called by cache publication and replay | First placements within the existing sequence bounds, combined with already visible before/after membership. This is the growth signal used by attention coverage; a move is not a new arrival. |
| `visibility/read-port.ts::conversationIntroductionPosition` | Earliest first-placement sequence for the message. `attention/choices/new-asks.ts` compares it with the choice boundary for an already admitted ask. A later edit, restoration or move must not reset that boundary. |
| `source-formation.int.test.ts` | Raw SQL checks first placements and exact split moves (`before_conversation <> after_conversation`). Both stay. |
| `source-live.int.test.ts` | Raw SQL checks first placement in the atomic intake commit and uses a row count in a before/after rollback snapshot. It does not require an absolute old-format count. |
| Saved addresses and related/cited links | Replay and Browse routing consume ordered `conversation_history.delta`, not member history. Address retirement uses the replayed prior visible cohort and resolves it against current permitted membership. Related and cited links use message anchors and current evidence. |
| Splits and joins | Current assignments, identity birth/retirement and ancestry, part cuts, and anchored edges and proofs drive the operation. Replay uses recorded facts, tuning, cuts and edges. Keep actual conversation moves for audit, not copies of members that stayed put. |
| Done, Mute and Undo | Done and Mute use the first-placement signals above for ordinary growth and new asks. Choice coverage, transfers and the action ledger retain scope through joins and splits. Undo uses the action and covered messages, their current permitted scopes and existing conflict checks. It does not reconstruct a choice from member history. |
| Pins | The shipped sidebar pin is a saved-view setting, independent of member history. Verify the view stays pinned and reflects regrouped conversations. No conversation-pin mutation exists at this revision; do not invent one. Verify saved conversation addresses separately. |
| Access checks | **No access check reads `conversation_history_members`.** Source binding, freshness, committed place access and deletion status, replayed access facts, and live proof/material eligibility govern reads and model inputs. Projected scope and retired-address lookups recheck current access; detail sealing and publication admission remain unchanged. Attention authorization uses current permitted scope, not introduction sequence. Preserve access invalidation; never treat a retained history row as a grant. |

##### Write contract

- Keep a row for every first placement (no prior current membership; null before fields) and every change of shared `conversation_id`. On a move, keep actual before/after conversation and unit IDs, including when the unit also changes. Do not invent a first placement for an edit, an inferred-deletion recovery with existing membership, or a retry.
- Write current `conversation_membership` when its unit, part label or conversation changes. Do not write a member-history row for a unit-only or part-only change or an unchanged member. Grouping uses current units and labels; ordered replay uses structural facts, tuning, cuts and edges from the parent ledger. Keep parent history, log events, live/import markers, replay facts, routing coverage and dirty work. Keep affected-member selection and property invalidation independent of the member-history predicate.
- This narrows the frozen formation spec's requirement to record full affected membership at identity transitions. Replay already has the ordered inputs in the parent ledger and does not read redundant member rows. Record the change in an agent decision; do not edit the frozen spec. Part A requires no migration or backfill. Old rows remain in place; first-placement and move predicates give the same results in a mixed old/new database.

##### Unit identity and grouping parts

Use the unit UUID as storage identity and keep the structural key canonical. A run or DM segment keeps its ID when a **new** message extends one existing unit and the resulting partition contains exactly that unit's old members plus the new message. Require unchanged tuning and kind, no other affected unit participating in the extension, and no competing row for the new key. Check after partitioning, before writes. Update the retained row's exact start/end, indexed bounds and key together; do not update earlier memberships just to change the key. A tail addition already matches by key.

| Case | Decision |
| --- | --- |
| An arrival bridges two runs or segments | Do not extend by overlap. Keep the existing exact-key assignment and retirement path, and the original divide-before-join identity rules. |
| An edit, deletion or tuning change alters a partition | Use the normal partition and exact-key path; do not transfer the old UUID to an arbitrary child. Keep the current structural treatment of tombstones; deletion alone need not split a unit. |
| A run message gains its first thread reply | Keep the thread distinct and keyed to the root. Use current extraction and repartitioning for the residual run, including when extraction splits it. Do not reuse a run UUID as a thread UUID. |
| Provisional unit or late type discovery | Keep unknown-place messages provisional and use current classification reflow; no cross-kind UUID reuse. |
| Unique `(source, place, kind, key)` | Check the target tuple before rekeying. On ambiguity or collision, use the ordinary path before any optimized writes. Keep unit updates, membership, history, invalidation and jobs in the same source transaction. |
| Grouping parts | The cut label in membership is not the grouping part ID. `unitParts` derives the latter from `(unit UUID, earliest member ID of that part)`. An append keeps a part ID if its anchor stays; a prepend can still replace an anchored part. Dirty the retained unit and any removed units through the existing refresh. Retire obsolete parts and vectors, schedule current parts and wake affected dependencies; do not alias an old part to a different anchor. Keep version/proof checks and model inputs as on main. |

Preserve affected-identity, event and topology semantics: a new member is still a placement even if no old `unit_id` changes. For complex cases, keep the current `structuralParts`, active-edge handling and `continueIdentities` paths. Unit UUID reuse is not a change to shared conversation IDs or viewer addresses.

#### Processor-time forecast after Part A

Going from 1,500 to 6,000 messages is 4× the input. Part A should write 1,500 and 6,000 member-history rows for the unbroken fixture in both orders and remove prepend rewrites of current membership. It does not remove repeated traversal. Even one whole-cohort pass per insert visits about 1.13 million versus 18.00 million members, about 16× more visits. Oldest-first retains this work directly; newest-first drops a major write cost but still repeats reads, partitioning, graph construction and invalidation. Both are expected to miss roughly proportional processor time: the repeated work grows by about 16× before any additional sort cost, though fixed per-message costs can make the observed ratio smaller.

This is a forecast, not a timing result. With the extra history rows removed, the operator's 500→1,000 run still took 8.6→31.5 s newest first and 3.9→10.8 s oldest first, versus 13.5→49.0 s and 8.5→34.0 s on main. In the history-only experiment at 800, `recordAssignments` used 57% of newest-first CPU. Reusing the unit helps that cost but does not solve the remaining growth.

#### Part B — A bounded end-extension path

**In scope.** Parts A and B, including the two-index migration, are both required and ship together in #204. Part A alone does not complete the issue. Part B is a narrow extension path, not a general placement rewrite.

**Risks and how to catch them:**

| Risk | Check and response |
| --- | --- |
| A second placement path could produce different groups or lineage. | Compare membership, lineage behavior and boundary cases with pinned main. Require the proof before any writes; otherwise use `place()`. |
| Shorter invalidation could leave derived data stale or mark a different set of rows. | Compare dirty sets and downstream results with full placement, including hidden support and access withdrawal. Do not enable the shortcut if invalidation is not equivalent; return to review if it cannot be made equivalent with bounded work. |
| Index creation adds upgrade work and stored bytes. | Open a populated old-format fixture with the migration, compare old rows and reader answers, verify both indexes, and include their bytes in candidate measurements. No history rewrite or repair is approved. |
| Jobs or synchronous live projection may still make CPU grow faster than input. | Assert work counts and indexed query plans for intake, then measure the normally wired service through settlement. The owner has scoped the measured live rereads out of #204. Keep the host check for the finished import. |

1. **Prove the simple case before reading the cohort.** At the same CommonRecords hook, require a genuinely new, non-deleted message with no prior placement, a known channel or DM, a current neighborhood revision and no seed or reflow obligation for that neighborhood. Require no parent and no matching root/thread, including a thread already present before its root. Require exactly one candidate of the correct run/segment kind using the existing neighborhood lookup, strict extension past an endpoint, and exact `ticks()` distance within the existing gap. The millisecond bounds select candidates, not membership. Prove that the unit is one uncut part with one active shared conversation, and that the conversation has no members in another unit. In that closed component the old graph is already connected and replaying edges cannot change the assignment. A bridge, interior insert, timestamp tie, cut, external unit, edit, delete, classification change or stale revision stays on the full path.
2. **Add the two required indexes.** At `53672ef`, `conversation_membership` has single-column indexes on `unit_id` and `conversation_id`, besides the message primary key. They find a cohort but cannot rule out a non-null part, another owner, or another unit without scanning cohort rows. Part B requires the additive, index-only `conversation_membership_extension_indexes` migration: add `conversation_membership_unit_part_conversation` on `(unit_id, part, conversation_id)` and `conversation_membership_conversation_unit` on `(conversation_id, unit_id)`. Keep existing indexes and rows. Seek one witness owner at `unit_id = U AND part IS NULL`, reject if a seek for `unit_id = U AND part IS NOT NULL` finds a row, and reject other owners with separate `<` and `>` probes under `(U, NULL)`. Under `conversation_id = C`, use separate `<` and `>` probes for other unit IDs. Use existence checks with `LIMIT 1`, not counts or `DISTINCT` scans. Verify a current active owner and confirm the expected index/range plans on populated fixtures. Use the standard store migration path; no application backfill, row rewrite or repair.
3. **Write the same transition without enumerating old members.** Update the retained unit's bounds and key, insert one current membership and one first-placement row, and use the same parent operation writer for the new fact, affected conversation, import marker, log position and routing entries. Preserve topology notification, projection scheduling, link maintenance and atomicity. Use the existing place dependency for invalidation only after proving it covers the simple cohort's member-dependent property rows and matches the full path's dirty set. Do not write partially and then fall back.
4. **Avoid repeating the scan outside `place()`.** Maintenance already uses `unitsDirty`; its worker drains IDs and calls `unitsChanged`/`unitParts`. Separately, `sourceMessageChanged` calls `partIdForMember` synchronously, and that helper calls `unitParts` even when background jobs do not run. For a proven extension, pass the known current part identity from the retained UUID and exact first message ID to that wakeup. Preserve direct material/reference wakes and the dirty-unit refresh that clears the old anchored part. Use the old lookup on fallback. Do not defer withdrawals or change job admission, publication or attention ordering.

The bounded path replaces whole-cohort structural work with indexed lookups and a fixed number of member writes per accepted message in the target fixture. Expect isolated CommonRecords CPU to grow near 4× in both orders, allowing for index growth and fixed costs; verify it. Grouping refresh can still rebuild a whole part, and live intake can synchronously project and reconcile a changed row before commit. The existing import deferral does not prove proportional live cost. Measure intake and settled work separately. Do not count jobs-off timings as end-to-end proof, drop attention growth, or change grouping, read or access rules to reach the target.

#### Part C — Store reply history without copying the conversation

With the real service and synthetic Slack, the Parts A+B build still used 219 MB for
a 1,500-message import, down from 687 MB on main. Although only 1,500
conversation member-history rows remained, 374 replies wrote 283,587 action-member
rows and repeated the whole support and explanation for each reply.

- Keep one action per source message, with its own occurrence time, recording time
  and sequence. Record due replies for a conversation together in the same writer
  transaction. Capture the scope and project the judgment once for that batch.
- Store action-time members, exact permission evidence, matched rules, effects,
  outcomes and citations as entries shared by consecutive reply batches for the
  same viewer, source and item. Start an interval when an entry appears and end it
  when the entry leaves the scope or judgment. Keep the recorded attention and
  importance and all citations. Do not put the full member, support or rule lists
  on each reply.
- Calculate `lastOpenedAt` from the greatest occurrence time of any action that
  covered a currently readable member. Preserve coverage across split and merge
  without adding later arrivals to earlier actions. Filter history against current
  member access and withhold judgments when their original support no longer passes.
- Migration 0045 only adds storage and indexes. Keep full-size replies readable
  alongside compact replies, without rewriting them. Keep Open, Done, Mute, Undo
  and choice coverage unchanged.

#### Testing and measurement

- **Cheap deterministic tests:** use fresh file-backed synthetic fixtures in `packages/conversations`, for example 64 and 256 one-minute messages in both orders. Assert exact membership and first-placement counts, zero same-conversation member-history rows, and current unit count and ID continuity. Measure page count × page size after the same checkpoint/close procedure; subtract a matching empty fixture baseline and allow a small fixed page-allocation allowance above four times the smaller byte increment. Do not assert seconds in CI. For Part B, check query plans and count rows examined or materialized and full-path calls so a whole-unit scan cannot hide behind unchanged stored row counts.
- **Reference parity:** capture canonical outputs from pinned main `53672ef` with the same synthetic inputs and fixed clock. Compare partitions by source message membership, unit kind and thread root for newest first, oldest first, fixed shuffled, and interrupted/resumed input. Ignore newly allocated opaque IDs across independent histories; compare identity continuity, address resolutions and choices within each history. Exercise equal and sub-millisecond over-gap boundaries, bridges, edit/delete/reflow, thread-root extraction, provisional classification and constraint conflicts. Reopen after a committed import boundary, redeliver the last page, and force a failure before commit to verify rollback of source, placement, history, routing and job obligations.
- **Two-path comparison:** run the same seeded, generated message sequences twice, once with the end-extension path available and once with every message forced through `place()`, using a test-only seam. Cover channels and DMs, with appends, prepends, interior inserts, bridges, exact-gap and just-over-gap times, ties, thread replies before and after their root, edits and deletes. After every message, compare partitions, unit kind and key, shared-conversation continuity, first-placement and move rows, parent facts and the set of dirtied work. Print the seed on failure, and assert that the generated sequences take both paths. Keep it a fast unit test.
- **Reader regressions:** open a file produced with old-style rows, record the three production reader answers, then extend it using the new writer. For Part B, also verify that index migration alone changes no rows or reader answers before intake resumes. Verify earlier results and old rows are unchanged, and new placements and moves answer correctly. Exercise saved links, join, split, Done, Mute, the saved-view pin and Undo after additions at each end, with an access withdrawal and a post-choice ask. Keep #201 conversation-read tests, including withdrawal cases, unchanged and passing. Add no slow test to integration shard 1; do not move shards, raise budgets, add retries or add sleeps. Run `pnpm verify` before completion and report any groups that could not run, with reasons.
- **Compact-reply parity:** compare original and compact reply history, including `lastOpenedAt`, after both-end growth, a split, a merge, an older delayed reply, permission withdrawal and restoration, and restart with mixed records. Assert 4× growth bounds for reply rows and bytes and count scope captures and projections in a batch. In the placement tests, exercise the retained DM thread-key guard and observe which part is woken by an append before refresh.
- **Host measurement:** in fresh dedicated synthetic folders, use the same one-minute messages, host, Node build, options and one-message-per-transaction driver on pinned main and the approved candidate. Sort the accepted CommonRecords stream by source time descending or ascending; drive oldest first through the writer hook, not reversed Slack paging or direct SQL. Report member-history rows, checkpointed database size and user+system CPU at 1,500 and 6,000, separately for each order and phase. Measure the baseline only at 1,500. Extrapolate baseline rows from the quadratic count (18,003,000 for the pure 6,000-message fixture) and baseline bytes and CPU from measured trends. Document the method, label the three 6,000 baseline values as extrapolated, and never run that baseline case. Measure both candidate sizes and compare actual growth with 4× input.
- **Service check and cleanup:** pair the controlled measurements with the `rehearse.mjs --one-conversation` made-up Slack newest-first import and a fixture delivering the ascending stream via live intake. Report the job settings, extra rehearsal records, and CPU through settlement with synthetic inputs only. The operator measures the finished import with jobs on. The existing 300-message live runs are comparison evidence, not a live CPU target for this issue. Never use real profiles, real Slack or providers, or `switch.sh`. Stop fixture services and delete their dedicated folders afterward. Update `clean-reingestion.md`: report measured and extrapolated values, how to repeat them, and separate guidance for size and processor time. Replace the square-of-length warning only where results justify it. The operator repeats the measurement on the host before the trial reimport.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Preserve replay and choices with smaller history**
  - [ ] **Task: Capture baseline behavior**
    - **Description**: Save small synthetic known answers from `53672ef`, including an old-style file fixture or reproducible builder and the direct reader results.
    - **Acceptance criteria**:
      - [ ] The baseline covers descending, ascending and fixed shuffled input, expected partitions and first-placement answers.
      - [ ] The old-style fixture includes unchanged-member history and actual split moves, without real profile data.
    - **Dependencies**: None.
  - [ ] **Task: Narrow member-history writes**
    - **Description**: Separate current assignments, invalidation and member-history writes across formation and identity operations.
    - **Acceptance criteria**:
      - [ ] Every first placement and actual conversation move is recorded once at its operation; unchanged, unit-only and part-only members add no history row.
      - [ ] Parent facts, access and routing stay intact, and the mixed-format database returns the baseline reader answers.
    - **Dependencies**: Capture baseline behavior.
  - [ ] **Task: Verify addresses and choices through regrouping**
    - **Description**: Compare saved addresses, related links, split/join, Done, Mute, pinned-view and Undo outcomes with main after growth at each end.
    - **Acceptance criteria**:
      - [ ] Address and link destinations follow only the intended cohorts; a move does not look like a new ask; Undo retains its success and conflict behavior.
      - [ ] Pins persist independently, inaccessible messages and destinations stay absent, and existing #201 cases run unchanged.
    - **Dependencies**: Narrow member-history writes; Retain unit identity on simple extensions.

- [ ] **Story: Stop rewriting old memberships on a prepend**
  - [ ] **Task: Retain unit identity on simple extensions**
    - **Description**: Rekey only the proven one-to-one run or segment extension, preserving the canonical key, membership and refresh obligations.
    - **Acceptance criteria**:
      - [ ] An extension keeps the unit UUID and rewrites no old membership rows. A changed anchor retires the old grouping part through refresh; an unchanged anchor preserves its part ID.
      - [ ] Bridge, edit/delete/reflow, thread extraction, provisional classification and occupied-key cases converge to main's partitions without uniqueness or foreign-key violations.
    - **Dependencies**: Capture baseline behavior; Narrow member-history writes.
  - [ ] **Task: Verify storage growth and restart parity**
    - **Description**: Exercise two cheap file-backed sizes, four delivery/restart cases, and rollback at the source transaction boundary.
    - **Acceptance criteria**:
      - [ ] Each order has exactly one history member per message in the unbroken run and the byte increments pass the page-count assertion.
      - [ ] Resumed and uninterrupted partitions match pinned main; failed intake and redelivery leave no duplicate placement or lost obligation.
    - **Dependencies**: Retain unit identity on simple extensions.

- [ ] **Story: Make end-extension processor time proportional — Part B**
  - [ ] **Task: Add the extension proof indexes**
    - **Description**: Add the two specified composite indexes in the `conversation_membership_extension_indexes` migration and Drizzle schema.
    - **Acceptance criteria**:
      - [ ] Fresh and upgraded databases have both indexes; the migration preserves existing rows and reader results on a populated old-format fixture.
      - [ ] Index creation is the only data-store change; no repair or history rewrite runs.
    - **Dependencies**: Retain unit identity on simple extensions.
  - [ ] **Task: Prove eligibility with indexed lookups**
    - **Description**: Add the exact-end, single-unit and single-conversation preflight before full placement reads.
    - **Acceptance criteria**:
      - [ ] Both orders take the new path on the plain run with no whole-cohort proof scan; populated query plans show bounded seeks on the two indexes.
      - [ ] Gap boundaries match main; ambiguous, stale, cut and cross-unit cases fall back before writes.
    - **Dependencies**: Add the extension proof indexes; Retain unit identity on simple extensions.
  - [ ] **Task: Commit the bounded placement and preserve wakes**
    - **Description**: Emit the same durable transition with one member insert and reuse the known simple part for the synchronous grouping wake.
    - **Acceptance criteria**:
      - [ ] Ledger and routing facts, dirty properties, part retirement, projection and attention obligations match the full path, including after rollback and restart.
      - [ ] Work-count tests show no whole-unit placement or part lookup per qualifying message in either order; Part A parity tests also pass on Part B.
    - **Dependencies**: Prove eligibility with indexed lookups; Verify storage growth and restart parity; Verify addresses and choices through regrouping.

- [ ] **Story: Keep reply records small — Part C**
  - [ ] **Task: Batch and compact replies**
    - **Description**: Share unchanged action-time coverage and judgment evidence between reply batches.
    - **Acceptance criteria**:
      - [ ] Four times as many messages produces roughly four times as many reply rows and bytes. A batch captures and projects once while preserving one action per source message.
      - [ ] Mixed format reads match the old writer, including access loss, restoration and continuing identities. Existing actions and choice behavior stay intact.
    - **Dependencies**: Commit the bounded placement and preserve wakes.

- [ ] **Story: Verify the approved scope before trial reimport**
  - [ ] **Task: Measure both delivery orders on the host**
    - **Description**: Execute the synthetic measurement matrix for the approved candidate, profile normal service work separately, and clean up rehearsal folders.
    - **Acceptance criteria**:
      - [ ] The 1,500 baseline and both candidate sizes have row, file-size and CPU measurements per order. The 6,000 baseline is extrapolated only and labeled with its method.
      - [ ] The report compares growth with 4× input and distinguishes import, live and controlled results. Report live rereads separately; their cost is not a completion criterion for #204.
    - **Dependencies**: Verify storage growth and restart parity; Commit the bounded placement and preserve wakes.
  - [ ] **Task: Record the decision and verify the change**
    - **Description**: Record why replay no longer needs unchanged member rows, update the three agent wiki pages for the approved scope, and run repository verification.
    - **Acceptance criteria**:
      - [ ] The decision and code map match the shipped behavior; `clean-reingestion.md` reports measured limits and host repeat instructions for either scope, including remaining CPU growth if only Part A landed.
      - [ ] `pnpm verify` results name any unrun groups and why; no frozen spec, #201 test, shard assignment or budget changed.
    - **Dependencies**: Verify addresses and choices through regrouping; Measure both delivery orders on the host.
