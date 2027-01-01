---
created: 2026-11-28
last_updated: 2026-12-31
status: active
roadmap: foundation
---

# Participants

Who and what takes part in the user's work. A **participant** is one person, agent or bot, however many
accounts it has: Enzo is one participant whether he writes in Slack, comments in Linear or reviews in
GitHub. This concept owns what a participant is, how accounts are joined into one, what each user sees of
it, its relationship to the user, and how much it matters to them.

It does not own what participants said or did (`conversations` and `sources`), how their importance
affects a conversation (`attention`), or who owns a topic (`topics`).

## What a participant is

Every participant has a stable identity, one or more accounts, and a kind:

- **Person:** a human, inside the company or outside it.
- **Agent:** software that does work, such as Amp writing a pull request.
- **Bot:** an automated account that posts reminders, alerts or another tool's events.

The user is a participant too. Their accounts show which messages are theirs, which questions they
answered and what they promised.

A participant whose accounts are all deactivated is marked inactive and kept, so old conversations still
show who said what.

### Agents and the people they work for

The author of a piece of work is the account the source names. When Amp writes a pull request, Amp is the
author. If the source says who started it, that person is recorded as the **initiator** of that one piece
of work, never of the agent as a whole. Two engineers can each have Amp working for them at the same time.
If the source doesn't say, the initiator is unknown and isn't guessed.

### Relays are not the agents they report on

The bot that posts Amp's notifications in Slack isn't Amp. The bot wrote the notification, and Amp did the
work. `sources` can show that both describe one event, but that never joins the two into one participant.

## Joining accounts

Accounts are joined only on **trusted identity evidence**: a system the company trusts for identity says
that two accounts belong to the same actor. Examples are the company directory, a source that verified an
address belonging to one person, and a source's own record linking two accounts. The same rule applies to
people, agents and bots.

These are not enough:

- **Similar names.** Two people named Alex stay two participants.
- **The same email text.** It may be a shared mailbox, or nobody may have confirmed whose it is.
- **The same product or operator.** Two bots from one vendor are different actors.
- **The same event.** Two records of one event say nothing about who the actors are.
- **Conflicting evidence.** If two trusted systems disagree, the accounts stay separate.

Keeping two accounts apart costs little. Joining two people by mistake mixes their messages, relationships
and importance.

### What survives a join

A join can be explained now and undone later, because Accomplice keeps:

- the original account behind every message and activity
- what each join combined, when, and on what evidence
- the accounts the user was acting on each time they made a choice about a participant, such as a label or
  an importance

Choices follow those accounts. If Curtis marked one Alex as a VIP and the two were later joined by
mistake, splitting them gives the label back to that Alex only. If he made the choice while the accounts
were already joined, Accomplice can't tell which one he meant, so it keeps the choice and asks him.

### Conflicting choices on one participant

A join can bring together accounts the user made different choices about. The most recent choice wins for
importance, name and photo, and separately for each label. A value the user chose always wins over one
that came from a profile. The explanation names both choices, and both are kept so a split can restore
them.

## What a user sees of a participant

A participant is shared, but each user sees only what their own access supports: its name, its accounts,
its relationships, its importance, and the reasons for each.

- **Accounts:** an account from a source the user can't see doesn't appear.
- **Joins:** two accounts appear as one participant only if the user can see the evidence that joins them.
  Otherwise they are two participants for that user, each with its own choices. If the user gains access
  to the evidence, they become one and the choices combine by the rule above. If they lose it, the two
  separate again.
- **Reasons:** an explanation never mentions something the user can't see.

When a user loses access, what depended on it is withdrawn at once (see `properties`).

## Personal names and photos

A participant's first name and photo come from the account that introduced it. They can arrive after the
first message, and a fallback shows until then (see `content`, When a name is missing).

Each user can change the name and photo for themselves. A later profile update or another account never
replaces a value that is already set. A name or photo that came from a source is withdrawn when the user
loses access to that source. Editing one never gives access to anything.

A name is only a label. Changing it affects no judgment. Correcting which accounts belong to someone does:
if Alex's account was mistakenly grouped with Priya's manager, every conclusion that her manager took part
is checked again.

## Relationships to the user

Relationships are personal, and a participant can have several. They cover where someone sits in the
company: **manager**, **report**, **peer** (shares the user's manager) and **team** (on the user's team,
at any level). They also cover whether the user marked them as especially important (**VIP**), and whether
they are outside the company (**external**).

Each label has its own evidence: a source such as the company directory, a pattern in the user's work, or
the user's own word. The user's word wins for each label separately. If Priya removes a peer label that
came from the directory, it stays off even though the directory still reports it, and other labels on the
same person aren't affected. A label she never touched keeps following its source, so a new manager in the
directory gets the label automatically.

## Importance of a participant

Each participant has a low, medium or high importance to the user. Accomplice works this out from the
relationship and from how the user behaves: whom they reply to, how fast, and whose conversations they
open. Managers and VIPs start high, and bots start low. Behavior moves the value over time.

The user can set it directly, and that value wins. Adding a label is different, because it only changes
what Accomplice works out. An agent has one importance, which doesn't change with each piece of work it
does. Every importance comes with its reason.

## Relationships

- `sources`: supplies accounts and the evidence for joining them.
- `properties`: sets how labels behave, how the user's value wins, and how access applies.
- `conversations`: shows who said what.
- `attention`: uses who is asking, their relationship and importance, and an agent's initiator, as
  signals.
- `topics`: names participants as the people on a topic.

## Open edges

- **Correcting a join.** Letting the user merge or split participants would build on what survives a join.
- **More relationships,** such as a manager's manager or a project's stakeholder, would be more labels.
- **A company-wide directory** on a shared server could supply evidence. Relationships would stay
  personal.
