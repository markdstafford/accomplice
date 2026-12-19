---
created: 2026-12-17
last_updated: 2026-12-18
status: active
roadmap: conversation-reading
---

# Reading

**Reading** is how the user goes through an open conversation. It covers where a conversation
opens, what shows first, how messages from several places read as one discussion, and how the
user finds the asks that need them. It also covers the three modes for working through a view.

This concept does not own which items a view shows or which properties it shows (`views`),
whether an ask still needs the user (`attention`), which messages belong to a conversation
(`conversations`), or what a message's content means (`content`). Where things sit in the window
and which keys do what belong to `ux` and the design system.

## Three modes

The user works through a view in one of three modes. All three show an open conversation the
same way. They differ in how much of the window the conversation gets and how the user moves on.

- **List mode** shows the view's list, with the selected conversation open beside it in the
  preview. The user moves through the list freely.
- **Reading mode** gives the open conversation the whole window. The user can step to the next
  or previous conversation in the view without going back to the list.
- **Triage mode** works through the view one conversation at a time, as a fixed queue. It shows
  the user's progress and the decision made on each conversation.

## Where a conversation opens

Priya opens a release discussion. Three messages arrived overnight. Alex asked for a build
number, and Enzo answered. Later, Curtis asked Priya to choose a rollout date. The conversation
opens at Curtis's message, because it is the first one that needs her. If she scrolls up to
Alex's question, she sees that Enzo answered it and she can pass it by.

A conversation opens at the first of these that applies:

1. The earliest new message with an ask that still needs the user.
2. The earliest message the user has already seen with an ask that still needs them.
3. The first new message.
4. The top of the conversation.

"New" means new since the user's previous visit. The marker where new messages begin stays put
while the user reads, even as more arrive. If the whole opening fits on the first screen, the
conversation opens at the top instead. Earlier messages stay above, unfolded, for the user to
scroll back to.

Opening never waits for generated text. A brief that arrives late does not move the user.

## What shows at the top

The view decides which properties show at the top of an open conversation, and in what order.
The same choice applies in all three modes. The view also draws a line in that order: properties
above it always show, and the rest are under **Details**. Empty properties are left out.
A value that is still being worked out looks different from one that is out of date
(see `properties`).

The top can include a generated one-line description of an ask, such as "Priya asked you to confirm
the 14th." It is marked as generated, and it never looks like the ask itself: only the message where
a person asked is marked as an ask (see Asks). The title stays in reach as the user scrolls.

## One discussion across places

A conversation can span a Slack thread, a pull request and an email. The user reads its messages
as one timeline, in time order. Where the place changes, the timeline says so, naming the source
and the place.

- Each message keeps its own author, place and time. The user can open the author, the place and
  the original message, except where they lack access.
- Consecutive messages from one author in one place read as a single turn. Each message is still
  separately addressable.
- Names, not colors, identify who is speaking.
- The layout follows the width of the reading column, not the size of the window.
- Formatting never depends on color alone. A link and a completed task are recognizable without it.

### Tables, code and images

Large tables, code blocks and images stay a bounded size in the timeline, so the next message is
never far away. The user can open any of them over the window to see it whole, whether or not it
needs the room. Closing it returns the user to the same place. A table or code block can be copied
whole. If the user loses access while one is open, it is removed at once.

## Asks

Every ask that still needs the user is marked on the message that made it. The user can jump to
the next open ask, and past the last one to the next conversation. Jumping only moves the user;
it never makes a decision. Scrolling through the messages in between always works.

When someone else answered an ask, the conversation says that nothing is needed from the user and
points to the answer. That ask is not a stop when jumping between asks.

`attention` decides when an ask opens and closes. Reading only shows the result. Done and Mute
apply to the whole conversation, not to one ask.

### Briefs

A **brief** is generated context placed around an ask, and is always distinct from the words of
the person who asked. Context from before the ask sits above it. Anything that happened since sits
after the asker's own follow-up messages.

Three kinds of brief are on trial:

- **What came before** sums up the messages before the ask. It never presents a later answer as
  something known at the time of the question.
- **Where it stands** sums up the conversation as it is now. It appears once, above the ask the
  conversation opens at.
- **What this ask needs** says what the user still has to do, using messages from before and after
  the ask. It is personal to the user. It cannot change the shared summary or close the ask.

During the trial, all three are prepared so the user can switch between them in settings. The
setting goes away when the trial ends.

