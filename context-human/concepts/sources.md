---
created: 2026-11-28
last_updated: 2027-01-01
status: active
roadmap: foundation
---

# Sources

How Accomplice takes in what happens in the tools a user connects. A **source** is one connected tool,
such as the user's Slack workspace. Its **connector** is the part of Accomplice that talks to it. This
concept owns the records every source is turned into, and what every connector has to do.

It does not own how messages are grouped (`conversations`), how accounts are joined into participants
(`participants`), what a message's text means (`content`), or which technology a connector uses (ADRs).

## Common records

Every connector turns its tool into the same five records, so the rest of Accomplice works the same way
whatever the source.

- **Account:** a person, bot or app within one connection.
- **Place:** somewhere messages are posted, with its own audience. A Slack channel, the comments on a
  Linear issue and an email thread are all places.
- **Message:** what an account said in a place. Its reactions and attached files belong to it, and an
  edit, reaction or deletion updates the same record.
- **Activity:** something that happened that isn't a message, such as a review request or a change of
  assignee. It records who did it, when, what it affected and the result, such as the new assignee.
- **Work item:** something with its own state that messages and activities refer to, such as an issue, a
  pull request or a ticket. Its state includes who it is assigned to and who has been asked to act. It is
  separate from the place where people discuss it. The connector reads the current state when the user
  connects, so Accomplice knows about an issue assigned before then.

Each record keeps its identity and link in the source, so the user can always open the original.

A message is ready to use as soon as it arrives. The connector fetches missing names and images
afterwards, so a failed lookup never holds up a message.

### References

A **reference** is a link from a message to something else, such as an issue, a pull request or another
message. The connector records it even when the target's source isn't connected or the user can't see the
target.

A reference shows details of its target only while a user's own access to that target is confirmed.
Without it, a reader of the message sees only what the message itself showed. The same link can therefore
show an issue's title to one user and not to another.

### The same event from two sources

Some messages report an event in another tool, such as a Slack notification that an Amp thread finished.
The notification is kept as its own message, with a reference to what it reports. If the other tool is
connected too, the same event can arrive twice. The two are linked and counted once, but only when the
notification identifies that exact event. Naming the same thread isn't enough.

### Facts about identity and grouping

A source sometimes states that two accounts belong to the same participant, or that an issue belongs to a
project. The connector passes on each fact with what the source confirmed, who can see it, and any later
change. `participants` and `topics` decide what to do with it.

## What every connector does

### Uses the user's own access

The user signs in to the tool, and the connector sees only what that user can see. This stays true when
one company runs Accomplice for many people. The connector asks only for the access it needs and explains
it in plain language. Secrets never live in a client app.

Access changes, so the connector keeps checking it and reports both gains and losses. It follows access as
closely as the source does, down to single messages where a source limits who can see them. An internal
note on a ticket is an example: a user can lose access to the note and keep the ticket. When access is
lost, the affected material is withdrawn, along with anything that drew on it.

### Takes in history and live activity together

Live activity starts when the user connects, without waiting for history. History loads newest first, so
recent work appears first. It reaches back at least to the summarizing boundary, the age at which
`lifecycle` can reduce a conversation to a summary. For a thread still active in that period, the
connector also fetches the earlier messages the user can read, and says so if the beginning is missing.

Where a tool sends events as they happen, changes appear within seconds. Where it doesn't, the connector
checks on a schedule and states how far behind it can be.

The connector stays within the tool's rate limits by slowing down, never by dropping data. Loading history
resumes where it stopped after a restart, and the user can see its progress and any delay.

### Keeps records true to the source

Edits, deletions, access changes and work item changes are passed on with the record they affect, so that
anything built on the old version can be updated. A deleted message is marked deleted and its text is
removed.

The same change can arrive twice or out of order. The latest known state in the source wins, so an older
copy never brings back edited or deleted text.

### Says what it has and hasn't covered

The user has to know when something may be missing, so a connector reports two things, each with its
reason:

- **Live coverage:** current since a stated time, behind and catching up, or in need of the user, such as
  when access has expired.
- **History:** loading, complete for the period it covers, or limited.

The two are separate. Live coverage can be current while older history is still loading.

**Current** means the connector has taken in every change since that time, including edits to older
messages and changes to what the user can see. The time starts after anything the connector couldn't
recover. Neither an open connection nor having the newest message is proof of that.

A **history limit** names a period or a kind of change the source can't supply, such as edits made while
the computer was asleep. Limits stay visible. They are not reported as being behind, because waiting won't
fix them.

After any gap, such as sleep or a lost network, the connector:

1. reports that it is behind
2. rechecks the user's access and withdraws what they can no longer see, before showing private material
   as available
3. catches up on what it missed
4. reports that it is current, along with any history limits

### Fetches originals again when asked

`lifecycle` asks for this when it needs the messages of a summarized conversation back. The request names
the messages, or a place and a period. The connector fetches what the user can still see. For each named
message it couldn't recover, it says whether the message was deleted, is no longer visible, or couldn't be
fetched for another reason. It calls the result complete only when every expected message came back, or
the source guarantees that nothing in that period is missing.

### Sends only what the user approved

Where a tool allows it, the connector posts a reply as the user. It sends nothing without the user's
explicit action, and it sends exactly what they reviewed: the content, the attachments, the destination
and the audience. Every send has one of three outcomes:

- **Confirmed:** the source accepted it. When the message arrives back as live activity, it counts once.
- **Rejected:** the source refused it. The user keeps the draft and sees the reason.
- **Unknown:** no clear answer came back. Accomplice looks for the message in the source, and sends it
  again only if the message isn't there or the source would ignore a repeat. If it can't tell, or too much
  time has passed, the user gets the draft back and is shown where to check.

Anything that depends on the send, such as a commitment to reply, stays open until the send is confirmed.

## How each source fits

Slack is the first source. The others fit the same five records.

| Source | Places | Work items | Typical activities |
| --- | --- | --- | --- |
| Slack | channels and direct messages | none | someone joined or left, a channel changed |
| Linear | an issue's comments | issues | status or assignee changed, blocked |
| GitHub | the discussion on a pull request or issue | pull requests, issues | review requested, checks failed, merged |
| Amp | an Amp thread | none at first | the agent finished, failed, or mentioned someone |
| Pylon | a ticket's conversation | tickets | escalated, reassigned, customer replied |
| Email | an email thread | none | none at first |

## Relationships

- `conversations`: groups messages across places and sources, using references, source identities and
  events linked across sources.
- `participants`: joins accounts into participants, using the identity facts sources supply.
- `content`: says what a message's text means and what must survive translation to and from a source.
- `properties`: receives values from sources, and learns which values are out of date or must be
  withdrawn.
- `lifecycle`: sets how far back history must reach, and asks for originals.
- `attention`: uses activities, such as a review request, as signals.
- `topics`: uses places, work items and grouping facts to decide what belongs to a topic.

## Open edges

- **Longer history.** Importing a year of messages for search would use the same rules over a longer
  period.
- **Writing back other than messages.** Reacting to a message or changing an issue's status would extend
  the sending rules without changing the records.
- **Shared fetching on a company server.** Public material could be fetched once for many users, as long
  as each user still receives only what their own access allows.
