---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 027: Never send a message twice

## Status

Accepted

## Context

Accomplice sends a reply to a source when the user approves it (`sources`). The connection can fail after
the source accepted the message but before the service hears back. The service then can't tell whether the
message was sent.

Most background work can be tried again safely (ADR-009). Doing that here could post the same reply to a
customer twice.

## Decision

The service keeps a **record of every send**, and repeats one only when that can't post it twice.

- **One approval is one send.** Its identity is tied to exactly what the user approved: the content,
  attachments, destination and audience.
- **The record is saved before anything is sent,** and it says whether the send is pending, confirmed,
  rejected or unknown.
- **If the outcome isn't clear, the send is unknown.** That includes a send that was still pending when
  the service stopped. Only one attempt may send. If it stalls, a later one may check what happened, but
  may not send.
- **An unknown send isn't repeated** unless the service can show that the first attempt failed, or that
  repeating it can't post the message twice. Otherwise, the user keeps the draft and is shown where to
  check.
- **When the message arrives back from the source,** it settles the same record and counts once.

## Consequences

**Positive:**

- One approval never posts two messages.
- The user is told when the outcome isn't known.

**Negative:**

- Some messages need the user to check whether they arrived, even if a retry would have been fine.
- Sending needs its own path, separate from other jobs.

## Alternatives considered

- **Retry a send like any other job.** There would be one mechanism, and a brief failure would fix itself.
  But it can post a message twice, and the user can't take that back. A message that needs checking costs
  them much less.
