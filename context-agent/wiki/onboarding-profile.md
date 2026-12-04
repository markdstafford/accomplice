# First run and the attention profile

- Setup is installation state, not a source or viewer. Key `1` owns the eight step statuses and
  one finish marker. The checklist is a separate singleton so Sources can edit it before first run.
  The checklist row has no token fields. Forget resets the row with a higher revision in the same
  writer transaction as source removal; a retry acknowledges a saved intent without returning
  obsolete checklist progress.
- The writer reconciles milestones against committed live coverage and the existing language-route
  resolver. A completed milestone is not current health. Skip is a separate status; only an
  explicit completion can promote a skipped ready step. No pending step does not mean Finished.
- Profile writes resolve the current Slack binding and validate the participant or opaque place
  in the writer, even on an exact receipt replay or no-op delete. Ledger anchors and place flags
  stay put when evidence is withheld. Personal Topics are read under the Topics viewer without
  requiring Slack. No names, source evidence, or scores go in receipts or invalidations.
- `personal-profile` is an invalidation-only live view. Client caches are held while it reconciles
  and keyed to its access epoch; REST reads publish under the committed-head permit. Profile
  suggestions join admitted Slack places and typed message identities within the initial backfill
  window. The dates describe observed material, not continuous coverage.
- Profile choices enqueue keyed Attention discovery cursors in the edit transaction. The existing
  drain pages author, activity, requester, and place scopes, deduplicates addresses in the backlog,
  and admits eight rows at a time. Existing To do and high-importance projections sort first.
  Upstream Topic membership and participant support changes reuse the same judgment queue.
- First run and Settings share Sources/checklist, AI setup, and the profile editors. Important
  channels belongs to the Slack source. The Mac shell keeps live state mounted but inert under
  first run; a voluntary revisit never clears the database finish marker.
- In the Mac browser fixture, wait for visible Slack token fields before measuring their edges:
  marking installation done opens the fields only after the checklist write is confirmed. The
  held AI endpoint-test failure returns a terminal error so one fixture release settles the test.
  A `storage_unavailable` reply would trigger the SDK's receipt retry and pause on a second barrier.
