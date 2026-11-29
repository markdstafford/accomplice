---
created: 2026-11-28
last_updated: 2026-11-29
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 005: Fastify, typed REST, server-sent events, and one contract package

## Status

Accepted

## Context

Clients read views and items from the service, send actions (done, mute, corrections, sends), and need
changes pushed to them within seconds (`views`, `spec.md`). The service runs locally on the Mac first
and is hosted later; clients include the Mac app now and mobile apps later (ADR-003).

What matters most:

- **One definition of the API**, used by both sides, with types and runtime validation from the same
  source (ADR-001).
- **Live updates that never skip a change and never show what the user has lost access to**: a
  snapshot, then changes from a known point, resumable after a gap, with withdrawals first (`spec.md`).
- **Mostly one-way push.** The service pushes changes; the client's actions are ordinary requests.
- **Every call and stream authorized**, locally and when hosted.
- **Compatibility over time**: a hosted service and clients released earlier must keep working
  together.

## Decision

- **Fastify** serves the API, on Node.js.
- **The contract package** holds the API's schemas, written with **Zod**. Types, request and response
  validation, an OpenAPI description, and the typed client SDK all come from it. Both the service and
  every client use it.
- **Typed REST** for reads and actions.
- **Server-sent events** for live updates:
  - A client reads a view's snapshot, which includes a position marker. The marker is a committed
    position in the change log (ADR-004), and the whole snapshot (items, order, counts, previews) is
    read in one read transaction at that position, so it reflects exactly the changes up to the
    marker. The client then opens a stream from that marker and receives every later change.
  - Events carry items entering, leaving, or moving in a view; count changes; and changes to any shown
    property or preview.
  - The client's **marker** is the highest position through which it has applied, or safely reconciled,
    every change relevant to it. On reconnect, the client sends that marker. The service resumes only if it can do so safely:
    withdrawals for anything the user lost access to come first, nothing the user can no longer see is
    sent, and withdrawals reach the client even for items outside its subscribed views. A withdrawal
    delivered early takes effect at once but doesn't advance the marker past changes not yet applied.
    If Priya reconnects from position 40, position 41 is a permitted To do change, and 42 withdraws a
    private preview, the withdrawal arrives first, but her marker stays at 40 until 41 is applied. If
    the connection drops again before that, she resumes from 40, receives the withdrawal again
    (harmless), and then 41. Otherwise the
    service requires a fresh snapshot. The same permission rules apply on the first subscription as on
    reconnect.
  - Only committed state the user is currently permitted to see is ever published.
- **Actions are idempotent.** Each action request carries an identity that stays the same if the client
  retries. The identity is bound to the request's content: for a send, the approved text, attachments,
  destination, and audience. Repeating the same request returns the recorded result; reusing an
  identity with different content is rejected. For sends, this protects the hop from client to
  service; the source post itself is protected by the send ledger (ADR-009).
- **Versioning**: the API lives under a version prefix (`/v1`), and changes within a version only add.
  Contract tests check that the service still serves what earlier clients expect.
- **Authorization**: on the Mac, the service accepts only local connections, and every request and
  stream presents a per-installation secret shared with the client through the keychain. When hosted,
  that becomes real sign-in, with the same rule.

Secret writes share the retry guarantee. The service activates a private Keychain
slot or commits a deletion together with the receipt ([ADR-011](adr-011-keychain-activation.md)).

## Consequences

**Positive:**

- One schema per endpoint drives types, validation, documentation, and the SDK; they can't drift.
- Server-sent events are plain HTTP: simple to authorize, proxy, and resume, and enough for one-way
  push.
- Snapshot-plus-marker and safe resume give the guarantees `spec.md` requires without a custom protocol.
- Idempotent actions make client retries safe, including sends.
- Additive versioning lets a hosted service and older clients coexist.

**Negative:**

- Two channels (REST and the stream) to keep consistent.
- The service must keep enough recent change history to resume, and decide when a gap is too old.
- Additive-only changes accumulate old fields until a new version.
- Mobile platforms limit long-lived connections in the background, so mobile clients will rely more on
  snapshots and notifications.

## Alternatives considered

### Option 1: WebSockets

A two-way socket for both pushes and actions.

**Pros:**

- One connection for everything.
- Lower overhead for very frequent two-way messages.

**Cons:**

- A custom protocol for requests, resume, and errors on top of the socket.
- Harder to authorize, proxy, and debug than plain HTTP.

**Why not chosen:** Accomplice needs one-way push; actions are fine as ordinary requests.

### Option 2: tRPC

Type-safe procedures shared between a TypeScript server and client.

**Pros:**

- Very little code for end-to-end types.
- Subscriptions for live data.

**Cons:**

- Ties every client to TypeScript and to the library's protocol.
- No standard description for other tools or languages.

**Why not chosen:** An explicit REST contract with schemas keeps clients and future integrations free
of a library-specific protocol.

### Option 3: GraphQL with subscriptions

A query language with a schema and live subscriptions.

**Pros:**

- Clients choose exactly the fields they need.
- Subscriptions are part of the standard.

**Cons:**

- Much more machinery for a small set of known screens.
- Permission checks per field are harder to get right.

**Why not chosen:** Accomplice's clients ask for a few well-known shapes; REST with schemas is simpler
to secure and maintain.

### Option 4: Hono instead of Fastify

A smaller web framework that runs on many runtimes.

**Pros:**

- Small and fast, runs on edge platforms.

**Cons:**

- A smaller plugin ecosystem for the Node.js features the service uses.

**Why not chosen:** The service runs on Node.js (ADR-001), where Fastify is mature and well supported.
