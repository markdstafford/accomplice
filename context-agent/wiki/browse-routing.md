# Browse proof withdrawal (#98)

## Read path

The conversation ledger remains the authority for structural history.
`identity/routing.ts` appends indexed structural entries, proof lookups,
and directed place links in the operation's transaction. A coverage cursor
advances with each complete operation. Related places are linked with a star;
closing an edge or withdrawing a cut does not remove the historical link.
Neither appends nor terminal publication reconstruct a component.

`visibility/browse-routing.ts` pages projected rows that have explanations
using the partial candidate index. It distinguishes a loss of access from
a readable edit. A flat list is not enough to admit the entire row when a
bundle loses access. Resolve that component through serving position `P`,
load witness-only material by key, and use `visibility/replay.ts` for the
placement/identity recurrence. Validate that the result disjointly refines
the current readable published memberships; a reused ID is not permission
to reuse a different cohort's fields. Historic preview hints are candidates,
not redirects or access grants.

The read-side cache retains identifiers and current-authorization dependency
stamps, not bodies, titles, or explanations. Check dependencies on each use.
The transport stages directory, snapshot and preview bytes under the same
head, read revision, routing position and readiness fence; no commit scope
survives a yield. Live admission does not traverse historical routes or
invent a split. It sends recovery for stale-dependent placements.

## Offline path

Installed boot checks the certificate under the existing locks before
credentials, worker creation or HTTP. An uncertified installation refuses
with exit 0 and writes `browse-preparation.json` beside
`background-service.json`. The negative record never activates a store.
The app and service intentionally do not share a lock for reading it.

The signed app's `background-service prepare-browse-routing` command checks
the persisted hold and stopped job before dispatching the candidate's
bundled runtime. Maintenance acquires the account and data locks, takes a
SQLite backup and checks a separate copy, then writes route batches with a
resumable cursor. It certifies the exact ledger and publication boundary
before clearing the blocker. The hold remains set. Only
`start-after-replacement` starts the helper.

`background-service restore-browse-routing-backup` requires the same hold
and verified stop. It refuses if the fence or original application tables
differ from the verified backup, preserves the failed store, and does not
clear the blocker. Prepare and certify again before starting the candidate.

## Build evidence and open gates

- The in-process held-import regression in `conversation-asks.int.test.ts`
  captures both original IDs and opens each after revocation without
  foreground detail resolution. It checks the unchanged publication, parked
  refresh, matching counts, exact unread placement and non-disclosure.
  It also checks empty and stale-dependent live batches, three replacements,
  and an exact address oracle on a separate SQLite backup. A second regression checks a surviving independent bundle from an edge
  with a witness-only private place.
- `browse-preparation.test.ts` uses synthetic disposable stores to exercise
  hold and lock refusal, backup checks, interrupted preparation, stale
  publication refusal, verified restore and refusal to restore across
  changed authority. Two explicit installed legacy boot calls exit without
  attempting HTTP or leaving either lock held. These are not launchd or
  readiness-deadline evidence.
- Supplementary tests using cached Vitest 3 and transpiled workspace
  packages passed: 53 Conversations, 42 Service conversation/attention,
  26 live transport, 7 live replay, and 4 offline preparation tests.
  Cached Drizzle generation in a private migration copy found no drift.
- Pinned `pnpm verify` blocked static-unit, browser, integration and native-mac
  before they ran: pnpm could not open its store operation lock. Packaging
  is CI-only on this host. The local tests do not count as those checks.
- This build has not passed the cold join-heavy and large affected-component
  release gates. In particular, the complex structural replay step still
  uses the shared synchronous graph recurrence, which has not been shown to
  fit the reader turn on a large historical component. The two scale files
  and their CI shard placement, the full historical closure oracle, and
  hosted writer and reader timing are outstanding. No budget was extended.
- No installed synthetic launchd run was performed. Do not roll out, replace
  an installed service, or touch an owner's store on the basis of this build.
