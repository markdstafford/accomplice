---
date: 2026-12-21
status: accepted
superseded_by: null
---
# Normalized model inputs for attention

**Decision:** Gate ask generation, reply checking, and unstructured rules on a stored normalized body for every readable nondeleted conversation member, independently of which excerpts each recipe sends.

**Rationale:**
- A stored empty or textless body passes the gate but is not text evidence. Keep formal facts and admitted ask identities independent of message excerpts. Absence is neither a reply nor evidence of resolution; settle only the matching unrunnable reply check.
- The body producer must notify `Conversations.messageBodyChanged(tx, messageId)` in the committing writer transaction, including changes that leave legacy fields and membership untouched. This path is ordinary input refresh, not live reply intake. Completing the last missing body can cause one coalesced generation obligation and one rules obligation per affected viewer/conversation, under existing prerequisites, reuse and debounce. It never replays a retired check. Duplicate notifications use the same keys. The producer owns volume and pacing; there is no scan or bulk fan-out in this slice.
- Conversations owns normalized-body and current-source place capture; Participants owns exact-account permits and their withdrawal. Attention owns the captured uses, including title-style description admission, private coverage, saved-description proof, and the separate body and ledger publication fences. Rules admit the whole decision matrix, and the reducer owns the reason.
- The recipe upgrades (asks 2/3; rules 2) do not enqueue version-only calls, replace accepted provenance, or advance route generations. Existing ownership, revision and access proof govern compatibility. Actual input changes, including a newly complete body set, use the current recipe.
- Offline evaluation requires explicit normalized fixture bodies and uses the same admission without private reference permits. Report missing normalized inputs outside the configured-model denominator; formal-only scoring uses its own denominator.
- Every judgment captures all bodies inside a writer transaction, so `captureModelMessages` keeps a bounded in-memory map of encoded text that offered no reference. Such text encodes the same way for every permission state. Text with a reference is always re-encoded, so its permits are always rechecked. Without the map, judgments of a 90-message conversation took about twice as long.

**Constraints:** No reader or search change. For #149, #159 and #161, only a writer-admitted `normalized-v1` marker from the same authorized snapshot permits Markdown/reference resolution. Until then render descriptions literally. Legacy and unknown formats stay literal, and neither Slack markup nor an old `need` is treated as normalized model input.

**Rejected:** Guessing format from the visible wording or recipe version — status-only updates and permitted moves carry descriptions forward with their original proof.


The rule model receives admitted topic memberships, not assignment readiness.
When none are admitted, both pending and settled-empty topic assignment use an
empty array in the prompt. Keep the null-form fingerprint compatible for saved
answers whose other inputs and access still match. This prevents #88's earlier
attention turn from asking again when an empty assignment settles. Formal rules
still see their original completeness signals; unknown asks are still distinct.
