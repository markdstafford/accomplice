---
date: 2026-12-22
status: accepted
superseded_by: null
---
# Viewer-scoped reference resolution

**Decision:** Display normalized messages through a reader-scoped projection whose labels and grants last for one fenced read attempt.

**Rationale:**
- The reader proves the exact Browse row or reconstructed cohort before reading any body. The membership scan stages every readable message's chronological slot, without copying Markdown. Newest-first windows then resolve exact native author tuples and opaque references in set queries of at most 32 keys.
- A personal account label can change text but cannot change the target. Participants' account permit and Properties' checked user text slot are independent of participant merges and splits. Unnamed and denied mentions use the same wording and have no target. Emoji use the exact scoped record, with a shortcode fallback and no production artwork.
- Only normalized pairs supply message display. Missing pairs and empty bodies are distinct; the 1.2-second optional-work cutoff is not a message or byte cap on the response. The 12 ms soft target, 25 ms hard CPU guard, at most 64 preview steps per turn, and existing 2 s deadline apply before final admission.
- Migration 0042 makes pair, emoji and extra permit inputs participate in the existing revision. The writer also tracks changed pairs and relevant reference inputs in TEMP tables. The finalizer compares changed pairs with recorded item invalidations before coalescing one ID-free notice. The client purges preview content before reconciliation and waits for a caught-up marker to refetch it; the notice never acknowledges a checkpoint.

**Constraints:** No Slack or model requests, reusable resolution cache, legacy-body reads, storage rewrite, or renderer. Generated title and pin serialization is a preview-wire safety boundary: remove internal destinations and unsafe spellings without resolving their names. The list title path is unchanged; #153 still needs its own proof-checked title and snippet projection. Output Markdown is display data, not reusable normalized input.

**Rejected:** Per-occurrence SQL, persisted label resolution, suppressing a notice merely because a source-message write occurred, and sending partially encoded responses across a changed fence.

See [verification and measurements](../wiki/preview-reference-verification.md).
