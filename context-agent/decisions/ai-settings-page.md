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
- A new API connection that comes back refused or unanswered is disconnected again. The service
  saves it before it checks, and an entry that never worked is no use to anyone.
- A choice the page made of the main model's own profile is still a choice. It stays when the main
  model changes.

**Constraints:** First run still uses the older tabs (`setup.tsx` and the forms beside it). They go
when first run is rebuilt from this page's pieces.

**Rejected:**
- A dry-run check before saving a connection: a new endpoint for something one more call undoes.
