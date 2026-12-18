---
created: 2026-12-17
last_updated: 2026-12-17
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-020 — Persist normalized messages at ingestion

## Status

Accepted

## Context

A reply should appear in a thread within seconds even when a workspace directory is rate limited.
The same content feeds several readers. An identifier may arrive long before a usable profile.

## Decision

Store the original and normalized bodies together when accepting a source revision. A reader
must never see a new original paired with an older normalized body. Keep the source evidence
needed to distinguish formatting, mentions, links and files. The physical schema remains open.

When a message references an unknown account or place, record its source identity immediately.
Fetch permitted names and profile details in the background. Group the reply with its thread
even if a lookup fails. A rule requiring a known human still needs evidence of that fact.

Apply the source ordering rules in `sources` to both bodies.

- A reaction update that omits the body leaves both forms unchanged.
- An edit replaces the affected content in both forms.
- A deletion removes both bodies and withdraws results that depended on the deleted material.
  An older delivery cannot restore either body.

Both forms follow the same retention and recovery rules (`lifecycle`).

Resolve labels locally when a reader needs them. For a page of results, look up the distinct
visible references together. Use fallbacks for missing labels. Loading a row must require
neither a network request nor a separate profile lookup for each mention.

## Consequences

- New messages can enter downstream processing immediately. The service can keep indexes and
  generated results without copying personal labels into every stored message.
- Keeping both forms costs space. A normalizer fix affects new messages first. Applying it to
  earlier messages is separate work. A missing attachment URL, for example, may require another
  fetch if the original import kept only a filename.

## Alternatives considered

- **Translate on every read.** This makes fixes immediately visible but spreads cost across
  every reader and background task.
- **Store bodies with names filled in.** Saves a lookup when reading, but every rename or
  change of access would mean rewriting each message that mentions the account.
- **Normalize in a background job after storing the original.** Keeps ingestion fast, but for a
  while a message has no normalized body, or an edited original sits beside an older one.
