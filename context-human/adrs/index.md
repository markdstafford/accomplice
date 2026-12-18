---
created: 2026-11-28
last_updated: 2026-12-17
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
| [ADR-012 — Design tokens](adr-012-design-tokens.md) | Two token layers, a palette and semantic tokens, with a derivation function that guarantees WCAG AA contrast for every theme. |
| [ADR-013 — Design settings](adr-013-design-settings.md) | Theme mode, accent, density, motion style and speed, shortcuts, preview width and conversation preferences are user settings with shipped defaults, stored in the service. |
| [ADR-014 — Design system enforcement](adr-014-design-system-enforcement.md) | A lint rule against one-off styling, a contrast test over the derivation function, and accessibility checks on the design lab, all failing the build. |
| [ADR-015 — Design system library](adr-015-design-system-library.md) | Tokens, the derivation function, shared components, and the design lab live in their own client library, `packages/ui`. |
| [ADR-016 — Claude Team submission admission](adr-016-claude-team-submission-admission.md) | Proposed record of the approved Team-only submission limits, admission checks, and ambiguous-send holds. |
| [ADR-017 — Use Markdown for normalized bodies](adr-017-normalized-markdown.md) | One Markdown dialect for authored and generated text. |
| [ADR-018 — Anchor source mentions to accounts](adr-018-account-references.md) | Keep the specific account behind a mention across participant merges and splits. |
| [ADR-019 — Translate source syntax at the connector boundary](adr-019-connector-translation.md) | Connectors translate in both directions without implying delivery. |
| [ADR-020 — Persist normalized messages at ingestion](adr-020-normalization-at-ingestion.md) | Keep original and normalized content together through edits and deletions. Enrich asynchronously. |
| [ADR-021 — Compute from normalized content](adr-021-consumer-inputs.md) | Derive task inputs without depending on personal display labels. |
| [ADR-022 — Assemble a portable conversation on demand](adr-022-conversation-assembly.md) | Derive a bounded Markdown document from an authorized message selection. |
| [ADR-023 — Retain inline images with their messages](adr-023-inline-image-retention.md) | Keep an authorized local original for inline images and derive thumbnails. |
| [ADR-024 — Use unified and remark for read-only Markdown](adr-024-markdown-renderer.md) | Use remark-gfm and react-markdown behind the shared content contract. |
| [ADR-025 — Keep a summary of the conversation as it stood when an ask arrived](adr-025-brief-checkpoints.md) | Save a checkpoint when an ask is found, so background to an ask never includes later events. |
