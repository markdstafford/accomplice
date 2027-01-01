---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 008: Slack through one internal app per user, with Socket Mode

## Status

Accepted

## Context

Slack is the first source (`sources`). The service runs on the user's Mac (ADR-003), needs new messages
within seconds, and may see only what that user can see.

- **A Mac has no public address,** so Slack can't call it.
- **Slack delivers events to an app, not to a person.** An app that several users share gets events for
  all of them.
- **Slack limits apps used outside their own workspace** much more tightly when they read history.

## Decision

Each user runs **their own internal Slack app** in the company's workspace, connected through **Socket
Mode**.

- **Setup.** The user creates the app from a manifest in the repository and gives its tokens to their
  service, which keeps them in the keychain.
- **Access.** The app reads and sends with the user's own token, and gets events only from conversations
  they can see.
- **Nothing is acknowledged before it is saved.** The service tells Slack it has an event only after the
  event and the work it needs are stored. If that reply is lost, Slack sends the event again and it counts
  once.
- **Gaps are reported.** Slack's history can't show every old edit, and its search can't prove that every
  reply to an old thread was found. The service catches up on what it can and records the rest as a
  history limit.

A hosted service will receive events over HTTP instead, and check Slack's signature on each. If one app
then serves several users, each event goes only to the services allowed to see it.

## Consequences

**Positive:**

- No event can reach another user's Mac.
- Updates arrive in real time, with nothing exposed to the internet.
- The limits for internal apps make importing history practical.

**Negative:**

- Every user has to create and install an app, and an admin may have to approve it. This works only for a
  small group.
- When the app needs a new permission, every user has to update theirs.
- Nothing arrives while the Mac sleeps.

## Alternatives considered

- **One shared app with a hosted relay.** There would be one app to manage, and it is likely where this
  ends up. But the first release would need a relay that is always on and holds the app's secrets, and a
  routing mistake would expose private messages.
- **Events over HTTP through a tunnel to the Mac.** Delivery would work the same way as when hosted. But
  the tunnel has to be kept running and exposes the user's Mac to the internet. Socket Mode gives the same
  events without that.
