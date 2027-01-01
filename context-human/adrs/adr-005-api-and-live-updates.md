---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 005: Typed REST from one contract package

## Status

Accepted

## Context

Clients read views and items from the service and send it actions. The service is local first and hosted
later, and phones will use the same API (ADR-003). How changes reach the client live is a separate
decision (ADR-028).

- **The API needs one definition,** so the service and its clients can't drift apart.
- **Retrying an action must be safe,** because a client can lose the connection before it hears back.
- **Older clients have to keep working** with a newer service.

## Decision

The service has a **typed REST API**, defined in **one contract package**.

- **The contract is written with Zod.** Types, validation, the API description and the client SDK all come
  from it, and the service and every client use it.
- **Fastify** serves the API.
- **Actions are safe to repeat.** Each one has an identity that stays the same when the client retries.
  The service returns the saved result for a repeat, and rejects the same identity with different content.
- **Changes only add** within a version of the API. Tests check that the service still serves what earlier
  clients expect.
- **Every request is authorized.** On the Mac, the service accepts only local connections that present a
  secret it shares with the client. When hosted, that becomes sign-in.

## Consequences

**Positive:**

- Types, validation and documentation can't disagree, because they have one source.
- A client can retry an action without doing it twice, while the service still has its record. Sending
  needs more (ADR-027).
- A hosted service and older clients can work together.

**Negative:**

- Old fields pile up until there is a new version.
- The service has to keep a record of recent actions.

## Alternatives considered

- **tRPC.** It needs very little code for types on both sides. But it ties every client to TypeScript and
  to the library's own protocol.
- **GraphQL.** Clients could ask for exactly the fields they need. But Accomplice has a few well-known
  screens, and checking access field by field is harder to get right.
- **Hono instead of Fastify.** It is smaller and runs on more platforms. But the service runs on Node.js,
  where Fastify has more of the plugins it needs.
