---
created: 2026-11-28
last_updated: 2026-11-28
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 008: Slack through one internal app per user, with Socket Mode

## Status

Accepted

## Context

Slack is the first source (`sources`). The connector must take in history and live activity with the
user's own access, keep up with what the user can see, catch up after gaps, and send replies the user
approves. Rows must update within seconds of new activity. In the first release the service runs on
the user's Mac (ADR-003).

What matters most:

- **Each service receives only its own user's data.** A Socket Mode connection belongs to an app, not a
  user: Slack delivers each event to whichever of the app's connections is open, and one event can
  concern several users.
- **Real time without a public address**, since the service runs on a Mac.
- **Workable rate limits.** Slack gives apps distributed outside their workspace much tighter limits on
  reading history than internal apps.
- **No secrets in a shared client.** Secrets live only with the user's own service.

## Decision

In the first release, each user runs **their own internal Slack app** in the company workspace:

- **Setup.** The user creates the app from a manifest kept in the repository (scopes, event
  subscriptions, Socket Mode enabled), installs it to the workspace, and gives Accomplice's service the
  app's tokens. Tokens are stored in the keychain.
- **Tokens.**
  - The **user token** reads history, threads, membership, and reactions, and sends replies, all with the
    user's own access.
  - The **app-level token** opens the Socket Mode connection from the user's service.
- **Events.** Event subscriptions are authorized by the user, so the app receives events only from
  conversations that user can see: new messages, edits and deletions, reactions, membership changes, and
  channel changes.
- **Durable intake.** The connector acknowledges a Socket Mode event to Slack only after the event and
  the follow-up work it requires are durably stored (ADR-009); model work happens later, outside this
  path. If the store succeeds and the acknowledgement is lost, Slack delivers the event again, and
  because events are recorded by their Slack identity, the redelivery leaves one source change.
- **Backfill.** Channel and direct-message history is read newest first, with each thread's replies
  fetched explicitly, because a channel's history doesn't include them. Requests are paced to Slack's
  limits, and live events are taken in from the moment of connecting (`sources`).
- **Threads that started before the window.** A reply to an old thread doesn't appear in channel
  history unless it was also sent to the channel, so scanning history alone can miss it. On first
  connect and after a gap, the connector:
  - re-fetches the replies of every thread it already knows about that was active recently;
  - searches the user's accessible messages for the period being covered, which finds recent replies
    whose parent is older, and then fetches each such thread in full.

  Search finds parents to fetch, but it can't prove nothing was missed: it can omit or collapse
  matches even when every page comes back. So whenever search is the only evidence for a period, the
  connector records a history limit ("replies to older threads may be missing from this period"), even
  after successful pagination, and clears it only if complete coverage is established another way.
  Live coverage resumes independently of this limit.
- **Keeping up with access.** Membership events record joins and leaves as they happen. After any gap
  (the Mac slept, the connection dropped), the service rechecks which conversations the user is in
  before presenting private material as available, then catches up, including the thread discovery
  above.
- **Sending.** Approved replies are posted with the user token, in the right conversation and thread.
  The returned message identity is recorded in the send ledger (ADR-009) and matched with the message's
  echo, so it counts once.
- **Hosted later.** A hosted service receives events through Slack's HTTP Events API, verifying Slack's
  request signatures. If one app then serves several users, the hosted receiver routes each event only
  to the services entitled to it.

## Consequences

**Positive:**

- Each user's service receives only events their own access allows; no event can reach another user's
  Mac.
- Real-time delivery without opening the Mac to the internet.
- Internal-app rate limits make backfill practical.
- Secrets never leave the user's own service.
- The hosted path is a change of delivery, not of the connector's records.

**Negative:**

- Every user creates and installs their own app, and a workspace admin may need to approve it; this
  doesn't scale beyond a small group.
- Each app is managed separately (scopes, reinstalls when scopes change).
- Nothing is received while the Mac sleeps; catch-up depends on Slack's history, which doesn't report
  every edit after the fact.
- Serving many users needs the hosted receiver, which is later work.
- Discovering replies to older threads relies on Slack's search, which needs an extra read scope and has
  its own rate limits; where it falls short, the gap is reported rather than hidden.

## Alternatives considered

### Option 1: One shared app with a hosted relay now

One company app, whose events go to a hosted relay that forwards each event to the right users'
services.

**Pros:**

- One app to set up and manage for everyone.
- The long-term shape.

**Cons:**

- A hosted, always-on relay holding the app's secrets in the first release.
- The relay must route every event correctly by who may see it; a mistake exposes private messages.

**Why not chosen:** It pulls hosting and its riskiest routing into the first release, which mostly serves
a small group.

### Option 2: HTTP Events API through a tunnel to the Mac

Each user's app delivers events over HTTP to the Mac through a tunnel service.

**Pros:**

- The same delivery method as the hosted service.

**Cons:**

- A tunnel to install and keep running, exposing an endpoint on the user's Mac to the internet.
- The tunnel's address changes and must be kept in sync with the app's settings.

**Why not chosen:** Socket Mode gives the same events without exposing the Mac.
