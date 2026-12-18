---
created: 2026-11-28
last_updated: 2026-12-17
status: active
roadmap: foundation
---

# Properties

How every item in Accomplice describes itself. An **item** is anything Accomplice keeps and shows: a
conversation, a participant, a topic, and later decisions, commitments, and other kinds of signal. Each
item carries **properties**, named values such as a conversation's summary, its attention, or its last
activity. This concept owns what a property is: its kind, where its value comes from, who it applies
to, how it records its origin and stays current, and what views and search can do with it. It does not
own which properties each kind of item has (that list is the property schema, planned for
`context-agent/wiki/property-schema.md`), how any particular value is computed (the concept that owns
the item or the judgment, such as `conversations` or `attention`), or how a view is defined (`views`).

## Items and properties

Every item has a stable identity and a set of properties. A property has a **definition**, shared by
every item of that kind, and a **value** on each item. The definition states:

- the property's name and the kind of item it belongs to;
- its **kind**: what values it holds;
- its **origin**: where its value comes from;
- its **scope**: whether the value is the same for everyone or personal to one user.

A computed value is in one of three states, and the difference is never hidden:

- **Pending**: no computed result is available for this user. That covers a value never computed (a
  new conversation's ask before its first generation finishes) and a value withdrawn because the user
  lost access to material it drew on (see Scope). A pending value must not be shown or used as if it
  were empty.
- **Empty**: computed, and there is nothing to hold. A conversation with no open request has an empty
  ask. Views show empty values as their own group.
- **Set**: computed, with a value.

## Kinds

The kind decides what a view can do with a property. The rule of thumb: a property belongs in a view's
filter, sort, and group settings only when it has a small set of meaningful values or a natural order.
Free text doesn't, however useful it is to read.

| Kind | Holds | Example | Filter | Sort | Group | Search |
| --- | --- | --- | --- | --- | --- | --- |
| Choice | one value from a fixed, ordered set | attention: none, watch, input | yes | by the set's order | yes | no |
| Labels | any number of values from a fixed set | a participant's relationship to you: manager, team, VIP | yes | no | yes, one group per label | no |
| Flag | true or false | muted | yes | yes | yes | no |
| Reference | one or more other items | participants, topics | yes, by item | no | yes, by item | by the item's name |
| Date | a point in time | last activity | by range | yes | by period (today, this week) | no |
| Number | a count or measure | message count | by range | yes | by range | no |
| Text | free text | title, summary, the ask shown on a row | no | no | no | yes |

Multi-valued properties (labels, and references to several items) put an item in **every group it
qualifies for**. A participant who is both your manager and a VIP appears under both labels; a
conversation with two topics appears under each topic. An item whose grouping property is confirmed empty
appears in the empty group; an item whose grouping property is pending appears in a separate "not yet
known" group.

Text properties are for reading, search, type-ahead, and finding related items. When a view needs to
act on what a text property says, the item gets a **companion choice property** instead of a filter on
text. A conversation's outcome is text ("ship the default-open change"); its outcome status (unachieved,
achieved, abandoned) is the choice a view filters on.

## Origins

Every property has one origin, which decides who may change its value and when it changes.

| Origin | Value comes from | Changes when | Example |
| --- | --- | --- | --- |
| Source | a source tool, mapped by its connector | the source reports a change | a conversation's places, an account's profile name |
| Rule | a fixed computation over other data | its inputs change | message count, lifecycle |
| Model | an AI task, run through the configured provider and model for that task | its inputs change, after a pause (see Freshness) | summary, asks, outcome |
| User | the user, directly | the user changes it | a topic's owner, a note on a correction |

Some properties are judgments the user can correct, such as a conversation's attention. For these, the
computed value and the user's value are kept side by side. **The user's value wins** wherever the
property is shown or used, and the computed value is kept so Accomplice can explain the difference and
learn from it. A correction stays in force until the user removes it or the item changes in a way the
owning concept defines as starting fresh; `attention` defines that for an item's attention and
importance, and `participants` for a participant's importance.

## Scope

- A **shared** property has the same value for every user who can see the same material. A
  conversation's summary and participants are shared.
- A **personal** property belongs to one user. Attention, importance, and the asks of you are personal: the
  same conversation can need one person's input and ask nothing of another.

Values are computed only from material the user can see. When two users can see different parts of an
item, such as a conversation that spans a private channel, each sees values computed from their own
visible material. A summary never carries content from messages the viewer can't read.

**Current permissions come first.** When a user loses access to material, every value that drew on it,
shared or personal, is withdrawn for that user at once: it stops appearing in rows, the preview, search
results, and the "why" behind a judgment. Until Accomplice recomputes the value from what the user can
still read, it is pending for that user. Freshness never overrides this.

## Text with references

Generated titles, summaries and descriptions of asks follow `content`. Suppose a
title reads “Alex approved the change”. If Priya changes Alex's display name to Alexander, she
sees “Alexander approved the change”. The stored title still refers to the same account. The
reference does not make the title a property the user can filter by.

Recheck a judgment when an input it used changes. Correcting which accounts belong to Alex
can change who Accomplice believes requested work. Renaming Alex cannot.

