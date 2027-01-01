---
created: 2026-11-30
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 014: Enforce the design system with automated checks

## Status

Accepted

## Context

AI agents write most of the client, one issue at a time, and each starts fresh. A rule that exists only in
a document is easy for them to miss. A reviewer can't see a contrast ratio or a stray pixel value by
reading a change.

## Decision

**Three automated checks** enforce the design system, and each one fails the build.

- **A lint rule against one-off styles.** Outside the design system's library (ADR-015), client code can't
  use raw colors, arbitrary values or inline styles.
- **A contrast test.** It runs the function from ADR-012 on the shipped themes and on a set of difficult
  ones, and checks every pairing of text or control with its background.
- **An accessibility check.** It runs over the design lab, which shows every component in every state.

A genuine exception to the lint rule is made in code, beside the line it covers, with a comment that says
why.

## Consequences

**Positive:**

- An agent that never read the design documents is still stopped.
- Contrast is tested for difficult themes, not only for the ones we ship.
- The design lab has to stay complete, because a component missing from it isn't checked.

**Negative:**

- The lint rule rejects some legitimate needs, and each exception adds work.
- Automated checks find only some accessibility problems. Keyboard flow and screen readers still need a
  person.

## Alternatives considered

- **Close the components' interfaces,** so they accept only token names. The type checker would catch
  mistakes, with no separate rule. But layout between components would still need a rule, and this says
  nothing about contrast or accessibility.
- **Compare screenshots.** This catches any visible change, including ones no rule expected. But it shows
  that something changed, not that it broke a rule, and a new screen has nothing to compare with.
