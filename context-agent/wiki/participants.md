# Participant projection

- `Participants` is composed with `CommonRecords` and `Properties` once in the writer. A durable rowid checkpoint seeds accounts without fetching provider pages. The end-of-transaction batch adds changed accounts to a durable queue and enqueues one background refresh for the source page.
- A shared identity is not public. Compute public components from currently authorized accounts and proof bundles, independently of shared ID allocation and history. Source fact versions stay private; join summaries reveal only current proof class and visible account endpoints.
- Common source profile/evidence and access callbacks run inside the source write transaction. A fact replay advances its ordering fence but retains its material identity. Do not move authorization repair to an after-commit callback.
- Actions write the ledger, not the Properties tables. Owner rule projection capabilities keep the computed base and rebuilt optional correction separate, including explicit empty labels. Thread loss withdraws importance support before the queued computation; direct settings require only current visible anchors.
- Participant API cursors are authenticated to the local installation viewer and do not pin a cross-page snapshot. Retired IDs are not aliases. Use the API membership revision and the standard action identity when editing or assigning.
- Reply scoring recalculates dirty or due places in bounded batches and combines exact per-view delay samples before publishing. A watched place collection advances once per source transaction; ordinary channel timeline writes do not dirty it, but known thread roots and replies do. Reply adjacency and channel eligibility use that collection fence; loss also withdraws the place access material in the source transaction.

## Source anchors and display facts

- A source account or place has a stable UUID per `(source_id, identifier)`. #145 should call
  `ensureSourceIdentity(records, tx, target, key, now, viewer)` in the admitted write transaction.
  Pass that UUID to #140's `createTrustedReference` only with separate source evidence of the
  genuine selection. Pasted profile links, plain text, and internal addresses are not selections.
- New account anchors are `unknown`. Keep them attributable and in their structural turn, but
  do not score them or treat them as human, automated, or a manager. Authorized source kind
  changes use the normal participant and author-change hooks. The private singleton storage
  filler is never a judgment input. See [kind provenance](../decisions/account-kind-provenance.md)
  for the historical exception.
- A place anchor is `unknown` plus `reference_only`. Use `knownPlaceType` for a loaded row or
  `knownPlaceTypeWhere()` before a typed lookup's limit. Neither the row nor the guard conveys
  access. Authorized discovery promotes the row in place; an access-only event cannot.
  `currentConversationPlace()` applies the predicate inside its existing indexed query:
  native keys use the connection/identifier unique index, opaque keys the primary key.
- Display defaults keep their introducing account and the separate name/photo observations.
  An omission or an unavailable profile is not a withdrawal. A newer explicit withdrawal
  disables the affected default. Read defaults only from the creating account while it
  remains admitted to the view; do not reassign them when the graph changes.

## Backfill timing check

Run the existing 12-place emitted Slack history test in `apps/service/src/sources/source-history-import.int.test.ts`. For the resumed phase, time from the restarted worker's ready signal to terminal history coverage. For the fresh phase, time from the verified connection response to terminal coverage. Keep both phases and their assertions.

On the 10-logical-core macOS runner, with one `yes >/dev/null` per core and Node's outbound HTTP(S) proxy pointed at `127.0.0.1:9` (loopback exempt), the resumed/fresh phases were **13.0–16.0 / 13.3–13.5 s** over two completed runs on main (`db4838e`), **31.7/35.7 s** before the incremental fix (`2a5cdba`), and **13.7/14.6 s** after it. These are observations, not test thresholds.
