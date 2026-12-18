---
created: 2026-12-17
last_updated: 2026-12-17
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-017 — Use Markdown for normalized bodies

## Status

Accepted

## Context

A Slack message, a pull request comment and a generated summary can appear on the same page.
All three can contain a mention or a literal example of one. Storing each in a different
format would make every reader responsible for telling the two apart.

## Decision

Use CommonMark for normalized content (`content`), including generated text.
Enable tables, task lists, strikethrough and autolinks from GitHub Flavored Markdown.
Use standard link and image syntax for the references defined in ADR-018.
Keep author, time, place, reply relationships and permissions on the message record.

Each body must parse on its own.

- For a deliberate line break in prose, write two spaces followed by a newline. Keep paragraph
  breaks distinct. Preserve whitespace inside code.
- Choose a code fence longer than any matching run inside the sample. For example, surround
  a sample containing three backticks with four. Close the fence with the same delimiter.
- Close links and other structures the connector creates. Escape literal text that Markdown
  would reinterpret. Preserve an unfinished example such as `[notes](https://example.org`
  without turning any part of it into a link.
- Leave mentions and emoji codes inside code spans and blocks untouched. Disable raw HTML and
  never execute embedded content.

Apply each property's own constraints to generated text. A title can contain inline elements
only. Validate references before publishing the result.

## Consequences

- Ordinary Markdown tools can read the body. They may show internal addresses verbatim
  unless Accomplice supplies labels before export.
- Round trips preserve meaning. A serializer may change incidental punctuation.
- A table with merged cells may require labeled rows. The original retains the cell layout.

## Alternatives considered

- **An editor's document tree.** It describes rich structures precisely but ties stored content
  and non-editor consumers to a schema and its migrations.
- **Markdown plus a metadata header per message.** A header can describe custom elements, but
  repeats message metadata and complicates combining several bodies into one document.
