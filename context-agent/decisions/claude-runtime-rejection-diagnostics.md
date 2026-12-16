---
date: 2026-12-16
status: accepted
superseded_by: null
---
# Claude Team runtime rejection diagnostics

**Decision:** Project the first rejecting check and two adapter-owned observations on the
private submit reply, then validate and append the record through the boot-owned private log.

**Rationale:**
- A named check distinguishes existing rejections without repeating a possibly consumed input.
- A prompt-yield snapshot is not a provider receipt, and observed starts include rejected frames.
- One isolated best-effort append serves either runtime composition without changing settlement.

**Constraints:** Only the closed code/stage pairs, literal handoff observation, and bounded
stream count may cross into diagnostics. No new file, transport, provider data or logging fallback.

**Rejected:** Persist the record in usage — diagnostics are not accounting or recovery evidence.
Have the worker write the log — that would widen access and require a new log path or channel.
