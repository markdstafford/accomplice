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
- A dirty-ref increment and a broad group invalidation are separate writer inputs. Unaccounted increments keep the existing complete recheck for names or definition changes. A pure within-bucket move doesn't replace the group's membership; the client reorders those admitted occurrences at the marker.

**Constraints:** Replay may reuse committed group membership only for a scoped, contiguous
range at a settled projection. Capture and send share the publication permit. A date grouping
must still match its writer calendar day and zone, and reference headings require current
authorized names. Broad invalidations and the paced REST path still re-derive groups.
Same-view recovery keeps opaque selection intent; only a fresh item read can re-admit an
off-view preview, and only a previously opened Catch up item gains a local occurrence.

**Rejected:** Treating every pair insert as append, pulsing the global preview notice for an item already covered in the same commit, and letting retained display text confer action authority.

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
  runnable host. Reference heading changes still take the safe broad path when the
  writer cannot identify only the changed target.
