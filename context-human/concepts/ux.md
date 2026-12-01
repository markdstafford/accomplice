---
created: 2026-11-30
last_updated: 2026-11-30
status: active
roadmap: foundation
---

# UX

How the client is shaped and how it behaves when the user works in it. This concept owns the principles
the interface follows, the structure of the window, the modes that take it over, where things are found
and changed, and how the app tells the user what happened or what is wrong. It does not own what a view
is or what done and mute mean (`views`, `attention`), which properties exist (`properties`), or the
detailed rules for how screens are drawn: tokens, component states, and measurements live in the design
system (`context-agent/wiki/design-system.md`).

## Principles

- **The list is for moving; the reading pane is for reading.** Attention goes to the selected item, so
  the list stays quiet and the preview gets the room.
- **Calm by default.** Regions are separated by space and tone, not lines. Color carries meaning (status,
  attention, the accent on what is selected) and is otherwise absent.
- **Alignment is a first-order rule.** Each pane has one text edge and one edge for fills, and bars in
  neighboring panes share a center line.
- **Keyboard first.** Every action has a shortcut, and the mouse is always a complete alternative.
- **Things stay where they are.** Opening a panel or a mode does not move the content beside it unless
  the user asked for that. Rows animate when an item changes on its own, such as a new message moving it
  up. They do not animate when the user switches views or enters a mode.
- **Defaults, then choice.** The app ships with one considered look and lets the user change the parts
  that are a matter of taste: theme, accent, typeface, density, motion, and shortcuts.
- **Readable for everyone.** Text and controls meet WCAG AA contrast in every theme, including ones the
  user imports.
- **Say what is true, and what is safe.** A message names what happened, what the user can do, and, when
  something failed, what was not lost.

## The window

The window has three parts.

- **A toolbar across the top.** From the left: a button for the views column and a button for the chat
  column; the name of what is showing, with its counts; a search field that also accepts questions; and,
  on the right, a button to triage the view, the view's settings, and the app's settings.
- **A left column.** It shows either the views or the chat. Pressing the toolbar button that is already
  selected hides the column.
- **The content area.** A list of items with a preview of the selected item beside it. The user drags
  the gap between them to change the preview's width, and each view remembers its own width.

There is no footer. Counts sit beside the view's name in the toolbar and read as unread and total.
Counts are hidden whenever the list may be stale or unknown.

### The left column

- The **views** column lists To do with its count, the views the user has pinned, and an entry for
  browsing all conversations.
- When the column is hidden, moving the pointer to the window's left edge shows the views. They leave
  when the user picks one or moves the pointer off them.
- The user can drag the column's width.

### Finding and managing views

To do and pinned views open from the left column with a plain title. Browsing all conversations shows
the views of that collection as chips in the toolbar. Each chip carries the view's unread count. When
there are more views than fit, the last chip opens a menu listing every view, with search, reordering,
pinning, and a way to create one.

The view settings button opens a menu for the current view: its name, which properties rows show and in
what order, which properties are pinned in the preview, filter, sort, and group, and whether the view is
pinned. Each setting opens a panel in the same menu. Views that ship with the app cannot be deleted, and
To do's filter cannot be changed, because `attention` decides what belongs in it.

### Rows and the preview

- A row shows the item's title and the properties its view chooses. The selected row has a pale accent
  fill and a thin accent outline, so its own colors and tags stay readable. Keyboard focus is a thicker
  outline drawn outside the row, so the two are never confused.
- The preview shows the selected item. Actions on the item (done, mute, ask about it, open it in its
  source) are icon buttons at the top of the preview, each with a tooltip that names it and its
  shortcut. The same actions are in the row's context menu.

## Modes that take over the window

Three modes replace the normal content. In each, the app's settings button leaves the toolbar, and one
control returns the user to where they were.

- **Settings** is a page, not a dialog. The left column lists the sections (Sources, AI, Appearance,
  Keyboard) and the content area shows the selected one.
- **Full chat** puts the chat in the content area and the chat history in the left column.
- **Triage** hides the left column and shows one item at a time (see `views` for what triage does).
  The queue appears as a column of circles beside the item, one per item, each showing the decision
  made.

## Search, questions, and chat

- **One field.** Typing in the toolbar's search field opens a panel of ranked results: conversations,
  topics, and views. The highlighted result is previewed beside the list with the items related to it,
  which the user can open with a number key. The last entry hands the query to chat as a question.
- **Chat starts from the same field** as a panel dropped from it. From there the user can pin it into
  the left column in place of the views, which leaves the list and preview where they are, or expand it
  to fill the content area. Leaving full chat returns to wherever it was entered from.
- **What a chat is about.** By default a chat is about the current view, not the selected item. Most
  questions span items; the row and preview already answer the common questions about one.

## Telling the user what happened

### After an action

The confirmation appears where the thing was.

- When the affected row is on screen, including when the user acted from the preview or on several rows
  at once, the row is replaced in place by a quiet marker that says what happened and offers Undo.
  Several rows acted on together leave one marker.
- Each marker leaves on its own after a few seconds. Undo works back through recent actions, most recent
  first, and the shortcut hint sits on the marker it would undo next.
