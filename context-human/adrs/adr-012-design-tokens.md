---
created: 2026-11-30
last_updated: 2026-11-30
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 012: Two-layer design tokens with a derivation function that guarantees contrast

## Status

Accepted

## Context

The Mac client has no design layer yet: it uses system colors and the menu font. ADR-010 chose Tailwind
CSS "with design tokens for themes" but did not say what the tokens are or where their values come from.

What matters most:

- **Catppuccin by default.** The shipped themes are Catppuccin Latte (light) and Macchiato (dark),
  following the system setting.
- **WCAG AA contrast, always.** Text needs a contrast ratio of at least 4.5:1 against its background, and
  the edges of controls and meaningful graphics need at least 3:1.
- **The stock light palette fails that.** Measured against Latte's base color, sapphire is 2.8:1, teal
  3.3:1, green 3.0:1, yellow 2.3:1, the usual muted text (subtext0) 4.4:1, and the usual control border
  (surface2) 1.9:1. Macchiato passes.
- **Themes will vary.** The user chooses an accent (ADR-013), and importing a theme from another tool is
  planned. Each of these is a palette the app has not seen.
- **No one-off styling.** Every component takes its colors, type, spacing, and motion from one place.

## Decision

We will define design tokens in **two layers**, and produce the second layer from the first with a
**derivation function** that guarantees AA contrast.

- **Palette layer.** A small set of inputs per theme: background tones, a text color, a muted text
  color, an accent, and status hues. Catppuccin Latte and Macchiato are two palettes, not special cases.
- **Semantic layer.** What components use: page and sunken backgrounds, text and muted text, the accent
  as a fill, as text, and as a tint, status colors as text and as tints, borders, the focus ring, and the
  overlay treatment. Components never read the palette layer.
- **Derivation.** A pure function from a palette to the semantic layer. Where a palette color fails its
  contrast target in the role it is given, the function moves the color's lightness, keeping its hue,
  until it passes. Colors that already pass are used unchanged.
- **Structure follows the palette too.** The function also chooses treatments that depend on the
  palette's range. Overlays take a tone one step lighter than the page when the palette has room above
  the page color, and a one-pixel edge when it does not.
- **Where it runs.** The shipped themes are derived at build time and delivered as Tailwind theme
  variables. A user's accent or an imported theme is derived in the client at run time by the same
  function, and applied by overriding those variables.
- **No prompt.** The function adjusts colors without asking. A screen that accepts a palette from the
  user says that colors may be adjusted for readability.

Type, spacing, radius, control sizes, and motion durations are tokens in the same file. They are fixed
values, not derived.

## Consequences

**Positive:**

- Every theme the app can show meets AA by construction, including ones nobody tested by hand.
- An accent setting and theme import need no per-theme design work.
- One function is the single place to test contrast (ADR-014).
- Components stay simple: they name a role, not a color.

**Negative:**

- The light theme's accent and status colors are darker than the published Catppuccin swatches, so the
  app is not a pixel match for other Catppuccin tools.
- An imported theme can look different from its source where colors were moved.
- The derivation function is real code to design, test, and maintain, and its rules decide how every
  theme looks.
- Runtime derivation means the token set cannot be a static stylesheet alone.

## Alternatives considered

### Option 1: Hand-written semantic tokens for each shipped theme

A fixed table of semantic values per theme, chosen by eye and checked for contrast once.

**Pros:**

- Exact control over every color in the shipped themes.
- No derivation code; the tokens are a static stylesheet.

**Cons:**

- Each accent option needs its own hand-tuned set for each theme.
- An imported theme has no table, so import would need a different mechanism or would not be offered.
- Contrast holds only for the combinations someone checked.

**Why not chosen:** The accent setting and planned theme import make the number of combinations
open-ended, and a hand-kept table cannot guarantee contrast across them.

### Option 2: Generate the semantic tokens ahead of time for a fixed list of themes and accents

Run a derivation step when the app is built, for each shipped theme and each offered accent, and ship
the results as static stylesheets. Nothing is derived while the app runs.

**Pros:**

- Contrast is guaranteed for every combination the app offers.
- The client ships plain stylesheets and no derivation code.
- Every combination can be looked at before release.

**Cons:**

- Only the listed themes and accents exist. An accent outside the list, or an imported theme, cannot
  be offered without a new release.
- The number of generated sets grows with each theme and accent added.

**Why not chosen:** Theme import needs derivation on the user's machine, for a palette that did not
exist when the app was built.
