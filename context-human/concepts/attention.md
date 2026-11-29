---
created: 2026-11-28
last_updated: 2026-11-28
status: active
roadmap: foundation
---

# Attention

What each item asks of one user, and how much it matters to them. This concept owns the personal
judgments on items, conversations first (a participant's importance is the exception; `participants`
owns it and its corrections, and `attention` reads it as a signal): its **attention** (what it asks of the user right now),
its **importance** (how much it matters to them), and the **asks** behind an input. It owns the user's
**attention policy**, the named rules that make those judgments; the user's own **choices** (done and
mute) and **corrections**, and how they win; **To do**; the **why** behind every judgment; and the
**action record** used to tune the policy. It does not own the signals it reads (participants, topics,
lifecycle, and the conversation itself own those) or how views present its judgments (`views`).

## Attention, importance, and asks

Every item has, for each user:

- **Attention**, a choice: **none**, **watch**, or **input** (short for "needs your input").
  - **Input**: someone needs the user to answer, decide, or act, and it hasn't been handled.
  - **Watch**: the user should know about it, but nobody is waiting on them.
  - **None**: nothing for the user here.
- **Importance**, a choice: **low**, **medium**, or **high**: how much the item matters to the user,
  whatever it asks of them today.
- **Asks**, a model value: the requests outstanding to the user in this item. Each ask records what is
  needed (an answer, a decision, an action), who needs it, and since when. An ask can name a decision
  that is needed even if nobody phrased it as a question to the user. The list is empty when no ask
  could be found. Rows and previews show the most important outstanding ask.

Attention and importance are separate and move separately. A launch Priya owns can be high importance
and only need watching; it rises to input when someone needs her decision, and drops back to watch once
she gives it, while its importance stays high.

All of these are personal and follow `properties`: they are computed only from what the user can see,
a value whose support the user loses is withdrawn at once, and each has provenance and freshness.

## The attention policy

Each user has an **attention policy**: a set of named rules, kept in one structured policy, that
decides attention and importance. Every rule has:

- a **name**, shown to the user in the why ("Manager asks you");
- a **trigger**, either **formal** (a condition Accomplice evaluates directly, such as "an outstanding
  ask from the user's manager") or **unstructured** (a plain-language description a model interprets,
  such as "work on a topic the user owns needs their decision");
- an **effect**, made of any of: set attention, raise attention to at least a value, cap attention at
  most at a value; set importance, raise it to at least a value, shift it up or down one step.

Rules come in two scopes:

- **Ask rules** are about one outstanding ask ("Manager asks you", "Social or low-stakes ask"). They
  are evaluated for each ask separately.
- **Item rules** are about the item as a whole ("You were tagged", "Someone else has it").

### The user profile

Rules refer to a **user profile** instead of hard-coding people and places: the user's manager, VIPs,
and team (from `participants`), the topics they own, contribute to, or follow (from `topics`), the
places that matter to them (important channels), and later their open commitments. The profile is
seeded from sources and by the user, and grows as Accomplice learns.

### How rules combine

For each item, every rule whose trigger matches contributes its effect, and the result doesn't depend
on the order rules are checked:

1. **Attention for each ask**: the highest value that matching ask rules set or raise to for that ask,
   lowered to the lowest cap from ask rules matching that same ask.
2. **Attention for the item**: the highest value among every ask's result and every matching item
   rule's set or raise (none if there is none), then lowered to the lowest cap from any matching item
   rule.
3. **Importance**: start from the highest value any matching rule sets or raises to (low if no rule
   does); add up the matching shifts (each up is +1, each down is −1); apply the net once; keep the
   result within low to high.
4. **The user's corrections and choices** are applied after that (see Order of judgments).

Every matching rule is recorded in the why, including rules whose effect was capped or overridden.

Why caps come after the highest value: rules that raise attention each notice one reason the item might
need the user, and caps notice why it doesn't, whatever raised it. A peer writes to Priya directly, on
a thread she's active in: "we should grab 1-1 time!" For that ask, "Question back to you" raises it to
input and "Social or low-stakes ask" caps it at watch, because it only needs an acknowledgement: the
ask comes out at watch. "A message from a person" raises the item to at least watch. The item is
watch, which is what Priya labeled it. If caps were applied in the order rules were checked, a later
raise could undo an earlier cap.

Because caps on an ask apply only to that ask, asks don't mask each other. Two optional invitations
("want to grab coffee?", "would lunch work too?") each come out at watch, so the item is watch. An
invitation alongside a rollout decision: the invitation is watch, the decision is input, so the item is
input.

