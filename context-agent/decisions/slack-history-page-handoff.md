---
date: 2026-12-06
status: accepted
superseded_by: null
---
# Slack history page handoff

**Decision:** Keep one independently fenced private message-page response per
Slack history run, and one accepted ledger debt per viewer and source.

**Rationale:**
- A fetched response is not proof of accepted coverage. Staging it does not
  create source messages, advance the Slack cursor, or release model work.
- The connector owns leases, cursor and observation fences. The conversation
  owner knows when the accepted page's scope is ready. The scope commit clears
  the marker and wakes the parked page in the same transaction.
- Pause and cancel discard the private response. A normal shutdown permits
  reuse only if the staged binding, membership epoch, cursor and admission
  revision still match.

**Constraints:** The private page is the observation, not a prepared action
root. A one-page cap does not establish the 16-turn cap for an oversized page.
Directory and bot enrichment retain their independent admission.

**Rejected:** A connector-side poll of the ledger head — unrelated appends
would delay the exact page wait. Publishing source rows while "staging" —
unauthorized before the acceptance fence commits.
