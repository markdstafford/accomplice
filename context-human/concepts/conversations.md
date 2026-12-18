---
created: 2026-11-28
last_updated: 2026-12-17
status: active
roadmap: foundation
---

# Conversations

The first and central kind of item in Accomplice. A **conversation** is one or more messages working
toward one outcome, wherever they happen: a Slack thread, a run of messages in a channel, or a
discussion that moves from a channel to a direct message, into an Amp thread, and back. This concept
owns what a conversation is, how messages are formed into conversations, how conversations keep a
stable identity as that grouping changes, how conversations link to each other, what each user sees of
that grouping, and the properties a conversation carries about itself. It does not own anything
personal to a user: what a conversation asks of the user, its attention and importance, and the user's done
or mute choices belong to `attention`; where it is in its life (active, inactive, complete; outcome status)
belongs to `lifecycle`.

## What a conversation is

- **One outcome.** A conversation is defined by what it is trying to achieve: answer a question, make a
  decision, ship a change. Messages belong together when they pursue the same outcome, not because they
  share a channel, a thread, or a topic.
- **Across places and sources.** One conversation can span several places (a channel, a direct message,
  an Amp thread) and several sources.
- **Each message in exactly one conversation.** A message is never in two conversations. When a message
  touches two discussions, it belongs to the one whose outcome it moves, and the other gets a link.
- **Shared, then filtered.** Grouping is the same for every user who can see the same messages and
  evidence, so it holds no personal judgment. What each user sees follows source permissions (see What
  a user sees). A user's own choices, such as marking a conversation done, never affect grouping.

## How conversations form

Formation runs as messages arrive and again whenever evidence changes.

1. **Provisional units from structure.** Each place's own structure forms the starting units: a Slack
   thread, a run of channel messages without a long pause, a stretch of a direct message, an Amp
   thread, an issue's comment thread. A reply in a thread joins its thread's unit at once, so new
   activity reaches a row within seconds. Structural placement is provisional: it can be revised by the
   steps below.
2. **Candidates from cheap signals.** Pairs of units become candidates for joining when they share a
   reference (the same Linear issue, pull request, or Amp thread), one links to the other, or their
   content is similar by local embeddings, close in time, with a shared human participant. Thresholds
   and time windows are tunable. Being a candidate decides nothing; it only sends the pair to judgment.
3. **Guards on weak evidence.** Some signals are not allowed to make a candidate:
   - **Automated starts don't join on similarity.** A unit started by a bot or an agent (an alert, an
     agent-reported issue, a scheduled post), and any recurring post, never becomes a candidate through
     similarity alone, even if the same person responds to both. Two near-identical agent-reported issue
     threads stay two conversations, and two weekly reminders ("share review materials", "update the
     release calendar") stay separate. Explicit evidence (a message link between them, a shared work
     item, the same relayed event) can still bring such a pair to judgment.
   - **Hubs don't join through their references.** A unit that cites many distinct references (a
     weekly digest, a roundup, meeting notes) never becomes a candidate through what it cites. See
     Links for what it gets instead.
4. **A model judges candidates on outcome.** For each candidate pair, a model decides whether the two
   units pursue the same outcome (same), share a topic or origin with different outcomes (related), or
   neither. It judges on outcome, not origin.
5. **Units can split, too.** Every active unit is checked for more than one outcome, whether or not it
   has a candidate partner, and it is checked again when a new message arrives in a conversation whose
   outcome `lifecycle` reports as achieved or abandoned. When to run the check is tunable.

   A message that moves the existing outcome stays. A stretch that pursues a different outcome becomes
   its own conversation. The two are linked as related only when evidence supports it (a quote, a
   reply that reports a bug in what the old conversation shipped); otherwise they are simply two
   conversations. If Priya's team discusses rollout options and then turns to a hiring question in the
   same uninterrupted channel run, the check splits them into two unrelated rows.
6. **When unsure, link rather than merge.** An uncertain judgment produces a related link, not a merge.
   A wrong link costs a glance; a wrong merge hides a conversation inside another.

### Walking through formation

- **The same question in two places.** A peer asks substantially the same question about the AI
  assistant in two channels. Similarity, the shared asker, and closeness in time make the pair a
  candidate; the model judges that both seek the same answer; they merge.