### The default policy

The first release ships the user's defaults, learned from labeling real conversations, as a policy the
user can't edit yet:

| Rule | Trigger | Effect |
| --- | --- | --- |
| Manager asks you | formal, ask rule: the ask is from the user's manager | input; importance at least high |
| Question back to you | unstructured, ask rule: on a thread the user is active in, the ask is for the user's answer or decision | input |
| Your decision on something you own | unstructured, ask rule: the ask is for the user to decide or act on work in a topic they own, tagged or not | input; importance at least high |
| Something you own | formal: the item belongs to a topic the user owns | at least watch; importance at least high |
| Your manager is part of it | formal: the user's manager wrote in it or added the user | importance at least high |
| You were tagged | formal: someone mentions the user | at least watch |
| You're part of it | formal: the user started or wrote in it | at least watch; importance at least medium |
| A message from a person | formal: a human writes to the user directly | at least watch |
| Important place | formal: in one of the user's important channels | importance up one |
| Social or low-stakes ask | unstructured, ask rule: the ask is social, optional, or needs only an acknowledgement | at most watch, for that ask |
| Automated request | formal, ask rule: the ask comes from a bot or agent participant, such as a review request | watch, for that ask (both its value and its cap) |
| Someone else has it | unstructured: for an ask or request that involved the user, another person has answered it or explicitly taken it on, and no ask of the user remains | at most watch; importance down one |
| FYI to you | unstructured: the user was tagged or sent something clearly for information, with no ask of the user | at most watch |
| Automated notification | formal: only bot or agent participants, not about the user's topics, and no ask of the user (reminders, nags, announcements) | at most none; importance low |

The exact triggers are configuration, not contract. What the defaults reflect, from the user's own
labels: watch is the default for anything the user is part of; input is rare and needs more than a
direct question; someone else handling it lowers importance rather than removing the item; and how old
a conversation is belongs to `lifecycle`, not to attention.

### Walking through the defaults

- **Priya's manager asks her a question in a direct message.** "Manager asks you" (input, importance at
  least high), "A message from a person" (at least watch), "Your manager is part of it" (importance at
  least high). Result: input, high. The headline reason shown on the row is "Manager asks you"; the
  full why lists all three.
- **Her own launch, untagged, with a decision waiting.** An engineer in the platform channel asks the
  team whether to roll out to everyone or start with five customers, and the launch is Priya's.
  "Something you own" (at least watch, high) and "Your decision on something you own" (input, high).
  Result: input, high. A customer update in the same topic reporting that the rollout choice was
  already made matches only "Something you own": watch, high.
- **Cc'd by her manager on a support ticket engineering is answering.** "You were tagged" (at least
  watch), "Your manager is part of it" (importance at least high), "Someone else has it" (at most
  watch, importance down one). Result: watch; importance high − 1 = medium. Why lists all three.
- **A bot's onboarding reminder addressed to her.** "You were tagged" (at least watch) and "Automated
  notification" (at most none, low). Result: none, low.
- **A bot asks her to review a change, outside her topics.** That is an ask from a bot, so "Automated
  notification" doesn't match. "Automated request" sets that ask to watch and caps it there. Result:
  watch, whether the request came as a message tagging her or as a GitHub review-request activity with
  no message at all. If the same item also holds a rollout decision for her, that ask is input and the
  item is input.
- **A busy engineering thread she hasn't joined, in a channel that isn't important to her.** No rule
  raises attention. Result: none, low.

## Recognizing that an ask is handled

An ask is **handled** when the user answers it, someone else answers it or explicitly takes it on, or
it becomes moot. A reply from the user isn't proof on its own: it might be only an acknowledgement ("on
it"), or a clarifying question back. Someone else saying "I'm looking into it" doesn't handle an ask
that only the user can answer.

- **When the user replies**, that ask is rechecked right away, before other work. While the check is
  pending, the item keeps its last computed judgment, marked "you replied · checking"; the user's
  current corrections and choices still apply on top (see Order of judgments), so marking it done while
  the check runs takes effect at once.
- **When the model has judged it**, each outstanding ask is kept or cleared, and the rules run again on
  the asks that remain. If none remain, rules that depended on them stop matching and attention falls;
  the item leaves To do when its effective attention falls below input. If the reply was a question
  back ("Which launch date should I use?"), the manager's ask remains, "Manager asks you" still
  matches, and the item stays in To do.
