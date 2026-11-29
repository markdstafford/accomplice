---
created: 2026-11-28
last_updated: 2026-11-29
purpose: Index of the architecture decision records — read this to find the right ADR without opening each.
---

# ADR index

The architecture decision records, in order. See each ADR's frontmatter for its current `status`.

| ADR | Decision |
| --- | --- |
| [ADR-001 — Language and runtime](adr-001-language-and-runtime.md) | TypeScript everywhere, on Node.js LTS for the service; a thin Rust shell for the Mac client only. |
| [ADR-002 — Monorepo tooling](adr-002-monorepo-tooling.md) | One Nx monorepo on pnpm, with module boundaries enforced by tooling. |
| [ADR-003 — Service topology](adr-003-service-topology.md) | One service per user: a background process on the Mac first, hosted later; a shared server is a later roadmap. |
| [ADR-004 — Persistence](adr-004-persistence.md) | One SQLite database per user, through Drizzle, with sqlite-vec and full-text search; shared and personal data apart; supporting material recorded for withdrawal. |
| [ADR-005 — API and live updates](adr-005-api-and-live-updates.md) | Fastify with typed REST and server-sent events; one Zod contract package; snapshot plus marker with safe resume; idempotent actions; additive versioning; every call authorized. |
| [ADR-006 — AI provider configuration](adr-006-ai-provider-configuration.md) | AI use configured as data: credentials (secret references), endpoints, profiles, and routing from each task to a profile; validated output, provenance, per-task usage, and sensible defaults. |
| [ADR-007 — Local embeddings](adr-007-local-embeddings.md) | Qwen3-Embedding-0.6B at full precision through node-llama-cpp; pinned model, vectors per profile, safe rebuilds, and fallbacks when embeddings are unavailable. |
| [ADR-008 — Slack integration](adr-008-slack-integration.md) | One internal Slack app per user: user token for reading and sending, app token for Socket Mode, user-authorized events; HTTP Events API with routing when hosted. |
| [ADR-009 — Background work](adr-009-background-work.md) | Durable jobs in SQLite, written with the change that requires them, run by an in-process worker with keys, debounce, priority, leases, freshness checks, and a send ledger. |
| [ADR-010 — Client stack](adr-010-client-stack.md) | Mac client on Tauri 2, with React, Vite, Tailwind CSS, Radix, and TanStack Query. |
| [ADR-011 — Keychain activation](adr-011-keychain-activation.md) | Keep credential bytes in Keychain; activate a private slot or deletion in the same SQLite transaction as the action receipt. |
