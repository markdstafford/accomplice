---
created: 2026-12-16
last_updated: 2026-12-16
status: proposed
decided_by: project owner
superseded_by: null
---

# ADR-016 — Claude Team submission admission

## Status

Proposed record of the owner’s approved scope; the ADR text is pending review.

## Context

[ADR-006](adr-006-ai-provider-configuration.md) defines task routing, model profiles, provenance,
and usage for API-key and local providers. The installed Claude Code runtime can make more than
one provider request for a single prompt. It does not expose an enforceable request or dollar limit,
and a reported token count does not establish the workspace’s actual debit.

## Decision

For a named **Claude Team** seat using published Claude Code, Accomplice limits its own prompt
handoffs. The owner approved this scope on 2026-12-16 at 00:34:15 UTC
(feedback `fb_e2a9445c-e98e-4958-bfb1-e4f80411dcda`, human message
`c5c7b5e1-7e30-4d04-9b10-664571ce6279`).

Check the account, workspace, exact model, and runtime controls before sending any prompt. Send
through that same session only after committing a durable reservation under current owner
permission, billing evidence, route selection, and any required exposure authorization. A regular
split scan gets one consumed or possibly consumed submission per unchanged input. Other Team
recipes keep the two-reservation limit and their existing repair conditions.

Keep ambiguous sends held through restart and route changes unless there is affirmative evidence
of non-consumption. Publish only a complete, attributable result that passes parsing, validation,
and the current permissions, route, and source evidence checks.

## Consequences

- Claude Code can continue internally after handoff or even after abort. Accomplice provides no
  upstream request ceiling or dollar ceiling.
- Show confirmed submissions, indeterminate handoffs, observed continuation, and reported tokens
  separately. List-price estimates are not actual debit. Actual Team debit remains unknown unless
  independently reported.
- This decision does not extend to ChatGPT Business, other provider routes, or embeddings. It
  does not authorize a live qualification, production rollout, or fallback.

## Alternatives considered

- **Require a hard upstream request and dollar ceiling.** Keep Team disabled until the runtime
  exposes those controls. The owner accepted the narrower submission contract instead.
- **Treat the installed runtime like a metered API endpoint.** Reject this: an SDK turn is neither
  an upstream request count nor a billing receipt.
