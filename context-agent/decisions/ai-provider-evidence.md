---
date: 2026-11-29
status: accepted
superseded_by: null
---
# AI provider evidence
**Decision:** Distinguish model configuration evidence from request failures, and prefer reported model capabilities to a versioned fallback table.

**Rationale:**
- Discovery uses per-level effort and adaptive-thinking metadata from the Anthropic Models API when available; compatible gateways may also expose flat boolean facts. The fallback covers known Claude releases, including Opus, Sonnet and Haiku 5.5. Unrecognized models are not rejected for missing capability metadata.
- Only explicit provider error codes and static settings parameters, or authentication status, can invalidate an inspected generation. A generic 400/404/422, input length, content, or a rejected task schema is not proof that the route is broken.
- OpenAI JSON Schema strict mode is used only for a known-compatible, closed schema subset. Optional fields or unsupported constructs choose instruction mode before dispatch; caller Zod validation applies either way.

**Constraints:** Never propagate raw provider error messages. Hard validation still rejects settings an adapter cannot express. Model-dependent fallback facts are evaluated with discovery, so explicit provider metadata can override them.

**Rejected:** Treat every client error as a configuration error — one request could otherwise park unrelated work.
