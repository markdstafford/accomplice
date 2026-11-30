---
date: 2026-11-30
status: accepted
superseded_by: null
---
# Slack participant evidence
**Decision:** Use Slack's documented team profile field and user profile methods for Manager, Report, and Peer; production VIP is user-only.

**Rationale:**
- `team.profile.get` exposes visible field definitions; only a unique user field with the exact normalized configured caption, or one of the default captions, is eligible.
- `users.profile.get` reads that field only after selection, with `users.list` reuse for data observed in the same cycle. Store normalized references, not provider bodies.
- A successful dedicated profile read returning a custom-field collection that lacks the selected field is authoritative absence. This includes an empty object, empty array, or `null` collection. A blank or null field value also clears. An omitted collection, a field entry without a value, a directory summary that omits the field, or a failed read does not clear it.
- The documented Slack Web API methods and user-token capabilities used by the app do not establish an authoritative list of a connected user's VIPs. The scripted test reader exercises the normalized evidence/withdrawal path, not a production capability.

**Constraints:** Route normalized observations through the common writer. Use the paced fixed Slack origin, optional scopes only, source/binding and caption fences, and a durable 24-hour checkpoint resumed on startup. A caption change invalidates the previous field and dependent profiles atomically with the action receipt. A normalized no-op does not restart the cycle.

**Rejected:** Private endpoints and inferred VIPs — no documented authoritative or permission contract. Slack email text and shared app/operator metadata — not trusted same-actor assertions.
