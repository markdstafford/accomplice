---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Generated conversation fences

**Decision:** Use a viewer-row material clock for freshness and separate support epochs for access.
**Rationale:**
- Bumping the row clock covers omitted inputs and membership changes without withdrawing readable results.
- The dirty rule-cache ref is not evidence of row retirement. Place, author, and source permission losses use explicit reverse support and cannot be undone by a later gain.
- Row retirement withdraws its stable ref; model writes cannot follow address redirects.
- Grouping proof can include messages outside the prompt and raw source-evidence records. Keep the full proof for access checks and withdrawal. Generated provenance exposes message support only for covered IDs and never exposes raw evidence IDs. Grouping's merge explanations remain the path for disclosable witnesses.
- Slack liveness parks dispatch only. Last-known reads still enforce stored permissions; reopening only wakes already parked work. See #61.
**Constraints:** Reconcile permission loss in the owner transaction and validate again at provider admission, publish, and read. For initial history, commit placement and direct invalidations only; one durable refresh reconciles the imported suffix after history settles.
**Rejected:** Use the rule-cache ref as model evidence — ordinary edits would erase permitted results.
