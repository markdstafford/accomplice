---
created: 2026-11-28
last_updated: 2026-12-17
status: active
roadmap: foundation
---

# Sources

How Accomplice takes in signals from the tools a user connects. A **source** is one connected tool,
such as the user's Slack workspace or Linear workspace, and its **connector** is the part of Accomplice
that talks to it. This concept owns the contract every connector honors: connecting with the user's
own access, taking in history and live activity, keeping up with what the user is allowed to see, and
mapping everything into a small set of common records. It does not own how records are grouped into
conversations (`conversations`), how accounts are joined into participants (`participants`), or which
technology each connector uses (ADRs).

## Common records

Every connector maps its tool into the same five records, so everything downstream works the same
whatever the source.

- An **account** identifies a person, bot or app within one connection. Keep the account's
  name, handle, avatar and kind when the source supplies them. `participants`
  explains when accounts belong together.
- A **place** has an audience: a Slack channel, private channel, direct message or group direct
  message; a Linear issue's comment thread; a GitHub pull request or issue; a Pylon ticket; an email
  thread; an Amp thread. Keep its identity, type, name, link, and whether the user can see it now.
- A **message** records what an account said in a place. It carries the author, time, original
  and normalized content, parent message if any, mentions, links, reactions and file references.
  Edits and deletions update the same record.
- **Activity**: something that happened that isn't a message: an issue's status or assignee changed, a
  review was requested, a ticket was escalated, someone joined or left a place. An activity identifies
  the record it affected, the actor, the time, and the result (the new status, the new assignee's
  account), not only the type of change. Activities are how signals that aren't conversation reach
  Accomplice, such as a blocked issue waiting on the user's decision.
- **Work item**: an object with its own state that messages and activities refer to: a Linear issue, a
  GitHub pull request, a Pylon ticket. A work item records its source, identifier, title, link, and its
  current state, including who it is assigned to and who has been asked to act (for example, requested
  reviewers). Current state is imported directly on first connect, so consumers know an issue is blocked
  and assigned to Enzo even if the event that assigned it happened before Accomplice was connected. A
  work item can also have a place (its comment thread), and messages anywhere can reference it.

The connector translates content (`content`) when the message arrives. It records account
and place identifiers immediately and includes known file links. It fetches missing names and
permitted inline images separately, so a failed lookup cannot delay the message. If an update
includes only a reaction, the earlier body stays intact.

For sources that support sending, the connector translates drafts back into the source's
format. It preserves intentional mentions and keeps profile links from triggering notifications.
Translating a draft never approves a send.

**References** connect records across places and sources. When a message links to a Linear issue, a
GitHub pull request, an Amp thread, or another message, the connector records the reference with the
target's source and identifier, plus whatever the visible message itself showed (such as link text),
even when that source isn't connected or the target can't be seen.

A reference **resolves for one user** only when that user's own connector for the target's source
confirms the user can see that specific target. Until then, and if access is denied or later
withdrawn, the user sees only what the visible message showed, never details fetched from the target
(its title, state, or assignee). The same link can resolve for Enzo, whose team owns the issue, and
stay unresolved for Curtis, who has no access to that Linear team.

Each record keeps its source identity (source, identifier, link) so the user can always open the
original.

**Relayed events.** Some messages report an event in another tool, such as Amp's notification in a
Slack direct message saying an Amp thread finished. The relay is always kept as its own message, with
its own identity, and with a reference to what it reports. When the relay identifies a specific native
event (an event identifier, or the thread plus enough detail to single out one event), the connector
records that as the relayed event's identity. When the native source is connected and the same event
arrives directly, the source layer links the two as one event, so it is counted once. When the relay
identifies only the thread, the reference stays at thread level and the two are not assumed to be the
same event. Grouping messages into conversations is still `conversations`' job.

**Evidence and membership facts.** Some source assertions matter beyond the records that carry them:
that two accounts belong to the same actor (a verified email, a directory entry, an account link the
source makes), and that a work item belongs to a grouping (an issue in a Linear project, a ticket
under a Pylon customer account, an issue linked to a customer). When a source supplies such a fact, the
connector keeps its meaning (a confirmed link, not matching text), who can see it, and later changes to
it, and delivers it with the account or work item it describes. Deciding identity is `participants`'
job, and assigning topics is `topics'` job; this concept only delivers the facts faithfully.

