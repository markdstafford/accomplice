---
date: 2026-12-16
updated: 2026-12-26
status: accepted
superseded_by: null
---
# Claude runtime rejection diagnostics

**Decision:** Project the rejection reason and adapter-owned observations on the private submit
reply, adding a canonical check list only for `invalid-init`, then validate and append through
the boot-owned private log.

**Rationale:**
- A named check distinguishes existing rejections without repeating a possibly consumed input.
- The existing init parse names field checks without reading the raw event again; unmapped
  issues use `unknown-init-check`, and the original branch records a duplicate if established.
- A prompt-yield snapshot is not a provider receipt, and observed starts include rejected frames.
- One isolated best-effort append serves either runtime composition without changing settlement.

The log event is `claude-runtime-rejection`. Before #234 it was `claude-team-runtime-rejection`, so
search for both in an old `service.log`.

**Constraints:** Only the closed code/stage pairs, literal handoff observation, and bounded
stream count may cross into diagnostics, with a fresh ordered list of fixed literals for
`invalid-init`. A diagnostic failure drops metadata, not the worker's reply. No new file,
transport, provider data or logging fallback.

**Rejected:** Persist the record in usage — diagnostics are not accounting or recovery evidence.
Have the worker write the log — that would widen access and require a new log path or channel.
