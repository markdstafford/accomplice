---
created: 2026-12-29
last_updated: 2026-12-29
status: draft
issue: 258
specced_by: autocatalyst
---
# Enhancement: Keep live updates cheap and keep the service running on a busy Mac

Patch the existing live-view system. No persistent schema migration, client change, or REST/SSE wire change is planned. Close the access gaps before narrowing admission. If a loss cannot be fenced safely, or meeting the limits requires replacing live updates, stop and return to review. Keep the 25 ms reader CPU, 1 s writer-wait, 2 s full-load, 250 ms rebuild writer-hold, and 45,000 ms uninterrupted import limits.

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) delivers committed conversation views through snapshots and resumable updates. This enhancement preserves [the API and live updates ADR](../adrs/adr-005-api-and-live-updates.md), [the persistence ADR](../adrs/adr-004-persistence.md), [bounded populated view reads](enhancement-bound-populated-view-reads.md), and [Browse join proof withdrawal](enhancement-browse-join-proof-withdrawal.md). For stale placements after proof withdrawal, #258 changes repeated stream recovery: hold replay until safe convergence rather than ask for a replacement on every save. Keep independently proved, corrected REST snapshots and previews available.

## What

Opening a conversation or saving a completed AI check updates the affected parts of the list without reloading it. A full load finishes while AI results are being saved. A queued read, or a read that has only just acquired the database, cannot stop the service merely because a save was slow to get scheduled. Actual access loss still clears the list. A read that really holds the database too long can still stop the service.

## Why

On the operator's synthetic fixture at `3a7f5eb`, a live update typically took 6.5 ms of reader CPU with no joined conversations and 70 ms with 100 joins, against a 25 ms limit. `provePlacements` checks every saved explanation candidate. The directory path can repeat that check and recount all three views. Busy full loads also missed their 2 s deadline. The operator reproduced a stop with a 1.2 s main-thread pause and a queued read; the cause of the pauses in the three real stops is unknown.

## User stories

- A reader can open a conversation or receive an AI result without losing their place to a reload.
- A reader can load the list while AI results are saved and keep using the app when scheduling pauses affect the service.
- An operator can tell what held up a timed-out save without seeing names, message text, or secrets.

## Design changes

No new UI. Keep the existing receipt, row, count, group, preview, and access-loss behavior. Real loss still causes the existing list clear and replacement. When proof or repair is pending, use the existing reconciliation behavior and never present unproved updates as live. Reconnecting for pending proof alone does not discard the marker or reload the list. If a foreground save reaches its deadline behind a young reader, it may return the existing temporary storage failure; it does not stop the service or pretend the save committed.

**Operator decision required before approval: #238.** This patch targets the rename-related CPU cost, not channel-exit presentation or keeping rows on screen across a reload. #239 list virtualization is also out of scope. The #238 comment and draft were unavailable from this workspace. Supply the comment for comparison or explicitly accept this split based on #258 and the checked-in code. This draft does not claim the comment was reviewed or that the operator accepted the split.

## Technical changes

### Affected files

- `apps/service/src/{attention-live,view-reads,view-writer,view-rest,view-label-writes}.ts` — scoped admission, counts, group output, bounded proof preparation, and rename regression coverage.
- `packages/conversations/src/{conversations,visibility/browse-routing}.ts` — exact-address and batched proofs; reuse visibility ledger and projection refresh for repair. `packages/views/src/projection.ts` — count deltas and settlement.
- `packages/store/src/{database,view-read-fence}.ts` and service writer composition — transaction-local loss guards, private changed-key log pages, and the exact commit witness. Use existing storage and job tables.
- `apps/service/src/live/{replay,transport,permit}.ts` and `apps/service/src/{database-worker,database-protocol,database-client,boot}.ts` — proof readiness, REST turns, atomic ownership, and timeout disposition. `packages/jobs/src/worker.ts` — handle pre-transaction permit contention without progressing or fatally closing the job worker.
- `apps/service/src/{ai-http,reserved-publication,conversation-http,covered-http}.ts` — classify shared-permit acquisitions. Extend focused unit and existing service integration fixtures; no app changes.

### Changes

#### Access safety first

A dirty projection, preview invalidation, or private read revision is not a list-clear signal. **Whole-list check only** below means that `assertBrowsePlacements` is the current live backstop for the isolated unrelated candidate when that proof runs. It does not wake idle streams, and REST has separate checks. The current behavior column describes the isolated path, not a transaction that happens to contain another withdrawal. Verify each classification in the named test before enabling scoped admission.

