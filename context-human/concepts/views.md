---
created: 2026-11-28
last_updated: 2026-11-28
status: active
roadmap: foundation
---

# Views

How a user works through their items. A **view** is a named, saved way of looking at items: which items
it shows, in what order, grouped how, and which properties it displays. This concept owns what a view
is, the views that ship ready to use, To do and pinned views, how views stay live as items change, and
how acting on an item looks within a view, including triage mode. It does not own what properties exist
or which kinds can filter, sort, or group (`properties`), what an item asks of the user or what done
and mute mean (`attention`), or how screens are drawn (client design, outside the concepts).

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
- **pinned preview properties**: which properties appear at the top of an item's preview, in what
  order;
- **pinned**: whether it appears in the sidebar (see Pinned views).

These are the baseline, not a complete list: later settings, such as coloring rows by a condition
("high importance in red"), join a view's settings without changing anything here.

Filter, sort, and group use only properties whose kind allows it (`properties`); text properties can be
shown and searched but not filtered, sorted, or grouped.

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

These three ship because they are the views the user can't delete. Each has sensible row and pinned
preview properties: To do pins the ask shown on the row (the most important outstanding one) and the
state line; Catch up and All pin the state line.

The user can change a shipped view's sort, grouping, row properties, and pins, but not delete it, and
can't change To do's membership, because `attention` defines it. Everything else, such as active and
important conversations, or a Done & muted view for reviewing done and muted items, the user can build
as their own views, with the same parts, and pin like any other; those they can delete.

### To do

To do is one list across every kind of item `attention` makes eligible, as those kinds arrive: today,
conversations at input; later, work items waiting on the user and commitments that come due. Enzo's To
do can hold a blocked Linear issue waiting on his decision, a GitHub review request, and a commitment
due today, in one list with one count. "How long it has waited" is the age of the oldest outstanding ask among the item's asks, which may
not be the one shown on the row; a
commitment uses its due time; an item with neither uses its last activity.

### Catch up and opening an item

Catch up holds items at watch that have qualifying activity (see `lifecycle`; reactions and edits
count) since the user last **opened** them, including items never opened at all.

An item counts as opened when the user deliberately reads or acts on it: they open it, keep it selected
in the preview past a short, tunable dwell, reply, or mark it done or muted. Passing over a row while
moving through the list doesn't count. Opening is recorded in `attention`'s action record.

When opening an item means it no longer matches Catch up, it stays on screen while it is selected, so
the list doesn't move under the user, and its row leaves when they move on. The view's count, the
expanded pins, and any triage queue follow the filter at once; only the selected row lingers. Nothing
stays on screen after the user loses access to it.

Priya's manager tags her on the launch date: watch, high, not yet opened. It is in Catch up near the
top, and not in To do. If she opened it yesterday and today someone adds a reaction, the reaction is
qualifying activity, so it returns to Catch up.

## Pinned views

The sidebar always shows **To do** with its count. Below it, a **Pinned** section lists the views the
user has pinned, each with its count; each pinned view can expand in place to show its first five
distinct items, taken in the view's order with grouping ignored, so no item appears twice. The section
is hidden when nothing is pinned. Pinning is a setting on the view itself.

All views, pinned or not, are also reachable as chips above the list.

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

How motion looks is a **user setting**, global like the theme, not per view: slide (the default),
spring, crossfade in place, highlight then move, or a calm marker with no motion and a fading accent on
what changed. A system setting to reduce motion uses the calm marker.

## Acting on items in a view

From any view, the user can mark the selected item done, mute it, or undo the last action, from the
keyboard, the preview, or the row's menu. What done and mute mean is `attention`'s.

### In the list

After an action, the item's row stays or leaves according to the view's filter as of now: marking an
item done in Catch up removes it; marking a muted item done in a view of muted and done items keeps it
there. Either
way, selection moves on.

Whenever the selected row leaves, or the user acts and selection moves on, selection goes to the next
row after where the selected occurrence was, skipping any other occurrence of the same item in another
group. If there is no next row, it goes to the previous one; if the view is empty, nothing is selected
and the preview clears.

**Undo** restores the item's previous choice. Whether its row returns depends on the view's filter as
of now. Priya marks a Catch up item done from the row's menu, then undoes. Marking it done counted as
opening it, so with no new activity since, undo clears done but the item stays out of Catch up; it
appears in All. If someone reacts to it after she marked it done and before she undoes, the reaction is
activity since her last open, so undo brings it back to Catch up.

### Triage mode

Triage mode works through a view one item at a time, each filling the pane. Starting it takes the
view's items, in order, as the **session's queue**.

- **Acting** (done, mute) applies as usual and moves to the next item in the queue.
- **Skipping** moves to the next item in the queue for this session only, without any done, mute, or
  other change to the item. Whether it stays in the view follows the view's filter, as for any item. In
  To do, a skipped item still needs input, so it stays and still counts. In Catch up, a quick skip
  before the item counts as opened leaves it eligible; a skip after the dwell has recorded an open
  doesn't.
- **New items** that arrive during the session join the queue at their place in the view's order,
  among the items not yet presented. The current item never changes under the user.
- **Items that stop matching** the view leave the queue.
- **"All caught up"** ends the session when no items remain to present, even if the user skipped some
  that still belong in the view.

If Enzo is halfway through To do and a new input item arrives ahead of his position, it is offered
after his current item among the remaining ones, not lost behind him.

## Relationships

- `properties` — supplies properties, their kinds, which operations each kind allows, and whether a
  value is usable or pending; value-change events drive live views.
- `attention` — defines To do and what done and mute do; supplies attention, importance, asks, and the
  why that views show; its action record says what the user has opened.
- `conversations` — the first kind of item; the merges and splits each user can see.
- `lifecycle` — lifecycle state and outcome status used in filters, and what counts as activity.
- `topics` and `participants` — properties to filter and group by, and later kinds of item to view.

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
- Default views matter as much as building your own (user, 2026-11-21).
- Only the views the user can't delete ship: To do, Catch up, and All; everything else is the user's own
  (user, 2026-11-28).
- A view's settings listed here are a baseline; more, such as conditional coloring, can be added later
  (user, 2026-11-28).
- Reactions and edits count as activity, including for Catch up (user, 2026-11-28).

## Open edges

- **Views over other kinds of item** (participants, topics, decisions, commitments) use the same parts.
- **More view settings**, such as conditional coloring, density, and where the preview sits.
- **Shared views** a team publishes, which each user's own items fill.
- **Saved searches** as views, once text search results can be a view's source.
