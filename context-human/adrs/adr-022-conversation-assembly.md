---
created: 2026-12-17
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-022 — Assemble a portable conversation on demand

## Status

Accepted

## Context

A person may want a single readable account of work spanning Slack and GitHub. Messages may
contain horizontal rules, quoted emails, headings, reference definitions and fenced examples.
Appending raw bodies with a separator cannot reliably communicate who wrote each part.

## Decision

Assemble one Markdown document on demand from the selected messages the reader can access.
Keep the individual messages as the authoritative records. Preserve their order.

- **Each message is attributed and quoted whole.** A line above it names the author, place and time. Quoting
  every line keeps a divider or code fence inside one message from being read as the end of it.
- **Links lead only where the reader has access.** A name links to the account that wrote the message, never
  to another account of the same person. Without access, the text stays and isn't linked.

## Consequences

- A split or a change in access affects the next export. There is no stored copy of the whole
  document to rebuild. Repeated exports repeat the assembly work.
- Readers can still open messages individually. Tasks that need exact boundaries or citations
  use the structured records directly. The document need not parse back into those records.

## Alternatives considered

- **Store one concatenated document.** Fast to retrieve, but every change to membership, order,
  visibility or labels can invalidate it. Existing model tasks often read only selected excerpts.
- **Use a longer fence around every message.** A safe delimiter can be chosen, but ordinary
  renderers would then show Markdown as code, losing readable tables, links and lists.
