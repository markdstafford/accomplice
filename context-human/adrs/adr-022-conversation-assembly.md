---
created: 2026-12-17
last_updated: 2026-12-17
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

Start each message with an unquoted line naming its author, place and time. Leave a blank line,
then quote the entire body. Prefix every line with `>`, including blank lines, existing quotes
and both ends of a code fence. Leave a blank line before the next attribution.

For example, the first message below contains a literal divider inside a code sample.

````markdown
[Alex][a1] · [#rollout][p1] · [Dec 16, 09:20 UTC][m1]

> Try this delimiter.
>
> ```text
> ---
> ```

Priya · Release review · Dec 16, 09:21 UTC

> Confirmed.

[a1]: https://example.org/accounts/42
[p1]: https://example.org/places/7
[m1]: https://example.org/messages/1
````

Use the reader's permitted display name as the link text. Link it to the author's account in
the tool that carried the message. Apply the same rule to mentions inside the body. Two accounts
belonging to Alex may share a label but need separate destinations.

Reuse one reference definition per source identity across the document. Use distinct labels
for accounts, places and messages, such as `a1`, `p1` and `m1`. Avoid names already used by the
author. Keep ordinary URLs intact. If the reader cannot open a source destination, leave the
authorized text unlinked, as in Priya's attribution above. Never substitute another account.
An item that exists only in Accomplice can keep its internal link.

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