| Test | Authority transition | Current event or fence and transaction | Clears today? | Required guard and isolated test |
| --- | --- | --- | --- | --- |
| A1a | Viewer leaves a membership-gated place | Negative `place-access` → `views.fenced` in the accepted membership receipt. | Yes | Preserve the fence. Accept a leave, then deliver a stale grant. |
| A1b | Missed leave or denied private place discovered | Negative `place-access` → `views.fenced` in the committed check/recovery result. | Yes | Test discovery without a socket receipt. |
| A2a | Place type/metadata makes it unreadable without changing its grant | None in the metadata commit. `metadataScope` rejects a removed/unknown place kind; a message witness may still see a visible grant. | No; **whole-list check only** for denied place evidence, not sufficient for message-only proof | Guard place identity, known/removed kind and effective grant together. Test place evidence and message-only joins separately. |
| A2b | Place becomes private but stays authorized | Ordinary metadata in the receipt; no withdrawal. | No, correctly | Test continued permission and readable rename/archive controls. A later denial takes A1b. |
| A3a | Socket channel deletion | Denial and removal in the receipt; either observed loss calls `sourceChanged` and fences. | Yes | Preserve and test the socket delete. |
| A3b | Discovery removes a place without a separate grant event | Deleted-place observer → `views.fenced` in the Common Records commit. | Yes | Test the observer alone and guard the removed flag without it. |
| A4a | Message deleted or access changed with a permission reconciliation or transfer | `view-writer.ts` calls `sourceChanged` when `permissions` change or a transfer includes an accepted delete/access change. | Yes in the reconciliation transaction | Test delete before a move; guard the earlier commit that first loses authority. |
| A4b | Tombstone without transfer or property withdrawal | None in the message commit; `materialAuthority` can treat a tombstone in a visible place as readable. | No; not caught by the whole-list check in this case | Guard deletion and invalidate old text. Test a joined survivor with another available member and a tombstone-only recovery. |
| A4c | Message evidence row removed, moved to a denied place, or moved to a different source without an observed withdrawal | None in the mutation commit. `currentMessage` or its scope/grant test denies the witness. | No; **whole-list check only** | Guard presence, source/place and material authority; test each transition with an unrelated subsequent update. |
| A4d | Original becomes missing on fetch/import without a material or grant denial | None in the missing-original commit; the message proof query does not read `originalMissing`. | No; not caught by the whole-list check in this case | Guard original availability. Prove corrected loads and previews omit old text. |
| A5a | Readable edit or normalized wording repair | Ordinary record/body change and preview invalidation in the edit/repair commit. Version change alone is not denial. | No, correctly | Test fresh text and no stale replay, without fencing an authorized edit. |
| A5b | Edit revokes support | An unexempted `property.changed` withdrawal fences in the material transaction; the silent variant has no event and `readMaterialEvidence` denies a message witness. | Yes for observed withdrawal; no for silent denial, where it is **whole-list check only** | Test each variant. Guard material accessibility and source gates in the first loss commit. |
| A6a | Sign-out, active source replaced, or viewer/workspace changed through setup | SourceWriter binding callback → `sourceChanged` and `views.fenced` in the connection mutation. | Yes | Test disconnect, replacement and identity change; never reuse old counts. |
| A6b | Revoked, expired or denied credential | `source-health-changed` and `onPermissionLost` drive binding reconciliation; `changes.permissions` fences on loss of binding. | Yes on the observed path | Test socket revocation and credential failure without a socket. Guard access issue and binding independently. |
| A6c | Slack access hold written | Gate-closing source-health reset in the gate transaction; `browseGateOpen` rejects held state. | Yes for the resnapshot transition | Test hold and reopen before replay; durable fence wins. |
| A6d | Gate confirmation expires without a write | None at expiry. `slackAccessAt` checks wall and monotonic time on read. | No at expiry; not a placement-proof check | Schedule a wake at the existing expiry and check same-head heartbeats. Fence an intervening closed interval before reopening publishes. Test idle expiry, clock disagreement and reopen before a delayed wake. |
| A7a | Retention/history removes an original or revokes a grant | A `retention_policy` response alone is not a withdrawal. A committed grant denial uses A1b; missing original alone uses A4d. | Yes for negative grant; no for missing-original variant | Test both commits. A setting change that removes nothing and log pruning are controls; old markers expire normally. |
| A7b | Serving prefix drops authority without permission reconciliation | Prefix handoff and private revision protect REST, not active streams. | No; **whole-list check only** for a surviving denied witness, not for a removed proof no longer scanned | Guard changed explanation/member cohorts and coverage. Test dropped member, removed explanation and authority-preserving publish separately. |
| A8a | Join or cut withdrawal with an unexempted property withdrawal | Internal `proof-revised` or `grouping-support-changed`; the unexempted `property.changed` withdrawal drives `views.fenced` in its commit. | Yes at that commit | Fence at the earlier loss commit if property withdrawal follows later. Test a still-readable surviving row. |
| A8b | Grouping evidence removed or moved out of scope without observed property withdrawal | None in evidence commit. Full proof checks source/viewer/place scope; missing fact fails scope. | No; **whole-list check only** | Guard presence and scope. Test deletion, viewer mismatch and denied-place scope on an off-view candidate. |
| A8c | Structural proof is withdrawn while old evidence remains readable and no property withdrawal is emitted | Internal proof revision can precede serving publication. Whole-list proof permits readable historic facts; version changes alone do not invalidate it. | No; not caught merely by a non-current version | Guard actual removal of structural proof, not readable supersession. Test explicit withdrawal, surviving independent witness, and readable supersession against the replay oracle. |
| A8d | Readable structural transfer versus independent access loss | `views.topology` can exempt exact witnessed withdrawal positions. An independent access fence wins. | No for readable transfer; yes for independent fenced loss | Keep the structural case; rerun with quiet epoch/grant loss. No transfer may exempt the authority fence. |
| A9a | Observed bound-viewer or `local` account denial | Negative `account-access` observer fences in the grant write. | Yes | Test both grant scopes through the owner. |
| A9b | Quiet account removal/denial or permit epoch change with unchanged visibility | None in the mutation commit. `metadataScope` checks the account/grant; full proof checks `participant-account-access:` epoch. | No; **whole-list check only** for unrelated join dependencies | Guard presence, both grant scopes, binding access and epoch. Test raw removal, denial and epoch-only separately. |
| A9c | Observed topic, participant-name or personal reference label withdrawal | Topic access/withdrawal or applicable `property.changed` withdrawal calls `sourceChanged` in the owner transaction. | Yes | Test each; ordinary visible renames do not clear. |
| A9d | Effective generated or attention value loses support | Unexempted row withdrawal or attention-policy resnapshot fences in its commit. Silent support-edge changes have no such event; the join check is not a general property validator. | Yes for logged withdrawal; no for silent support loss | Guard effective support and material loss. Test silent loss and a safe AI replacement with current support. |
| A10a | Quiet grant/material denial at the same head, or with an ordinary event | No loss event in the raw-fixture commit. REST revision changes; the full SSE proof may detect the unrelated denial on the next relevant batch. | No immediate clear; **whole-list check only** on that SSE path | Test quiet author/grant denial both with and without another event. The bypass fixture must prove mismatch handling, not rely on a fabricated fence. |
| A10b | Coverage regresses or explanation cannot be proved | Coverage fences REST; malformed, empty-bundle, or oversized explanation can fail the full candidate proof on a later relevant batch. No durable withdrawal by itself. | No immediate clear; **whole-list check only** for unrelated invalid candidates that check encounters | Guard coverage and changed proof integrity. Test each fault; no partial certificate or ordinary bytes. |

