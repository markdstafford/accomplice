---
created: 2026-11-30
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 013: Choices of taste are user settings, stored in the service

## Status

Accepted

## Context

People work through their items differently. Some scan many rows and some read one at a time. Some want
movement and some want none. Accomplice ships good defaults and lets the user change them.

- **A new user shouldn't have to set anything.**
- **A second Mac, and later a phone, should look and behave the way the user set things up.**
- **Every option multiplies what has to be checked,** because each component has to look right in every
  combination.

## Decision

Design choices that vary by taste are **user settings with shipped defaults**, stored **in the service**
with the user's other settings. The client reads and applies them.

- **A setting applies everywhere in the app,** unless what a view shows is the reason to change it. Preview
  width is set for each view.
- **The set stays small.** Adding a setting needs the owner's approval. The list is in
  `context-agent/wiki/design-system.md`.
- **The layout isn't a setting.** The shape of the window and the rules for alignment are the same for
  everyone.
- **The system's accessibility settings win.** If the Mac asks for reduced motion, the app follows it and
  keeps the user's own choice for later.

## Consequences

**Positive:**

- The app looks and behaves the same on every device.
- There is one place to store settings and one screen to change them.

**Negative:**

- The client starts with the defaults and can change appearance once it reaches the service.
- A setting that suits one machine, such as a shortcut on a particular keyboard, follows the user to
  machines where it suits less well.

## Alternatives considered

- **Keep settings on each device.** They would be ready before the service answers, and each machine could
  differ. But the user would have to set everything up again on each one.
- **Let each view have its own density and motion.** A view for scanning could be tighter than one for
  reading. But the app would change its look as the user moves around, and there would be far more
  combinations to check.
