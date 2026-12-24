---
date: 2026-12-24
status: accepted
superseded_by: null
---
# Preview freshness and placement order

**Decision:** Separate preview display identity from read freshness, and use distinct view order for the order within an admitted group.

**Rationale:**
- The preview finalizer proves former and current item coverage before writing any hard marker. A private marker identifies an already-recorded invalidation position; it does not dirty the view or satisfy coverage on its own. Replay attaches the flag to that event only after the existing visibility and fence checks.
- Pair repairs are not additions. A new pair can refresh softly only with a same-transaction source birth and no pre-existing later occurrence. Actual edits, tombstones and body removals still purge, including when a later ordinary event coalesces in the same replay batch.
- The Mac applies hard item and global barriers immediately. A soft invalidation can retain the displayed document but can no longer authorize actions against that read. Scroll anchors contain only opaque identities and geometry, not old rows or text.
- Item refs, broad group inputs, and target headings occupy separate key spaces in the
  existing dirty queue. The input revision can advance twice for one item; it isn't a
  dirty-ref count. Calendar, settings, topic, and access changes retain their broad
  proof or fence. Within-bucket moves don't replace group membership.
- Capture the authorized heading at the place or participant name owner, then compare
  after the transaction's derived writes. Log stable group IDs, never names. An
  unchanged name queues nothing. A readable rename can replace one group using one
  current heading witness. If a heading becomes known or empty, include refs that
  actually change bucket as well.
- Place metadata can change the exact versions supporting Places without changing the
  authorized IDs. Keep reproof, property clocks, and value observers, but skip the
  Places change-log notice in this case. Access changes and withdrawals aren't quiet.
  Pure metadata doesn't reflow the neighborhood or advance the structural row clock;
  generated work still uses the place's own version and is queued.

**Constraints:** Replay may reuse committed group membership only for a scoped, contiguous
range at a settled projection. Capture and send share the publication permit. A date grouping
must still match its writer calendar day and zone, and reference headings require current
authorized names. Broad invalidations and the paced REST path still re-derive groups.
Same-view recovery keeps opaque selection intent; only a fresh item read can re-admit an
off-view preview, and only a previously opened Catch up item gains a local occurrence.

**Rejected:** Treating every pair insert as append, pulsing the global preview notice
for an item already covered in the same commit, letting retained display text confer
action authority, and using the input revision delta as a count of distinct refs.

## Round 2 verification for #213

- The AI-off fixture checks both page orders for 107 conversations in flat All, an edit
  that changes its position, and a readable tombstone that keeps structural count and
  original time. Rule-write fixtures count reverse keys, material clocks, support,
  provenance, values and change-log writes for appends and prepends at 160 and 1,500
  members, separating repeated and new author refs. These are rule-publication counts,
  not counts of changes to the formation ledger or projected member ordinals. The counts
  match at 24 row writes with an existing author and 40 with a new author, in both directions.
- The 100/1,000-row writer/replay fixtures confirm one batched property input on a birth
  and a finite bucket transfer, and no such input for the in-bucket reorder. They check
  replacement groups against full derivation. A local thread-CPU sample under the same
  permit, including frame encoding, was 4.3/9.7 ms for birth, 4.1/9.5 ms for transfer,
  and 3.7/3.0 ms for reorder (100/1,000). A second sample under concurrent test load
  measured 7.5/19.7, 6.3/19.9, and 4.2/3.7 ms respectively. These are seeded samples, not a
  matched import, writer-hold, full sweep, browser, or network comparison.
- The fill fixture parks after four rows, saves a grouping while the fill is pending,
  reads a separate flat subscription, REST and directory, then forces a lease expiry
  inside the next write. The cursor rolls back with the values and the job resumes.
- `pnpm verify` did not reach any verification group. With the pinned pnpm on PATH,
  dependency setup couldn't open the store-operation lock under the sandbox. Providing
  a writable runtime directory let setup begin but the private install stalled; it was
  canceled. Static-unit, browser, integration and native-mac were not run by this
  command; packaging was not selected. The direct browser fixture built but Chromium
  couldn't register its Mach service, so no browser assertions ran.
- Do not treat these samples as full acceptance of #213. The matched mixed/long-store
  processor, save and open comparisons and the browser/coverage matrix still need a
  runnable host.

## Round 3 verification for #213

- Focused checks passed: service writer/replay (21), Views projection (4),
  Conversations (82), Sources record writer (22), and Properties integration (18).
  Type checks for the changed projects and lint for the changed TypeScript files passed.
- The 100- and 1,000-row fixtures commit two changes to one ref before one reconcile,
  both for reordering and for crossing a date bucket. The reorder has no group frame;
  the transfer rechecks one property input. A calendar refresh still takes full proof.
- The 1,000-row Places and Participants fixtures check an unchanged owner name, a
  real rename, and target denial. Each rename sends only its changed group, with one
  current group value witness. Denial rejects replay across the rename without
  sending the heading. The replacement records match full derivation.
- Local under-permit replay, including encoding, sampled 2.6/8.9 ms for the two-commit
  transfer and 1.0/1.0 ms for the two-commit reorder at 100/1,000 rows. The first
  Places rename sample hit 25 ms with per-item proof refresh notices. After removing
  those notices for unchanged authorized Places values, the 1,000-row Places and
  Participants rename samples took 18.7 and 18.5 ms. These aren't matched-host import,
  save, or open measurements.
