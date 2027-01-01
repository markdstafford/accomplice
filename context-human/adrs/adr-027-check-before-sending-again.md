---
created: 2026-11-28
last_updated: 2027-01-01
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 027: Check before sending a message again

## Status

Accepted

## Context

Accomplice sends a reply to a source when the user approves it (`sources`). The connection can fail after
the source accepted the message but before the service hears back. The service then can't tell whether the
message was posted.

Sending again right away could post the same reply to a customer twice. Some sources can recognize a
repeated request and ignore it, but not all of them can. Most let the service read the conversation and
look for the message.

## Decision

When the service can't tell whether a message was posted, it **looks for the message in the source before
sending it again**.

- **Every send is recorded before it starts.** One approval is one send, tied to the exact content,
  attachments, destination and audience the user approved. Only one attempt runs at a time.
- **An unclear send is checked.** That includes one that was under way when the service stopped. The
  service keeps looking for the message for a short period, long enough for a slow one to appear.
- **If the message is there,** the send is confirmed.
- **If it isn't there by the end of that period,** the service sends it again. The message counts as
  missing only if the service could read everything posted in that place since the first attempt.
- **If the service can't tell,** it gives the user back the draft and shows them where to check. That
  includes a failed or partial read, and a message that might be this one but might not.
- **Nothing is sent again once it is late.** After a short time, the user gets the draft back even if the
  message is missing, because the reply may no longer fit.
- **If the message turns up later,** it still settles the same send and counts once, even if the user
  already has the draft back.

Where a source can recognize a repeated request, the service can send again without looking, within the
same time limit and only while the source still remembers the first request.

## Consequences

**Positive:**

- Most connection failures fix themselves, without a duplicate and without asking the user.
- It works for any source the service can read, including those that can't recognize a repeat.

**Negative:**

- A message that appears after the service stops looking can be posted twice. This should be rare, and the
  waiting period sets how rare.
- A reply can arrive a few minutes late.
- Each connector needs a reliable way to recognize its own message.

## Alternatives considered

- **Never send again when unsure.** This rules out a duplicate from a retry. But every dropped connection
  becomes something for the user to check, even when the service could have checked for them.
- **Send again right away, like any other job.** It is the simplest, and nothing waits. But whenever the
  first attempt did get through, the message is posted twice.