- **When later evidence reverses a judgment** (the asker writes "that doesn't answer it"), the ask is
  restored and attention returns to what the rules give, without needing a second ask. A restored ask
  is not a new ask: it doesn't break through mute, reopen a done item, or lapse a correction.
- **When someone else answers or takes on one ask**, only that ask is cleared. On a support ticket where
  engineering answers the technical question while Priya still owes a rollout decision, her ask remains
  and the item stays input.

When Priya answers the engineer's rollout question in Slack, the item is marked as checking; a moment
later the model confirms she chose an option, her ask is cleared, and the item leaves To do.

## The user's choices and corrections

### Done and mute

The user can set two choices on an item. Both are personal:

- **Done**: "this is finished for me," even if Accomplice thinks otherwise.
- **Mute**: "stop surfacing this, keep tracking it."

Both suppress the item: its effective attention becomes none and it leaves every view except views
that explicitly ask for done or muted items (see `views`).

A choice covers the conversation as it continues: new messages and activity in the same conversation
after the choice are covered, subject to the rules below. The choice also records the messages it was
made on, for provenance and for merges.

### What brings an item back

Only a **new direct ask of the user**, one that arrives after the choice, can bring a suppressed item
back. An ask that was already outstanding when the user made the choice never does: Priya can mute a
conversation with an unanswered question from her manager, and it stays muted.

- **A muted item breaks through** on a new direct ask. It is surfaced, marked "muted · asked you."
  During a breakthrough, only asks that arrived after the mute count: attention is computed from those
  asks and the item rules, while asks that were outstanding when the user muted stay suppressed. Input
  puts it in To do; watch puts it where watch items go. The breakthrough lasts while any of those new
  asks remains; then the item is muted again.
- **A done item reopens** on a new direct ask. Reopening clears the done choice: the item is back to
  normal, judged by the rules.
- **Anything else stays suppressed.** A routine update with no ask of the user leaves a done or muted
  item as it is.

Walking through these: Priya's manager asks her something new in a muted thread: surfaced, input,
in To do, marked "muted · asked you," muted again once she answers. Priya had muted a thread with an
unanswered request from her manager, and a peer then asks her there "want to grab coffee?": only the
invitation counts, so it surfaces at watch, not in To do; once she answers it, the thread is muted
again, even though the old request is still unanswered. A peer posts
an update with no question in a conversation she marked done: it stays done.

A **new** ask is a request the item didn't contain before. An edit to the original ask, a repetition
of it, or a reminder about it ("any update?") is the same ask, not a new one.

Done and mute never change `lifecycle`: a conversation can be complete while Priya hasn't marked it
done, or marked done by Priya while it is still active for everyone.

### Corrections

The user can correct an item's attention or importance directly, with an optional note on why. Each
correction applies to the field it changes:

- An **attention correction** stands until the user removes it or a new ask of the user arrives (by the
  definition above); then attention is computed again.
- An **importance correction** stands until the user removes it.

Routine regeneration never erases a correction.

### Order of judgments

For each item, the effective values are decided in this order:

1. **Computed** by the policy (How rules combine).
2. **Corrected** by the user's corrections, field by field.
3. **Suppressed** by done or mute, unless the item broke through or reopened.

Undoing done or mute removes step 3 and restores the corrected values. Priya corrects a peer question
from input to watch. A routine update arrives: still watch. She marks it done, then undoes it: watch
again. A week later the peer asks a genuinely new question: the attention correction lapses (her
importance correction, if any, stays), and the rules decide afresh.

### Choices and corrections across merges and splits

`conversations` records which messages each choice covered. Messages that come in through a merge from
another conversation are not ordinary growth: they are covered only by a choice made on their own
conversation.

- **Merge**: if every message in the merged item is covered by some choice, the more recent choice wins.
  If some messages aren't covered by any choice, the merged item has no effective choice, and shows that
  parts of it were marked done or muted earlier. Every original choice is kept.
- **Split**: each choice goes back to the parts holding the messages it covered. A choice made on a
  merged item applies to every part holding messages it covered.
- **Rows seen separately**: these rules apply to the membership the user can see. When a merge isn't
  visible to Curtis and he sees two rows, his mute on one row covers only that row's messages, and
  nothing about the merge is revealed to him.

**Corrections** are values, not suppression, and travel field by field:

