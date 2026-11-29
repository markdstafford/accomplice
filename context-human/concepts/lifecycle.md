---
created: 2026-11-28
last_updated: 2026-11-28
status: active
roadmap: foundation
---

# Lifecycle

Where a conversation is in its life, as Accomplice infers it from the conversation itself. This concept
owns a conversation's **outcome status** (is its outcome unachieved, achieved, or abandoned), its
**lifecycle state** (active, inactive, or complete), how those change and come back, and its **fidelity**
(how much of the original conversation Accomplice keeps). It does not own the user's own choices: a
user marking a conversation done or muting it is personal and belongs to `attention`, and it never
changes the lifecycle described here. "Complete" is Accomplice's inference about the conversation;
"done" is the user's own word, and the two are named differently so they are never confused. It does
not own how conversations form or split (`conversations`), or what a conversation asks of anyone
(`attention`).

## Outcome status

Every conversation pursues one outcome (see `conversations`). Its **outcome status** is a choice:

- **Unachieved**: the outcome hasn't been achieved and nobody has dropped it.
- **Achieved**: the conversation achieved what it was for: the question was answered, the decision was
  made, the change is live.
- **Abandoned**: the participants explicitly dropped it ("we're not doing this", "let's drop this for
  now").

Outcome status is set by a rule from **outcome evidence**, which a model produces:

- **Outcome evidence** is a model value: the model's reading of the visible messages and work-item
  activities, naming the messages or activities that show the outcome achieved, dropped, or unachieved
  again, or that nothing has settled it yet.
- **Outcome status** is a rule value over that evidence: achieved or abandoned when the latest evidence
  shows it, unachieved otherwise.

Both follow `properties`. When new messages arrive, the evidence becomes stale and is regenerated;
until then, the status keeps its last permitted value, marked stale, and the explanation cites the
evidence it was computed from. A new conversation's status is pending until its first evidence
arrives.

**Silence never settles an outcome.** A question with one reply that might answer it, and no response
from the asker, stays unachieved, however long it sits; it becomes inactive, not complete. An explicit
"let's drop this for now" is evidence of abandonment, so that conversation becomes complete.

## Activity

Lifecycle depends on a conversation's **last qualifying activity**:

- **Counts**: a new message in the conversation, a reaction, an edit to a message, and an activity on
  a work item the conversation is about (a status or assignee change on its Linear issue, for example).
  Reactions and edits count because they carry meaning: someone corrects what they typed, or reacts
  with `:ack:` to show the outcome is achieved.
- **Doesn't count**: the user reading the conversation, and Accomplice fetching originals.

Every qualifying activity can also change outcome evidence: an edit can retract an answer, a reaction
can confirm one, and a pull request merging can show an outcome achieved.

## Lifecycle state

**Lifecycle state** is a rule value from outcome status and last qualifying activity:

- **Active**: the outcome is unachieved and the last qualifying activity is recent.
- **Inactive**: the outcome is unachieved and there has been no qualifying activity for the inactivity period.
  How long that is, is tunable.
- **Complete**: the outcome is achieved or abandoned.

| From | To | When |
| --- | --- | --- |
| active | inactive | no qualifying activity for the inactivity period; outcome still unachieved |
| inactive | active | new qualifying activity, outcome still unachieved |
| active or inactive | complete | outcome status becomes achieved or abandoned |
| complete | active | new evidence shows the same outcome unachieved again |

A new message in a complete conversation that pursues a **different** outcome doesn't reopen it; it
starts a new conversation, related to this one (see `conversations`). A message or reaction that only
reaffirms an achieved outcome ("confirmed, it's live", or an `:ack:`) leaves it achieved and complete; as
qualifying activity, it still updates the last qualifying activity.

When an outcome reopens, the conversation becomes active, because whatever reopened it (a reply saying
"the default didn't take", or an edit to an old confirmation saying the default never went live) is
itself qualifying activity.

### Walking through a conversation's life

Priya's team discusses turning a feature on by default; the conversation's outcome is "the default is
live." It is **active** while they decide. A week passes with no messages: **inactive**. Her manager asks
"are we shipping this?" and the discussion resumes: **active**. An engineer posts that the change is
deployed and the default is on: that message is evidence the outcome is achieved, so the conversation
is **complete**. A day later someone writes "confirmed it's live": it leaves the conversation achieved
and complete, and because it is a new message, the summarizing interval now runs from it. A week later
someone reports a bug in the shipped change: a different outcome, so `conversations` starts a new,
related conversation, and this one stays complete. If instead someone had written "the default didn't
take, it's still off," that is evidence the same outcome is unachieved again: until the evidence is
regenerated the status shows achieved, marked stale; then status returns to **unachieved** and the
conversation is **active**.

Enzo's blocked Linear issue has an inactive discussion conversation. When the issue's status changes to
unblocked, that is a qualifying activity on a work item the conversation is about: the conversation
becomes **active** again, and its outcome stays unachieved unless the evidence shows otherwise.

## What each user sees

Lifecycle follows each user's view of the conversation (see `conversations` and `properties`).
Outcome evidence, outcome status, last qualifying activity, and lifecycle state are all derived from
the messages and activities that user can see. If a public question is unachieved and has been silent
past the inactivity period, Curtis sees it **unachieved** and **inactive**, even while Priya, who can read the
private channel where it was achieved and where people are still posting, sees it **achieved** and
**complete**. Private activity never makes a conversation look active to someone who can't see it.

If a user loses access to the evidence behind a value, the value is withdrawn for that user at once:
it uses another basis the user can still see if there is one, and is otherwise pending until it is
recomputed from readable evidence.

## Fidelity

Fidelity is how much of the original conversation Accomplice keeps:

- **Full**: every available message, edit, reaction, and attachment name, as `sources` delivers them.
- **Summarized**: Accomplice keeps the conversation's identity, its summary, its decisions, and the
  source identities of its messages, but not the message contents.
- **Partial**: the conversation keeps every message it can, but some earlier originals couldn't be
  recovered. For each missing original, Accomplice records why:
  - **deleted**: the source confirmed it is gone; it is never requested again;
  - **not visible**: the user can't currently read it; it is requested again when the user's access
    changes;
  - **unknown**: the fetch was inconclusive (an error, a timeout); it is retried later.

**Which conversations are summarized.** A conversation becomes eligible after a long period with no
qualifying activity (30 days is the working boundary), whether it is complete or still unachieved and
inactive. Summarizing doesn't change outcome status or lifecycle state: an unachieved, inactive conversation
stays unachieved and inactive. Active conversations are never summarized.

Eligibility is decided per user's view, because lifecycle is (see What each user sees). Summarizing one
user's eligible view never drops originals that another user's view still needs in full. If Curtis
sees a public thread inactive for 40 days while Priya sees the same messages as part of a conversation
with private activity today, Curtis's view can be summarized while every original Priya's active view
needs stays available to her. Each sees only the fidelity and recovery information their own access
supports; Curtis is never told that originals are kept because of activity he can't see. How the
contents are stored is an architecture decision.

**When it's safe.** A conversation's contents are dropped only when its summary and decisions are
current (not pending or stale) and cover every message being dropped. Otherwise summarizing waits.
The originals remain in the source.

Reducing conversations to summaries comes in a later release. Until then every conversation stays
full; the contract is defined now so the summary, decisions, and identities kept from the start
support it without rework.

### Revival

Accomplice asks `sources` to fetch a summarized conversation's originals, by their message identities,
when:

- it gets a new qualifying activity;
- the user opens it to read the original messages;
- a source reports a change (such as an edit or deletion) to a message whose content was dropped, and
  the retained summary and decisions aren't enough to recompute the values that depended on it. The
  affected values (summary, decisions, outcome evidence) are marked stale or pending under
  `properties` until they are recomputed from the readable originals.

Opening a conversation and fetching originals leave the activity clock unchanged. A reported edit is
qualifying activity (see Activity), and it can change the outcome evidence and, after reassessment,
the outcome status and lifecycle state.

- **While recovery is pending**, the conversation shows its retained summary and decisions, as far as
  the user's current access supports them, and is marked as restoring.
- **If everything is recovered**, the conversation is full again.
- **If some originals couldn't be recovered**, the conversation is partial: it keeps everything
  recovered and every new message from here on, and records why each missing original is missing
  (deleted, not visible, or unknown), following the rules above. What it tells the user about missing
  originals is limited to what the user's current access supports: a user is never shown identities or
  counts of messages they were never entitled to see.

Retained values follow the permission rule in `properties`: a summary or decision whose support the
user can no longer see is withdrawn for that user and recomputed from what was recovered.

For example, a conversation summarized after 40 inactive days gets a new reply; one original was deleted
in the source meanwhile. The reply is a qualifying activity: the conversation is restoring, then
partial, with one original recorded as missing. If the reply shows the same outcome unachieved, status
returns to unachieved once the evidence is regenerated, and the conversation is active.

## Merges and splits

When conversations merge or split (see `conversations`), each resulting conversation is assessed on
its own membership and visible evidence:

- Its outcome evidence is regenerated. Until it arrives, its outcome status and lifecycle state are
  **pending**, shown as "not yet known" rather than borrowed from either original conversation.
- Last qualifying activity is the latest among its own messages and work items.
- Fidelity follows its messages: every missing content that can be recovered is fetched, whether or
  not another original is known to be gone. Merging a partial conversation (one original confirmed
  deleted) with a summarized one: the merged conversation is restoring while the summarized part's
  readable originals are fetched, then partial because of the one deletion.

Merging a complete conversation with an active one: the merged conversation is pending, then takes the
status its combined evidence supports; if the active part's open question isn't settled, it is
unachieved and active. On a split, a part never inherits an achieved or abandoned status from evidence
that moved to the other part.

## Relationships

- `conversations` — defines the outcome a conversation pursues; reconsiders new messages in a complete
  conversation for a new outcome; supplies the running summary; merges and splits.
- `properties` — outcome evidence is a model value; outcome status and lifecycle state are rule-origin
  choices; all follow its freshness and permission rules.
- `sources` — supplies messages and work-item activities; fetches originals for revival and reports
  which couldn't be recovered; backfills at least as far back as the summarizing boundary.
- `attention` — reads lifecycle state and outcome status as signals; owns the user's done and mute,
  which never change lifecycle.
- `views` — filters and groups on lifecycle state and outcome status.

## Constraints and decisions

- Conversations have an outcome status in the first release, because a conversation needs a lifecycle
  (user, 2026-11-27).
- Lifecycle (inferred by Accomplice) and the user's choice (done, mute) are kept apart and can disagree;
  the user's choice wins for that user (user, 2026-11-27).
- Evidence that the same outcome is unachieved again reopens a complete conversation; a new outcome
  starts a new, related conversation (user, 2026-11-27).
- Reactions and edits count as activity, because they can correct what was said or signal that an
  outcome was achieved (user, 2026-11-28).
- Outcome status is unachieved, achieved, or abandoned; lifecycle state is active, inactive, or complete,
  named so "complete" is never confused with the user's own "done" (user, 2026-11-28).
- Active conversations are lossless; a running summary exists from early on; a conversation is reduced
  to its summary and decisions after about 30 days without activity, whatever its outcome, in a later
  release (user, 2026-11-21).
- Originals of a summarized conversation are fetched again from the source when needed (user,
  2026-11-21).
- Lifecycle state and outcome status are rule-origin properties (`properties`).

## Open edges

- **Gradual loss of detail** (dropping reactions or edits before dropping contents) fits between full
  and summarized if storage ever calls for it.
- **Tuning**: the inactivity period and the summarizing boundary are values, not contract.
- **Lifecycle for other kinds of item** (a commitment's due and kept states, a work item's open and
  closed) can follow the same pattern of an inferred status beside the user's own choice.