- The count in the toolbar changes when the user acts, not when the marker leaves.
- A small notice at the bottom of the content area is used only when there is no place on screen for a
  marker: the item is not in the current list, the thing acted on is not a row, or the row is scrolled
  out of sight.
- A failed action returns the row in place with a message and a way to retry.

Priya marks three To do items done in a row, then presses Undo once. The third item is selected again,
the first two still show as done, and the shortcut hint has moved to the second.

### When there is nothing to show

Each state says what is true and what happens next, with at most one button.

- **Empty.** Centered in the content area, with the preview hidden. It is the one state that is good
  news.
- **Loading.** Placeholder rows and a placeholder preview, shown only if loading takes more than a
  moment.
- **A view failed to load, or the service is not running.** These share one layout, centered with the
  preview hidden. Rows are held back, not shown stale.

### When something is wrong

- **Healthy:** nothing is shown.
- **Degraded** (the app still works, for example a source needs to be reconnected): a warning icon
  appears in the toolbar. Selecting it says what is wrong and where to fix it.
- **Broken** (what the user is looking at is wrong or out of date): the icon, and a banner at the top of
  the list. When the list itself has to be held back, as when the service is not running, the centered
  state described above takes the banner's place.

## Settings

- **Changes save as they are made.** A small confirmation appears beside the field. Text fields save
  when the user leaves them.
- **Deliberate actions keep a button.** Anything that leaves the machine or cannot be quietly undone,
  such as submitting an API key or disconnecting a source, is submitted on purpose, and destructive ones
  ask first.
- **Adding a source is a checklist** on the Sources page. Each step shows its state, and progress is
  kept if the user leaves, because part of the work happens in the source's own site.
- **Appearance** holds theme, accent, typeface, density, and motion style with its speed.
- **Keyboard** lists every action with its shortcut and lets the user change it.

## Keyboard

- A shortcut is drawn the same way everywhere: one key cap for a single key, caps side by side for keys
  held together, and a small "then" between caps pressed in sequence.
- A sheet listing every shortcut opens with `?`.
- Sequences are used for navigation only, so the keys that act on an item respond at once.
- Escape, Return, and the arrow keys cannot be reassigned.
- Shortcuts are the user's settings and follow them between machines.

## Motion

Rows move when items change (see `views`). The user chooses one of four styles and, for each style
except calm, a speed. Switching views shows the new list without motion. When the system asks for
reduced motion, the calm style is used.

## Window sizes

- **Wide:** all three parts are in place.
- **Narrower:** the left column hides by itself and opens over the content when asked for, so the list
  and preview keep their room.
- **Narrow:** the preview moves below the list. It is never removed.

## Relationships

- `views` — what a view is, its settings, live movement, acting on items, and what triage does; this
  concept says where those appear in the window.
- `attention` — what done and mute mean, To do, and the action record, where an undo is recorded like
  any other action.
- `properties` — the properties that rows, the preview, and view settings show.
- `sources` — the connection steps and health states that Settings and the trouble indicator present.

## Constraints and decisions

- The app must have a clear and delightful design; defaults are supplied and made configurable where
  possible; defaults are Catppuccin, Inter, and a dense layout; contrast meets WCAG AA; no one-off
  styling (user, 2026-11-30).
- Settings is a page mode, chosen over a dialog, because some sections need room (user, 2026-11-30).
- Borderless surfaces, chosen over hairlines and inset panels: the list is for navigating and attention
  goes to the reading pane (user, 2026-11-30).
- The selected row keeps its own colors, because rows will carry colored single-select values and
  several tags (user, 2026-11-30).
- A toolbar across the window, chosen so search and its shortcut are obvious; no footer (user,
  2026-11-30).
- To do and pinned views show a plain title, with no view chips (user, 2026-11-30).
- Chat is entered from search, can be pinned in place of the views or fill the content area, and is not
  usually about one item (user, 2026-11-30).
- Nothing is shown when everything is healthy; an icon when degraded; an icon and a message when broken
  (user, 2026-11-30).
- The confirmation appears where the thing was; markers leave on a timer; Undo is a stack (user,
  2026-11-30).
- Changes to settings save as they are made, except deliberate and destructive actions (user,
  2026-11-30).
- Adding a source is a checklist, chosen over a wizard (user, 2026-11-30).
- Density is one global setting; preview width is remembered per view (user, 2026-11-30).
- The typeface is a setting, with Inter as the default (user, 2026-11-30).
- The view settings menu follows Notion's closely; its first design is accepted as close enough to build
  from and refine (user, 2026-11-30).
- Shortcuts are stored with the user's settings; sequences only for navigation; some keys are fixed
  (user, 2026-11-30).
- The preview is never removed; in a narrow window it moves below the list (user, 2026-11-30).

## Open edges

- **Other kinds of item.** Whether participants and topics each get their own entry in the left column
  with their own view chips.
- **Triage's end.** What the end of a triage queue shows, and which view it recommends when the view is
  clear.
- **The triage queue in a long view.** How the column of circles shows that more lie above and below.
- **Theme import.** Accepting a theme from another tool and showing what was adjusted for readability.
- **Text size.** A zoom setting separate from density.
- **Ranking search with embeddings,** so a search finds items that mean the same thing in other words.