- **Importance corrections**: if any merged part carries one, the most recent applies to the merged
  item; the others are kept. A split returns each to the parts holding the messages it covered, and a
  correction made on the merged item applies to every part holding messages it covered.
- **Attention corrections**: a correction is eligible for the merged item only while the item contains
  no ask from outside the correction's scope. If several are eligible, the most recent applies, the
  others are kept for a later split, and the why names the one that won. If none is eligible, attention
  is computed. If Priya corrected A to watch and B brings in an ask Priya
  never saw under that correction, the correction doesn't apply to the merged item and attention is
  computed; if a split later separates B again, A's correction applies to A as before.
- **Asks that arrive through a merge** were not made after the correction or choice; they aren't new
  asks. They don't break through mute, reopen a done item, or lapse a correction, but they do count in
  the computed attention, as above.

Walking through: Priya marked A done and muted B. A gets an ordinary update (still covered by done). A
new judgment merges A and B: every message is covered, and the more recent choice (muting B) wins.
Then C, which she never marked, merges in: C's messages are uncovered, so the merged item has no
effective choice and shows that parts were marked done or muted earlier.

## To do

**To do** is defined here and shown by `views`. An item is in a user's To do when its effective
attention for that user is input, including a muted item that broke through at input. Commitments of
the user's that come due join To do once the commitments concept exists. To do is as long as the work
requires.

## The why

Every attention and importance judgment carries its **why**: the names of the rules that matched, the
evidence each used (the ask, the topic, the relationship of who asked), any correction or choice of the
user's that changed the result, and whether a check is pending. The why only cites material the user
can currently see.

## The action record

Accomplice records what the user does with each item, with the time and the item's attention,
importance, and why at that moment: opening it, replying, marking done, muting, undoing, and
correcting a judgment. The record is personal. It is what tuning learns from, and later what goals and
metrics (such as response time) are measured from.

## Learning from corrections

Each correction is kept as an example, with the item as it looked then and the rules that matched.
From these examples, Accomplice proposes **named changes** to the policy or profile ("peer questions
are watch unless they block someone", "add the product channel to important places").

- **Checked against the past.** Before a proposal is offered, it is replayed against the user's past
  examples. If it would reverse an earlier correction, the proposal is shown with the examples it would
  change, so the user accepts the tradeoff knowingly or rejects it.
- **Accepting or rejecting.** Nothing changes the policy without the user. Rejecting a proposal keeps
  the corrections it came from. Accepting it doesn't remove item corrections; they still win for their
  items.
- **Permissions.** Examples and the action record follow current permissions whenever they are shown
  or used. An example whose evidence the user can no longer see is set aside: it isn't shown and isn't
  used to make or check proposals until access returns.

The first release ships the default policy, done and mute, and the action record. Corrections and
proposals come soon after, and need nothing here to change.

## Relationships

- `properties` — attention, importance, and asks are personal properties under its contract;
  corrections are user values that win.
- `participants` — who asked, their relationship to the user, their importance, and an agent's
  initiator for specific work.
- `topics` — each item's topics with their effective weights and the user's relationship.
- `lifecycle` — outcome status and lifecycle state as signals; never changed by done or mute.
- `conversations` — the content rules read, merges and splits, and the scope of each choice and action.
- `sources` — activities such as a review request or an assignment, as signals.
- `views` — shows attention, importance, asks, and the why; To do is defined here and shown there.

## Constraints and decisions

- One attention field (none, watch, input), separate from importance (low, medium, high) (user,
  2026-11-27 and 2026-11-28).
- The attention policy is per user, in one structured policy, with named rules that are formal or
  unstructured and have structured effects (user, 2026-11-27).
- The first release ships the user's defaults, which can't be edited yet; the rules can be imperfect,
  and tuning comes soon after (user, 2026-11-27 and 2026-11-28).
- A direct question breaks through mute; a done item reopens only on a direct ask (user, 2026-11-27).
- A user's reply doesn't prove an ask is handled; the model confirms (user, 2026-11-28).
- Training the policy happens in the product, through corrections and proposed rule changes checked
  against past corrections (user, 2026-11-27).
- The action record and the why behind every judgment are kept from the start (user, 2026-11-27).
- The user's choices win over inferred judgments (user, 2026-11-27).

## Open edges

- **Editing the policy** directly, and per-user changes to the breakthrough and reopen defaults.
- **Commitments** as a signal and in To do, once the commitments concept exists.
- **Goals and metrics** measured from the action record.
- **Shared defaults** for a company, with each user's policy on top.
