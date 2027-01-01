---
created: 2026-11-28
last_updated: 2027-01-01
status: active
roadmap: foundation
---

# Properties

How every item in Accomplice describes itself. An **item** is anything Accomplice keeps and shows: a
conversation, a participant, a topic, and later others such as decisions and commitments. Each item
carries **properties**, which are named values such as a summary or the time of its last activity. This
concept owns what a property is, where its value comes from, whom it applies to, how it stays current, and
what views and search can do with it.

It does not own which properties each kind of item has (`context-agent/wiki/property-schema.md`), how a
particular value is worked out (the concept that owns the item or judgment), or how a view is defined
(`views`).

## What a property is

Every item has a stable identity. A property has one **definition** for each kind of item, and a **value**
on each item. The definition gives its name, its kind, where its value comes from, and whether it is
shared or personal.

A computed value is always in one of three states, and the app never hides which:

- **Pending:** there is no result for this user yet, or it was withdrawn because they lost access to what
  supports it. Pending is never shown or used as if it were empty.
- **Empty:** it was worked out, and there is nothing to hold. A conversation with no open request has no
  ask.
- **Set:** it was worked out and has a value.

## Kinds

The kind decides what a view can do with a property. A property can filter, sort or group only when it has
a small set of meaningful values or a natural order. Free text has neither, however useful it is to read.

| Kind | Holds | Example | Filter | Sort | Group | Search |
| --- | --- | --- | --- | --- | --- | --- |
| Choice | one value from a fixed, ordered set | attention | yes | by the set's order | yes | no |
| Labels | any number of values from a fixed set | a participant's relationship to you | yes | no | yes | no |
| Flag | true or false | muted | yes | yes | yes | no |
| Reference | one or more other items | topics | yes | no | yes | by the item's name |
| Date | a point in time | last activity | by range | yes | by period | no |
| Number | a count or measure | message count | by range | yes | by range | no |
| Text | free text | summary | no | no | no | yes |

An item with several values, such as two topics, appears in every group it belongs to. Empty values form
their own group, and pending values form a separate "not yet known" group.

When a view needs to act on what a text says, the item gets a second property that is a choice. A
conversation's outcome is text, such as "ship the new default". Its outcome status is the choice a view
filters on.

Any kind of property can be shown in a row or an open item. Text is indexed for search and for finding
related items.

## Origins

Every property has one origin, which decides who can change it and when.

- **Source:** a connected tool supplies it, such as the name on a participant's account.
- **Rule:** a fixed computation over other data, such as a message count.
- **Model:** an AI task run through the provider the user configured, such as a summary.
- **User:** the user sets it directly, such as a topic's description.

Some computed values are judgments the user can correct, such as a conversation's attention. Accomplice
keeps both values. **The user's value wins** wherever the property is shown or used. The computed value is
kept so Accomplice can explain the difference and learn from it. A correction stands until the user
removes it, or until something happens that its owning concept treats as a fresh start.

## Scope

- **Shared** properties are the same for everyone who can see the same material, such as a summary.
- **Personal** properties belong to one user, such as attention. The same conversation can need one
  person's input and ask nothing of another.

Every value is worked out only from what the user can see. When two users can see different parts of a
conversation, each gets values from their own part. A summary never carries anything from a message its
reader can't open.

**Current access comes first.** When a user loses access to something, every value that drew on it is
withdrawn for that user at once, from rows, the preview, search and explanations. It is pending until it
is worked out again from what they can still see. No other rule here overrides this.

## Text with references

Generated text refers to accounts and places as `content` describes. If Priya renames Alex to Alexander
for herself, a title that says "Alex approved the change" reads "Alexander approved the change" to her.
The stored title doesn't change, and the reference doesn't make it something a view can filter on.

A judgment is rechecked when something it used changes. Correcting which accounts belong to Alex can
change who asked for something. Renaming Alex can't.

## Provenance

Every value records where it came from, so Accomplice can explain it and tell when it is out of date. A
source value names its source record. A computed value names what made it, when, and the inputs it read.
For AI, that includes the task, provider, model and settings. A user's value records when they set it and
any note they gave.

The record of inputs has to be exact enough to show that any one of them changed: an edit to an early
message or a change to a rule, as well as a new message. The "why" shown on a judgment is built from this
record. Saved text keeps its own evidence after a newer version replaces it.

## Freshness

When an input changes, or the user gains access to more, a computed value is **stale** until it is worked
out again.

- **Rule values** update at once.
- **Model values** wait for a short pause in the changes, so a burst of messages causes one update. There
  is a longest wait, so constant activity can't put an update off forever. New activity is
  worked on before older material.
- **A newer result always wins.** A result whose inputs changed while it was being made never replaces one
  made from newer inputs.

A stale value can still be shown, marked as stale, while the user still has access to what supports it. It
also keeps its place in filters, sorts and groups, so rows don't jump while it updates. The concept that
owns a property can rule that out, and then a stale value counts as pending in views.

Every change to a value is an event. Views use these events to stay live.

## Relationships

- `conversations`, `participants`, `topics`: define their items' properties and how each value is worked
  out.
- `attention`: owns the personal judgments, the user's corrections to them, and when a correction ends.
- `lifecycle`: owns outcome status and lifecycle state, which are choices set by rules.
- `views`: uses the rules for kinds and the change events, and owns which properties a view shows.
- `sources`: supplies values from connected tools.

## Open edges

- **Properties the user defines,** such as a label of their own, fit the kinds and origins above.
- **Choices the user extends** by adding a value to a set aren't defined yet.
- **History of values,** such as how attention changed over a week, could build on the change events.
