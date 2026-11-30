---
date: 2026-11-29
status: accepted
superseded_by: null
---
# AI rates
**Decision:** Use a versioned-in-code, first-party Anthropic USD rate table for exact model IDs; persist observed or estimated amounts at call time and leave unsupported pricing unknown.

**Rationale:**
- Source: [Anthropic API pricing](https://platform.claude.com/docs/en/about-claude/pricing), implementation baseline dated 2026-11-29. For Haiku 4.5 (`claude-haiku-4-5-20251001`), USD per million input/output/5-minute cache writes/cache hits: 1/5/1.25/0.10. For Sonnet 4.6 (`claude-sonnet-4-6`): 3/15/3.75/0.30.
- These are rate-table entries, not default model selections, live quotes or a billing reconciliation. Estimate only for the exact `https://api.anthropic.com` base and known disjoint counters. An observed 1-hour cache write is not eligible for the 5-minute estimate.
- A compatible endpoint can report a charge as `reported_cost: { amount_millionths, currency }`; accept only a nonnegative safe integer and a three-letter currency. Never infer a gateway's prices from a model ID.

**Constraints:** Don't combine currencies or reported and estimated amounts. Missing counts and unfinished calls are not zero. Local inference is classified separately, at no per-call charge.

**Rejected:** Price every gateway as if it were the first-party API — the model ID does not establish the billing basis.