**Writer guards.** Use transactional TEMP guards on the writer connection. Inspect OLD/NEW authority inputs and operation semantics, not the job name. Cover binding and health, grants and material epochs, originals, grouping/effective support, and published cohorts and coverage. Compare the inventory to the existing SQL read-fence inputs and additional reads in `materialAuthority`, `metadataScope`, and row/reference visibility. Require a guard test or documented non-authority classification per input. Unread/ordinal changes, permitted wording, and a replacement result with current authorized support are not authority loss. Unknown authority, an unclassified dependency transition, and real loss are sticky within the transaction. Consume loss after the last authority-mutating hook; write one `views.fenced` covering all built-ins in the first observable commit, with existing rebuild effects and precise withdrawal notices. Rollback publishes neither proof nor a fence. A subsequent gain or topology event cannot cancel a loss in unread history.

**Exact commit witness.** Under the existing writer permit, seal private scalar metadata after SQLite commit and before release: database identity, head, private revision, serving publication/readiness basis, proof generation, and count validity. The reader checks it against SQLite, binding, gate and coverage before admitting bytes. A gap at the start of a later write invalidates the old witness; an ordinary event cannot bless the gap. Recheck at stream wakes and same-head heartbeats, including access-gate expiry. Unsupported out-of-owner writes cannot promise a same-commit wake; their next check must fail closed. Synthetic bypass hooks may wake the check without writing a fictional event.

