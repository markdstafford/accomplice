# UI

Rules for client interface code. The design itself is in [the design system](../wiki/design-system.md);
read it first.

- Import components and tokens from `@accomplice/ui`. Do not define styles in `apps/mac`: no raw color
  values, no arbitrary Tailwind values (bracket syntax), no inline `style`. The lint rule fails the build.
  A genuine exception goes beside the line it covers, with a comment that says why (ADR-014).
- If a screen needs something the library lacks, add it to the library, add it to the design lab in
  every state, and document it in the design system, in the same change.
- Use a Radix primitive for any interactive component Radix provides. Do not hand-roll a menu, dialog,
  popover, tooltip, switch, select, or tabs.
- Components take data as properties. `@accomplice/ui` does not import the SDK or fetch anything.
- Read semantic tokens only. Never reference a palette value from a component.
- Do not pick a color to fix contrast. Change the derivation rule, and let the contrast test prove it.
- Every icon button has a tooltip, an accessible name, and, if it has a shortcut, `aria-keyshortcuts`.
- Register every action once, with its name, default shortcut, and when it applies. Menus, tooltips, the
  shortcuts sheet, and Settings read that registry.
- Selected and focused are different states with different looks. Test both.
- Check every screen in light and dark, in both densities, with keyboard only, and with reduced motion.
- Measure alignment against the 16px text edge and the 8px fill edge before calling a screen done.
- Write UI copy in US English. Say what is true and what the user can do; when something failed, say what
  is safe.
- Use invented data in the design lab, tests, and screenshots. Never real Slack data.
- Preserve behavior when restyling: keep API calls and the existing tests, and change selectors only
  where the markup has to change.
