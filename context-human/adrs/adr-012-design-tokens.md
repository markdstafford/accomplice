---
created: 2026-11-30
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 012: Two layers of design tokens, with contrast guaranteed by a function

## Status

Accepted

## Context

ADR-010 chose Tailwind CSS with design tokens, but didn't say what the tokens are or where their values
come from.

- **Text and controls must always be readable.** We follow WCAG AA, which sets a minimum contrast for text,
  the edges of controls and meaningful graphics.
- **The default theme doesn't pass on its own.** The app uses Catppuccin, and several of its light colors
  are too faint for the roles we need.
- **Themes will vary.** The user picks an accent color, and importing other themes is planned. Each
  combination is one nobody has checked by eye.

## Decision

Design tokens have **two layers**, and a **function** makes the second from the first.

- **The palette layer** is a small set of colors for each theme: backgrounds, text, an accent and status
  colors.
- **The semantic layer** names what each color is for, such as muted text or a control's border. Components
  use only this layer.
- **The function guarantees contrast.** When a color is too faint for its role, the function changes its
  lightness and keeps its hue. Colors that already pass aren't changed.

The shipped themes are made when the app is built. A user's accent or an imported theme goes through the
same function while the app runs.

Type, spacing, corner radius, control sizes and motion are fixed tokens, and don't go through the function.

## Consequences

**Positive:**

- Every theme the app can show meets AA, including ones nobody has looked at.
- Accents and imported themes need no design work of their own.
- There is one place to test contrast (ADR-014).

**Negative:**

- The light theme is darker than published Catppuccin, and an imported theme can look different from its
  original.
- The function is code to design, test and maintain, and it decides how every theme looks.

## Alternatives considered

- **Choose the semantic colors by hand for each theme.** This gives exact control and needs no code. But
  every accent needs its own set, an imported theme has none, and contrast holds only where someone
  checked.
- **Generate every combination when the app is built.** Each one could be looked at before release, and the
  app would ship plain stylesheets. But a theme the user imports doesn't exist at that point.
