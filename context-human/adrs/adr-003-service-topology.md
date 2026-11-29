---
created: 2026-11-28
last_updated: 2026-11-28
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 003: One service per user, on the Mac first

## Status

Accepted

## Context

All of Accomplice's product logic (connecting sources, forming conversations, judging attention,
serving views) lives in a service, and clients show what it produces (`spec.md`). We need to decide
where that service runs and how many users it serves.

What matters most:

- **Current when the user looks.** Sources must stay connected so the list is current when the user
  opens the app, not only while the app window is open.
- **Each user only receives what they can see.** Fetching with each user's own access is the simplest
  way to honor source permissions.
- **Laptop now, mobile later.** The same service must later serve phones, which can't run it themselves.
- **No rework.** Moving to a host, and later to a shared company server, shouldn't mean rebuilding the
  pipeline or the client contract.
- **Local AI work.** Embeddings run on the Mac's GPU in the first release (ADR-007).

## Decision

Accomplice runs **one service per user**:

- **First release, on the Mac.** The service runs as a background process, separate from the client,
  kept running whether or not the client window is open. It connects to the client locally (ADR-005).
- **One supervisor, one instance.** The operating system's login supervisor (a per-user launch agent)
  is the only thing that starts the service. The client never launches it directly: if the service
  isn't answering, the client asks the supervisor to start it and waits for it to report ready,
  showing "starting" rather than "absent" meanwhile. As a second guard, the service takes an exclusive
  per-user lock before it opens its database for writing, connects to sources, or starts its worker; a
  second copy that can't take the lock exits.
- **Later, hosted.** The same service runs in the cloud, one instance per user. The pipeline, data
  model, and client contract stay the same; supervision, secret storage, Slack event delivery, and
  embedding change to suit the host (`spec.md`). Moving a user follows an ordered handoff (stop
  accepting changes, settle sends, transfer a final snapshot, disable the old supervisor, start the
  host) with exactly one active service at a time (ADR-004).
- **Later still, shared.** A company server serving many users is a later roadmap. Shared conversation
  data is kept apart from personal judgments now, as preparation.

While the Mac is awake and online, sources stay live. When it sleeps, the service recovers on wake as
`spec.md` and `sources` describe: access rechecked first, then catch-up without a gap, with honest
coverage reporting.

## Consequences

**Positive:**

- The list is current when the user opens the app, because the service keeps working with the window
  closed.
- Each service fetches only with its own user's access, so it never holds another user's data.
- The local GPU is available for embeddings, with no hosting cost in the first release.
- The client is thin and replaceable; mobile clients later talk to the same service once it is hosted.
- Moving to a host changes deployment, not the pipeline or the contract.

**Negative:**

- Nothing updates while the Mac sleeps or is offline; catching up on wake takes time and must be honest
  about gaps.
- Two processes to install, start, update, and keep in step on the user's Mac, plus a launch agent to
  register.
- A local service needs its own access control so other software on the Mac can't use it (ADR-005).
- Each user's service repeats work that a shared server would do once, such as summarizing the same
  public conversation for several people.
- Mobile isn't possible until the service is hosted.

## Alternatives considered

### Option 1: Service inside the client process

The client app runs the pipeline itself, only while it is open.

**Pros:**

- One process to install and update.
- No local network boundary to secure.

**Cons:**

- Sources disconnect whenever the app is closed, so the list is stale on opening.
- Hosting later means splitting the process apart, which is the rework this decision avoids.

**Why not chosen:** Being current when the user looks is the product's core promise.

### Option 2: Hosted per user from the start

Each user's service runs in the cloud from the first release.

**Pros:**

- Stays live while the user's laptop sleeps.
- Mobile clients become possible immediately.

**Cons:**

- Hosting, deployment, and operations work lands in the first release.
- Local GPU embeddings aren't available; embedding needs a hosted model or GPU hosting.
- Slack delivery needs a public endpoint from day one.

**Why not chosen:** It front-loads operational work the first release doesn't need; the per-user design
makes the later move a deployment change.

### Option 3: One shared server for the company

A single service for everyone, fetching with each user's access and showing each only what they can see.

**Pros:**

- Shared work (grouping and summarizing public conversations) is done once.
- One deployment to run.

**Cons:**

- Every value must be checked against each user's access on a server that holds everyone's data; one
  mistake exposes private conversations.
- Much more design and testing before anything ships.

**Why not chosen:** The risk and work belong in a later roadmap; the first release keeps the data model
ready for it.
