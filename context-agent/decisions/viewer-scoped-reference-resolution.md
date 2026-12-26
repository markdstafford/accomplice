---
date: 2026-12-22
status: accepted
superseded_by: null
---
# Viewer-scoped reference resolution

**Decision:** Display normalized messages through a reader-scoped projection whose labels and grants last for one fenced read attempt.

**Rationale:**
- The reader proves the exact Browse row or reconstructed cohort before reading any body. The membership scan stages every readable message's chronological slot, without copying Markdown. Newest-first windows then resolve exact native author tuples and opaque references in set queries of at most 32 keys.
- A personal account label can change text but cannot change the target. Participants' account permit and Properties' checked user text slot are independent of participant merges and splits. Unnamed and denied mentions use the same wording and have no target. Emoji use the exact scoped record, with a shortcode fallback; #216 can approve local artwork for a proved body occurrence (see [Slack emoji artwork](slack-emoji-artwork.md)).
- Only normalized pairs supply message display. Missing pairs say “Message unavailable.” and are distinct from empty bodies. The 1.2 s optional-work cutoff is not a message or byte cap on the response. Pack cheap steps, including cold reconstruction, up to the 12 ms CPU soft target without a step count ceiling. Check the 25 ms guard after every step and keep the existing 2 s deadline.
- Migration 0042 makes pair, emoji and extra permit inputs participate in the existing revision. The writer tracks changed pairs and reference inputs in TEMP tables. The finalizer ignores bodies with no row at the body write or at commit, and compares both former and current rows with recorded item invalidations before coalescing one ID-free notice. The client purges preview content before reconciliation and waits for a caught-up marker to refetch it; the notice never acknowledges a checkpoint.
- Migration 0042 and the TEMP trigger both ignore continuously open source gate renewals. They check the incoming wall and monotonic checkpoint against the prior window, and also catch a checkpoint queued past the old wall deadline. Holds, window discontinuities, and insertion or removal of a held or time-bounded gate still fence and notify. No gate and an unbounded open gate are equivalent.

**Constraints:** No Slack or model requests, reusable resolution cache, legacy-body reads, storage rewrite, or renderer. Generated title and Summary wording keeps the existing support and destination checks without resolving model-supplied names. #153 shares a compact normalized excerpt across Browse and topic assignments. Preview resolves the chosen lead even when optional timeline work expires, then reuses the same name decisions for the rendered body. Output Markdown is display data, not reusable normalized input.

**Rejected:** Per-occurrence SQL, persisted label resolution, a per-turn count cap (cheap reconstruction steps spend too much time reacquiring permits and checking fences), suppressing a notice merely because a source-message write occurred, and sending partially encoded responses across a changed fence.

## Trigger audit

Reviewed the TEMP list and migration 0042 against the Sources, Participants and Properties writers:

- Source status, Slack identity and health track status, binding IDs and access issues, not validation timestamps, coverage progress or rate limits. Changing one access issue to another may still notify while access stays denied.
- The original #149 triggers tracked identity, name, type/removal, the reference-only flag and actual access flags. Profile photo and handle enrichment, archival and sharing bookkeeping, observation versions, repeated unchanged access checks, and identical local binding permissions do not change those inputs. Untargeted notices remain conservative for new anchors, labels shadowed by a personal name, redundant denies, and real changes to unreferenced targets.
- Emoji anchor reobservation upserts the same shortcode; only identity, shortcode and scope are tracked. Paired Markdown ignores original-evidence rewrites. New anchors can still fence and notify; there is no reverse reference index.
- Personal-label triggers track the authored slot, matching provenance and support, and material accessibility. They exclude unrelated properties, nonnull provenance detail rewrites, support content versions, and content-only changes to material backing a label. They still track slot versions, support identity and access as proof inputs; no periodic job rewrites the personal label.
- No other periodic renewal like the source gate was found in these two lists. Migration 0033's broader, preexisting revision triggers are unchanged. They can still fence on background health and validation writes, place source versions and general property evidence without producing the new ID-free notice.

See [verification and measurements](../wiki/preview-reference-verification.md).

For #153, raw account/place name updates are not preview notices by themselves. The writer
compares effective display wording. The owner approved one wire addition: optional
`soft: true` on the existing ID-free `preview-content-invalidated` notice to refresh
without purging.
A hard access or body notice in the same range wins. Exact-account denial,
name-support withdrawal and source binding changes still take the immediate purge path.
Account access restoration captures the denied name basis before the write so staged
rows and topic assignments can refresh without waiting for another event.
Group DM handle matches are exact, checked for ambiguity before access filtering, and
used only as display hints. See [Direct label publication](direct-label-publication.md).
