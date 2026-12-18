---
created: 2026-12-17
last_updated: 2026-12-17
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-019 — Translate source syntax at the connector boundary

## Status

Accepted

## Context

Slack uses angle-bracket tokens and workspace-specific aliases. GitHub comments can already
look like Markdown. A shared renderer cannot infer from punctuation whether an author mentioned
someone, pasted an example or requested an action.

## Decision

Each connector translates between its source's format and
normalized Markdown (ADR-017). Shared code can write Markdown.
Only the connector needs to understand how its source quotes text, labels links, marks
mentions or represents lists, emoji and rich content.

On import, keep the source evidence behind each reference. For example, a Slack mention
and a link to the same person's profile can display the same name. Only one tags the person.

On export, translate for the chosen destination.

- In the original Slack workspace, an intentional mention of
  account 42 (ADR-018) becomes `<@U123>` again. A profile link stays a
  link. Quoted examples and quoted broadcasts trigger no notification.
- Across sources, use a destination account only when the mapping is unambiguous and permitted.
  If the audience or intent is unclear, tell the caller what needs clarification.
- Prefer the destination's native formatting. If it lacks tables, label the values in each row
  with their column names. Preserve readable text when decoration is unavailable. Report any
  loss of meaning. Never silently truncate a message or split it into several sends.

Translation produces a draft or an explanation of why it failed. Only the
sending flow in `spec.md` can deliver the draft. Any future command handling requires
the author to choose who interprets the instruction.

## Consequences

- A single example can test both directions without posting anything. Compare meaning,
  destination and notification intent even when the source syntax changes.
- Connectors can gain richer formatting independently. Each needs examples covering what
  its destination can and cannot express.

## Alternatives considered

- **Parse separately for each consumer.** A quick way to ship one preview, but the title,
  search and AI can disagree about the same message.
- **One shared translator for every source.** Keeps the formatting code in one place, but it
  would have to learn each source's quoting, mention and emoji rules and its workspace context,
  which each connector already holds.
