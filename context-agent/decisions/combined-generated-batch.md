---
date: 2026-12-28
status: accepted
superseded_by: null
---

# Combined generated batch

**Decision:** Publish summary through the existing details batch, and let outcome evidence wait on the current details obligation.

**Rationale:**
- One capture and strict schema make the six properties update together and use the same proof.
- The existing Jobs obligation already coalesces current input and survives AI/day holds.
- A provider wait or terminal answer can release evidence without a timer or a background scan.

**Constraints:** Keep the saved details route, historical summary provenance and Usage. Release the
dependency from writer events and keep the access and recipe guards at both boundaries.

**Rejected:** Store a separate lifecycle deadline or rewrite historical properties — neither
proves the current combined input is ready.