#### Bound changed-key catch-up without restarting on every save

Collect at most **128 distinct candidate addresses per page**, not per whole transaction. Ordinary small updates use a single bounded set. Spill additional changed proof keys into compact, private pages in the existing change log in the same commit, with a terminal commit descriptor; pages do not carry content, grants, or response frames. Publish a complete committed span in the witness. Generate the pages from a transaction-local deduplicated key set, touching only changed proof-bearing keys; do not traverse a large component or scan unrelated stored rows. After each page keep checking for loss. A proven non-loss overflow writes no authority fence. Private pages are consumed before ordinary replay; they neither advance the client marker by themselves nor count as emitted frames. Keep existing log retention, hard replay limits and byte bounds; missing pages or an unsealed span cannot validate proof. Do not add private log rows to every normal save if the existing witness and scoped path suffice.

For a stream with a proved baseline, keep a proof cursor independent of the client's last acknowledged marker. Per turn, import complete sealed spans and process bounded pages. Deduplicate by address at its newest committed proof revision; retain verified work for unchanged addresses across later non-loss commits. Re-queue a changed address, and only that address, when it is touched again. Check it against the current committed scope, not a prior body or grant. Count and membership deltas are tied to those same spans; never publish a partially caught-up summary. A real loss cancels carried authority and fences immediately, including loss after the first page of an oversized save. An unclassified commit or missing continuity cannot carry proof. Final ordinary admission still requires exact head, revision and complete proofs/deltas at that head; nothing relaxes the final byte fence.

This lets back-to-back history pages make forward progress instead of restarting an all-row proof. Coalesce repeated keys, continue with the remaining pages, and preserve the original replay marker while pending. The supported import must not require a quiet interval as long as a complete first proof. CI must inject three multi-page saves, including a repeated key, between verification turns and prove `caught-up` from the original marker within two proof turns **after the final pending page and view settlement**, with no list fence, snapshot request, or reread of unchanged verified keys. Also prove work advances before the last save lands. On the 12-place import fixture, record pending-to-live lag at publication, and require replay within **2 s of the first settled head that fits the existing replay bounds**, without waiting for the entire import to finish. This is a release gate, not a promise of arbitrary throughput: if work arrives faster than bounded turns can drain it, or history expires, keep existing holdback, same-marker reconnect or genuine replay-gap recovery. Do not hide starvation by resetting the proof cursor on reconnect within the same service. If normal backfill exceeds this gate, return to review rather than accept a whole-import stall.

#### First proof and corrected loads

Start each process without a baseline. A full snapshot can seed one by proving all published explanation candidates, including off-view rows, and visible memberships/counts of all three built-ins. A valid resume without an admitted full load uses a coalesced proof-only continuation through the existing FIFO, not a 25 ms SSE batch. Prep uses bounded committed turns without row encoding; admit against the exact fence. For a normal cold attempt, keep the 2 s work deadline and existing restart allowance. On expiry end the connection for same-marker backoff, not `snapshot-required` for cold proof. Durable loss fences and hard replay bounds always take precedence. Once established, only a sealed compatible mutation and proved changed keys may extend the baseline. The page continuation above preserves existing proof; it does not certify an unproved cold store.

For a withdrawn join, clear once on loss and keep the existing exact corrected REST response when its cohorts can be proved. It does not certify stale underlying placement. Deduplicate repair durably for the serving publication via the existing job/log path. Use `conversations.refresh`; if the bounded resolver finds an uncovered denied dependency, the writer revalidates it by key and records the matching withdrawal via the existing visibility ledger before refresh. Do not write reader-computed rows or grant authority. Mark repair pending durably before admitting a corrected snapshot and recheck its fence. Hold stale-dependent replay, including follow-up from corrected markers, until canonical placement and views settle. Ordinary saves in that interval issue neither a new repair nor a new snapshot request. Emit one durable convergence fence at settlement; a corrected-marker client may take **one additional** replacement, and the canonical replacement must seed proof before admission. This works across restart without a new marker format. A new loss or genuine history gap is separate. If safe repair cannot converge, remain held back and report it; do not loop replacement requests or admit stale text.

#### Work for one ordinary batch

Collect distinct changed subjects, required move anchors, group/heading inputs and transfer witnesses from the bounded log range. Recheck exact-address placement, field/reference and row visibility, group basis, topology witnesses and destination, and socket state inside the committed scope. Share proofs between row, group and directory paths. A withdrawal or unproved dependency wins before ordinary bytes. Logical reader work is **O(L + R + E + H + G + B)**, plus indexed lookup costs: log rows `L`, changed refs/anchors `R`, their message/evidence/reference inputs `E`, changed headings `H`, IDs/occurrences actually required in emitted group replacements `G`, and encoded bytes `B`. No authority term scans all conversations, joins or directory members on ordinary updates.

