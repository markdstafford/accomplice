---
created: 2026-11-28
last_updated: 2027-01-01
status: active
roadmap: foundation
---

# Conversations

The first and central kind of item in Accomplice. A **conversation** is one or more messages working
toward one outcome, wherever they happen: a Slack thread, a run of messages in a channel, or a discussion
that moves from a channel to a direct message and back. This concept owns what a conversation is, how
messages form one, how it keeps its identity as grouping changes, how conversations link to each other,
and what each user sees of them.

It does not own anything personal to a user, such as what a conversation asks of them or whether they
marked it done (`attention`), or whether its outcome has been reached (`lifecycle`).

## What a conversation is

- **One outcome.** A conversation is defined by what it is trying to achieve: answer a question, make a
  decision, ship a change. Sharing a channel, a thread or a topic isn't enough.
- **Any number of places.** One conversation can span several places and sources.
- **Each message in exactly one conversation.** When a message touches two discussions, it belongs to the
  one whose outcome it moves, and the other gets a link.
- **Shared grouping.** Grouping is the same for everyone who can see the same messages and evidence. A
  user's own choices, such as marking a conversation done, never affect it.

## How conversations form

Conversations form as messages arrive, and are reconsidered when the evidence changes.

1. **Start from structure.** A thread, a run of channel messages without a long pause, or an issue's
   comments forms a starting **unit**. A reply joins its thread at once, so it appears within seconds.
   This placement can change later.
2. **Find candidates.** Two units become candidates to join when they refer to the same piece of work,
   such as an issue or a pull request, one links to the other, or they say similar things close in time
   with a person in common. Being a candidate only sends the pair to be judged.
3. **Judge by outcome.** A model decides whether the two pursue the same outcome, are only related, or
   neither. When it isn't sure, they are linked and not merged. A wrong link costs a glance, but a wrong
   merge hides one conversation inside another.
4. **Check for a split.** A unit can hold more than one outcome, and it is checked for that whether or not
   it has a candidate. It is checked again when a message arrives after the outcome was settled. A part
   with its own outcome becomes its own conversation, and is linked as related only if evidence connects
   the two.

Two kinds of weak evidence can't make a candidate:

- **Likeness, when a bot or agent started the discussion or the post recurs.** Two alerts with nearly the
  same text stay separate, even if one person answers both. Explicit evidence, such as a link between them
  or a shared issue, can still bring them to judgment.
- **What a roundup cites.** A weekly digest mentions many things, so its references don't join it to any
  of them.

### Walking through formation

These cases show how outcome decides:

- **The same question in two channels.** One person asks it twice, close together. Both seek the same
  answer, so they merge.
- **A tangent.** Someone raises a side question in a thread, and Priya quotes it into a direct message to
  continue there. The quote connects them, but the side question has its own aim, so they are related.
- **A new bug in a finished change.** A reply to a shipped change reports a bug. Fixing it is a different
  outcome, so it starts a new, related conversation. A reply that says "confirmed, it's live" stays.
- **Two subjects in one run.** A channel turns from rollout options to a hiring question without a pause.
  The run splits into two conversations, with no link, because nothing connects them.
- **A tool that isn't connected.** A Slack thread includes a link to an Amp thread and Amp's notification.
  The conversation holds only the Slack messages, and Accomplice never invents what the Amp thread says.
  Once Amp is connected, its messages are judged like any others. The link alone proves neither shared
  messages nor a shared outcome.

### When evidence changes

If the evidence behind a merge or link is edited or deleted, it is reconsidered. It stands if other
evidence still supports it. Otherwise it is undone, and the reason is recorded.

A join that depends on the same person taking part in both waits until Accomplice knows who they are, and
is reconsidered if that changes. A reply still joins its thread without waiting.

A change in one user's access is different. It changes only what that user sees.

## Identity and history

Every conversation has a stable identity, so links, choices and views keep pointing at the right thing as
grouping changes.

- **On a merge,** one identity continues and the other is recorded as merged into it.
- **On a split,** the identity stays with the part that holds the earliest message. The other part gets a
  new one.
- **The history** records when each change happened, why, and which messages moved. It lets Accomplice
  explain the grouping, and lets the user correct it later.
- **Old addresses follow their messages.** A saved link opens wherever its messages are now, as the reader
  can see them. If they are spread over several conversations, it opens a short list of those the reader
  can see.

`attention` uses this history to decide what happens to the user's done and mute choices.

## Links

Two conversations that aren't the same can still be connected:

- **Related:** they share a topic or origin but have different outcomes. The link shows on both.
- **Mentioned in:** a roundup cites a conversation. The cited conversation says so. The roundup doesn't
  list the conversations it mentions. This applies only when the roundup identifies that conversation,
  such as by linking one of its messages. Citing an issue that two conversations discuss marks neither,
  because nothing says which was meant.

Each link records its evidence.

## What a user sees

Each user sees the shared grouping limited to their own access.

- **Messages:** only those the user can read.
- **Grouping:** units appear as one conversation only if the user can see the evidence that joins them. If
  a message in a private channel is the only thing joining two public threads, Curtis, who isn't in that
  channel, sees two conversations.
- **Addresses and actions:** anything Curtis sees as separate has its own address. A link or action on one
  affects only that one, and never reveals that others see a merge.
- **Everything else:** explanations, links, and generated values such as the summary use only what the
  user can see. A link also needs its target to be visible.

If Curtis gains access to the evidence, the two become one for him. If he loses it, they separate again.
Accomplice records which messages he could see when he acted, so `attention` can apply each action to
exactly what he meant.

## A conversation's own properties

A conversation carries facts from its sources, such as its places, participants and last activity. It also
carries what a model works out: its title, summary, where it stands, who is moving it, what it is trying
to achieve, and how far along it is.

These are shared by everyone who can see the same supporting material. That includes more than messages:
two people who read the same posts can see different participants if only one can see what joins two
accounts. `properties` has the rules for how values stay current.

## Reading across sources

A conversation has one timeline across every place the reader can see. Each message keeps its author,
place, time and wording, even when a split moves it to another conversation. A link opens its target. On
its own, it doesn't make the target part of the conversation. A summary claims to cover only the messages
it used.

## Relationships

- `sources`: supplies messages, references, source identities and events linked across sources, and
  reports edits and deletions.
- `participants`: says who is behind each message, and which are bots or agents.
- `properties`: sets how a conversation's values behave and who sees them.
- `topics`: assigns conversations to topics.
- `lifecycle`: reports when an outcome is settled, which triggers a check of new messages.
- `attention`: judges what each conversation asks of each user, and carries their choices across merges
  and splits.
- `views`: shows conversations as rows.

## Open edges

- **Corrections by the user.** Merging, splitting and moving a message would build on the identity and
  history above.
- **Joining across tools without a link,** such as a Slack question and an issue that never mention each
  other, would use the same steps with more signals.
- **Mentions of issues** could show on the issue itself once work items are items in their own right.
