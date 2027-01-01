---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 003: One service per user, on the Mac first

## Status

Accepted

## Context

All of Accomplice's product logic lives in a service, and clients show what it produces (`spec.md`). We
need to decide where that service runs and how many users it serves.

- **The list should be current when the user opens the app,** so sources have to stay connected while the
  window is closed.
- **Each user may see only what their own access allows.**
- **Phones come later,** and they can't run the service themselves.
- **The first release computes embeddings on the Mac's GPU** (ADR-007).

## Decision

Accomplice runs **one service for each user**.

- **First, on the Mac.** The service is a background process, separate from the client. It starts at login
  and keeps running when the window is closed.
- **Only one copy runs at a time.** The operating system starts the service. The client can ask for that,
  but never launches it itself. The service also takes a lock before it touches the database or a source,
  and a second copy exits.
- **Later, hosted.** The same service runs in the cloud, still one for each user. How it is started, where
  it keeps secrets, how Slack reaches it and how it computes embeddings will change. The shape of the data
  and the client's contract won't. When a user moves, the Mac's service is stopped and disabled before the
  hosted one starts, so the two never run at once.

One server shared by a whole company is a later roadmap. We keep shared conversation data apart from
personal judgments now to prepare for it.

## Consequences

**Positive:**

- Each service fetches only with its own user's access, so it never holds another user's data.
- Embeddings cost nothing to host in the first release.
- The client stays thin, and later clients can use the same service.

**Negative:**

- Nothing updates while the Mac sleeps. The service catches up when it wakes and says where something may
  be missing.
- There are two processes to install, update and keep in step.
- Other software on the Mac has to be kept from using the service (ADR-005).
- Services repeat work that a shared server would do once, such as summarizing the same public
  conversation for several people.

## Alternatives considered

- **Run the service inside the client.** There would be one process to install and nothing to secure
  between the two. But sources would disconnect whenever the app closed, and being current is the
  product's core promise.
- **Host each user's service from the start.** It would stay live while the laptop sleeps, and phones
  could use it at once. But it would put hosting and operations into the first release and rule out the
  Mac's GPU. Moving later changes the deployment, not the design.
- **One shared server for the company.** Shared work would be done once. But one mistake in an access
  check would expose private conversations, and it needs far more design and testing before anything
  ships.