**Counts.** Seed total/unread scalars per built-in from authorized membership. Apply committed old/new membership and unread deltas once per distinct item/view. Pure moves and repeated occurrences do not change counts. Read definitions and counts under the exact witness; never publish counts from dirty or unproved membership. Keep the full recount as oracle, and count corrected cohorts independently during safe REST recovery.

**Groups.** Remove the directory call from `projectGroups`. Use affected refs and `view_group_member_order`; prove changed refs, heading sources and required ordering anchors. Keep the existing complete replacement records and final order. With a certified basis, read unaffected occurrences only to emit the replacement, not to repeat row or evidence lookup. A field-only change with unchanged grouping emits no group frame. Use one bounded linear encode pass and validate any specialized encoder against the released schema and existing decoder. Do not send partial groups or relax output bounds.

At 5,000 conversations with 1,000 joins, move one AI-result row between two single-valued buckets of roughly 2,500 rows each. The replacement carries 5,000 IDs, about 0.4 MB of compact item-ref JSON plus metadata, against the existing 4 MiB bound. Also exercise overlapping large reference buckets. Budget at most 5 ms for group query, validation and encoding within a batch strictly under 15 ms CPU, with no snapshot request. These are unmeasured design budgets. Measure each stage on the operator's Mac and return to review if either realistic case misses. Global regrouping or genuinely oversized output retains existing recovery.

#### Full loads during saving

The current 12 ms preparation turns can restart twice on head/private-revision changes; busy successful loads took 85–119 turns rather than roughly 58. Keep exact database identity, head/revision, gate, coverage, publication, readiness/import and grouping-date checks, plus socket and deadline at final admission. Discard staged bytes after conflict. Never pin WAL state across turns or send partial JSON.

| Option | Load effect | Save effect |
| --- | --- | --- |
| Reserve consecutive read turns | Reduces intervening commits but serializes a large read around other work. | A save can wait through several turns and yields. Reject. |
| Do less work in fewer, fuller turns | Reuse certified warm proof and counts; batch cold authority, lead and reference reads, deduplicate place/material reads within the attempt and batch encoding. Target 16 ms CPU in full-snapshot preparation only; keep the 12 ms target in final submission and other routes. | A save can contend after each release. It waits through at most one slightly fuller turn rather than a reserved run. |

Choose the latter. Bound each SQL step and encode fragment. Keep actual event-loop yields and all existing hard budgets. Count first proof within the cold load's 2 s deadline, not as invisible warmup.

#### Writer cost and regression gates

The added save-side work is **O(M + K + D)**, plus indexed lookup cost: `M` guarded row mutations, `K` distinct changed proof keys and their page encoding, `D` actual membership/unread deltas, plus constant-size witness publication. No save re-proves every joined row, reads unchanged proof pages, recounts the directory, or reconstructs a component to obtain the witness. Guard checks stay constant per affected row after a cap or loss. Measure full hold from permit acquisition through SQLite commit and witness publication, not just the transaction callback.

Keep the **250 ms** hold gate for tagged rebuild turns and **45,000 ms** for the uninterrupted 12-place import. These were historical gates; on the current checkout the relevant tests log the samples rather than asserting these thresholds. Use the existing CI samples as explicit #258 release checks: `apps/service/src/sources/source-prefix-rebuild.int.test.ts` (`bounds every prefix rebuild turn while Browse and Settings respond` and `stops on SIGTERM and resumes the committed rebuild step`, including the resumed `maxWriterHoldMs`) and `apps/service/src/sources/source-history-import.int.test.ts` (`imports both bodies and evidence through the common writer`, the `12-place uninterrupted import` sample). Check tagged rebuild holds and import elapsed time, not the test runner timeout or standalone view reconciliation. Do not raise any suite timeout or add a separate long import run.

For matched baseline/candidate runs on the same operator Mac with the same synthetic seed and write schedule, return to review if p95 ordinary save **writer CPU, permit hold, or total wall time** rises by more than the larger of **10% or 1 ms** for any corresponding series. Use the same 20 first-attempt samples per workload and report the series separately; also report writer wait so delay is not moved out of the hold measurement. Any miss of the rebuild or import absolute gate goes to review regardless of baseline. CI work-count tests compare ordinary saves and equivalent import pages in independently padded stores and check both ends of a multi-page commit. Count guard invocations, rows examined, emitted keys and count deltas; identical changed inputs require identical guard work. Doubling independent changed inputs may scale work with those inputs, never with total conversations or joins.

