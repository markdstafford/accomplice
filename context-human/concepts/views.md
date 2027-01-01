---
created: 2026-11-28
last_updated: 2026-12-31
status: active
roadmap: foundation
---

# Views

How a user works through their items. A **view** is a named, saved way of looking at items: which items
it shows, in what order, grouped how, and which properties it displays. This concept owns what a view
is, the views that ship ready to use, To do and pinned views, how views stay live as items change, and
how selection follows changes to membership. It does not own what properties exist
or which kinds can filter, sort, or group (`properties`), what an item asks of the user or what done
and mute mean (`attention`), the areas of the window (`ux`), or how views and their controls are laid
out (the design system, `context-agent/wiki/design-system.md`).

## What a view is

A view belongs to one user and is available on every client they use. An ordinary view applies to one
kind of item: conversations now, and participants, topics, and other kinds later, with the same rules.
To do is the exception and spans every kind (see To do). At minimum, a view has:

- a **name**;
- a **filter**: conditions on properties, combined with "all of" or "any of" (attention is input;
  importance is high; topic is the launch; lifecycle state is not complete);
- a **sort**: one or more properties, each ascending or descending, in priority order (importance high
  to low, then last activity newest first);
- an optional **group**: one property to group by (attention, topic, place);
- **row properties**: which properties each row shows, in what order;
- **shown when open**: which properties show at the top of an open item, in what order, in all
  three modes (see `reading`). A line in that order separates the properties always shown from
  those under **Details**. Row properties are set separately;
- **pinned**: whether it appears in the sidebar (see Pinned views);
- **preview width**: how wide the preview is when this view is showing.

These are the baseline, not a complete list: later settings, such as coloring rows by a condition
("high importance in red"), join a view's settings without changing anything here.

Filter, sort, and group use only properties whose kind allows it (`properties`); text properties can be
shown and searched but not filtered, sorted, or grouped.

When there's no generated title or summary, views show a short excerpt of the message, using only names you're allowed to see. A direct message keeps its own title, with the person's name beside it. A group message is labeled with the people Accomplice can name, which may not be everyone in it.

### Which items a view can show

Before any filter runs, two rules decide which items a view may contain:

- **Visibility**: only items the user can see, with values computed from what they can see. Counts
  follow the same rule; a count never reveals an item the user can't open.
