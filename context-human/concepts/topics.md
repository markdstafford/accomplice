---
created: 2026-11-28
last_updated: 2026-11-28
status: active
roadmap: foundation
---

# Topics

The subjects a user's work is about. A **topic** is a named subject that conversations and other items
can belong to: a feature, a project, a launch, a customer account, a hiring effort. Topics are items in
their own right, with properties (see `properties`). This concept owns what a topic is, its status, the
user's relationship to it, how conversations are assigned to topics, and a topic's weight as a signal.
It does not own how that signal turns into a conversation's attention or importance (`attention`), how
views group by topic (`views`; topic membership is an ordinary reference property), or how
conversations themselves form (`conversations`).

## What a topic is

Every topic has a stable identity and these properties:

- **Name**, and a **description** in plain language of what belongs to it ("the MCP endpoint: our
  server for AI clients, its tools, authentication, and customer setup"). The description is text, used
  for reading and for assignment.
- **Status**, a choice: **active** (work happening now), **upcoming** (future work the user wants
  information collected for ahead of time), or **archived** (past work that generally deserves less
  attention).
- **People**: references to other participants who own or work on it, for reading and for
  assignment ("Enzo's team owns the backend"). This list describes the topic; it is not how the user's
  own relationship is expressed (see below).
- **Mappings**: places and work items that belong to the topic (see Assigning).

Topics start with what the user declares: the user creates a topic, names and describes it, sets its
status, and states their own relationship to it. Finding topics automatically comes later and adds
topics through the same contract.

### Personal and shared topics

A topic declared by a user is **personal**: only that user sees it and its assignments. Topics shared
across a company (a company-wide project list) fit the same contract later; even then, the user's
relationship to a topic and its weight stay personal.

## The user's relationship to a topic

The user's own relationship to each topic is a personal labels property, and it is the only place the
user's ownership is expressed:

- **Owner**: the user is responsible for it ("a feature I own").
- **Contributor**: the user works on it.
- **Following**: the user wants to know what happens, without working on it.

Creating a topic doesn't make the user its owner. Priya creates her launch topic as Owner; Enzo creates
an upcoming hiring topic as Following and does not become its owner. If Priya removes her Owner label,
the ownership signal stops, whatever the topic's people list says.

## Assigning conversations to topics

A conversation can belong to any number of topics; topic membership is a reference property on the
conversation. For each conversation and topic, Accomplice keeps every **basis** for or against
membership, and decides membership in this order:

1. **The user's choice.** If the user added the conversation to the topic, it belongs; if the user
   removed it, it doesn't, whatever the other bases say. A removal stands as the conversation grows,
   until the user adds it back, and says nothing about other conversations.
2. **An explicit mapping.** If there is no user choice and the conversation qualifies under one of the
   topic's mappings, it belongs.
3. **A model judgment.** Otherwise, a model judges the conversation against the topic's description,
   using its content and local-embedding similarity. It belongs if the model says so.

Each basis records its evidence and the visible messages it covered, like every derived value.

### What qualifies under a mapping

A mapping names a place (a Slack channel), a grouping in a source (a Linear project or label, a GitHub
repository, a Pylon account), or a work item. A conversation qualifies when:

- it has a message in a mapped place;
- it has a message in a work item's own discussion place (a Linear issue's comment thread, a Pylon
  ticket's conversation), and the user can see the source relationship connecting that work item to a
  mapped item or grouping. An engineer discussing rollout options in the comment thread of an issue in
  Priya's mapped Linear project qualifies without anyone pasting a link, as does a ticket in Curtis's
  mapped Pylon account; or
- it references a work item that is mapped, or that the source itself records, visibly to the user, as
  belonging to a mapped grouping: a Linear issue that Linear records as part of the mapped project, or
  that Linear or Pylon records as linked to the mapped customer account.

A reference alone doesn't carry a topic further. Curtis maps a customer's Pylon account and Slack
channel. An engineering thread links a Linear issue about that customer:

- if Linear records that issue as linked to the customer's Pylon ticket or account, visibly to Curtis,
  the thread qualifies under the mapping;
- if not, the thread may still be assigned by model judgment against the customer topic's description;
- if neither supports it, it stays unassigned. A Linear link Curtis can't resolve contributes only what
  the visible message shows.

### When membership is reconsidered

Membership for existing conversations is reconsidered, not only for new ones, when:

- the conversation changes (new, edited, or deleted messages);
- the topic's description or people list changes (model judgments are redone; both feed the model);
- a source fact used to qualify a mapping changes, such as an issue moving into or out of a mapped
  project or Linear correcting an issue's customer: both the topic the conversation qualified for and
  any topic it now qualifies for are reconsidered;
- a mapping is added, edited, or removed (rows that qualified under a removed mapping lose that basis,
  yesterday's as well as tomorrow's);
- the user's access changes.

The user's own additions and removals, and any other basis that is still valid, stand through all of
these.

### Permissions

Assignment follows the permission rule in `properties`, per basis. If Priya leaves a private channel
and a model judgment rested on a message there, that judgment and its explanation are withdrawn for her
at once. If another basis she can still see establishes membership (her own addition, a mapping of a
public channel), the conversation stays in the topic on that basis. If the private message was the only
support, the conversation leaves the topic, and stops sending that topic as a signal to `attention`,
until it is reconsidered from what she can see.

### When conversations merge or split

Assignment follows the rows the user can see, under the `conversations` contract:

- A merged conversation's membership in each topic is decided by the same order. A user choice on
  either part wins over any mapping or model basis. If the parts carry conflicting user choices for the
  same topic (Priya removed part A from docs and added part B), the more recent choice wins, and both
  are kept.
- On a split, each user choice returns to the parts holding the messages it covered; a choice made on
  the merged conversation applies to each part that holds messages it covered. Mapping and model bases
  are recomputed for each part. A new conversation the next day starts with no user choices.

## A topic's weight as a signal

Each topic has a **weight** for the user: low, medium, or high, an ordered choice. The **computed
weight** comes from the user's strongest relationship and the topic's status:

| Relationship | Active | Upcoming | Archived |
| --- | --- | --- | --- |
| Owner | high | medium | low |
| Contributor | medium | medium | low |
| Following | medium | low | low |
| None | low | low | low |

"None" covers a topic where the user holds no relationship label, for example after removing their
only one. If Priya removes Owner from her active launch and has never set its weight, its computed
weight becomes low; the topic and its assignments remain, and `attention` still receives it, with low
weight and no relationship.

The user can set a topic's weight directly; that **effective weight** wins over the computed one and
survives status and relationship changes. Archiving sets the computed weight to the archived column's
value, which may or may not change it (Priya's owned redesign goes from high to low; Enzo's followed,
upcoming hiring topic stays low), and preserves any weight the user set: if Priya has set her redesign
to high, it stays high until she changes it.

Weight is a signal, not an attention value. For each conversation, `attention` receives every topic it belongs to,
with that topic's effective weight and the user's relationship. A conversation about both the MCP
endpoint and docs passes both. `attention` decides how they combine into the conversation's attention and
importance. That is how Priya's untagged rollout discussion reaches her: the thread belongs to the
launch she owns, which weighs high, so `attention` considers it even though nobody tagged her; the open
decision in it is what makes it input. When Enzo follows his upcoming hiring topic, a conversation about
a candidate carries that topic's low weight and his Following relationship; what it asks of him is
still `attention`'s call.

## Changing topics

- **Renaming** keeps the topic's identity, assignments, and weight.
- **Changing the description or mappings** keeps identity and can change computed membership (see When
  membership is reconsidered); the user's own additions and removals stand.
- **Archiving** changes the status and recalculates the computed weight (see the weight table);
  assignments and any weight the user set stay.
- **Deleting** removes the topic and its assignments for that user; conversations are untouched.

### Merging two topics

When the user merges topic B into topic A:

- A's identity continues; B is recorded as merged into A, and references to B lead to A.
- A's name, description, status, and people stay; the user can edit them afterward.
- The user's relationship labels from both topics are combined; if the user set a weight on either,
  the more recent one becomes A's effective weight.
- Mappings from both are combined.
- For each conversation, the user's choices from both topics carry over; if they conflict (removed from
  B, added to A), the more recent wins, and both are kept.
