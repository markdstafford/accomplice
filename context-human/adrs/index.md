---
created: 2026-11-28
last_updated: 2027-01-01
purpose: Index of the architecture decision records — read this to find the right ADR without opening each.
---

# ADR index

The architecture decision records, in order. See each ADR's frontmatter for its current `status`.

| ADR | Decision |
| --- | --- |
| [ADR-001 — Language and runtime](adr-001-language-and-runtime.md) | TypeScript everywhere, on Node.js LTS for the service; a thin Rust shell for the Mac client only. |
| [ADR-002 — Monorepo tooling](adr-002-monorepo-tooling.md) | One Nx monorepo on pnpm, with module boundaries enforced by tooling. |
| [ADR-003 — Service topology](adr-003-service-topology.md) | One service for each user, on the Mac first and hosted later. |
| [ADR-004 — Persistence](adr-004-persistence.md) | One SQLite database for each user, through Drizzle, with embeddings and text search in the same file. |
| [ADR-005 — API contract](adr-005-api-and-live-updates.md) | A typed REST API on Fastify, with types, validation and the SDK from one Zod contract. Actions are safe to repeat, and versions only add. |
| [ADR-006 — AI provider configuration](adr-006-ai-provider-configuration.md) | Providers, models and which task uses which are data, not code, and every provider implements one interface. |
| [ADR-007 — Local embeddings](adr-007-local-embeddings.md) | Qwen3-Embedding-0.6B runs inside the service through node-llama-cpp, and the app chooses the model. |
| [ADR-008 — Slack integration](adr-008-slack-integration.md) | Each user has their own internal Slack app, connected through Socket Mode. |
| [ADR-009 — Background work](adr-009-background-work.md) | Jobs are saved in SQLite with the change that needs them, and a worker inside the service runs them. |
| [ADR-010 — Client stack](adr-010-client-stack.md) | Mac client on Tauri 2, with React, Vite, Tailwind CSS, Radix, and TanStack Query. |
| [ADR-011 — Keychain activation](adr-011-keychain-activation.md) | The Keychain holds each secret, and SQLite decides which one is in use. |
| [ADR-012 — Design tokens](adr-012-design-tokens.md) | Two token layers, a palette and semantic tokens, with a derivation function that guarantees WCAG AA contrast for every theme. |
| [ADR-013 — Design settings](adr-013-design-settings.md) | Choices of taste are user settings with shipped defaults, stored in the service so they follow the user. |
| [ADR-014 — Design system enforcement](adr-014-design-system-enforcement.md) | A lint rule, a contrast test and an accessibility check enforce the design system. |
| [ADR-015 — Design system library](adr-015-design-system-library.md) | Tokens, shared components and the design lab live in one client library. |
| [ADR-017 — Use Markdown for normalized bodies](adr-017-normalized-markdown.md) | One Markdown dialect for authored and generated text. |
| [ADR-018 — Anchor source mentions to accounts](adr-018-account-references.md) | Keep the specific account behind a mention across participant merges and splits. |
| [ADR-019 — Translate source syntax at the connector boundary](adr-019-connector-translation.md) | Connectors translate in both directions without implying delivery. |
| [ADR-020 — Persist normalized messages at ingestion](adr-020-normalization-at-ingestion.md) | Keep original and normalized content together through edits and deletions. Enrich asynchronously. |
| [ADR-021 — Compute from normalized content](adr-021-consumer-inputs.md) | Derive task inputs without depending on personal display labels. |
| [ADR-022 — Assemble a portable conversation on demand](adr-022-conversation-assembly.md) | Derive a bounded Markdown document from an authorized message selection. |
| [ADR-023 — Retain inline images with their messages](adr-023-inline-image-retention.md) | Keep an authorized local original for inline images and derive thumbnails. |
| [ADR-024 — Use unified and remark for read-only Markdown](adr-024-markdown-renderer.md) | Use remark-gfm and react-markdown behind the shared content contract. |
| [ADR-025 — Keep a summary of the conversation as it stood when an ask arrived](adr-025-brief-checkpoints.md) | Save a checkpoint when an ask is found, so background to an ask never includes later events. |
| [ADR-026 — Models the user chose](adr-026-models-the-user-chose.md) | AI waits for the user to choose a model and turn it on, and never falls back to another provider. |
| [ADR-027 — Check before sending again](adr-027-check-before-sending-again.md) | When a send's outcome is unknown, look for the message in the source before sending it again. |
| [ADR-028 — Live updates](adr-028-live-updates.md) | The client reads a snapshot, then follows server-sent events from its marker. |

ADR-016 was removed. Its number isn't used again.
