---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 028: Live updates as a snapshot followed by server-sent events

## Status

Accepted

## Context

Changes have to reach the client within seconds (`views`). The client can sleep or lose its connection at
any time, and the user can lose access to something while it is away.

- **No change may be skipped,** including one that happens while the client is loading.
- **Nothing the user has lost access to may be sent,** even briefly.
- **The traffic is mostly one way.** The user's actions are ordinary requests (ADR-005).

## Decision

A client reads a **snapshot** and then follows a stream of **server-sent events**.

- **Every snapshot has a marker,** which is a position in the change log (ADR-004). The client opens the
  stream from that marker, so nothing between the two is missed.
- **After a gap, the client sends its marker** and the service continues from there. Withdrawals come
  first, and access is checked as it is now, not as it was when the change happened.
- **If the service can't resume safely,** the client takes a new snapshot.

## Consequences

**Positive:**

- Server-sent events are plain HTTP, so they are easy to authorize, debug and resume.
- A client that was away catches up without a special protocol.

**Negative:**

- REST and the stream have to be kept consistent with each other.
- The service has to keep enough recent changes to resume from.
- Phones limit connections in the background, so mobile clients will rely more on snapshots and
  notifications.

## Alternatives considered

- **WebSockets.** One connection would carry updates and actions, with less overhead for frequent messages.
  But requests, errors and resuming would each need a protocol of our own, and Accomplice only needs to
  push one way.
