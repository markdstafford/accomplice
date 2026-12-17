---
date: 2026-12-16
status: accepted
superseded_by: null
---
# Targeted Slack refreshes
**Decision:** Use matching unedited message copies as a signal to read an authorized thread. Project live account updates without directory-only custom fields.
**Rationale:**
- Slack can repeat an unedited broadcast, add link previews or annotate language without sending an edit revision. Delivery time cannot establish edit order.
- A confirmed address is sufficient to request a read. It does not prove the wire content is current. After access confirmation, the same writer transaction records the receipt and schedules a positive-only provider read. A retry with the same event ID cannot enqueue it twice.
- The live account mapper never interprets custom directory values. Its schema still validates account identity, deactivation and the profile fields it uses. The separate directory reader validates custom fields before using them.
**Constraints:** Preserve the sparse locale proof and the original history parser. Reject unknown differences, ambiguous identity and deletion evidence. A targeted read cannot establish deletion, overwrite a newer edit with an original, or admit a different channel or thread. Keep immediate withdrawal on real access loss.
**Rejected:** Ignoring every unedited change can silently lose content. Rechecking workspace membership for known presentation-only differences interrupts every reader.
