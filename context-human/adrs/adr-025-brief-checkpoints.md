---
created: 2026-12-17
last_updated: 2026-12-17
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-025 — Keep a summary of the conversation as it stood when an ask arrived

## Status

Accepted

## Context

Accomplice keeps one current summary per conversation and rewrites it as messages arrive. Some
generated text needs the conversation as it stood earlier instead. The case today is context
placed before an ask (`reading`): what had happened by the time someone asked the user something.

The current summary can't answer that. At 09:00 Curtis asks Priya which day to release. At 10:00
she chooses Friday. By noon the current summary includes her decision. Used as the background to
Curtis's question, it would suggest the answer was known before he asked.

## Decision

When Accomplice finds an ask, check whether the current summary can serve as background.
Every message version it used must predate the ask, still belong to the conversation and
remain visible to the user. Check the evidence even if the summary was saved later.

Save a qualifying summary as a **checkpoint** for that ask. Keep the identities and versions
of the messages it used, any limits on coverage such as omitted or shortened messages, and
the evidence needed to check access again.

Ask detection can finish after the summary already includes the question or its answer.
If no checkpoint qualifies and the ask is still open, Accomplice can build one in the
background from earlier messages that meet the same rules. This applies to newly detected
asks and imported history alike. Save the result for reuse.

Show the ask immediately. If there is no eligible history or reconstruction fails, leave
the background out. Never substitute a summary that includes later events.

Text about the conversation as it is now keeps using the current summary. Text written for the
user about one ask can use later replies, with its own evidence. Neither changes a checkpoint.

## Consequences

- The current summary can keep changing without rewriting what Accomplice says came before an ask.
- A checkpoint follows the same retention and withdrawal rules as generated properties. An edit,
  deletion, split or change of access can disqualify it, so check it again before showing it.
- Storage grows with the number of asks. Reconstructing missing background can require an
  extra model call for an open ask, even in a live conversation.
- If Accomplice stops showing background to asks, stop saving checkpoints and remove them.

## Alternatives considered

- **Keep only the current summary.** Cheap and right for the conversation as it is now, but it
  cannot say what was known before an ask.
- **Summarize the messages before an ask each time it is shown.** Always as complete as the stored
  messages allow, but repeats model work on every visit and delays the background.
