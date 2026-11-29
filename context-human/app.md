---
created: 2026-11-28
last_updated: 2026-11-28
status: active
---

# Accomplice

Accomplice brings order and focus to work. It takes in the signals coming at you from the tools you
connect and orders them by what each one asks of you and how much it matters to you, with a reason
for every judgment. This document is the product overview: what Accomplice is, who it is for, and why
it exists. Detail lives one link down, in the [concept index](concepts/index.md) and the
[ADR index](adrs/index.md).

## What

Accomplice starts with **conversations**, the largest and noisiest source of signals at work, from
Slack, Linear, GitHub, Amp, Pylon, and email. Other kinds of signal follow, such as an issue
waiting on your decision or a review request, built on the same foundation. Each item has properties.
Accomplice uses your rules, what you work on, and your past corrections to judge how much each item
matters and what it asks of you, and you can correct any judgment. Views let you work through the
items.

A conversation is one or more messages working toward one outcome, wherever they happen. It can be a
Slack thread, a run of messages in a channel, or a discussion that starts in a channel, moves to a
direct message, kicks off a coding agent's thread in Amp, and comes back to Slack with the result.
Accomplice follows it across all of those places and shows it as one row.

Each conversation carries what you need to judge it at a glance: a short summary, where it stands,
what is being asked of you and by whom, who is moving it, and how it ends. Accomplice also makes two
separate judgments. **Importance** is how much the conversation matters to you. **Attention** is what it
asks of you right now: none, watch, or input. Input means someone needs you to answer, decide, or act.
Watch means you should know about it, but nobody is waiting on you. A launch you own can be highly
important and only need watching today; it rises to input when someone needs your decision, and drops
back to watch once you've given it.

You work in **views**: named lists that filter, sort, and group items by their properties. Rows move,
arrive, and leave as properties change. A
set of views ships ready to use, and you can pin the ones you use most and build your own. Two matter
most:

- **To do** holds what needs your input: conversations, and other items such as a blocked issue
  waiting on your decision or a review request. Your commitments also appear there when they come due.
- **Catch up** holds what changed and deserves your attention, ordered by importance, for you to read
  when you have time.

Both are as long as the work requires; Accomplice orders the list but never hides real work to make it
look short.