#### Permit turn-taking and deadline disposition

Atomic state distinguishes free, reader-owned and writer-owned from queue intent. A preferred queued reader gets **10 ms wall-clock grace** when a writer contends for a free gate. After grace the writer may acquire by CAS only if free, preserving reader preference and queued intent for the next release. Do not restart grace per wake. Publish the writer request sequence and grace cutoff so an awake reader cannot claim a preferred turn arbitrarily late while that writer is descheduled; after cutoff prioritize the writer, not a stale reader reservation. Keep HTTP FIFO, reader deadlines, and fresh grace on the next writer request. A runnable reader within a grace window gets a turn under continuous saves, and a waiting writer has priority after a read. A scheduler pause by itself confers no ownership.

Acquisition is the only transition into ownership. Publish owner class, acquisition sequence and monotonic start as one coherent observation. Cancel clears only matching wait intent; release matches class/sequence and runs in `finally`. At the writer's original **1 s** deadline, linearize the decision against that observation, with no new wait:

| Observation at the decision | Outcome |
| --- | --- |
| Same read still owns the gate and has continuously held it for **at least 1 s** | Fatal `writer_gate_timeout`: latch before opening SQLite and use the existing stop path. Do not add separate queued intervals or earlier owners' hold time. |
| Same read owns the gate but held it for **less than 1 s** | End this save attempt as **retryable permit contention**, not fatal. Do not wait out the read's remaining time, steal its permit, or reset the save's clock. |
| Free, or only a queued read, and the writer's deadline has elapsed | End the expired attempt as contention without entering SQLite or stopping. A runnable writer in the original queued-stall case should have acquired after grace, before the deadline. |

A timeout/release or cancel/acquire race has one ordered outcome; revalidate the sequence at the decision, and never infer a long hold from an unmatched timestamp. If an observation cannot establish a continuous hold, use nonfatal contention. Keep at most one owner even in injected scheduling races. The contention result originates before any transaction begins. Foreground callers use the existing retryable storage response and receipt/idempotency rules; do not silently retry the whole request. If an earlier phase already committed, preserve its receipt and replay only the safe remaining phase. Jobs distinguish this typed error from a fatal gate timeout and ordinary handler failure: defer claim/bookkeeping through normal scheduling, and defer or expire a blocked publication under its existing lease/deadline. Do not rerun external work to retry an unstarted bookkeeping transaction, spin, or send the typed contention into a fatal Jobs branch after retries. A later scheduled attempt is a new attempt under existing request/job policy, not an extension of the expired wait.

#### Observability and privacy

The fatal `writer_gate_timeout`, nonfatal `writer_gate_contention`, and rate-limited bypass diagnostics use fixed codes and numeric/enum data only. Allow `code`, `writerWaitMs`, `readerState` (`held`, `queued-only`, `none`), `readerKind`, `heldMs`, `queuedMs`, `mainLoopGapMs`, `mainLoopSampleAgeMs`, `mainGcMs`, `mainGcCoverage` (`complete`, `partial`, `unavailable`), `rssBytes`, `mainHeapUsedBytes`, `memorySampleAgeMs`. Use the matching ownership sequence; held wins over a queued successor. Record loop-gap estimate from a monotonic unref'd heartbeat, GC durations from a bounded buffer, and numeric memory samples with age. Use `null`/`unknown` where measurements are unavailable; do not wait for callbacks or read SQLite to stop. Queued-only and short-held diagnostics are not fatal.

Require a fixed kind for every production acquisition: `stream`, `snapshot`, `directory`, `preview`, `emoji`, `browse-proof`; `ai-read`, `ai-check-estimate`, `ai-waiting-count`, `ai-incomplete-checks`; and `conversation-reserved-response` or `covered-reserved-response` for the two reservation callers. No URL, source/item identifier, arbitrary exception string, name, text, or token in the payload.

#### Verification and release gates