A missing brief leaves the conversation readable. An out-of-date brief is marked as such. If the
user loses access to anything a brief used, the brief is withdrawn at once. An answer the user
cannot see cannot be quoted, linked or explained.

## Moving through a view

### In list mode

After Done or Mute, the conversation's row stays or leaves according to the view's filter as of
now, and selection moves on. Whenever the selected row leaves, selection goes to the next row after
it, skipping any other occurrence of the same conversation in another group. With no next row, it
goes to the previous one. In an empty view, nothing is selected and the preview clears.

### In reading mode

Moving to the next or previous conversation makes no decision. Conversations the user decided on
stay reachable for the rest of the visit, so the user can go back to one muted by mistake.
A conversation the user loses access to leaves at once, decided or not. Leaving reading mode
returns to the list at the same conversation, if it is still there.

### In triage mode

Triage mode is available on any view, and the user turns it on and off. Starting it takes the
view's conversations, in order, as the **queue**.

- **The queue is fixed.** Conversations stay in it, in their original order, whatever the user
  decides and whatever changes arrive. The current conversation never changes under the user.
- **Acting** with Done or Mute applies at once, as it would anywhere, records the decision and
  moves on.
- **Moving on without acting** leaves the conversation undecided. There is no separate skip.
- **Going back** is always possible. The user can return to any conversation in the queue and
  decide differently.
- **New conversations** that start matching the view during triage do not join the queue. They are
  in the view when the user leaves.
- **Losing access** is the one exception to the fixed queue. A conversation the user can no longer
  see leaves it at once.
- **The end** comes after the last conversation and leads back to the view.

Enzo is halfway through To do in triage mode when a new ask arrives. His queue does not change.
He finishes it, leaves triage mode, and finds the new conversation in To do.

## Correcting a decision

Done and Mute are toggles. In reading mode and triage mode they apply at once and move on.
Returning to a decided conversation shows its decision. Choosing the other action replaces it.
Choosing the same action again takes back that one decision and leaves the user where they are.
If it had replaced an earlier decision, the earlier one comes back: Priya mutes a conversation,
marks it done, then presses Done again, and it is muted, not done. With no earlier decision, the
conversation has none.

**Undo** reverses the most recent action first, and keeps working after its confirmation is gone.
It restores the conversation's previous decision and returns the user to it, if it is still there.
Whether its row comes back depends on the view's filter as of now.

Priya marks a Catch up conversation done, then undoes it. Marking it done counted as opening it.
With no new activity since, it stays out of Catch up, and she finds it in All. If someone had
reacted to it after she marked it done, that would be new activity, and undo would bring it back
to Catch up.

When the undo history no longer reaches a decision, the user can find the conversation in the
**Done & muted** view (see `views`) and clear the decision there.

## Relationships

- `views` — which conversations a view shows, in what order, and which properties show at the top
  of an open conversation.
- `attention` — what Done and Mute mean, when an ask is open or handled, and the action record that
  undo reads.
- `conversations` — which messages belong to a conversation, across places.
- `content` — what a message's text means, and how names and links resolve for the user.
- `properties` — pending and stale values, and the evidence a generated brief keeps.
- `ux` — where each mode sits in the window, how actions are confirmed, and the keyboard.

## Constraints and decisions

- A conversation is one timeline across places, with the place named where it changes; not a main
  thread with side threads (user, 2026-12-16).
- A conversation opens at the first ask that still needs the user; asks someone else answered are
  skipped and say so (user, 2026-12-16).
- The layout depends on the width of the reading column, not the window (user, 2026-12-16).
- Reading mode is the conversation alone on the page, and triage mode uses the same page
  (user, 2026-12-16).
- Briefs sit around the ask rather than in a separate panel. All three kinds are generated during
  the trial, and the choice is a temporary setting (user, 2026-12-16).
- Tables, code and images open over the window, whether or not they need the room
  (user, 2026-12-17).
- Done and Mute are toggles, undo works in triage mode too, and Done & muted is the way back once
  undo history runs out (user, 2026-12-16).

## Open edges

- **Briefs after the trial.** Which kind stays, and whether "Where it stands" is worth keeping.
- **Moving between asks.** How to show that the user can jump to the next ask, and where it goes.
- **Long, quiet stretches.** Folding the messages between asks that are far apart, the way a diff
  folds unchanged lines.
- **The end of triage.** What the end of the queue shows (see `ux`).
- **Out of scope here.** Writing a reply into a particular source is its own roadmap. Clearing a
  single ask by hand would need a change to `attention`.
