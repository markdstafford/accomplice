---
created: 2026-11-30
last_updated: 2026-12-31
status: active
roadmap: foundation
---

# UX

How the client is organized and how it behaves when the user works in it. This concept owns the
principles the interface follows, the main areas of the window, the modes that change its layout, how
the app reports results and problems, and how settings and shortcuts behave.

It does not own the rules for views (`views`), how the user goes through an open conversation
(`reading`), or what done and mute mean (`attention`). Layout details, measurements and component states
are in the design system (`context-agent/wiki/design-system.md`).

## Principles

- **The open item gets the attention.** The user scans the list and reads in the preview, so the list
  stays quiet and the preview gets the room.
- **Calm by default.** Space and tone separate areas of the window. Color is used only when it carries
  meaning, such as status or selection.
- **Alignment is a first-order rule.** Things line up within a pane and from one pane to the next.
- **Keyboard first.** The user can do everything from the keyboard, and everything with the mouse.
- **Content stays in place.** Opening a panel doesn't move the content beside it unless the user asked
  for that.
- **Good defaults, with choices.** The app ships with one considered look. The user can change the parts
  that are a matter of taste.
- **Readable for everyone.** Text and controls meet WCAG AA contrast in every theme.
- **Specific messages.** A message names what happened and what the user can do. After a failure, it also
  tells the user which of their work is safe. Features that aren't built yet are marked as coming later.

## The window

```
┌──────────────────────────────────────────────────────────┐
│ Toolbar: current view, search, actions for the window    │
├──────────────┬────────────────────┬──────────────────────┤
│ Left column  │ List               │ Preview              │
│              │                    │                      │
│ Views,       │ The items in       │ The selected item    │
│ or chat      │ the current view   │ and its actions      │
└──────────────┴────────────────────┴──────────────────────┘
```

- **Toolbar.** Names the current view and shows how much is in it. It holds search and the actions that
  apply to the whole view or app.
- **Left column.** Where the user picks a view. To do is always there, followed by the views the user has
  pinned. The column can show a chat instead, and the user can hide it.
- **List.** The items in the current view, one row each. A row shows the title and the properties the view
  chooses.
- **Preview.** The selected item, open to read and act on. It follows the selection as the user moves
  through the list. An action has the same name and shortcut here as everywhere else it appears.

### Views

A **view** is a saved set of items to work through, shown as a list. Most views hold conversations. Each
view has its own filter, order and grouping, and chooses which properties its rows show. To do holds what
needs the user's input, and Catch up holds what changed and is worth reading. The user can adjust these
views and create others.

Views are the main way the user works, so every view stays reachable even when the left column is hidden.
`views` has the full rules.

### Modes

A mode changes what fills the window. Leaving a mode returns the user to where they were.

- **List mode** is the usual state, shown in the diagram.
- **Reading mode** gives the open conversation the whole window.
- **Triage mode** takes the user through a view one conversation at a time, as a fixed queue, and shows
  their progress.
- **Settings** replaces the list and preview with a page. The left column lists its sections.
- **Full chat** replaces the list and preview with a chat. The left column lists earlier chats.

`reading` has the full rules for the first three.

### Narrow windows

The left column hides first, and opens over the list when the user asks for it. If space is still short,
the preview moves below the list. A narrow window never removes the preview.

## Search and chat

Search and chat start from the same field. As the user types, ranked results open in an overlay above the
current view. The overlay works like a small view: the user moves through the results and previews each
one, along with related items, before opening anything. The last result sends the same words to chat as a
question.

A chat is about the current view by default, because most questions span several items. The user can keep
it in the left column beside their work or open it as full chat.

## Telling the user what happened

### After an action

- **The result shows at once,** in the place the action changed if that is still on screen.
- **Undo reverses recent actions, newest first,** in every mode. It keeps working after the confirmation
  is gone.
- **A failed action is reversed,** and the user can try it again.

### When there is nothing to show

An empty view names the reason, such as an import that is still running, so the user can tell it from a
view they have finished. If the app can't load a current list, it reports the problem and hides the old
list.

### When something is wrong

The app interrupts only for problems the user has to fix:

- **Healthy:** nothing is shown.
- **Recovering:** the app is still trying. A small warning appears, and the user can open it to see every
  current problem.
- **Needs the user:** something in use has stopped, and only the user can fix it. A banner names what
  stopped, warns that items may be missing or out of date, and links to the fix. It also appears during
  reading and triage, because these problems are rare and serious. The user can dismiss the banner. The
  small warning stays until the problem is fixed.
- **Unavailable:** the app can't show the list. An explanation takes its place.

## Settings

- **Changes save as they are made,** unless one has to be checked first, such as a shortcut that's
  already in use.
- **Deliberate actions keep a button.** This covers anything that leaves the machine or can't be quietly
  undone. Destructive actions ask for confirmation.
- **Setup can be paused.** Connecting a source includes work on the source's own site, so the app keeps
  the user's progress.
- **Choices of taste follow the user** from one machine to another. ADR-013 lists them.

## Keyboard

- **The user can change shortcuts,** except for the few basic keys that move, confirm and leave.
- **Shortcuts are easy to find.** They appear beside the actions they trigger, and in one full list.
- **Key sequences are only for navigation,** so a key that acts on an item responds at once.

## Motion

Rows animate when something changes on its own, such as a new message moving a conversation up. Switching
views and entering a mode aren't animated. The user chooses the style, and a system setting to reduce
motion overrides it. `views` says when rows move.

## Relationships

- `views`: what each view contains, how it is ordered, and when rows move.
- `reading`: list, reading and triage modes, and correcting a decision.
- `attention`: what done and mute mean, and the record of actions that undo adds to.
- `sources`: the connection steps and health that the app reports.

## Open edges

- **Other kinds of item.** How the user gets to participants and topics.
- **Search and chat.** They may need their own concept once they are designed in full.
- **Theme import.** Accepting a theme from another tool while keeping it readable.
- **Text size.** A zoom setting separate from density.
- **Search by meaning.** Finding items that say the same thing in other words.
