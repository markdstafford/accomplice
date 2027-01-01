---
created: 2026-12-17
last_updated: 2026-12-31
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

## Consequences

- Remark preserves the reference links used in conversation assembly (ADR-022).
  The client can display tasks without loading an editor.
- In a small comparison, Tiptap extracted text several times faster. Revisit this choice if profiling
  shows that parsing limits throughput on representative imports.
- This choice leaves editing and collaboration tools open.

## Alternatives considered

- **Tiptap with its Markdown parser and static renderer.** Strong bulk results and a path to
  editing. It needed more schema setup and rewrote reference links as inline links.
- **Use a different parser for extraction.** Could improve throughput, but every extension
  would need equivalent interpretation and differential tests across both stacks.