## The connector contract

Every connector does the following.

**Connect with the user's own access.** The user signs in to the tool, and the connector acts with that
user's access only. It asks for the access it needs, explained in plain language, and nothing beyond
it. Secrets never live in a client app.

**Backfill.** On first connect, the connector takes in history, newest first, so recent work appears
first. Backfill reaches back at least as far as `lifecycle`'s summarizing boundary (the period within
which conversations are kept in full), survives restarts by resuming
where it stopped, and reports its progress. When an active thread started before that period, the
connector also takes in the thread's earlier messages the user can still read, so an active
conversation is never missing its beginning without saying so.

**Stay live from the start.** Live coverage begins the moment the user connects, alongside backfill,
not after it. A reply that arrives while older history is still loading reaches Accomplice within the
same bound as any live change, and anything received by both backfill and live delivery becomes one
record. Live coverage includes messages, edits, deletions, reactions, activities, and changes to
places and work items. Where the tool pushes events in
real time, the connector uses that, and changes reach Accomplice within seconds. Where it doesn't, the
connector checks on a schedule and states how far behind it can be.

**Current means covered.** A connector's **live coverage** is stated over an interval: it is current
since a point in time when it has taken in every in-scope change from that point on: new messages,
edits and deletions to older messages, activities, changes to work items, and changes to what the user
can see. Reading forward from the newest message is not enough, because an edit to an old message or a
lost membership leaves no new message behind. Any earlier interval it could not fully recover is kept
as a visible **history limit**, not hidden and not reported as "behind."

