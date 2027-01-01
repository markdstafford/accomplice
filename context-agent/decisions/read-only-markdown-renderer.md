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

## Comparison behind ADR-024

The December 16, 2026 comparison used six synthetic messages on one machine. Each Node workload
had 30 warmups and 120 samples. Each cell gives the median and the 95th percentile in
milliseconds.

| Workload | Remark | Tiptap |
| --- | --- | --- |
| Extract three messages | 0.212 / 0.671 | 0.026 / 0.041 |
| Static rendering of six messages | 0.679 / 1.260 | 0.619 / 0.791 |
| Extract 240 repeated messages | 22.655 / 31.233 | 3.336 / 5.814 |

Both stacks extracted the same text from the examples. Both preserved the meaning of links,
tables, task lists, code, line breaks and emoji. When writing Markdown back, remark preserved
reference definitions. Tiptap replaced them with inline links. Remark also rendered disabled
task checkboxes by default.

Extraction included a step that supplied display labels. These timings do not measure the
final account-based inputs, browser layout, scrolling, application I/O or embedding inference.
