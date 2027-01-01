---
created: 2026-11-28
last_updated: 2026-12-31
status: active
roadmap: foundation
---

# Views

How a user works through their items. A **view** is a named, saved way of looking at items: which ones it
shows, in what order, grouped how, and with which properties. Views are the main way the user works.
Catching up, for example, is a view and not a separate feature. This concept owns what a view is, the
views that ship ready to use, pinned views, and how a view stays live as items change.

It does not own which properties exist or what each kind can do (`properties`), what done and mute mean
(`attention`), how the user moves through a view (`reading`), the areas of the window (`ux`), or how views
and their controls are laid out (the design system, `context-agent/wiki/design-system.md`).

## What a view is

A view belongs to one user and is the same on every client they use. It covers one kind of item, except To
do, which covers every kind. Its settings include:

- **Name.**
- **Filter:** conditions on properties, where all or any must be true.
- **Sort:** one or more properties, in order of priority.
- **Group:** one property, if any.
- **What a row shows:** which properties, in what order.
- **What an open item shows at the top:** which properties, in what order, and which are folded under
  **Details**. This applies in every mode and is set separately from the row.
- **How it appears:** whether it is pinned, and how wide its preview is.

Settings that are a matter of taste for the whole app, such as how dense rows are, don't belong to a view.

If a conversation has no generated title or summary, its row shows a short excerpt, using only names the
user is allowed to see. A direct message keeps its title, with the other person's name beside it. A group
message is labeled with the people Accomplice can name, which may not be everyone in it.

### Which items a view can show

Two rules apply before any filter:

- **Only what the user can see.** Counts follow this too, so a count never reveals an item the user can't
  open.
- **Nothing done or muted,** unless the view's filter asks for it by name. No other filter brings these
  items back. A muted item that broke through appears as usual, and a view that asks for muted items still
  includes it, marked. A done item that reopened is no longer done.

### Order

A view's order is the same on every client, and ties always break the same way. After the view's own sort,
items go by last activity, newest first.

Groups follow the natural order of their property, such as input before watch. An item in several groups
is still one item: it is counted once, and acting on it once is enough.

### Values that aren't usable

A stale value usually keeps its place (see `properties`), so rows don't jump. A pending value is unknown,
and a view treats it that way:

- **Sorting** puts it after every known value.
- **Filtering** never matches it, even for a condition such as "is not complete".
- **Grouping** puts it in "not yet known", after the group for empty values.

A row never holds a position that only withdrawn evidence could explain.

## Views that ship ready to use

- **To do** holds everything that needs the user.
- **Catch up** holds what the user should know about and hasn't opened, or hasn't opened since it changed.
- **All** holds every conversation that a done or mute choice isn't hiding.
- **Done & muted** holds the user's done and mute choices, newest first. It is where they go to clear one.

The user can change how these look and are sorted, but can't delete them or change what qualifies for To
do, which `attention` decides. They can create views of their own. The ready-made views matter as much as
the ones users build.

### To do

To do brings everything that needs the user into one list with one count, whatever kind of item it is. The
most important items come first, and then those that have waited longest. The wait is measured from the
oldest open ask, even if the row shows a newer, more important one. A commitment uses its due time.

### Catch up and opening an item

Catch up holds items at watch that the user has never **opened**, or that have had activity since they
last did. Reactions and edits count as activity (see `lifecycle`).

An item counts as opened when the user deliberately reads or acts on it: they open it, stay on it for a
moment in the preview, reply, or mark it done or muted. Passing over a row doesn't count.

Opening an item means it no longer matches Catch up. Its row stays while it is selected, so the list
doesn't move under the user, and leaves when they move on. The count changes at once.

## Pinned views

To do is always within reach, with its count. The user can pin other views beside it. A pinned view shows
its count and can open in place to show its first few items, each once. Every other view is reachable from
the collection it belongs to.

## Live views

When an item changes, every view it belongs to updates within seconds. Rows move, arrive and leave. A
merge shows as one row absorbing another, and a split as one row dividing.

- **The selected row stays selected** if it moves. If it leaves, selection moves on as `reading`
  describes.
- **Changes follow what the user can see.** If others see two conversations merge on evidence Curtis can't
  read, nothing moves for him and his count stays at two.
- **A reply is checked first.** When Priya answers a question in To do, her row stays and says her reply
  is being checked. It leaves once `attention` confirms that nothing more is needed.
- **Lost access is immediate.** The item leaves at once, even if it is selected or in a fixed triage
  queue.

Rows move so the user can follow what changed. How they move is a choice for the whole app (see `ux`).
Switching views isn't a change to an item, so the new list appears without motion.

## Acting on items

After every action or undo, the view applies its filter again, and the row stays or leaves accordingly.
`reading` describes what is selected next and how to correct a decision.

## Relationships

- `properties`: says what each kind of property can do in a view and whether a value is usable. Its change
  events keep views live.
- `attention`: defines To do and what done and mute do, and records what the user has opened.
- `conversations`: supplies the first kind of item, and the merges and splits each user can see.
- `lifecycle`: supplies state and outcome to filter on, and defines activity.
- `topics` and `participants`: supply properties to filter and group by.
- `reading`: owns the modes for working through a view.
- `ux`: owns the areas of the window that show views, and motion.

## Open edges

- **Views of other kinds of item,** such as participants, topics and commitments.
- **More settings,** such as coloring rows by a condition, or showing a table or a board.
- **Snooze,** beside done and mute.
- **Shared views** that a team publishes and each person's own items fill.
- **Saved searches** as views.
