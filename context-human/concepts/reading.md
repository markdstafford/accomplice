---
created: 2026-12-17
last_updated: 2026-12-31
status: active
roadmap: conversation-reading
---

# Reading

**Reading** is how the user goes through an open conversation. This concept owns where a conversation
opens, what shows first, how messages from several places read as one discussion, how the user finds the
asks that need them, and the modes for working through a view.

It does not own which items or properties a view shows (`views`), whether an ask still needs the user
(`attention`), which messages belong to a conversation (`conversations`), or what a message means
(`content`). Where things sit in the window and which keys do what belong to `ux` and the design system.

## Three modes

All three modes show an open conversation the same way. They differ in how much of the window it gets and
how the user moves on.

- **List mode** shows the view's list with the selected conversation beside it. The user moves freely.
- **Reading mode** gives the conversation the whole window. The user steps to the next or previous one
  without going back to the list.
- **Triage mode** goes through the view one conversation at a time, as a fixed queue. It shows the user's
  progress and what they decided on each.

## Where a conversation opens

A conversation opens at the first of these that applies:

1. the earliest new message with an ask that still needs the user
2. the earliest message they have already seen with an ask that still needs them
3. the first new message
4. the top

"New" means since the user's last visit. Suppose Alex asked Priya for a build number overnight, Enzo
answered, and Curtis then asked her to choose a date. The conversation opens at Curtis's message, because
Alex's ask no longer needs her. Earlier messages stay above it, unfolded.

If everything from the top down to that point fits on one screen, the conversation opens at the top. The
marker for new messages stays put while the user reads, even as more arrive. Opening never waits for
generated text, and text that arrives late doesn't move the user.

## What shows at the top

The view decides which properties show at the top and in what order, and which are under **Details**.
Empty properties are left out. A value still being worked out looks different from one that is out of
date.

The top can include a generated description of an ask. It is marked as generated and never looks like the
ask itself. The title stays in reach as the user scrolls.

## One discussion across places

A conversation can span a Slack thread, a pull request and an email. The user reads it as one timeline, in
time order, not as a main thread with side threads. The timeline names the source and place wherever the
place changes.

- **Each message keeps its author, place and time.** The user can open any of them, or the original, where
  they have access.
- **Messages in a row from one author in one place** read as a single turn. Each can still be linked to on
  its own.
- **Meaning never depends on color alone.** Names show who is speaking, and a link or a finished task is
  recognizable without color.
- **The layout follows the width of the reading column,** not the size of the window.

### Tables, code and images

Large tables, code blocks and images stay a limited size in the timeline, so the next message is never far
away. The user can open any of them over the window and then return to the same place. A table or code
block can be copied whole. If the user loses access while one is open, it closes at once.

## Asks

Every ask that still needs the user is marked on the message that made it. The user can jump from one open
ask to the next, and after the last one to the next conversation. Jumping only moves the user and never
decides anything.

When someone else has answered an ask, the conversation says that nothing is needed and points to the
answer. Jumping skips that ask.

`attention` decides when an ask opens and closes. Done and Mute apply to the whole conversation, not to
one ask.

### Briefs

A **brief** is generated context placed beside an ask, so the user can answer without reading everything
first. It always looks different from what the person wrote. A brief can cover:

- **What came before:** the messages that led to the ask. It never presents a later answer as if it were
  known at the time.
- **Where it stands:** the conversation as it is now.
- **What this ask needs:** what the user still has to do, using messages from before and after the ask. It
  is personal. It can't change the shared summary or close the ask.

Context from before the ask sits above it. What happened since sits below, after any follow-up from the
person who asked. "Where it stands" covers both, and appears once, above the ask the conversation opens
at.

The conversation reads fine without a brief. One that is out of date says so. If the user loses access to
anything a brief used, it is withdrawn at once. A brief never hints at an answer the user can't see.

## Moving through a view

### In list mode

After Done or Mute, the row stays or leaves according to the view's filter, and selection moves on.
Whenever the selected row leaves, selection goes to the next different conversation, even if the same one
appears again in another group, or to the previous one if there is no next. If the view is empty, nothing
is selected.

### In reading mode

Done or Mute applies at once and moves on. Moving to another conversation decides nothing. Conversations
the user decided on stay reachable for the rest of the visit, so a mistake is easy to go back to. Leaving
returns to the list at the same conversation, if it is still there.

### In triage mode

Triage works on any view. Starting it takes the view's conversations, in order, as the **queue**.

- **The queue is fixed.** Whatever the user decides and whatever arrives, the order stays the same and the
  current conversation never changes under them. New matches wait in the view.
- **Deciding** with Done or Mute applies at once and moves on.
- **Moving on without deciding** leaves the conversation undecided. There is no separate skip.
- **Going back** is always possible, and the user can decide differently.
- **The end** comes after the last conversation and leads back to the view.

In both reading and triage mode, a conversation the user loses access to leaves at once. It is the only
exception to the fixed queue.

## Correcting a decision

Done and Mute are toggles. Going back to a conversation shows what the user decided. Choosing the other
action replaces it. Choosing the same one again takes it back, restores the decision before it if there
was one, and leaves the user where they are.

**Undo** reverses the most recent action first, and keeps working after its confirmation is gone. It
restores the earlier decision and returns the user to that conversation, if it is still there. Whether the
row comes back depends on the view's filter. For example, marking a conversation done also counts as
opening it, so undoing that doesn't bring it back to Catch up unless something new happened.

When undo no longer reaches far enough, the user can clear the decision in the **Done & muted** view.

## Relationships

- `views`: which conversations a view shows, their order, and the properties at the top.
- `attention`: what Done and Mute mean, when an ask is open, and the record undo reads.
- `conversations`: which messages belong to a conversation.
- `content`: what a message means, and how names and links appear to the user.
- `properties`: pending and stale values, and the evidence a brief keeps.
- `ux`: the areas of the window, how the results of actions are shown, and the keyboard.

## Open edges

- **Which briefs to keep.** All three kinds are being tried, and the user can switch between them for now.
- **Moving between asks.** How to show that the user can jump to the next ask, and where it goes.
- **Long, quiet stretches.** Folding the messages between asks that are far apart.
- **The end of triage.** What the end of the queue shows.
- **Clearing one ask by hand** would need a change to `attention`.
- **Writing a reply** in a particular source isn't covered here.
