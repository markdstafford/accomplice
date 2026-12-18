---
created: 2026-12-17
last_updated: 2026-12-17
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-024 — Use unified and remark for read-only Markdown

## Status

Accepted

## Context

The service extracts text and writes Markdown. The client displays the same messages using
design system components. Both must interpret the same Markdown dialect (ADR-017).
A future editor may use a different library.

## Decision

Use unified with remark and remark-gfm to parse and transform Markdown. Use react-markdown
with the same extensions for read-only React views. Store Markdown independently of these
libraries. Keep parser trees and React components out of the storage format.

Use shared controls and typography for supported elements. Disable raw HTML. Allow only
approved link and media destinations. Look up the visible Accomplice references together
and check the reader's access before showing labels or links.

For a list row that needs a fallback title, extract short text from the body. Mounting a
document renderer for every row would add work just to display a line of text.

## Evidence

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

## Consequences

- Remark preserves the reference links used in conversation assembly (ADR-022).
  The client can display tasks without loading an editor.
- Tiptap extracted the repeated batch about 6.8 times faster. Revisit this choice if profiling
  shows that parsing limits throughput on representative imports.
- This choice leaves editing and collaboration tools open.

## Alternatives considered

- **Tiptap with its Markdown parser and static renderer.** Strong bulk results and a path to
  editing. It needed more schema setup and rewrote reference links as inline links.
- **Use a different parser for extraction.** Could improve throughput, but every extension
  would need equivalent interpretation and differential tests across both stacks.
