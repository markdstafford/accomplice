---
date: 2026-12-22
status: accepted
superseded_by: null
---

# Read-only Markdown renderer

**Decision:** Keep a mounted per-document react-markdown adapter in the Mac client, shared presentation in UI, and a main-window-only native opener.

**Rationale:**
- The shared dialect supplies escape-aware parsing and classifies exact decoded destinations. The Mac adapter projects only safe nodes; the UI library receives presentation data, not Markdown or grants.
- Both previews use one message path. An access barrier discards the tree, tooltips and parse output. Activation checks the live engine (including working-batch invalidations) and displayed read scope before IPC. The native command independently validates and passes a single argument to the OS.
- Memoization reuses parsing for unchanged admitted bodies, not across preview scopes.

**Constraints:** No HTML, fetching, service contract changes, title/ask adoption, or new shell permissions. The read scope check cannot recall a handoff already dispatched.

**Rejected:** Webview navigation, per-surface parsing, and a cross-preview cache — unsafe at withdrawal or inconsistent with the shared dialect.
