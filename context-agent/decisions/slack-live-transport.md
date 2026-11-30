---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Slack Socket Mode transport

**Decision:** The operator approved the direct Socket Mode adapter on pinned
`ws` 8.21.0 on 2026-11-29, superseding the feature spec's `@slack/socket-mode`
library choice without changing ADR-008's durable acknowledgement requirement.

**Rationale:**
- The runner had no registry access, and the SDK was not cached. The direct
  adapter is small and uses the existing pinned WebSocket dependency.
- Synthetic wire tests exercise the live handshake, refresh handover, and
  manual acknowledgement, including rollback before commit and redelivery
  when the acknowledgement is lost after commit.

**Constraints:** In the owner's live Slack session, confirm app subscriptions
and authorization for revocation and uninstall, the opening and hello frames,
reconnects and refresh handover, ping/pong staleness handling, and
acknowledgement and redelivery behavior, including the retry horizon. Synthetic
wire tests do not establish real Slack compatibility.

**Rejected:** Acknowledgement inside the WebSocket message callback before
durability; treating a successful setup probe as live.

**Finding addressed:** `fb_80d2e566-4f67-4233-8bdd-450ebfcb3c65`. The approved
spec note resolves the library-choice finding; transport behavior remains
subject to review and the owner's live check.
