---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Slack thread discovery

**Decision:** Treat Slack search as optional discovery of older thread roots,
not evidence of message content or complete coverage.

**Rationale:**
- Use the saved user token and the paced search.messages method. The query
  uses whole-date after: and before: modifiers with an extra day on each edge
  to allow for day inclusivity and timezone differences. Filter the result
  against exact decimal bounds and currently visible member places.
- Use the returned thread_ts or a consistent Slack message permalink with
  explicit thread_ts, matching timestamp and channel. Never fetch the
  permalink, retain snippets, or guess a root from an opaque response.
- Read available pages up to the application's bounded page cap; schedule the
  root only once per run and validate that the replies page belongs to it.
  An omitted hit and a successful final page both keep an older-replies limit.

**Constraints:** The synthetic provider covers dates, paging and attribution
shapes only. No approved Slack workspace is available here. Before release,
verify date modifiers and their timezone/inclusivity, pagination fields and
provider cap, user-token grants, and how Slack identifies replies in search
matches. Retain the coverage limit when any of this evidence is unavailable.

**Rejected:** Import search snippets or infer a reply root from its own
timestamp. Neither proves the original content or the thread identity.
