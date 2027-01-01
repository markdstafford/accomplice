---
created: 2026-11-30
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 015: Keep the design system in its own library

## Status

Accepted

## Context

The design system has tokens and a function (ADR-012), shared components built on Radix (ADR-010), and a
design lab that shows them all. Feature code needs one source for these. The lint rule in ADR-014 needs to
know which code is the design system and which isn't.

## Decision

The design system is **a library of its own**, which only client applications may import.

- **Only this library defines styles.** The Mac app puts its components together and uses the tokens.
- **It holds no product logic** and doesn't talk to the service. Components are given their data.
- **The design lab is part of it,** and uses invented data only.

## Consequences

**Positive:**

- The lint rule has an exact boundary, which the repository's tooling already knows how to enforce
  (ADR-002).
- Another client can use the same library.
- The design lab runs in a plain browser, without the service.

**Negative:**

- A feature that needs a new component changes two projects.
- It takes more care to write a component that is given its data than one that fetches it.

## Alternatives considered

- **A folder inside the Mac app.** It is the quickest start, with no new project. But the boundary would be
  only a naming habit, and a second client would have to move the code first.
- **Two libraries, one for tokens and one for components.** A client that draws its own components could
  use only the tokens. But no such client exists, and most design work would change both. We can split it
  later.
