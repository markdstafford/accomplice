---
created: 2026-11-28
last_updated: 2027-01-01
status: active
roadmap: foundation
---

# Lifecycle

Where a conversation is in its life, as Accomplice works it out from the conversation itself. This concept
owns three things: its **outcome status** (whether it reached its outcome), its **lifecycle state**
(whether it is active, inactive or complete), and its **fidelity** (how much of the original Accomplice
keeps).

It does not own the user's done and mute choices (`attention`), which never change anything here.
"Complete" is what Accomplice concludes about a conversation, and "done" is the user's own word. The two
can disagree, and the user's choice wins for that user. It also does not own how conversations form or
split (`conversations`).

## Outcome status

Every conversation pursues one outcome. Its status is one of these:

- **Unachieved:** it hasn't been reached, and nobody has dropped it.
- **Achieved:** the question was answered, the decision was made, or the change is live.
- **Abandoned:** the people involved explicitly dropped it, even if only for now.

A model reads the messages and work item changes the user can see and names the ones that show the outcome
was reached, dropped or reopened. This is the **outcome evidence**. A rule sets the status from the latest
of that evidence.

**Silence never settles an outcome.** A question with one possible answer and no word from the person who
asked stays unachieved, however long it sits.

## Activity

Lifecycle depends on when a conversation last had **qualifying activity**:

- **Counts:** a new message, a reaction, an edit, or a change to a work item the conversation is about.
  Reactions and edits count because they carry meaning. Someone corrects what they said, or reacts to show
  that something is finished.
- **Doesn't count:** the user reading the conversation, or Accomplice fetching its originals.

Here and in `views`, "activity" means qualifying activity. In `sources`, an activity is a narrower thing:
a record of something that happened that isn't a message.

Any of these can also change the outcome status. An edit can take back an answer, and a merged pull
request can show that a change is live.

## Lifecycle state

- **Active:** unachieved, with recent activity.
- **Inactive:** unachieved, with no activity for a while.
- **Complete:** achieved or abandoned.

New activity makes an inactive conversation active again. Settling the outcome completes either one.

Later activity usually leaves a complete conversation complete, such as a reaction or "confirmed, it's
live". Two cases are different:

- **The same outcome isn't reached after all,** such as "it's still off", or an edit that takes back a
  confirmation. The conversation becomes active again.
- **Someone raises something new,** such as a bug in what shipped. That starts a new conversation, linked
  to this one if evidence connects them (see `conversations`). This one stays complete.

Work item changes work the same way. When a blocked issue is unblocked, its inactive conversation becomes
active, and stays unachieved unless the evidence says otherwise.

## What each user sees

Lifecycle follows what each user can see. Suppose a public question was answered in a private channel.
Priya can read that channel and sees the conversation as complete. Curtis can't, so he sees it as
unachieved and, after a while, inactive. Private activity never makes a conversation look active to
someone who can't see it.

If a user loses access to the evidence, the value is withdrawn and worked out again from what they can
still see (see `properties`).

## Fidelity

Accomplice keeps recent conversations whole and can reduce old ones to a summary, because the originals
are still in the source.

- **Full:** every available message, edit, reaction and attachment name.
- **Summarized:** the summary, the decisions, and the identity of each message, without the messages
  themselves.
- **Partial:** everything Accomplice could keep or recover, with a reason for each original that is
  missing. A **deleted** message is never requested again. One that is **not visible** is requested again
  if the user's access changes. An **unknown** failure is retried.

A conversation can be summarized after a long period without activity, whatever its outcome. That point is
the **summarizing boundary**. Summarizing changes nothing about the outcome or state, and an active
conversation is never summarized.

Messages are dropped only when the summary and decisions are up to date and cover all of them. One user's
conversation being old never removes messages that another user's view still needs, and a user is never
told that messages were kept because of activity they can't see.

### Revival

Accomplice fetches the originals of a summarized conversation from the source when:

- it has new activity
- the user opens it to read the messages
- a dropped message changes in the source, and the summary isn't enough to update what depended on it

Meanwhile the conversation shows its summary and says it is being restored. It then becomes full again, or
partial if something couldn't be recovered. A user is never told about missing messages they weren't
allowed to see. Opening a conversation doesn't count as activity, so it doesn't change the lifecycle
state.

## Merges and splits

After a merge or split, each resulting conversation is judged on its own messages. Its outcome and state
are pending until then, and are never carried over from the conversations before it. A finished
conversation merged with one that still has an open question is unachieved unless the combined messages
settle it. A part that splits off doesn't keep a status whose evidence went to the other part.

Its last activity is the latest among its own messages and work items. Missing originals that can be
recovered are fetched, and it is partial only if some can't be.

## Relationships

- `conversations`: defines the outcome, supplies the summary, and decides when a new message starts a new
  conversation.
- `properties`: sets how these values stay current and when they are withdrawn.
- `sources`: supplies messages and work item changes, and fetches originals.
- `attention`: uses outcome status and lifecycle state as signals, and owns done and mute.
- `views`: filters and groups on outcome status and lifecycle state.

## Open edges

- **Losing detail gradually,** such as dropping reactions before messages, fits between full and
  summarized.
- **Other kinds of item,** such as a commitment that is due or kept, could follow the same pattern: a
  status Accomplice works out, beside the user's own choice.
- **Decisions** have no concept that defines them yet. They need one before any messages can be dropped.
