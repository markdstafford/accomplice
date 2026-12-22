---
date: 2026-12-21
status: accepted
superseded_by: null
---

# Generated reference aliases

**Decision:** Offer request-local `ac-ref:rN` destinations only after a complete parsed reference in a retained normalized excerpt matches typed occurrence evidence and a viewer permit.

**Rationale:**
- Markdown owns the reusable excerpt encoder and strict output admission for #173. It parses each body separately and never grants access. The consuming recipe owns occurrence matching, permission lookup, budget, and the ordered alias-to-target fingerprint basis.
- Participants owns the exact account permit and listens for account-access loss. Its material epoch is label-independent, covers an identity-only anchor, and is paired with binding and source support. Places use the existing source-place authorization.
- The private accepted manifest tracks body revisions, excerpt extents, partial flags, and omission counts independently of source material versions. Normalized body replacement is checked even if the row clock did not change. Checked reuse retains the dispatched manifest and compute time.
- Persist canonical Markdown with safe fallback labels; search sees only the validated plain-text projection. The account-label presentation boundary checks the exact account and reads its personal choice without affecting generation or search. Readers not yet wired for references (#149) can still display literal Markdown.
- Generated text never cites custom emoji (Mark, 2026-12-22). `packages/markdown` encodes them as shortcode text and refuses them on admission even when offered, so #173 inherits the rule. An opaque emoji ID cannot prove that alt text names its record. Allowing them later needs a record lookup, a viewer permit, and alt text taken from the record.

**Constraints:** No original-text fallback, new freshness state, label-aware model inputs, persisted alias map, index backfill, or linked-target body fetch. Keep explicit withdrawal and stale completion distinct.

**Rejected:** Trusting copied canonical URIs or participant display names — neither proves the exact cited account, and their behavior on denial, rename, and reuse is wrong.
