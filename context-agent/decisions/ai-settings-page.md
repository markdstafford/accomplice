---
date: 2026-12-27
status: accepted
superseded_by: null
---
# AI settings page

**Decision:** Settings › AI is a thin page over the service's saved state: it derives every name,
warning and count from the contract and keeps only drafts.

**Rationale:**
- Choices are saved by area. All of an area's steps go in one write, so a refused save changes none
  of them. Steps that already differ (set by something else) show as "Different models".
- A choice reuses a profile with the same model, connection and no settings before it makes one. A
  profile made for a save that failed is used again on retry.
- A key is saved only once its provider accepts it, both for a new connection and for a replacement.
  The service already has the answer before it saves, so it refuses instead, and a working key is
  never lost to a mistyped one.
- A choice the page made of the main model's own profile is still a choice. It stays when the main
  model changes.

- Outside Settings, the banner counts only stops that need the owner in a provider a check uses while
  AI is on. The toolbar lists every stop. A dismissed stop is remembered by what it is about, not by its
  reason, so a stop that only changes its wording stays dismissed.
- First run uses this page's provider list and main model. It ends when the service has turned AI on.
  Nothing leaves the step before that answer, so Skip can't race it.

**Constraints:** Dismissals are kept on this Mac (`localStorage`), because no table was to be added.

**Rejected:**
- Save a refused key and mark it: the old key is gone, and every check that used it stops.
- Create a connection and disconnect it when its key is refused: more code, and an entry that never
  worked is no use to anyone.