- The opted-in 1,000-row fill (`ACCOMPLICE_MEASURE_FILL=1` in the service
  writer fixture) admitted the mid-fill REST and directory reads, recovered the expired
  lease, and finished all rows. It did **not** meet the live performance premise:
  69 sampled batches requested snapshots under the 25 ms guard. The fixture used
  199.2 seconds of thread CPU from initial settlement through completion, including
  5.4 seconds of sampled replay CPU. It recorded 223.1 seconds of aggregate writer
  hold across 4,521 transactions and a 2.32-second maximum. These writer figures
  include initial settlement, the mid-fill save and arrival, reconcile, and lease
  recovery; they are not isolated fill-turn timings. Do not treat this as acceptance
  of #213 or add more machinery without reviewing the failed performance premise.
- `pnpm verify` couldn't start a group. The default pnpm shim failed with
  `ENOEXEC`. The pinned native pnpm and Node reached the private frozen install,
  which couldn't resolve registry DNS; an offline install confirmed a missing
  `avvio` tarball. Static-unit, browser, integration, and native-mac are unverified
  through the launcher. The direct Mac browser fixture built, but Chromium's Mach
  service registration was denied; all 49 browser tests were skipped.

## Host pause follow-up for #213

- Ordinary distinct reconciliation now removes the complete dirty set before
  inserting current members by binary search. The 100- and 1,000-row fixtures
  check entry, departure, adjacent moves and unread flags against a full rebuild,
  and bound owner row reads by the number of dirty refs and binary-search probes.
  The fill stays at four addresses per turn, and replay still uses the 25 ms guard.
- The opt-in fill measurement starts after the grouping save and mid-fill arrival
  settle. It reports thread CPU separately for fill handlers, view reconcile
  handlers and replay under the permit; total writer hold also includes unrelated
  writes. It checks both streams at settled heads, reports the view, log range,
  and budget versus other replay rejection for every snapshot, and requires zero.
- The local 1,000-row run filled every row and recovered the lost lease, but failed
  the zero-snapshot assertion: grouped All requested 10 snapshots in 250 samples;
  the unrelated flat Catch up requested none in 250 samples. All ten were
  `not-replayable` from the 25 ms budget check, not an unsafe proof. Thread CPU
  after the grouping and arrival settled was 90.31 s: fill handlers used 6.45 s
  (45.27 ms max), reconcile handlers 78.05 s (457.38 ms max), and replay 4.71 s
  (26.11 ms max). Across 2,497 transactions the writer was held for 85.17 s
  total and at most 504.48 ms. This is not a like-for-like comparison with the
  round 3 figures because the sampling window and cadence changed. The sandbox
  result and the operator's built-service experiment differ; do not treat the
  live performance premise as verified. No further tuning or budget changes.
- The paused candidate's Attention unit failures came from the synthetic author
  lookup naming participant targets without granting them property evidence.
  The fixture now grants just those targets so eager Participants publication
  uses the existing access checks; no production authorization changed.
  The full Attention unit suite passed (196 tests), as did Views unit (16),
  service replay unit (13), and the default 12-row fill case. Type checks
  for all three projects and formatting checks for the changed code passed.
- The operator's separate built-service profile on 1,052 stored conversations
  filled 100 rows in 45.5 s before the insertion change and 424 in 50.4 s after,
  using 48 s and 39 s of processor time respectively. The operator saw no
  sweep-driven reloads in flat All, Places, or Message count. Those numbers are
  the operator's experiment, not a rerun or a matched import/save/open comparison.
- Full verification remains with Autocatalyst on the host. The sandbox's
  `pnpm verify` reached static-unit setup, but its private dependency install
  could not resolve registry DNS and was stopped. It ran no checks; browser,
  integration, and native-mac checks were not run. The operator owns the Chromium reading
  and interaction cases, and the matched mixed, 1,500-message, and roughly
  1,000-conversation import/save/open and replay-headroom comparisons.

## Host acceptance for #213

Measured by the operator on `02fc678` against `ea8b021`, with invented data and AI off, on the
same Mac. These results replace the open questions in the rounds above.

| Processor time unless noted | Before | After |
| --- | --- | --- |
| Import, 614 mixed messages, 60 s after the last change | 32.0 s | 33.8 s |
| Import, 1,714 messages with one 1,495-message conversation | 105.4 s | 84.9 s |
| Import, 3,334 messages in 1,051 conversations | 195.4 s | 186.6 s |
| Save, mixed store, ungrouped | 181 ms (no dates) | 177 ms |
| Save, mixed store, grouped by Places | 1,096 ms | 229 ms |
| Save, 1,051 rows, grouped by Places | 4,019 ms | 361 ms |
| List updated after a save, 1,051 rows, grouped (elapsed) | 4,076 ms | 178 ms |
| Save in the 1,495-message conversation | 4,449 ms | 3,747 ms |
| Open All, mixed store (elapsed) | 53 ms | 52 ms |
| Open All, mixed store, grouped by Places (elapsed) | 157 ms | 74 ms |

- An old store of 1,052 conversations filled in 83 s (80 s of processor time) while grouped by
  Places, with no list reload. The sandbox's ten budget reloads did not reproduce on the host.
- In a real browser at about 110 and 1,050 rows, the list, selection and reading position held
  through arrivals, bursts, edits, renames and replies. Deleting a conversation's only message
  takes one snapshot, then restores the same position.
- Leaving a channel removed its rows, text and values without opening another conversation.
- The database is larger because dates are now stored after import: 93.5 MB against 68.2 MB at
  1,051 conversations.
- One more list render follows an edit or a rename: about 170 ms at 1,050 rows. `previewPurges`
  changes for every purged item, not only the open one.
