---
created: 2026-11-28
last_updated: 2026-11-28
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 001: TypeScript on Node.js

## Status

Accepted

## Context

Accomplice has three pieces: a per-user service that owns all durable product data and judgments, a Mac client, and a
shared contract between them (see `spec.md`). The service runs as a background process on the user's
Mac first and is hosted later; mobile clients follow. We need a language for the service, the client's
interface, and the contract, and a runtime for the service.

What matters most:

- **Built and maintained mostly by AI agents.** The language should be one agents write well and
  reliably, with abundant examples and strong tooling for checking their work.
- **One language across the pieces**, so the contract's types are shared rather than duplicated and
  hand-synchronized.
- **The service's needs**: a long-running process with many concurrent network connections (sources,
  live updates to clients), SQLite with vector search and full-text search, local embeddings on the
  Mac's GPU, and AI provider SDKs.
- **Moving to a host** without a rewrite.

## Decision

We will write the service, the client's interface, and the contract in **TypeScript**, and run the
service on **Node.js**: the latest patch of the newest supported long-term support line at scaffold
time. Tool and library versions across the repository are the latest mutually compatible stable
releases at that time, and the resolved versions are recorded in the repository.

The Mac client's native shell is the exception: it is a thin layer of Rust, because the desktop
framework requires it (ADR-010). It holds no product logic.

## Consequences

**Positive:**

- In the owner's judgment, AI agents write and maintain TypeScript more reliably than the alternatives,
  and the type checker catches a large share of their mistakes before anything runs.
- The contract's types are shared directly by the service and the client, so the build flags every
  checked usage that is incompatible with a changed type. That doesn't catch a
  change in meaning behind the same type, or a mismatch with a client released earlier; runtime
  schemas validate data at boundaries, and compatibility over time belongs to the contract and its
  tests (ADR-005).
- Node.js has mature support for everything the service needs: SQLite with native extensions, llama.cpp
  bindings for local embeddings, AI provider SDKs, the Slack SDKs, and many concurrent connections.
- The same service runs on the Mac and on a Linux host.
- One language for everyone and every agent working in the repository.

**Negative:**

- The service is slower and uses more memory than the same work in a compiled language; acceptable for
  one user's data, but CPU-heavy work (embedding) depends on native libraries.
- Native modules (SQLite extensions, llama.cpp) must be built or fetched for each platform, which adds
  packaging work.
- TypeScript's types are erased at runtime, so data crossing a boundary (API requests, source payloads,
  model output) still needs runtime validation.
- The client's thin Rust shell is a second language, though a small one.

## Alternatives considered

### Option 1: Rust for the service

A Rust service, sharing a language with the client's native shell.

**Pros:**

- Fast, memory-efficient, and a single compiled binary that is easy to ship.
- Strong correctness guarantees.
- Shares the client shell's language.

**Cons:**

- Slower to build and change; in the owner's judgment, agents produce Rust less reliably than
  TypeScript.
- The contract's types would have to be generated across languages.
- AI provider and Slack SDKs are less complete.

**Why not chosen:** Speed of building and the reliability of agent-written code matter more than raw
performance for one user's data.

### Option 2: Python for the service

A Python service, where the machine-learning ecosystem is strongest.

**Pros:**

- The richest machine-learning and embedding ecosystem.
- Agents write Python well.

**Cons:**

- A second language for the contract and client, with types duplicated or generated across the
  boundary.
- A Python runtime and its dependencies would have to be packaged and kept running as a Mac background
  process, alongside the client.

**Why not chosen:** Its main advantage, local machine learning, is covered by llama.cpp bindings for
Node.js (ADR-007), and one language across the pieces matters more.

### Option 3: Bun or Deno instead of Node.js

TypeScript on a newer runtime.

**Pros:**

- Faster startup and built-in tooling.
- Run TypeScript directly.

**Cons:**

- Less dependable support for the native modules the service needs (SQLite extensions, llama.cpp).
- Smaller ecosystem and fewer hosted-deployment options.

**Why not chosen:** The service depends on native modules, where Node.js is the safest choice; startup
speed matters little for a long-running process.
