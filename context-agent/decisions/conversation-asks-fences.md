---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Conversation asks fences

**Decision:** Publish personal ask ledger revisions through the guarded Properties slot, and keep reply checks in a separate, generation-bound live job.

**Rationale:**
- A row revision and accepted job sequence fence the projected result. Ask IDs belong to the viewer and transfer by a readable introduction; the old row cannot publish after a cohort change.
- Authoritative intake sets the marker and creates the priority job in one commit. Pending reply generation, trigger version, and job ID fence late replies and terminal cleanup. Normal generation coalesces separately so it can discover or restore asks after a check.
- Only a recorded Slack gap parks dispatch, without changing support epochs or results. Its access barrier releases the source wait once. Heartbeat freshness does not park or wake models. Access loss uses Properties reverse support and retires affected checks in the writer transaction.
- A deleted witness removes permission to reuse its body or handling details; a readable introduction can preserve the identity for reassessment. Admitted tombstones describe continuity, not contents.
- Normal generation saves a semantic fingerprint against the accepted ledger. Raw record versions still fence permissions and record what the provider saw, but reaction, place, and display-name metadata do not warrant another call. Witnesses use a separate semantic digest so a reaction does not invalidate a handled ask.
- History import holds background generation and seeding, not checks for live accepted replies. Legacy replay can populate merge-origin metadata without invalidating the cohort's existing projections.

**Constraints:** Use the current authorized Conversations projection. Keep the prompt manifest separate from permission proof. Keep job payloads and change log entries identifier-only.

**Rejected:** Read the ledger directly for detail — unwithdrawn history is not a publication permit. Replace a result on receipt of a reply — acknowledgment is not handling.
