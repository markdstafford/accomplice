---
created: 2026-11-28
last_updated: 2026-12-17
status: active
roadmap: foundation
---

# Participants

Who and what takes part in the user's work. A **participant** is one person, agent, or bot, however
many accounts it has across sources: Enzo is one participant whether he writes in Slack, comments in
Linear, or reviews in GitHub. This concept owns what a participant is, how accounts are joined into
participants, what each user may see of a participant, the user's relationships to them, and how much
each one matters to the user. It does not own what participants said or did (`conversations`, and the
records in `sources`), how participant importance feeds a conversation's attention and importance
(`attention`), or who owns a topic (`topics`).

## What a participant is

Every participant has a stable identity, one or more accounts and a **kind**:

- **Person**: a human, inside the company or outside it (a customer writing in Pylon or by email).
- **Agent**: software that does work, such as Amp writing a pull request.
- **Bot**: an automated account with its own purpose: reminders, alerts, integrations, and relays that
  post another tool's events (such as Amp's notification bot in Slack).

The user is a participant too. The user's own accounts are how Accomplice knows which messages are
theirs, which questions they answered, and which promises they made.

A participant whose accounts are all deactivated stays a participant, marked inactive, so past
conversations still show who said what.

### Agents and the people they work for

The author of a piece of work is the account the source names. When Amp writes a pull request, Amp is
its author. When the source also says who started the agent, that **initiator** is recorded on that
piece of work, not on Amp: if Amp opens two pull requests at once for two different engineers, each
pull request names its own initiator, and neither changes the other. When the source doesn't say who
started the agent, the initiator stays unknown; it is never guessed. `attention` uses the initiator,
where known, as a signal for that specific work.

An agent's own importance to the user is a single value about the agent itself, set like any
participant's (see Importance), and doesn't change with each run.

### Relays are not the agents they report on

Amp's notification bot in Slack and the Amp agent are two different actors. The bot wrote the Slack
notification; Amp did the work it reports. When Amp is connected as a source, `sources` can establish
that the notification and Amp's own record describe the same event, but that is event evidence, not
identity evidence. It never joins the bot and the agent into one participant, and never changes who
wrote past messages.

## Joining accounts

`sources` supplies accounts. This concept joins them into participants only on **trusted identity
evidence**: an assertion, by a system the company trusts for identity, that two accounts belong to the
same actor. The rule is the same for people, agents, and bots. Examples:

- the company directory or single sign-on mapping each account to the same person;
- a source that verified the account holder owns an email address, where that address is known to
  belong to one individual (not a shared mailbox, an alias, or a reassigned address);
- a source's own record linking two accounts, such as Pylon recording that an email sender is a
  specific customer contact;
- for software, an explicit mapping from the agent's or bot's own record to another account, such as
  Amp's record of the GitHub account it authors pull requests as.

What is not enough:

- **Similar names.** Two people named Alex stay two participants, and a GitHub account `alex-k` stays
  separate from both until there is evidence.
- **A matching string alone.** Two records with the same email text are joined only if the address is
  established as one person's identity. If Curtis's email sender and a Pylon contact share an address
  and Pylon confirms that contact is the customer, they are one external participant; if the address is
  a shared support mailbox, or nothing confirms it, they stay separate accounts.
- **Shared vendor, product, or operator.** Two bots from the same product, or two agent installations
  run by the same team, are different actors unless a mapping says they are one.
- **A reported event.** Two records describing the same event say nothing about who the actors are
  (see Relays).
- **Conflicting evidence.** If two trusted systems disagree, the join stays unresolved and the accounts
  stay separate.

Keeping two accounts apart costs little; joining two people wrongly mixes their messages,
relationships, and importance.

### What survives a join

So that a join can be explained now and corrected later without losing anything, Accomplice keeps from
the start:

- the original account behind every message and activity, whatever participant it is now shown under;
- every join: which participant identities were combined, when, and on what evidence;
- for every choice a user makes about a participant (a label, importance, name or photo), the
  accounts the user acted on, as the participant appeared to that user at the time, and when.

Because choices are anchored to the accounts the user acted on, each user's choices follow the
participants as that user sees them. A later split returns each account's actions, and each choice, to
the participant holding those accounts. If Curtis marked one Alex as VIP before a mistaken join,
splitting them gives the VIP label back to that Alex only. A choice the user made about a participant
whose accounts were all joined when they chose can't be attributed to one account automatically; a
split keeps it and asks the user which participant it belongs to.

### Conflicting choices on one participant

When a join (or newly visible join evidence) brings together accounts the user had made different
choices about, the participant still shows one effective value, decided the same way every time:

- **Importance, display name and photo** each use the latest direct choice on the visible
  accounts. An initial value from a profile never outranks a direct choice.
- **Labels**: per label, the user's most recent addition or removal on any of its visible accounts
  wins.

If Priya set Enzo's Slack account to high importance last week and his GitHub account to low
yesterday, then once trusted evidence joins them she sees low, with a "why" naming both settings and
which one won. Both original choices are kept, so a later split restores each.

### Choices when a join isn't visible to the user

Slack and Pylon accounts may be joined as Enzo while Curtis, who can't see the joining evidence, sees
them as two participants. If Curtis marks only the Pylon contact as VIP, his choice is anchored to that
account:

- While the accounts appear separate to him, only the Pylon contact carries his VIP label.
- If he gains access to the joining evidence, he sees one participant, and his VIP label applies to it,
  combined with any other choices of his by the rules above.
