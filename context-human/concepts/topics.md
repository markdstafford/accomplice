---
created: 2026-11-28
last_updated: 2026-12-31
status: active
roadmap: foundation
---

# Topics

The subjects a user's work is about. A **topic** is a named subject that conversations and other items can
belong to, such as a feature, a launch, a customer or a hiring effort. This concept owns what a topic is,
the user's relationship to it, how conversations are assigned to it, and how much weight it carries.

It does not own how that weight affects a conversation's attention or importance (`attention`), how views
group by topic (`views`), or how conversations form (`conversations`).

## What a topic is

The user creates a topic and says what it is about. It has:

- **A name and a description,** in plain language, of what belongs to it. The description is also used to
  assign conversations.
- **A status:** active for current work, upcoming for future work the user wants to collect information
  about now, or archived for past work that generally deserves less attention.
- **People** who own or work on it. This describes the topic. It doesn't say what the user's own
  relationship is.
- **Mappings:** the places and work items that belong to it.

A topic is personal: only the user who created it sees it and what is assigned to it.

## The user's relationship to a topic

The user can be an **owner** who is responsible for it, a **contributor** who works on it, or
**following** it to know what happens. They can hold several of these, or none. Creating a topic doesn't
make the user its owner. If the user removes their owner label, the topic stops counting as theirs,
whatever its list of people says.

## Assigning conversations to topics

A conversation can belong to any number of topics. For each topic, the first of these that applies
decides:

1. **The user's choice.** If the user added or removed the conversation, that stands as the conversation
   grows, until they change it. It says nothing about other conversations.
2. **A mapping.** The conversation belongs if it qualifies under one of the topic's mappings.
3. **A model's judgment** of the conversation against the topic's description and people.

Accomplice keeps every reason for and against, with its evidence. If one goes away, another can still hold
the conversation in the topic.

### What qualifies under a mapping

A mapping names a place, such as a Slack channel; a grouping in a source, such as a Linear project or a
customer account; or a single work item. A conversation qualifies when:

- it has a message in a mapped place
- it takes place on a work item that is mapped or belongs to a mapped grouping, such as the comments on an
  issue in a mapped project
- it links to a work item that is mapped or belongs to a mapped grouping

The source has to record that the work item belongs to the grouping, and the user has to be able to see
that. Suppose Curtis maps a customer's account, and an engineering thread links an issue about that
customer. If Linear records the issue as linked to the customer, the thread qualifies. If not, the mapping
doesn't apply. The model can still assign the thread, or Curtis can add it himself.

### When membership is reconsidered

Membership is checked again when something behind it changes: the conversation, the topic's description,
people or mappings, a fact from the source, or the user's access. Removing a mapping also affects
conversations already in the topic. The user's own additions and removals stand through all of these.

If the user loses access to the evidence for a reason, that reason is withdrawn at once. If nothing else
they can see supports membership, the conversation leaves the topic until it is judged again.

### When conversations merge or split

A merged conversation follows the same order, and a user's choice on either part counts. If two choices
conflict, the more recent one wins. After a split, each choice goes with the messages it covered, and
mappings and the model's judgment are worked out again for each part.

## A topic's weight as a signal

Each topic has a **weight** for the user: low, medium or high. It comes from their relationship and the
topic's status. Work the user owns and is doing now weighs the most. Other current or planned work weighs
less, and an archived topic weighs little. The user can set the weight directly, and that value stands
through changes of status or relationship.

Weight is a signal and doesn't decide attention. `attention` receives every topic a conversation belongs
to, with its weight and the user's relationship. This is how an untagged discussion can reach Priya: it
belongs to a launch she owns, so `attention` considers it, and the open decision in it is what makes it
need her input.

## Changing topics

- **Renaming** changes nothing else.
- **Editing the description, people or mappings** can change which conversations belong.
- **Archiving** keeps what is assigned and any weight the user set.
- **Deleting** removes the topic and its assignments. The conversations aren't affected.
- **Merging** one topic into another keeps the second topic's identity, name, description, status and
  people. Relationships, mappings and the user's choices from both carry over, and the more recent of two
  conflicting choices or weights wins. The model judges conversations again against the description that
  was kept. Links to the first topic lead to the second, and each assignment records which topic it came
  from.

## Relationships

- `properties`: sets how a topic's values behave, how the user's value wins, and how access applies.
- `participants`: the people on a topic.
- `conversations`: the items assigned to topics, and the merges and splits that assignments follow.
- `sources`: supplies the places, work items and groupings that mappings name.
- `attention`: uses each topic's weight and the user's relationship as signals.
- `views`: groups and filters by topic.

## Open edges

- **Finding topics automatically.** Accomplice could suggest topics from recurring subjects, for the user
  to accept.
- **Shared topics** for a whole company would keep relationships and weights personal.
- **Topics on other items,** such as decisions and work items.
- **Topics inside topics,** such as a launch inside a product area, aren't defined yet.
