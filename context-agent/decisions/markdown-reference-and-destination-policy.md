---
date: 2026-12-18
status: accepted
superseded_by: null
---

# Markdown references and destinations

**Decision:** Keep one Markdown dialect and one destination policy, with explicit draft evidence or canonical stored provenance for internal references.

**Rationale:**
- A typed target plus source evidence or deliberate selection creates an opaque token for a draft. Generated text admits only the exact targets supplied to the request. Reading an unchanged, canonically normalized body does not require tokens; do not assert that provenance for originals, legacy text, or rewritten strings.
- Canonical destinations are `accomplice://accounts/{id}`, `accomplice://places/{id}`, `accomplice://conversations/{id}`, and `accomplice://participants/{id}` for direct or angle links. `accomplice://emoji/{id}` is a direct image only, with explicit `:{shortcode}:` alt. IDs use `[A-Za-z0-9_-]+`, shortcodes use `[A-Za-z0-9_+-]+`, and case is preserved. Internal definitions are never valid.
- Slack ingestion gets the emoji ID and exact alt from the same structured selection. Markdown can validate alt syntax but not whether it names the record. The ID and alt do not grant access to artwork; without eligible artwork, the reader uses the alt and never loads the internal address.
- For decoded external destinations, allow HTTP(S) with a host and no credentials, plus query- and fragment-free `mailto:` with a recipient for links. Allow only HTTPS for external images. Never repair rejected destinations. Definitions are checked in the context of each use.
- GFM's secondary autolink pass sees decoded prose. The dialect tracks escape spans during compilation, wraps exactly one pinned transform, and restores only matches that overlap those spans. Keep the GFM tokenizer and the rest of its extensions.
- Quoting expands body-local definitions before composition. It cannot confer another body's trust or bind to a later attribution.

**Constraints:** No I/O, media fetch, reader resolution, navigation, delivery, notifications, or telemetry. Tokens and trees are transient, not storage. Renderers must separately check current access and must not pass internal addresses to browser navigation or media loading.

**Rejected:** Trusting parsed strings, dropping the secondary pass, or joining raw bodies — those lose provenance, drop legitimate autolinks, or allow cross-body interpretation.
