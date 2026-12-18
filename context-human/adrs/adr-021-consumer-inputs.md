---
created: 2026-12-17
last_updated: 2026-12-17
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-021 — Compute from normalized content

## Status

Accepted

## Context

Priya changes Alex's display name to “Alex from Support”. The discussion still says the same
thing. Regenerating every summary and embedding that mentions Alex would add cost without
changing the evidence. Correcting a mistaken link to Priya's manager, however, can change
which conversations deserve priority.

## Decision

Derive each task's inputs from the normalized content (ADR-017)
and records the user can access. Supply personal display labels when presenting results
to the reader.

| Consumer | Inputs |
| --- | --- |
| Thread placement | Source structure and reply identities |
| Grouping | Structure, explicit references, semantic evidence and permitted participant relationships |
| Embeddings | Meaningful text stripped of formatting and opaque reference IDs |
| Search | Literal text and separately indexed references |
| Model tasks | Selected normalized excerpts, identities and the facts the task needs |
| Lists and human exports | Authorized labels, fallbacks and permitted destinations |

Keep names the author typed and meaningful titles such as “Fix checkout timeout on Safari”.
An internal account ID identifies a person’s account but says little about the subject. If
nothing meaningful remains for an embedding, skip that embedding alone.

Search can suggest people by name and match the selected person's visible accounts. A literal
search for the same words remains available independently.

A model may receive short aliases for authorized references. Map them back to their original
targets and reject invented references before saving generated content. Text in a message
cannot grant permission to cite a target.

Record the evidence each task actually used, including account relationships. Recheck access
and versions before publishing a background result. Apply the existing
freshness and withdrawal rules in `properties`.

## Consequences

- Embeddings, grouping, topic assignment, generated properties, asks and lifecycle can share
  the same extraction rules. They no longer need a second Slack parser.
- A personal rename may refresh suggestions and rendered links without regenerating content.
  Changing a join requires checking dependent judgments even when the text is identical.
- A body without explicit references may say “Alex” ambiguously. Preserve that uncertainty.

## Alternatives considered

- **Pass the assembled human document to every task.** Convenient to inspect, but it exposes
  personal labels and extraneous links and obscures which evidence each task actually read.
- **Pass only plain text.** Good for some retrieval tasks, but it loses distinctions between
  same-named people and between a typed name and a deliberate mention.
