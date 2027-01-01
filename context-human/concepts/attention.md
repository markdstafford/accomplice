---
created: 2026-11-28
last_updated: 2027-01-01
status: active
roadmap: foundation
---

# Attention

What each item asks of one user, and how much it matters to them. This concept owns the personal judgments
on items (**attention**, **importance** and **asks**), the **attention policy** that makes them, the
user's **choices** and **corrections** that override them, what belongs in **To do**, and the record of
why each judgment was made and what the user did.

It does not own the signals it reads, which belong to `participants`, `topics`, `lifecycle` and
`conversations`. A participant's importance belongs to `participants`. How views present these judgments
belongs to `views`.

## Attention, importance, and asks

Every item that can need something from the user, such as a conversation, has these for each user:

- **Attention**: what the item needs from the user right now.
  - **Input**: someone needs the user to answer, decide, or act, and it hasn't been handled.
  - **Watch**: the user should know about it, but nobody is waiting on them.
  - **None**: nothing for the user here.
- **Importance**: low, medium, or high. How much the item matters to the user, whatever it asks of them
  today.
- **Asks**: the requests still waiting on the user. Each records what is needed (an answer, a decision, or
  an action), who needs it, and since when. An ask can name a decision the user needs to make even if
  nobody phrased it as a question to them.

Attention and importance move separately. An item can matter a lot and need nothing from the user today,
or need a quick answer and matter little.

These judgments are personal. They are computed only from what the user can see, and a judgment is
withdrawn at once when the user loses access to what supports it (see `properties`).

## The attention policy

Each user has an **attention policy**: a set of named rules that decides attention and importance. A rule
has a name the user sees ("Manager asks you"), a condition, and an effect. The condition is either
**formal**, which Accomplice checks directly, or **unstructured**, a plain-language description that a
model interprets. The effect can set, raise, or limit attention, and set, raise, or lower importance.

Rules refer to a **user profile** rather than to fixed people and places. The profile holds the user's
manager, VIPs and team, the topics they own, contribute to or follow, and the channels that matter to
them. It grows as Accomplice learns more from sources, such as a new manager in the directory, and from
the user.

### How rules combine

A rule is about either one ask or the whole item. The difference matters because an item can hold several
asks. A rule about an ask changes attention for that ask only, so an optional invitation can't hide a
decision the user owes in the same conversation. A rule about the item changes the result for everything
in it.

1. **Judge each ask on its own.** It gets the highest attention any matching rule gives it, then any limit
   on that ask lowers it.
2. **Judge the item.** It gets the highest attention among its asks and the rules about the item, then any
   limit on the item lowers it.
3. **Judge importance.** It starts at the highest level any matching rule gives, then moves up or down by
   the rules that adjust it.

Limits come last because rules that raise attention each notice one reason an item might need the user,
and limits notice why it doesn't. The order rules are checked in never changes the result. Every rule that
matched is recorded in the why, including those another rule overrode.

### What the default rules aim for

- Watch is the default for anything the user is part of.
- Input is rare, and needs more than a direct question. A social or optional ask doesn't earn it.
- Owning the topic or hearing from their manager makes an item matter more to the user.
- When someone else has handled what was asked and nothing is left for the user, the item matters less but
  doesn't disappear.
- A request from a bot or agent is at most watch. Other automated messages need nothing from the
  user, unless they're about one of the user's topics. Those are judged like anything else.
- How old a conversation is belongs to `lifecycle`, not to attention.

## Recognizing that an ask is handled

An ask is **handled** when the user answers it, someone else answers it or explicitly takes it on, or it
no longer needs an answer.

- **A reply isn't proof.** It might only acknowledge the ask ("on it") or ask a question back. When the
  user replies, Accomplice checks promptly whether the reply handled the ask. Until it knows, the item
  keeps its last judgment and shows that a check is under way. The user's own choices and corrections
  still apply at once.
- **Each ask is handled on its own.** When one is handled, the item is judged again on the asks that
  remain. Someone else saying "I'm looking into it" doesn't handle an ask that only the user can answer.
- **An ask can come back.** If the asker writes "that doesn't answer it", the original ask is restored. It
  isn't a new ask.

## The user's choices and corrections

### Done and mute

The user can make two choices on an item:

- **Done**: "this is finished for me," even if Accomplice thinks otherwise.
- **Mute**: "stop surfacing this, keep tracking it."

Both take the item out of To do and every view that doesn't explicitly ask for done or muted items. A
choice also covers new messages and activity in the same conversation.

Both are personal and never change `lifecycle`. A conversation can be done for one user while it is still
active for everyone.

### What brings an item back

Only a **new direct ask of the user**, one that arrives after the choice, brings a done or muted item
back. A reminder, a repetition or an edit of an earlier ask isn't new, and a routine update changes
nothing.

- **A muted item breaks through** until every new ask is handled, then it is muted again. Asks that were
  already waiting when the user muted it stay suppressed. The item reaches To do only if a new ask needs
  the user's input.
- **A done item reopens.** The done choice ends, and the item is judged as usual.

### Corrections

The user can correct an item's attention or importance, with an optional note on why. New information
never erases a correction, with one exception: an attention correction ends when a new ask of the user
arrives.

### What wins

1. The policy computes a judgment.
2. The user's corrections replace it.
3. Done or mute suppresses the item, so its attention is none, unless a new ask brought it back. Its
   importance doesn't change.

Undoing done or mute restores the choice it replaced, if there was one. Otherwise, the item returns to its
corrected judgment.

### When conversations merge or split

- **A choice covers the conversation it was made on, not one that merges in.** If part of a merged item
  was never marked done or muted, the item isn't suppressed. It shows that parts were marked earlier.
- **When every part was marked, the most recent choice wins.** The others are kept.
- **After a split, each choice and correction returns to the messages it was made on.**
- **An ask that arrives through a merge isn't new.** It doesn't bring back a done or muted item or end a
  correction. But an attention correction doesn't apply to a merged item that holds an ask from outside
  it, so attention is computed again.
- **The user is never shown a merge they don't have access to.** A choice applies only to what they can
  see.

## To do

An item is in a user's To do when its attention is input after corrections and choices are applied. To do
is as long as the work requires. `views` shows it.

## The why

Every attention and importance judgment carries its **why**: the rules that matched, the evidence each
used, any correction or choice that changed the result, and whether a check is pending. The why cites only
material the user can currently see.

## The action record

Accomplice records what the user does with each item (opening, replying, marking done, muting, undoing,
correcting) and how the item was judged at that moment. The record is personal. Learning draws on it, and
later so will goals and metrics.

## Learning from corrections

Accomplice learns from corrections by proposing **named changes** to the policy or profile, such as "peer
questions are watch unless they block someone."

- **Nothing changes the policy without the user.**
- **A proposal is checked against the user's past corrections first.** If it would reverse one, the user
  sees which before deciding.
- **A correction still wins for its own item,** whether the user accepts or rejects the proposal.

## Relationships

- `properties`: attention, importance, and asks are personal properties under its contract.
- `participants`: who asked, their relationship to the user, their importance, and who started an agent's
  work.
- `topics`: each item's topics, how much they weigh, and the user's relationship to them.
- `lifecycle`: outcome and state, as signals.
- `conversations`: the content the rules read, and how messages move in merges and splits.
- `sources`: activities, such as a review request or an assignment, as signals.
- `views`: shows the judgments, the why, and To do.

## Open edges

- **Editing the policy** directly, including what breaks through mute or reopens a done item.
- **Commitments** as a signal and in To do, once that concept exists.
- **Goals and metrics** measured from the action record.
- **Shared defaults** for a company, with each user's policy on top.
