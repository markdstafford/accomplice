---
created: 2026-11-30
last_updated: 2026-11-30
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 014: Enforce the design system with lint, a contrast test, and accessibility checks

## Status

Accepted

## Context

The design system only holds if feature code cannot quietly step outside it. Most of this repository is
written by AI agents working one issue at a time, each with a fresh context. A rule that lives only in a
document is easy for a new session to miss, and a reviewer cannot see a contrast ratio or a stray pixel
value by reading a diff.

What matters most:

- **No one-off styling.** Colors, type, spacing, radius, and motion come from the tokens (ADR-012).
- **AA contrast for every theme,** including palettes derived at run time.
- **Accessible components.** Names, roles, focus order, and keyboard operation are part of each
  component, not an afterthought.
- **Fast, deterministic checks** that run in the existing "Common checks" job on every pull request.

## Decision

We will enforce the design system with **three automated checks** that fail the build.

- **A lint rule against one-off styling.** Outside the design-system library (ADR-015), client code may
  not use raw color values, arbitrary Tailwind values (the bracket syntax), or inline styles. Feature
  code composes design-system components and token-based utilities. The rule runs as part of the
  repository's ESLint configuration.
- **A contrast test over the derivation function.** A unit test runs the function on each shipped
  palette and on a fixed set of difficult palettes (very light, very dark, low-saturation, and
  near-clashing accents). It asserts the AA targets for every text-on-background and
  control-on-background pair the semantic layer defines.
- **Accessibility checks on the design lab.** The design lab renders every component in every state. An
  automated test runs an accessibility rule engine (axe) over it in both themes and both densities, and
  fails on any violation.

An exception to the lint rule is made in code, beside the line it covers, with a comment that says why.

## Consequences

**Positive:**

- A session that has never read the design documents is still stopped by the build.
- Contrast is proven for the function, so it holds for palettes no one has looked at.
- The design lab stays complete, because a component missing from it is a component that is not checked.

**Negative:**

- The lint rule will reject some legitimate one-off needs, and each exception adds friction.
- The difficult-palette set has to be chosen and kept current as the derivation rules change.
- Automated accessibility rules catch a known subset of problems. Keyboard flow and screen-reader
  quality still need a person.

## Alternatives considered

### Option 1: Make one-off styling impossible through the component API

Give design-system components a closed interface: no `className` or `style` property, and typed
properties that accept only token names. Feature code then has no way to express a one-off style.

**Pros:**

- Violations fail type checking, with no separate rule to maintain.
- The component interface documents exactly what can vary.

**Cons:**

- Layout between components (spacing, grids, alignment) still needs utilities in feature code, so a
  rule for those is needed anyway.
- Every legitimate variation has to be added to a component's interface first, which slows early work
  while the component set is still forming.
- Says nothing about contrast or accessibility, so the other two checks are still required.

**Why not chosen:** It covers part of the first check and none of the other two. Closing component
interfaces remains a good practice inside the library, alongside the lint rule.

### Option 2: Visual regression snapshots as the main guard

Capture screenshots of each screen and fail when pixels change.

**Pros:**

- Catches any visible change, including ones no rule anticipated.
- Shows reviewers exactly what moved.

**Cons:**

- Detects change, not rule-breaking: a new screen built with one-off styles has no baseline to differ
  from.
- Does not measure contrast or accessibility.
- Sensitive to font rendering and timing, so it fails for reasons unrelated to the change.

**Why not chosen:** It answers "did this look change" when the question is "does this follow the
system". Snapshots may be added later for the shell, alongside these checks.