| Gate | Test and where it runs |
| --- | --- |
| Open and AI completion each **under 10 ms** and no `snapshot-required` with 0, 100 and 300 joins | **Operator, Apple silicon:** 1,300 conversations/7,800 messages, same target/support footprint, 20 first-attempt updates per kind and join level. Use actual reader thread CPU through `caught-up`, including encoding and group/directory work. Report maximum and typical; every sample must pass. No model calls. Run cold/recovery separately. |
| Checked conversations and messages do not scale with padding; added writer checks do not scan unrelated rows | **CI static/unit:** 100 vs 1,000 joins at fixed total, and 1,000 vs 5,000 conversations at fixed join count, including 5,000/1,000. Hold changed refs, support, range and output fixed for both update types. Count actual candidate/member/message/evidence reads and guard work as specified above, including equivalent import pages and the after-first-page denial control. Assert correct counts/groups, ordinary frames and `caught-up` without snapshot recovery. |
| Back-to-back oversized saves make progress | **CI, existing service fixture with barriers:** at least three saves of more than 128 distinct proof keys each, including a repeated key and a later page arriving mid-proof. Assert forward progress before the last save, no lost updates, no reread of untouched verified keys, exact counts, and same-marker `caught-up` within the specified final two turns. In the companion loss case, fence immediately instead. Apply the elapsed catch-up gate to the existing 12-place fixture; no sleep-driven load generator in CI. |
| Access loss clears the list and forbidden text never returns | **CI unit and existing integration fixtures:** isolate A1a–A10b and each named variant. Assert the committing signal, active and old-marker recovery, final REST race, current counts/groups, no stale sentinel data, rollback and loss-then-gain. These tests must confirm the access inventory before switching on scoped admission. |
| Large groups at design size stay within budget | **Operator:** both large-bucket cases at 5,000/1,000, report query/validation/encoding and total CPU, output bytes and snapshot count. Require the group and <15 ms batch gates. **CI static/unit:** compare exact released records/order and verify no authority, property or field read per unchanged output occurrence. |
| Cold restart and corrected recovery do not loop reloads | **CI service integration:** use at least 100 joins. Resume an acknowledged marker after restart and inject saves during first proof; require zero replacements. Withdraw a join, serve exact corrected REST before settlement, save at least three ordinary results, and restart during repair. Require at most one convergence replacement after the initial clear and then ordinary replay. Use barriers. |
| **20/20** first full loads within **2 s** during 16 results/min at 100 joins | **Operator:** real paced model-free saves every 3.75 s with normal reconciliation; vary phases including near-save and cold. Require complete usable 200, exact groups/directory and marker, no outer retries. Record wall time, turns, restarts and writer metrics. **CI:** injected head/revision changes and cancellation, not a timed 20-load loop. |
| First proof and cold load at **5,000/1,000** within **2 s** | **Operator:** five fresh-process full All loads quiet and five paced; each first load must deliver a complete 200 and seed proof, without earlier reads or warmup. Separately resume a valid marker in a cold process and reach `caught-up` in 2 s without a snapshot. Report proof and response time separately; a safe catching-up response is not a pass. |
| Existing rebuild and import performance and baseline save-side tolerance | **CI:** evaluate the named rebuild/12-place import samples against 250 ms and 45,000 ms. **Operator:** matched baseline/candidate p95 CPU, hold and total wall series meet the save-side regression rule. Reuse existing integration workload; no higher runner timeouts. |
| Queued 1.2 s pause survives; genuinely long hold stops; short hold at deadline does not | **CI static/unit** real worker threads in `live/permit.test.ts`: use Atomics barriers for queued/held state and block main for 1.2 s in each case. Require bypass before the deadline for queue-only and latch/no SQLite entry for long hold. Separately deschedule the writer, offer a queued read close to the deadline and race the resumed writer: check the production grace cutoff prevents a late claim on a still-live writer request. Also arrange a real young read owner at deadline by pausing the writer after its wait clock starts but before it publishes its request (or by suspending the decision at the fixture's acquire barrier). Require an age clearly below 1 s when the writer resumes, typed nonfatal contention, no SQLite entry for that attempt, and a healthy subsequent write. Base ordering on monotonic timestamps and barriers, not an exact 1 ms sleep. Assert FIFO, continuous progress and matching-sequence cancel/release races; keep total fixture time to a few seconds. |
| Foreground and jobs handle nonfatal expiry; exact timeout payload and unchanged limits | **CI static/unit:** dispatch the typed contention through action and Jobs claim, publication and finalization paths; no duplicate external work, false receipt, incidental fatal worker branch, or deadline extension. Check diagnostic allowlist for each kind, short/long held and queued-only outcomes, age/GC coverage and forbidden sentinels. Pin the 25 ms, 1 s and 2 s limits. |

Use made-up data, throwaway directories, random ports, memory test credentials, and no model calls. Never touch the owner's installed app, `com.accomplice.service.installed`, `~/Library/Application Support/Accomplice*`, `~/Library/Logs/Accomplice`, `~/accomplice-app`, `~/accomplice-installed`, port 43127, the real Keychain, or login items. Stay in the service and its packages. Run integration only in CI and reuse existing shard budgets. Report which `pnpm verify` groups ran and why any did not. This authoring revision did not change code, run a suite, or measure performance.

## Task list

*Planning output only. These tasks do not authorize implementation.*

- [ ] **Story: Fence authority losses before narrowing admission**
  - [ ] **Task: Close writer-side access gaps**
    - **Description**: Add OLD/NEW authority guards, complete the dependency inventory and finalize loss in the first observable commit.
    - **Acceptance criteria**:
      - [ ] The A variants prove list clearance, exact recovery, and no stale disclosure before scoped admission is enabled.
      - [ ] After-page loss, rollback, silent authority change and true non-loss have distinct tests.
    - **Dependencies**: None
  - [ ] **Task: Seal commits and carry bounded proof pages**
    - **Description**: Seal exact witnesses, journal private overflow pages, and preserve unchanged proof across back-to-back non-loss commits without advancing the client marker early.
    - **Acceptance criteria**:
      - [ ] Repeated oversized saves make progress and catch up from the original marker under the stated turn and import gates.
      - [ ] Save-side counting tests show no scan of unrelated rows; a late denial still fences before ordinary bytes.
    - **Dependencies**: Task: Close writer-side access gaps
  - [ ] **Task: Prepare cold proof and converge corrected projections**
    - **Description**: Coalesce first-proof turns and deduplicate canonical repair through existing writer refresh; hold stale-dependent replay through one convergence fence.
    - **Acceptance criteria**:
      - [ ] A valid cold resume takes no replacement; corrected REST remains safe and the reset bound holds through saves and restart.
    - **Dependencies**: Task: Seal commits and carry bounded proof pages
- [ ] **Story: Keep live updates and full loads within budget**
  - [ ] **Task: Prove affected rows and certify counts**
    - **Description**: Prove keyed changes and transfer witnesses and apply actual total/unread membership deltas to the authorized summary.
    - **Acceptance criteria**:
      - [ ] Padded stores have equal checked work for equal ordinary updates, exact directory counts, and no snapshot request.
    - **Dependencies**: Task: Seal commits and carry bounded proof pages
  - [ ] **Task: Encode scoped group replacements**
    - **Description**: Use indexed affected occurrences and one bounded encode pass under the existing wire contract.
    - **Acceptance criteria**:
      - [ ] Correct records/order match the oracle; both large-group operator cases meet their budgets without a reload.
    - **Dependencies**: Task: Prove affected rows and certify counts
  - [ ] **Task: Pack full-load preparation**
    - **Description**: Batch cold authority and row reads, reuse authorized warm summaries, and preserve final fence, cancellation and submission checks.
    - **Acceptance criteria**:
      - [ ] Cold/design-size and paced-load gates pass; conflicting commits discard staged bytes.
    - **Dependencies**: Task: Prove affected rows and certify counts; Task: Prepare cold proof and converge corrected projections
- [ ] **Story: Save safely when either thread is delayed**
  - [ ] **Task: Separate ownership from queued intent and age the holder**
    - **Description**: Add bounded grace, free-gate CAS and coherent ownership age. Split a fatal long hold from a nonfatal expired save behind a young reader.
    - **Acceptance criteria**:
      - [ ] Real-thread tests cover queued stall, long hold, a descheduled writer with a young holder, fairness and deadline/cancel races without overlapping work or raised limits.
    - **Dependencies**: None
  - [ ] **Task: Route retryable contention and type diagnostics**
    - **Description**: Handle the new pre-transaction result in foreground and Jobs paths and tag every production reader. Pass only bounded scalar diagnostics to boot.
    - **Acceptance criteria**:
      - [ ] Expired attempts do not enter SQLite, duplicate external work or stop the service unless a continuous long hold is proved. Fatal and nonfatal diagnostics meet the allowlist.
    - **Dependencies**: Task: Separate ownership from queued intent and age the holder
- [ ] **Story: Verify scale, contention and existing write limits**
  - [ ] **Task: Record matched performance and CI evidence**
    - **Description**: Run the acceptance measurements, evaluate samples from the named CI cases, and update the agent decision notes and code map with the settled guard, proof and permit changes.
    - **Acceptance criteria**:
      - [ ] Observed results meet the live, load, import, rebuild, and relative save-time gates; report verification groups not run and why. Return any missed gate to review without increasing budgets.
    - **Dependencies**: Task: Encode scoped group replacements; Task: Pack full-load preparation; Task: Route retryable contention and type diagnostics