- Model judgments are redone against A's description.
- Every carried basis records which original topic it came from, so membership after the merge can be
  explained.

Merging Priya's mapped project topic (B) into her manually maintained one (A) keeps A's description and
her manual assignments, adds B's channel mappings, and re-judges model assignments against A's
description.

## Relationships

- `properties` — topics are items; status and weight are choices, relationship is labels, membership
  and people are references; the user's corrections win; each basis follows current permissions.
- `participants` — the people on a topic are participants.
- `conversations` — conversations are assigned to topics; merges and splits carry assignments under the
  rules above.
- `sources` — supplies the places, groupings, and work items that mappings point at, and the source
  records that qualify an indirect reference.
- `attention` — receives each conversation's topics with their effective weights and the user's
  relationship, and decides attention and importance.
- `views` — groups and filters by topic through the membership reference.

## Constraints and decisions

- Topics are needed in the first release as a signal for importance, starting with what the user owns or
  works on (user, 2026-11-28, from experiment 10).
- Topics address active work, upcoming work collected ahead of time, and archived work that generally
  receives less attention (user's coverage list, 2026-11-21).
- Topics are declared by the user first; automatic extraction comes later (user, 2026-11-28).
- The user's choices win over inferred assignments and weights (user, 2026-11-27).
- Assignment never draws on material the user can't see (`app.md`, `properties`).

## Open edges

- **Automatic topic extraction**: Accomplice proposing new topics from recurring subjects; proposals
  become topics through the user, like any declared topic.
- **Shared company topics**: one topic list for many users, with personal relationships and weights.
- **Topics on other items**: decisions, commitments, and work items belonging to topics, through the same
  membership reference.
- **Topic hierarchy** (a launch inside a product area) is not defined yet.
- **Tuning** the weight table against real use.