- **A question that moves to a direct message.** A question about AI spend starts in a group direct
  message with Priya and continues the next day in a direct message with her manager. If a link between
  the two, or qualifying similarity, brings the pair to judgment, the model decides; if it judges the
  same outcome, they merge. Without qualifying evidence, the two stay separate rows.
- **A tangent.** In a product thread about docs, someone raises a configuration question; Priya quotes
  it into a direct message with that person and they continue there about views. The quote links the
  two, so the pair is judged; the tangent has its own aim, so the result is a related link.
- **A new bug in a finished change.** Someone replies to the thread of a change that shipped, reporting
  a new bug. `lifecycle` reports that conversation's outcome as achieved, so the reply is reconsidered;
  it pursues a different outcome (fixing the bug), so it starts a new conversation related to the
  shipped one. A reply that only says "confirmed, it's live" moves the old outcome and stays.
- **Across tools before the other tool is connected.** Enzo's Slack thread includes an Amp thread link
  and Amp's bot notification that it found the cause. Before Amp is connected, the conversation holds
  only the visible Slack messages, with the Amp reference and what the notification said; Accomplice
  never invents or summarizes an Amp discussion it can't read. Once Amp is connected and its messages
  are visible to Enzo, they are judged against the existing conversation like any candidate. The relay
  and Amp's own record keep their separate identities, and a thread link alone establishes neither
  shared messages nor a shared outcome.

### When evidence changes

Grouping and links are reconsidered whenever the evidence behind them changes, not only when new
messages arrive. If the only link between two merged threads is edited to point elsewhere or deleted,
the merge is reconsidered: it stays if other evidence still supports it; otherwise the conversations
separate, and the change is recorded with its reason. Regrouping keeps every message's source identity
and its earlier membership in the history; whether a message's content is still available follows
`sources` and `lifecycle`. This covers evidence that changes or disappears for everyone. A change in
one user's access is handled differently: it changes only that user's view (see What a user sees).

## Identity and history

Every conversation has a stable identity, so links, user choices, and views keep pointing at the right
thing while grouping changes.

- **Merging**: when two conversations join, one identity continues and the other is recorded as merged
  into it.
- **Splitting**: when a conversation separates, the identity continues with the part that holds its
  earliest message, and the other part gets a new identity recorded as split from it.
- **History**: every merge and split records when, why (the evidence and judgment), and which messages
  moved, so grouping can be explained and later corrected by the user.
- **Old addresses follow their messages.** An address always leads to where its conversation's
  messages are now, as the viewer can see them. Suppose Priya saved a link to row B; B merged into A;
  then the only bridge between them was removed and the former B messages separated again under a new
  identity. Priya's saved link to B now opens that separated row, because it holds exactly B's
  messages, not A. If B's messages end up spread over several rows, the link opens a short list of those
  rows (only the ones the viewer can see), rather than silently choosing one or revealing hidden
  evidence.

`attention` and `views` follow merges and splits through this history. When Priya has marked one
conversation done and another muted and a new judgment merges them, this concept guarantees `attention`
knows both original identities, which messages each held, and that they merged; `attention` decides
what the merged conversation's effective done or mute state is.

## Links

Conversations connect in three ways:

- **Same**: not a link but a merge; the units become one conversation.
- **Related**: a shared topic or origin with a different outcome, such as two posts about closing out
  the same Linear project, or a tangent continued in a direct message. Shown on both conversations.
- **Mentioned in**: a one-way back-reference from a hub to a conversation it cites. The cited
  conversation shows "mentioned in Weekly Customer Digest"; the digest stays its own conversation with
  its original citations, and doesn't list every conversation it mentions.

"Mentioned in" attaches to a conversation only when the hub's visible content identifies that
conversation, for example by linking one of its messages. When Curtis's digest cites only a Linear
issue, it holds a reference to the work item, not to any conversation: if Enzo's team has two threads
about that issue, neither gets "mentioned in," because nothing says which one the digest meant.

Each link records its evidence, like every other derived value. Being mentioned can feed importance
through `attention`.

## What a user sees

Each user sees the shared grouping restricted to their own access, following the rule in `properties`:

- **Messages**: only the messages the user can read. A conversation that spans a private channel shows
  Curtis only its public part if he isn't in that channel.
- **Grouping**: units appear to a user as one conversation only if the evidence that joins them is
  visible to that user. If two public threads were joined only because of a message in a private
  channel, Curtis sees them as two conversations.
