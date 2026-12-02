---
date: 2026-12-01
status: accepted
superseded_by: null
---
# Shortcut registry

**Decision:** Serve one confirmed shortcut map to WebView dispatch and all hints; native menus send clicks and display text only.

**Rationale:**
- The catalog in `@accomplice/contract` defines logical strokes, fixed keys, shipped bindings, reservation rules, and effective-map validation for both recorder and service.
- One `ui.shortcuts` record makes a conflict transfer or reset atomic. A missing key means shipped bindings; an empty binding suppresses only editable alternatives.
- Shortcut preferences observe the same accepted UI reads as Appearance. A lost write reply triggers reconciliation, not SDK transport retry; an unresolved retry reuses the exact original request.
- Native accelerators could swallow recorder input. A narrow main-window command serializes updates to the two menu labels without changing Edit or system equivalents.

**Constraints:** No cross-session preference cache or draft reuse. No handling of planned actions. Keep fixed list navigation and native text editing local.

**Rejected:** Optimistic dispatch and per-action writes — both can expose a partially applied or failed transfer.