**Catch up after a gap.** When the connector has been offline (the computer slept, the network dropped,
the service restarted), it reports itself behind, rechecks the user's access first, and applies any
lost access for that user immediately, before presenting private material as still available. It then
catches up on changes through the present before reporting itself current. If the source can't say
what happened during part of the gap (for example, edits it doesn't report after the fact), the
connector records that as a history limit rather than claiming a complete recovery. Once access is
rechecked and everything recoverable is in, it reports something like "Live since 8:05 a.m." alongside
"Some overnight edits could not be recovered."

**Keep up with access.** The connector tracks what the user can currently see at the granularity the
source enforces: places and work items, and individual messages where a source gives them a narrower
audience (such as an internal note in a support ticket). When the user gains or loses access to any
of these, it records that as an activity identifying the affected material, within a stated bound:
seconds for sources that push events, the checking interval for those that don't. If Curtis keeps
access to a ticket but loses access to its internal notes, the ticket and its readable replies stay
available, and only the notes, and values that drew on them, are withdrawn. This is what lets `properties` withdraw values that drew on material the user can no longer see.

**Report every change to what it already holds.** Edits, deletions, access changes, and work item
changes are delivered as changes that identify the affected record, so dependent consumers can react.
When the original rollout question is edited after two replies, it keeps its identity and its replies
still point to it, and `properties` learns that values which read it are stale. A deleted follow-up is
marked deleted and its text removed. Deliveries can repeat or arrive out of order; the latest known
source state always wins, so an older copy arriving during catch-up never restores an edited or
deleted message.

**Respect the tool's limits.** The connector paces its requests to stay within the tool's rate limits.
It slows down rather than dropping data, and when it is behind, it says so. During a first-connect
import, the user sees recent results as they arrive, progress, and any rate-limit delay, and the
status distinguishes "older history is still loading" from "new activity is behind."

**Fetch originals on request.** Given the identities of known messages (across any places they span),
or a place and a time range, the connector fetches the originals again, if the user can still see
them. For known message identities, the result reports each one as recovered or unavailable
(deleted, or no longer visible). For a place and range, it reports what the source returned and any
known coverage limits, since a deleted message may leave no trace. A restoration is called complete
only when every expected message was recovered or the source guarantees its coverage of that range;
otherwise it is partial. `lifecycle` uses this to
restore a conversation that was reduced to its summary and then comes back to life; `conversations`
still decides which messages belong together.

**Send as the user, where the tool allows.** When the user sends a quick reply or a reviewed draft from
Accomplice, the connector posts it as the user, bound to exactly what the user reviewed: the
destination (the place, and the thread or message it replies to), the audience (for example, a
customer-facing reply versus an internal note in a ticket), the content, and any attachments. Nothing
is sent without the user's explicit action. Every send ends in one of three outcomes:

- **Confirmed**: the source accepted it. The connector records the resulting source message, so its
  live echo is counted once, not twice.
- **Rejected**: the source refused it. The draft is kept, the reason is shown, and nothing that
  depended on sending it (such as a commitment) is marked done.
- **Unknown**: the result didn't come back (for example, a timeout). The send stays unknown, and
  anything that depended on it stays open, until the outcome is established. The connector retries
  only when it can establish that the first attempt failed, or that repeating it can't create a second
  message. If it can do neither, it keeps the draft and shows the user where to check whether it was
  delivered, so a customer never receives the same update twice from one action.

**Report its health.** A connector reports two things, both visible to the user with their reasons:

- **Live coverage**: current since a stated point, behind (still catching up on recoverable changes),
  or needs the user's attention (for example, access expired).
- **History**: loading, complete for the period it covers, or limited (named intervals or kinds of
  change the source can't provide).

Live coverage can be current while history is still loading.

## Slack

Slack is the first source. Its connector maps:

- channels, private channels, direct messages, and group direct messages to places;
- messages and thread replies to messages, with each thread reply pointing to the message that started
  the thread. Thread replies are fetched explicitly, because a channel's history alone doesn't include
  them;
- members, bots, and apps to accounts, including the bots that relay other tools (for example, Amp's
  notifications);
- joins, leaves, and channel changes to activities;
- links to Slack messages, Linear issues, GitHub pull requests, and Amp threads to references.

The connector uses the user's own Slack access, so it sees exactly the channels and conversations the
user can see in Slack.

**Slack connection and coverage.** Sources shows socket status, the last accepted event, known
delivery gaps and checked API history separately. A connected socket or no known gap does not prove
that every event arrived. Background checks recover new messages and sample older edits and replies
that Slack still exposes. Queued or unreadable history is not checked history, and the API checks
cannot verify missed deletions.

## How later sources fit

| Source | Places | Work items | Typical activities |
| --- | --- | --- | --- |
| Linear | an issue's comment thread | issues | status, assignee, and priority changes; blocked |
| GitHub | a pull request's or issue's discussion | pull requests, issues | review requested, checks failed, merged |
| Amp | an Amp thread | none at first | the agent finished, failed, or mentioned someone |
| Pylon | a ticket's conversation | tickets | escalated, reassigned, customer replied |
| Email | an email thread | none | none at first |

Each fits the five records without changing them. A source that doesn't push events in real time is
checked on a schedule, and says so.

## Relationships

- `participants` — joins accounts from every source into participants, using the identity evidence
  sources deliver.
- `conversations` — groups messages, across places and sources, into conversations, using references,
  relayed-event identities, and source identities.
- `properties` — receives source-origin values; learns from change deliveries which values are stale;
  withdraws values when access activities show the user lost access.
- `lifecycle` — asks connectors to fetch originals when a summarized conversation revives; its
  summarizing boundary sets how far back backfill must reach.
- `attention` — uses activities (a review request, an issue waiting on a decision) as signals.
- `topics` — uses the places, groupings, and membership facts sources deliver to qualify mappings,
  and their changes to reconsider membership.

## Constraints and decisions

- Each user's connectors act with that user's own access, so Accomplice only ever receives what the
  user can see, including when one company runs Accomplice for everyone (`app.md`, Source permissions
  apply).
- Real-time events where the tool supports them; rows update within seconds of new activity (user,
  2026-11-27).
- The common records must fit Slack, Linear, GitHub, Amp, Pylon, and email without rework; only Slack
  is built first (user, 2026-11-21 and 2026-11-28).
- A linked work item (a Linear issue, a pull request) is distinct from the place its discussion
  happens in (user, 2026-11-27, Linear footprint).
- Sending happens only on the user's explicit action (`app.md`).

## Open edges

- **Backfill depth beyond the summarizing boundary**, such as importing a year of history for search, fits
  the same contract with a longer range.
- **Writing back other than messages** (reacting, changing an issue's status) would extend "send as
  the user" without changing the records.
- **Shared fetching on a company server**, where public material is fetched once for many users, must
  still deliver to each user only what their own access allows; the per-user contract here stays the
  same.