The brief (`reading`) about what an ask needs is personal. Its evidence includes
any later answer it used. A saved earlier summary keeps its own evidence even after a new
summary becomes current.

## Provenance

Every value records where it came from, so Accomplice can explain any value and tell when it is out of
date:

- **Source values** record which source record supplied the value and when the source last
  reported it. A profile name, for example, comes from a particular Slack or GitHub account.
- **Rule values** record the rule and the inputs it read.
- **Model values** record the AI task, the provider, model, and profile used, and the inputs it read.
- **User values** record when the user set them and any note the user gave.
- Computed values record when they were computed.

"The inputs it read" must be precise enough to tell whether any of them has changed since, including an
edit to an early message, a deleted message, or a change to a rule or policy that fed it, not only
whether new messages arrived. The "why" shown on a judgment is built from this record.

## Freshness

A computed value reflects exactly the inputs it read. When any of those inputs change (a new, edited,
or deleted message, a changed rule or policy, a change in what the user can see), the value is
**stale** until it is recomputed.

- **Rule values** recompute as soon as their inputs change.
- **Model values** regenerate once their inputs stop changing for a short, tunable pause. Ten messages
  with no qualifying pause between them produce one regeneration, after the last one, provided that
  pause comes before the maximum wait expires; the same ten messages split by a pause produce two.
  Continuous activity can't postpone regeneration forever: when the maximum wait expires first, the
  value regenerates from the inputs available at that moment, and later changes (including ones that
  arrive while that generation runs) are eligible for another regeneration under the same pause and
  maximum-wait rules. Items that matter more to the
  user (in To do, or high importance) regenerate first.
- A result never displaces a newer one. If a value's inputs change while it is being computed, the
  result is stale on arrival and doesn't replace a value computed from newer inputs.
- While a value is stale, views may show the previous value marked as stale, as long as the user is
  still permitted to see it (see Scope). If there is no previous value, the value is pending.

Stale values and view operations:

- **Text never decides membership** in a view, stale or not; text can't filter, sort, or group (see
  Kinds).
- **A stale structured value** (choice, labels, flag, reference, date, number) keeps its last permitted
  value for the operations the kinds table allows, so rows don't jump around while a value regenerates.
  The concept that owns the property may instead declare that a stale value is unusable for filtering,
  sorting, and grouping; then the item is treated as pending for those operations until the value is
  recomputed.
- The concept that owns each judgment updates it as soon as it can. In Priya's rollout conversation,
  she answers in Slack; `attention` rechecks her outstanding asks, confirms the one she answered is
  handled, and recomputes her attention from the asks that remain. With none left, attention drops from
  input and the row leaves To do, even if the old ask text is still visible in a preview for a moment.
  Importance stays high throughout.

Every change to a value is an event. Views update live from these events, which is what lets rows
move, arrive, and leave as properties change.

## Properties in views and search

- Views filter, sort, and group only on properties whose kind allows it (see Kinds). The same rules
  apply to every kind of item, so a view over participants or topics works the same way as a view over
  conversations.
- Any property can be shown in a row or when an item is open, whatever its kind. Which properties show,
  and in what order, are view settings, owned by `views`.
- Text properties are indexed for search and type-ahead, and are what related-item search reads.

## Relationships

- `conversations`, `participants`, `topics` — define their items' properties using this contract, and
  own how their own source, rule, and model values are computed.
- `attention` — owns the personal judgments on the items it judges (attention, importance, the asks of
  you), the user's corrections
  to them, and when a correction lapses.
- `lifecycle` — owns lifecycle and outcome status, which are rule-origin choice properties.
- `views` — owns view definitions, pinning, and ordering; consumes the kind rules and value-change
  events defined here.
- `sources` — supplies source-origin values through the common records.
- The property schema (planned, `context-agent/wiki/property-schema.md`) — will list each kind of item's properties
  with name, kind, origin, and scope. Once code exists, the shared contract package is authoritative.

## Constraints and decisions

- Properties are defined over items in general, with conversations as the first kind, so a new kind of
  signal adds properties without changing this contract (user, 2026-11-28).
- Only choice, labels, flag, reference, date, and number properties can filter, sort, or group; text
  is for reading and search (user, 2026-11-28).
- Current source permissions take precedence over showing a stale value (`app.md`, Source permissions
  apply).
- Generated text is metadata: once generated, it behaves like any other property and can be pinned and
  reordered per view (user, 2026-11-27, experiments 1 and 2).
- Model values are generated through the configurable AI provider routing, never a fixed model (user,
  2026-11-28).
- The user's choices win over inferred values (user, 2026-11-27).
- Shared values never include content from material the viewer can't see (`app.md`, Source permissions
  apply).
- The literal property schema lives outside `concepts/` (user, 2026-11-28).

## Open edges

- **User-defined properties**, such as a custom label or a personal priority on any item, fit the user
  origin and the existing kinds; adding them changes no rule here.
- **Choice properties the user extends**, such as adding a value to a set, are not defined yet.
- **History of values** beyond the current value and its provenance (for example, charting how a
  conversation's attention changed over a week) can build on the value-change events.
- **Regeneration budgets**: how aggressively to regenerate model values for low-importance items is a
  tuning question, not a contract change.
