---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 001: TypeScript on Node.js

## Status

Accepted

## Context

Accomplice has a service for each user, a Mac client, and a contract they share (`spec.md`). The service
runs on the user's Mac first and is hosted later. We need a language for all three pieces and a runtime
for the service.

- **AI agents write and maintain most of the code.** The language has to be one they write reliably, with
  strong tools for checking their work.
- **The pieces share types,** so one language avoids keeping copies in step by hand.
- **The service needs** many open connections, SQLite with extensions, local embeddings on the Mac's GPU,
  and SDKs for AI providers.

## Decision

We write the service, the client's interface and the contract in **TypeScript**, and run the service on
**Node.js**, on a long-term support release.

The Mac client's native shell is the exception. It is a thin layer of Rust, because the desktop framework
requires it (ADR-010), and it holds no product logic.

## Consequences

**Positive:**

- In the owner's judgment, agents write TypeScript more reliably than the alternatives, and the type
  checker catches many of their mistakes before anything runs.
- The service and client share the contract's types, so a build fails when code no longer matches a
  changed type. It can't catch a change in meaning or an older client, so tests cover those (ADR-005).
- Node.js has mature support for everything the service needs, on a Mac and on a Linux host.

**Negative:**

- The service is slower and uses more memory than a compiled one would. Heavy work depends on native
  libraries, which have to be built for each platform.
- Types are gone at run time, so data from outside still has to be validated.

## Alternatives considered

- **Rust for the service.** It is fast, ships as one small binary, and shares a language with the client's
  shell. But it is slower to build and change, agents write it less reliably, and the AI and Slack SDKs
  are less complete. Those matter more than speed for one user's data.
- **Python for the service.** It has the best machine learning libraries, and agents write it well. But it
  would be a second language across the contract, with its own runtime to package on the Mac. Node.js can
  already run the embedding model (ADR-007).
- **Bun or Deno.** They start faster and run TypeScript directly. But their support for the native modules
  the service needs is less dependable, and start-up time matters little for a process that keeps running.
