---
date: 2026-11-30
status: accepted
superseded_by: null
---
# Button hover tones

**Decision:** Derive opaque primary and danger hover fills in the theme; use the existing deep surface for secondary and ghost hover.

**Rationale:**
- A fill change is visible on glyph-only controls and leaves the control geometry unchanged.
- Primary tries a tone step away from the page first, preserving the same on-accent label and control-edge contrast.
- Danger uses a stronger tint and solves danger text against both tints. Unusual imported palettes may fall back to the resting tone rather than lose contrast.

**Constraints:** The pairing inventory covers actual foregrounds and surfaces. All shipped palettes and accents have a measurable hover step. Hover carries no independent selection or focus meaning.

**Rejected:** Dashed borders and underlines — inconsistent with the design and unreliable on primary icon buttons.