- **Addresses**: every conversation a user can see as distinct stays separately addressable for that
  user. A saved link, a search result, or an action on one of Curtis's two rows opens or affects only
  that row as he sees it; it never redirects him to the merged conversation or reveals that a merge
  exists. When Curtis acts on a row (marks it done or mutes it), the action records the identity and
  the visible messages he acted on, so `attention` can apply it to exactly what he saw.
- **Explanations**: a merge's "why" is shown only if its evidence is visible to the user.
- **Changes in access**: if Curtis gains access to the joining evidence, he sees the two rows as one;
  if he loses it again, they separate again for him. An action he took on one row before seeing the
  merge returns to that row. An action he took on the combined row while he could see it keeps its
  original scope; this concept tells `attention` which of his currently visible rows hold messages
  within that scope, and `attention` decides the effective done or mute state of each. Any explanation
  shown to him stays within his current access.
- **Properties and links**: summaries and other generated properties are computed from what the user
  can see; a link appears only if its evidence and its target are visible to the user.

## A conversation's own properties

A conversation carries properties about itself, following `properties`. The full list will be in the
property schema (planned); the main ones are:

- **From sources and rules**: places, participants, when it started, last activity, message count.
- **From a model**: title, summary, state (where it stands, in a line), mover (who is moving it),
  outcome (what it is trying to achieve), and progress (how far along it is).

All of these are shared: the same for everyone with the same visible supporting material, which
includes the messages, the evidence joining participants' accounts, and work-item activity, not only
the messages. Two users who read the same posts can still see different participants or a different
last activity if only one can see the joining evidence or the activity. The asks, attention, and
importance are personal and belong to `attention`; outcome status and lifecycle belong to
`lifecycle`.

## Reading across sources

A conversation has one timeline across all the places the reader can see. Each message keeps
its author account, place, original time and destination. When a Slack reply links to a pull
request, the reply stays in Slack and the link opens the pull request. Accomplice can use
the same link to suggest a related conversation.

An assembled conversation (`content`) includes only messages that still belong together and
that the reader can still see. Splitting a conversation changes which messages appear together.
It leaves their wording and mentions intact. A summary can claim to cover only the messages
it used.

A reply joins its thread immediately, even if the author's profile has yet to arrive. If a
possible join across threads depends on a shared human participant, use that evidence only
once Accomplice can establish that the same person took part in both. Reconsider the pair
if that evidence changes.

## Relationships

- `sources` — supplies messages, places, references, relayed-event identities, source identities, and
  edits and deletions that change evidence.
- `participants` — tells which participant is behind each message, and which are bots or agents (for
  the guards).
- `properties` — a conversation's properties follow its contract; what a user sees follows its
  permission rule.
- `topics` — assigns conversations to topics.
- `lifecycle` — tracks each conversation from active to complete and reports its outcome status, which
  triggers reconsidering new messages.
- `attention` — judges what each conversation asks of each user; carries user choices across merges and
  splits using the history and action scopes here.
- `views` — shows conversations as rows and animates merges.

## Constraints and decisions

- A conversation is one or more messages pursuing one outcome, possibly across places and sources
  (user, 2026-11-21).
- Each message belongs to exactly one conversation; cross-references are links (user, 2026-11-21).
- Grouping: structural units, cheap candidates, guards, a model judge on outcome, and link over merge
  when unsure (user, 2026-11-27, from experiment 9).
- Automated starts and recurring posts don't join on similarity; hubs don't join through their
  references (user, 2026-11-27).
- Three link kinds: same, related, mentioned in (user, 2026-11-27).
- A message that pursues a new outcome in a complete conversation starts a new, related conversation (user,
  2026-11-27).
- User corrections (merge, split, move) come after the first release, but identities and merge history
  are kept from the start (user, 2026-11-21).
- Model judgments run through the configurable AI provider routing (user, 2026-11-28).

## Open edges

- **User corrections** (merge, split, move a message) build on identity and history; nothing here
  changes when they arrive.
- **Cross-tool stitching without references**, such as a Slack question and a Linear issue with no
  link between them, uses the same candidate and judgment steps with more signals.
- **Mentions of work items** (a digest citing an issue) could later show on the work item itself once
  work items are items in their own right.
- **Tuning**: similarity thresholds, time windows, the hub threshold, and the judging model and prompt
  are tuned against labeled cases such as the experiment 9 review.