- If he loses that access again, the participant splits back into two for him, and his VIP label
  returns to the Pylon contact only.

## What a user sees of a participant

A participant is shared, but each user sees only what their own access supports. Everything Accomplice
shows a user about a participant (its name, which accounts it includes, its relationships, its
importance, and the "why" behind each) must be supported by material that user can see, the same rule
`properties` applies to every value.

Walking through Curtis, who has no GitHub access through Accomplice:

- **Accounts**: he sees Enzo's Slack and Pylon accounts. The GitHub account doesn't appear.
- **Joined together**: he sees the Slack and Pylon accounts as one participant only if the evidence
  joining them is visible to him (for example, a company directory entry he can see). If the only
  evidence came through a source he can't access, the two accounts appear to him as separate
  participants.
- **Display name and photo**: his own choices or the permitted initial values described below.
- **Relationships and importance**: his own, computed from his own visible work. No explanation
  mentions material he can't see; he never reads "high importance because Enzo reviewed your pull
  request in GitHub."

If Curtis later loses access to evidence he could see before, what depended on it is withdrawn for him
at once, as `properties` requires.

## Personal names and photos

When Accomplice first creates a participant, it takes the initial display name and photo from
the account that introduced them. Either can arrive after the first message. Until then, use
a fallback (see `content`, When a name is missing). Each reader can edit the name and photo for
themselves. A later profile update or a second account never replaces a value already set.

Readers can see a name or photo copied from a source only while they have access to it.
Withdraw that value as soon as access ends. A personal edit cannot grant access to a
participant. The same rules for [conflicting choices](#conflicting-choices-on-one-participant)
apply to names and photos. After a split, ask the reader where an ambiguous choice belongs.

Suppose Accomplice mistakenly groups Alex's GitHub account with Priya's manager. Correcting
the mistake leaves Alex's messages attributed to the same GitHub account. Accomplice rechecks
“Your manager is part of it” for the affected conversations. Changing Alex's display name
alone has no effect on that rule.

## Relationships to the user

Each participant can have relationships to the user. Relationships are personal: Enzo can be Priya's
peer and Curtis's team member. They form one labels property (see `properties`), so one participant can
hold several:

- **Manager**: the user's manager.
- **Report**: someone the user manages.
- **Peer**: someone at the user's level who shares the user's manager.
- **Team**: someone on the user's team, whatever their level.
- **VIP**: someone the user marks as especially important to them.
- **External**: someone outside the company, such as a customer.

Each label on a participant has its own evidence:

- **The source**: Manager, Report, and Peer from the company directory; VIP from a Slack VIP the user
  already set; External from the account's organization.
- **Inference**: patterns in the user's work, such as who the user reports status to.
- **The user**: a label added or removed directly in Accomplice.

The user's word wins per label. Walking through Priya's manager, who is both Manager (from the
directory) and VIP (from Slack): if Priya removes VIP in Accomplice, VIP is gone and Manager stays,
with its own provenance. A later Slack sync that still reports her manager as a Slack VIP doesn't bring
VIP back; Priya's removal stands until she adds it again. If the directory later names a different
manager, the Manager label moves to the new person, because that label came from the directory and
Priya never set it herself. When Priya adds VIP to a peer, that peer gains the VIP label with Priya as
its origin.

## Importance of a participant

Each participant has an importance to the user: low, medium, or high. It is personal. The computed
value comes from:

- **Relationships**: a Manager or VIP label starts high. A VIP counts once, whether it came from Slack
  or from the user.
- **How the user behaves**: who they reply to, how quickly, and how often; whose conversations they
  open. Behavior moves the computed value over time from where relationships started it.

Bots start low unless the user raises them. The user can also set a participant's importance directly,
and that value wins over the computed one, as for any correctable property (see `properties`). Setting
importance is separate from adding a label: marking a peer VIP raises the computed value; setting the
peer to high importance fixes it regardless of labels or behavior. Every participant importance carries
its "why," like every other judgment.

## Relationships

- `sources` — supplies the accounts participants are built from, and the evidence used to join them;
  links relays to native events, which never joins actors.
- `properties` — participants' properties follow its contract; relationships use the labels kind; the
  user's corrections win; values and explanations follow current permissions.
- `conversations` — shows who said what, using the participant behind each account.
- `attention` — uses who is asking, their relationship and importance, and an agent's initiator for
  specific work, as signals for a conversation's attention and importance.
- `topics` — uses participants as topic owners and members.

## Constraints and decisions

- Participants include people, agents, and bots; bots are not ignored but start low (user, 2026-11-28).
- Importance of people is part of this concept, not a separate one (user, 2026-11-28).
- Importance draws on inferred signals (how often the user replies), imported explicit signals (Slack
  VIP), and the user's own choices, which win (user's coverage list, 2026-11-21).
- Joins happen only on trusted identity evidence; uncertain or conflicting accounts stay separate,
  matching "link rather than merge" for conversations (experiment 9).
- What a user sees of a participant follows source permissions (`app.md`, `properties`).
- User corrections to account joins, including merges and splits, come after the first release, but
  join history and the accounts behind every choice are kept from the start (user, 2026-11-21).
  Relationship and importance corrections are not deferred.

## Open edges

- **The user correcting a join** (merging or splitting participants) builds on what survives a join;
  only choices made about a combined participant need the user's help.
- **Richer relationships** (skip-level manager, stakeholder of a project) fit the labels property.
- **Shared knowledge about participants**, such as a company-wide directory on a shared server, can
  supply source evidence without changing that relationships are personal.