- **Suppression**: an item that is effectively done or muted for the user (see `attention`) is left out
  of every view unless the view's filter explicitly asks for the user's done or mute choice ("choice is
  done", "choice is muted"). Other filters can't bring it back. A view that asks for done or muted items
  is how the user reviews them; it shows every item with that choice, including ones that broke
  through, marked as such. An item that broke through mute or reopened is not suppressed, and appears
  wherever its effective values place it.

### Order

Every view has one stable order, the same on every client:

- **Items** are ordered by the view's sort keys, then by last activity (newest first), then by when the
  item was created (oldest first), and finally by the item's stable identity, so ties always break the
  same way.
- **Groups** follow the group property's own order: a choice's order (input, watch, none), references by
  name (two groups with the same name ordered by the referenced item's stable identity), dates newest
  first. Confirmed-empty values form a group after the others, and pending values a
  "not yet known" group last.
- **Multi-valued groups**: when a view groups by a multi-valued property, an item appears in every
  group it belongs to, but it is still one item: counted once, acted on once.

### Values that aren't usable

For each operation, a view uses a value only when `properties` says it is usable for that operation.
A stale value usually keeps its place, so rows don't jump while it regenerates; a value that is pending
(never computed, declared unusable while stale, or withdrawn because the user lost access) is handled
like this:

- **Sorting**: items whose sort key is pending come after every item with a known value, then follow
  the tie-breaks above.
- **Filtering**: a pending value satisfies no condition, positive or negative. An item whose lifecycle
  state is pending matches neither "lifecycle state is complete" nor "lifecycle state is not complete."
- **Grouping**: the item goes to the "not yet known" group.

A row never keeps a position that only withdrawn evidence could justify.

## Views that ship ready to use

| View | Shows | Sorted by |
| --- | --- | --- |
| **To do** | everything `attention` puts in To do | importance, high to low; then how long it has waited, longest first |
| **Catch up** | items at watch with qualifying activity the user hasn't opened since | importance, high to low; then last activity, newest first |
| **All** | every conversation that isn't suppressed | last activity, newest first |
| **Done & muted** | conversations with the user's current Done or Mute choice | newest choice first |

The user can change the sort, grouping, row properties, what shows when open, and pinning of all
four views.
They cannot delete a shipped view or change which items qualify for To do. `attention`
sets that rule. The user can also create, pin and delete their own views.

When an item is open, To do shows the most important open ask and the state line, and Catch up
and All show the state line. Done & muted starts with topics, people and last activity. It includes conversations
that a choice suppresses elsewhere. Clearing that choice removes the conversation from
Done & muted. The other views apply their current filters to decide where it reappears.

### To do

To do brings every kind of item that needs the user into one list with one count. Today that
means conversations at input. Later, Enzo could also see a blocked Linear issue awaiting his
decision, a GitHub review request and a commitment due today.

For sorting, measure the wait from the oldest outstanding ask. The row may show a newer,
more important ask. A commitment uses its due time. An item with neither uses its last activity.

### Catch up and opening an item

Catch up holds items at watch that have qualifying activity (see `lifecycle`; reactions and edits
count) since the user last **opened** them, including items never opened at all.

An item counts as opened when the user deliberately reads or acts on it: they open it, keep it selected
in the preview past a short, tunable dwell, reply, or mark it done or muted. Passing over a row while
moving through the list doesn't count. Opening is recorded in `attention`'s action record.

When opening an item means it no longer matches Catch up, it stays on screen while it is selected, so
the list doesn't move under the user, and its row leaves when they move on. The view's count and the
expanded pins follow the filter at once; only the selected row lingers. Nothing
stays on screen after the user loses access to it.

Priya's manager tags her on the launch date: watch, high, not yet opened. It is in Catch up near the
top, and not in To do. If she opened it yesterday and today someone adds a reaction, the reaction is
qualifying activity, so it returns to Catch up.

## Pinned views

The sidebar always shows **To do** with its count. Below it, a **Pinned** section lists the views the
user has pinned, each with its count; each pinned view can expand in place to show its first five
distinct items, taken in the view's order with grouping ignored, so no item appears twice. The section
is hidden when nothing is pinned. Pinning is a setting on the view itself.

To do and pinned views open from the sidebar. Every view of a collection, pinned or not, is reachable
when the user browses that collection, where the views appear as chips with a menu listing all of them.

## Live views

Views stay live. When an item's effective values change (a new message, a regenerated value, an
attention judgment, a merge), every view it belongs to updates within seconds:

- rows **move** to their new position, **arrive** when an item starts matching, and **leave** when it
  stops;
- a merge the user can see shows as one row absorbing another; a split as a row dividing;
- the selected row stays selected if it moves;
- if the selected row leaves, for any reason (an action, or a live update such as a confirmed answer),
  selection moves by the rule in In the list.

Everything a user sees change (movement, counts, selection, expanded pins) follows the user's own view
of the items. When Curtis sees two rows that others see merged through evidence he can't read, nothing
moves for him and his count stays two. If he later gains access to that evidence, the rows become one
and the count changes then.

When Priya answers the rollout question, her row stays selected in To do while `attention` shows it as
"you replied · checking." It leaves only when her effective attention falls below input; then
selection moves to the next remaining item, as after any departure.

How motion looks is a **user setting**, global like the theme, not per view. There are four styles:

- **slide** (the default): rows glide to their new place;
- **lift**: the row that changed rises slightly, travels over the others, and lands;
- **crossfade in place**: nothing travels; a row fades out where it was and in where it is;
- **calm**: no motion; the list takes its new order and the row that changed carries a marker that
  fades.

Each style except calm also has a speed the user sets. A system setting to reduce motion uses calm and
leaves the user's choice unchanged. Switching from one view to another is not a live change and shows
the new list without motion.

## Acting on items

After each action or undo, the view applies its filter again, so a row stays or leaves according
to the filter as of now. `reading` describes which row is selected next, how the user moves through
a view in each mode, and how to correct a decision. Losing access removes an item at once, even
from a fixed triage queue.

## Relationships

- `properties` — supplies properties, their kinds, which operations each kind allows, and whether a
  value is usable or pending; value-change events drive live views.
- `attention` — defines To do and what done and mute do; supplies attention, importance, asks, and the
  why that views show; its action record says what the user has opened.
- `conversations` — the first kind of item; the merges and splits each user can see.
- `lifecycle` — lifecycle state and outcome status used in filters, and what counts as activity.
- `topics` and `participants` — properties to filter and group by, and later kinds of item to view.
- `reading` — the three modes for working through a view, selection after an action, and triage
  mode's queue.
- `ux` — the areas of the window that show views, and how the results of actions are shown. The design
  system says where a view's settings appear.

## Constraints and decisions

- Views over the conversation database are the main way the user works; catching up and similar
  moments are views, not separate features (user, 2026-11-21).
- List plus live preview; properties can be pinned and reordered per view, including generated text
  (user, 2026-11-27, experiments 1 and 2).
- Chips plus pinned views in the sidebar, with a built-in To do (user, 2026-11-27, experiment 3).
- Rows move live as values change; the motion style is a global user setting (user, 2026-11-27,
  experiment 5).
- Acting moves selection on, and the row leaves when it no longer matches the view; triage mode is
  also available (user, 2026-11-27, experiment 6).
- Motion styles are slide, lift, crossfade in place, and calm, each but calm with a speed; this replaces
  the earlier set of five (user, 2026-11-30).
- Triage is available on any view, with a fixed queue the user can move back through; no skip action
  (user, 2026-11-30). Undo also works in triage mode (user, 2026-12-16).
- To do and pinned views open from the sidebar; a collection's views are chips when browsing it (user,
  2026-11-30).
- Preview width is remembered per view; density is a global setting, not a view setting (user,
  2026-11-30).
- Default views matter as much as building your own (user, 2026-11-21).
- Done & muted joins the shipped views so a user can clear a decision after the undo history runs
  out (user, 2026-12-16).
- A view's settings listed here are a baseline; more, such as conditional coloring, can be added later
  (user, 2026-11-28).
- Reactions and edits count as activity, including for Catch up (user, 2026-11-28).

## Open edges

- **Views over other kinds of item** (participants, topics, decisions, commitments) use the same parts.
- **More view settings**, such as conditional coloring and other layouts (a table or a board).
- **A snooze action**, alongside done and mute.
- **Triage mode's end**: what the end of a queue shows, and which view to suggest when the view is clear.
- **Shared views** a team publishes, which each user's own items fill.
- **Saved searches** as views, once text search results can be a view's source.
