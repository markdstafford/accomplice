---
created: 2026-11-30
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 013: Design choices that vary by taste are user settings, stored in the service

## Status

Accepted

## Context

People work through their items differently: some scan many rows, some read one at a time, some want
movement and some want none. The product direction is to ship good defaults and let the user change
them. The motion style is already a setting stored in the service (ADR-010), so it follows the user
across clients.

What matters most:

- **Good defaults first.** A new user should not need to configure anything.
- **Settings follow the user.** A second Mac, and later a mobile client, should look and behave the way
  the user set things up.
- **Each option multiplies checking.** Every component has to hold its alignment and contrast in every
  combination of settings, so the set of options has to stay small and deliberate.

## Decision

We will treat the following design choices as **user settings with shipped defaults**, and store them in
the service with the user's other settings.

| Setting | Options | Default | Scope |
| --- | --- | --- | --- |
| Theme mode | system, light, dark | system | global |
| Accent | a hue from the theme's palette | mauve | global |
| App icon | Check or Stack | Check | global (Mac) |
| Typeface | Inter, or the system typeface | Inter | global |
| Density | compact, regular | compact | global |
| Motion style | slide, lift, crossfade in place, calm | slide | global |
| Motion speed | slow, relaxed, normal, brisk, fast | normal | per motion style, except calm |
| Keyboard shortcuts | any allowed binding per action | the shipped set | global |
| Preview width | a share of the content area's width | 44% | per view |
| Log rejected events | on, off | off | global |

- **Applied in the client.** The client reads these settings and applies them as overrides to the design
  tokens (ADR-012) and to its shortcut registry. The service stores and returns them and does not
  interpret them.
- **Not settings.** The shape of the shell and the layout rules are the same for everyone. Code and
  secrets are always set in Fira Code.
- **Typefaces ship with the app.** Every typeface on offer is bundled or supplied by the system. The
  client never loads a font over the network.
- **System accessibility settings win.** When the system asks for reduced motion, the client plays the
  calm style and leaves the saved motion choice unchanged.
- **Adding a setting is a deliberate change.** A new option is added to this table by amending this ADR,
  not introduced by a feature on its own.

## Conversation preferences

The service stores five global conversation preferences. Each applies across clients
and in list, reading and triage modes.

| Setting | Choices | Default |
| --- | --- | --- |
| Avatars | Show or hide the avatar column | Show |
| Dates | Relative and calendar, relative only, calendar only | Relative and calendar |
| Times | System, 12-hour, 24-hour | System |
| Place divider alignment | Right or center | Right |
| Follow-up times | Hover or keyboard focus, always | Hover or keyboard focus |

A reader who chooses 24-hour times in Catch up should see the same times in To do.
Separate preferences per view would make the display harder to predict and multiply the
combinations to test. Each view still determines which properties appear under Details.

Every combination must leave timestamps reachable by keyboard, links visible and completed
tasks recognizable. The brief trial (`reading`) has a temporary
selector. It adds no permanent preference.

## Consequences

**Positive:**

- The app looks and behaves the same on every device the user signs in to.
- One storage path and one settings screen cover every design preference.
- A short, named list of options keeps the amount of checking bounded.

**Negative:**

- The client cannot apply the user's settings until it has reached the service, so it starts with the
  defaults and may change appearance once connected.
- Settings that suit one machine (a shortcut on a particular keyboard, a preview width on a small
  screen) follow the user to machines where they suit less well.
- Changing the set of motion styles changes a value the service already stores, so saved values need a
  mapping.
- ADR-010 describes five motion styles. The set is now the four in the table above; ADR-010's stack
  decision is unaffected.

## Alternatives considered

### Option 1: Keep design preferences on each device

Store these choices in the client, per installation.

**Pros:**

- Available before the service answers, with no change of appearance on connect.
- Each machine can differ: a different shortcut set or density per keyboard and screen.

**Cons:**

- The user sets everything up again on each device.
- A second place for settings, beside the service's, with its own storage and migration.

**Why not chosen:** Settings following the user matters more than per-device variation, and the service
already stores the motion setting this way.

### Option 2: Make density and motion settings of each view

Store these choices on the view, alongside its filter and sort, so one view can be compact and another
regular.

**Pros:**

- Matches how people use different views: a dense list for scanning, a roomier one for reading.
- Follows the pattern of tools where each view carries its own layout options.

**Cons:**

- The app changes density and movement as the user moves between views, which works against a steady,
  predictable window.
- Every view needs these controls, and every new view needs sensible values for them.
- More combinations on screen in one session to keep aligned and readable.

**Why not chosen:** A steady window matters more than per-view variation. Only the preview width, which
depends on what a view shows, is kept per view.