Accomplice learns who you are: who you work with and how much each person matters to you, which
topics and projects you own, what you have promised, and how you have corrected its judgments before.
Beyond conversations themselves, it records the **decisions** reached in them, tracks **commitments**
(yours and others') until they are kept, drafts replies in your voice for you to review and send, and
can show how you are doing against goals you set for yourself, such as how quickly you respond to the
people who matter most.

## Why

Work signals arrive in many places at once: channels, direct messages, issue trackers, coding agents,
support tools, and email, each showing its own activity its own way. People aren't built to track that
many streams. Knowing what needs you means scanning all of them and rebuilding, in your head, how each
piece of activity relates to your work. Unread counts measure activity, not relevance: one unanswered
launch question can matter more than thirty unread updates.

Accomplice does that sorting for you and shows why it placed each item where it did. It complements the
source tools rather than replacing them. Deep reading and doing the work happen in Slack, Linear, Amp,
or Pylon, one click away. Quick replies and reviewed drafts can go out from Accomplice into the source
conversation. Accomplice's job is to tell you where to look and why, so your attention goes where it's
needed.

## Personas

- **Priya: product manager** — Owns several features. Gets tagged constantly, often only for her
  information. Needs to know which few things actually wait on her, and which discussions about her
  features she should join even when nobody tagged her.
- **Enzo: engineering manager** — Runs a team that works in Linear, GitHub, Slack, and Amp. Juggles
  staffing calls, reviews of agent-written changes, and promises he makes in passing to his own
  manager.
- **Curtis: customer support lead** — Handles escalations in Pylon and depends on engineering for
  answers. Owes customers updates on a schedule, whatever engineering decides.

## Narratives

### Priya starts her day

Priya opens Accomplice before her first meeting. Her To do holds three conversations. The top one is an
engineer asking her to choose between two rollout options for a launch she owns: turn it on for every
customer at once, or start with five. Nobody tagged her; the discussion happened in the platform
channel, but Accomplice knows the launch belongs to her and that a decision is waiting. Over in Catch
up, her manager has tagged her in an update confirming the launch date. It matters, so it sits near the top, but
it asks nothing of her, so it isn't in To do.

Priya opens the engineer's rollout thread in Slack to read the discussion before she decides, and
answers there, choosing the five-customer start. When she switches back, the conversation has already
left To do: Accomplice saw her answer resolve the only question asked of
her. Its summary now records the choice. She skims the top of Catch up, reading one-line summaries
instead of thirty threads.

Last week Accomplice kept putting peers' quick questions in her To do when, for her, they only needed a
glance. She changed the attention on two of them and added a note: "peer questions are watch unless
they block someone." Accomplice proposed a named rule for her attention policy, showed which past
conversations it would have changed, and she accepted it. This morning's list reflects it, and each
conversation's "why" names the rule that placed it.

### Enzo chooses what to handle first

Enzo's To do holds three things, and only one started in Slack. A Linear issue his team owns is
blocked: the engineer on it is out, and someone has to decide who picks it up. A pull request Amp wrote
for his team has been waiting a day for his review in GitHub. And on Friday he told his manager he'd
send the hiring plan by Thursday; it's Thursday, so that commitment has come due.

Each item shows what is being asked, by whom, and since when. The blocked issue holds up a customer
fix, so he takes it first, assigns a new owner in Linear, and the item leaves his To do because the
staffing decision he owed is made. He asks a senior engineer to review the pull request. Then he opens the hiring-plan commitment:
Accomplice opens the thread where he made the promise and drafts a short message asking for feedback.
Enzo attaches the hiring plan he finished that morning, edits the message, and sends both into the
thread from Accomplice. The commitment is kept.

Earlier that week, his team asked in Slack whether a reporting bug was worth fixing. An engineer started
an Amp thread, Amp mentioned Enzo when it found the cause, and the fix was posted back in the original
thread. Enzo never followed the Amp thread, but Accomplice showed all of it as one conversation, at watch,
because nobody was waiting on him.

### Curtis keeps a customer informed

Curtis starts with a Pylon escalation: a large customer's reports show the wrong totals, and he
promised them an update by end of day. The escalation links to an engineering discussion in Slack,
where the team decided to delay the fix a week to avoid a risky change before a release.

Accomplice shows Curtis both sides. The decision is recorded separately from his commitment: the team
decided to delay; Curtis still owes the customer an update today. It offers a draft for the customer
explaining the delay, giving the new date, and naming when he'll write next. Curtis softens one
sentence and sends it from Accomplice into the Pylon ticket. His commitment for today is kept, a new
one is recorded for the next update, and the ticket stays open until the fix ships.

## How it works

- **Sources** connect each tool. Every source maps its messages, places, and people into one common
  form, so a conversation can span tools.
- **Participants** are the people, agents, and bots who take part, one participant across all their
  accounts, with their relationship to you and how much they matter to you.
- **Conversations** form from messages by outcome, not by channel. Each message belongs to exactly one
  conversation. Related conversations are linked, not merged.
- **Properties** describe every conversation, participant, and topic. Some come from the source, some
  from rules, some from a model, and some from you. Views filter, sort, and group on them.
- **Topics** are the subjects and projects conversations belong to, starting with the ones you own.
- **Lifecycle** tracks whether each conversation is active, inactive, or complete. Active conversations
  keep every message. Ones without activity for a long time keep a summary and their decisions, and Accomplice retrieves the original
  messages when the source still makes them available to you.
- **Attention** is your policy: named rules that set each conversation's attention and importance and
  explain why. You can correct any judgment, and corrections teach the policy.
- **Views** are how you work: named, pinnable lists that update live, including To do and Catch up.
- **Decisions** are what a group agreed in a conversation, such as delaying a fix. Each links back to
  the messages where it was reached.
- **Commitments** are promises someone made, with any timing they gave, such as an update by end of
  day. Yours stay visible until you keep them, and come into To do when they come due. Each links back
  to where the promise was made.
- **Drafts** are replies Accomplice writes in your voice. You review, edit, and send them; nothing goes
  out without you.
- **Goals** are targets you set for how you work, measured from what you actually do.

## Principles

- **Source permissions apply.** Accomplice only shows you what the source tools let you see, and that
  holds when one company runs Accomplice for everyone. If you lose access to part of a conversation,
  such as a private channel you left, you still see the parts you can read, and everything Accomplice
  shows you about the conversation, including its summary and decisions, comes only from material you
  can still see.
- **Complement, don't replace.** Deep reading and doing the work stay in the source tools.
- **Explain every judgment.** Every attention and importance judgment carries the reason it was set.
- **You have the last word.** Your choices (done, mute, a corrected attention) win over anything Accomplice
  infers.
- **Nothing is sent for you without your review.** Drafts are drafts until you send them.
- **Your choice of AI.** Which AI providers and models do which work is configurable.

## Finding your way

- [`concepts/`](concepts/index.md): the product concepts and their contracts.
- [`adrs/`](adrs/index.md): the architecture decisions.
- `spec.md`: the central technical overview (planned).
