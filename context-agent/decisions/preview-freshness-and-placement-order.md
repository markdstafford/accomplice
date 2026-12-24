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

**Constraints:** Don't use this test of writer inputs as proof for incremental group replacement. REST and live replacements still re-derive complete groups. Per-message property support still applies; only the existing reverse keys are diffed.

**Rejected:** Treating every pair insert as append, pulsing the global preview notice for an item already covered in the same commit, and letting retained display text confer action authority.

## Build verification for #213

- Focused in-process checks pass for coverage and replay (13), projection (4),
  conversation loss and reverse-key changes (4), and Mac shell/live state (95).
  Mac and service type checks and OpenAPI compatibility pass.
- `pnpm verify` could not start static-unit, browser, integration, or native-mac:
  the pinned pnpm needs a writable store-operation lock directory and its private
  store cannot fetch missing dependencies under the sandbox. Packaging was not
  selected. The direct browser probe built the fixture but Chromium could not
  register its Mach service; no browser assertions ran.
- Do not treat this as acceptance of #213. Eager publication, loss/refresh
  separation, the resumable fill, and bounded proof of large replacement groups
  remain open. Neither the 160/1,500 write-count parity nor the 25 ms under-permit
  budget was measured on the required fixtures. Live replacements and REST still
  take their original proof paths. Same-view recovery restores a surviving
  selection, but does not yet re-admit a selected item that is out of view.
