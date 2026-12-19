---
created: 2026-12-19
last_updated: 2026-12-19
status: approved
issue: 145
specced_by: autocatalyst
---
# Enhancement: Translate Slack messages into normalized Markdown

## Parent feature

[Map Slack records and backfill history newest first](feature-slack-history-backfill.md) defines how the Slack connector reads messages and maps their original markup, links, and file names. This enhancement adds a separate normalized form at that same boundary. It does not change what history import or [live intake](feature-slack-live-intake-and-gap-recovery.md) writes.

## What

Slack messages gain one readable, normalized form that keeps formatting, selections, links, and file context. A selected mention remains distinct from a typed name, a pasted profile link, or a code example. Rich content reads once, even when Slack also sends a text fallback. When an image or destination cannot be represented, the normalized body keeps useful wording in its place.

## Why

Reading, search, and summaries should not each decide what Slack syntax means. One translation preserves the difference between tagging someone and naming them, and between a message and a preview Slack added. This slice supplies that translation for later work; it does not change what readers see today.

## User stories

- Priya can keep the identity of a selected account or place without turning a typed name, profile link, or code example into a tag.
- Enzo can read a rich Slack message once, with its PDF still linked and its inline screenshot still in the right place.
- Enzo can distinguish custom emoji that share a shortcode across workspaces and still read the shortcode when artwork is missing.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

No UI, navigation, rendering, or delivery changes. The rules below govern the connector's output, not how it is displayed or who may access its links. No reader consumes the new body in #145.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/source-slack/src/read.ts` and `read.test.ts` — retain optional documented content fields and test that malformed additions do not reject previously valid messages.
- `packages/source-slack/src/map/index.ts` and a colocated translation module — export a pure translation entry point without calling it from `mapMessage` or changing legacy mapping.
- `packages/source-slack/src/map/*.test.ts` and `packages/source-slack/test/fixtures/` — add synthetic translation fixtures and protect the current mapper output.
- `packages/source-slack/package.json`, `packages/source-slack/tsconfig.build.json`, and `pnpm-lock.yaml` — wire the existing Markdown workspace dependency and its build reference; add no new runtime library or verifier group.
- `context-agent/wiki/code-map.md` — record the entry point and its boundary with storage when the module lands.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and dependencies

Follow [Content](../concepts/content.md), [Sources](../concepts/sources.md), and ADRs [017](../adrs/adr-017-normalized-markdown.md), [018](../adrs/adr-018-account-references.md), [019](../adrs/adr-019-connector-translation.md), and [020](../adrs/adr-020-normalization-at-ingestion.md). [#140](enhancement-define-the-markdown-contract.md) supplies the Markdown API; [#141](enhancement-anchor-authors-mentions-and-places-to-source-identities.md) supplies stable local source identities. Both are on main. #145 blocks #147 and #148 and can proceed alongside #146. #147 owns storing both bodies and wiring the identity store; #171 owns edits and deletion. This slice does not decide whether a source observation replaces a body.

Do not change `packages/sources`, `messageInput`, `markup`, the records writer, persistence, migrations, ingestion, live delivery, or existing `mapMessage` output. Do not change `packages/markdown`, add a destination kind, or loosen validation. No artwork or file downloads, new Slack API calls, high-fidelity canvas or embed rendering, reverse translation, or sending. Stop and ask if implementation requires a contract or write-path change, or if required evidence is unavailable from documented Slack payloads. An optional field missing from an individual message uses the fallback specified below.

#### Translation boundary and evidence

Export `translateSlackMessage(message, context)` from `src/map/index.ts`. It takes one parsed Slack message body, not an edit or deletion envelope. Context supplies `sourceId`, the verified Slack workspace ID, an optional containing-message permalink, the optional place-sharing evidence described under Emoji, and synchronous lookups over caller-supplied data. The caller can supply the existing mapper's permalink. Tests use fakes. The function neither calls the identity writer nor takes a database transaction.

The identity resolver takes `(kind: 'account' | 'place', slackId)` and returns the local ID or no result. It is bound to the context's `sourceId`: #141 keys account and place IDs by connection and native identifier. It never searches by label or returns a participant ID. Emoji lookup is separate and keyed by Slack workspace and shortcode, not by `sourceId`.

Return `{ body, evidence }`. `body` is standalone normalized Markdown, including an empty string when no readable content is available. `evidence` records the chosen body representation and ordered occurrences of selected accounts and places, workspace emoji, and retained media or card destinations. Each occurrence identifies its field by path in the parsed input, the native ID, shortcode, or file ID if available, and the admitted target or destination if emitted. For tokenized text, also record a zero-based half-open `[start, end)` range in UTF-16 code units of the original field string, before entity decoding, escaping, or newline normalization. A selection with no local ID still records the native selection, but has no admitted target. Distinguish a containing-message fallback from a direct file destination. When the block stream wins, record each top-level content block that could only be simplified or replaced with a placeholder by its input path, Slack block type, and outcome (`simplified` or `omitted`). These entries do not authorize references. Keep the parsed payload and evidence available to #147 without prescribing its storage schema. Opaque Markdown trust tokens never leave this function.

Build a draft Markdown tree from Slack content rather than parsing Slack text as Markdown. For each internal reference, call `createTrustedReference` with a predicate that confirms the exact target from the source occurrence and matching lookup, then use `referenceNode` and `writeMarkdown({ kind: 'draft', tree, trustedReferences })`. If trust construction fails, emit the same readable fallback as a missing lookup. Never treat input or output as `stored-normalized` in this path. Tests call `validateGeneratedMarkdown` with `kind: 'body'` and only the admitted targets in the returned evidence, not an allowlist derived from the Markdown body.

#### Select and translate the body

1. Admit bounded optional `blocks` and `attachments` plus documented file fields such as `id`, `title`, `permalink`, and `url_private`. Keep existing `files` and `name` validation intact. Ignore malformed new leaves at their own level so valid siblings survive; an invalid new container behaves as absent. For a well-formed block with an unsupported type, retain its bounded type and only documented fields needed for the fallbacks below. Existing messages and envelope parsing rules do not change.
2. Use the top-level block stream if it yields readable source content, including recovered wording from a block fallback. Fully supported authored blocks are `rich_text`, `section`, `header`, `context`, and `image`. Preserve their source order. Translate `rich_text` from its structured elements. For `section`, keep its `text` followed by readable `fields` in order; for `header`, keep its plain text; for `context`, keep its text elements in order. Honor each text object's `plain_text` or `mrkdwn` type. Keep supported image blocks in place. These top-level blocks are the message body, including in bot and app messages; they are not secondary cards. If the block stream wins, never append top-level `text`, attachment fallbacks, or unfurls. If it yields no readable source content, translate nonblank top-level `text` as Slack `mrkdwn`, then fall back to the standalone-card rule if needed. A synthetic placeholder alone never makes blocks win. Do not switch representations because a selected reference is unresolved.
3. Preserve readable content from partially supported top-level blocks at their block positions. For a `table`, keep readable cells as labeled rows in source order, using source headings when identified and `Column 1`, `Column 2`, and so on otherwise. Do not infer headers from cell position or shift later cells into an unreadable cell's column. For a `markdown` block, preserve its `text` as literal wording with line breaks, without interpreting its syntax. For a `video`, keep its documented title and description as wording when supplied. These fallback text fields do not create references or selection evidence. If no documented readable fallback exists for a content block, including a `file` block without a usable label, emit `Unsupported Slack content` at its position only when the block stream wins, and record the omission. Do not add placeholders for known layout-only elements such as dividers. Keep the normal handling of the separate `files` array; do not guess that a block represents one of those files.
4. Translate rich-text sections, quotes, preformatted text, and ordered and unordered lists, preserving order and nesting. Preserve Slack `mrkdwn` emphasis, strong emphasis, strikethrough, quotes, paragraph breaks, and deliberate line breaks where expressed. Keep inline and fenced code literal. Do not scan code, link labels, or plain-text leaves for mentions. Use the shared writer for Markdown escaping, hard line breaks, and code fences. Never infer a task from list wording, a typed checkbox, or a checkmark emoji.
5. In `mrkdwn`, recognize code and Slack angle tokens before decoding `&amp;`, `&lt;`, and `&gt;` once. Only explicit selected user and channel tokens in the winning body text, or structured rich-text `user` and `channel` elements in that body, carry selection evidence. Map them to `accomplice://accounts/<local-id>` or `accomplice://places/<local-id>`. Use the supplied selection label or `@someone` / `#channel`; without a usable local ID, emit the label as plain text. Profile links remain ordinary external links; typed names, escaped examples, unmatched tokens, and pasted internal addresses stay literal. Keep broadcasts as `@here`, `@channel`, or `@everyone`; keep user-group wording or `@group`. Neither creates account evidence or notifies anyone. Attachment and card content never carries tag evidence, even when it is the only readable content.
6. For Slack date tokens such as `<!date^1392734382^{date_short}|Feb 18>` and rich-text `date` elements, emit their supplied fallback as literal wording (`Feb 18` in the example). Render a recognized date without a usable fallback as `Date`; do not interpret Slack's date template, optional link, or time zone. For other well-formed but unsupported Slack control tokens introduced by `<!`, emit a supplied fallback label as plain text. If there is no usable fallback and no recognized rule, keep the token literal. None of these fallback labels creates a reference or selection.

#### Emoji, files, images, and cards

- **Emoji:** Preserve Unicode supplied as text or explicit Unicode emoji data, including skin-tone modifiers, variation selectors, and joiners. A name-only emoji occurrence gives no team ID. Resolve its workspace artwork only if the caller can establish from documented place metadata that the place is not externally shared (for example, a known `is_ext_shared: false` for that place). The context defaults to unknown when that evidence is absent. In a known non-external place, consult only the exact connected Slack team ID and shortcode in the supplied lookup. Use `SlackIdentity.workspaceId` from `auth.test.team_id` (`T…`), not a domain, user, connection, or Enterprise Grid organization ID. Grid teams keep distinct team-scoped addresses even if their artwork catalog is shared. For an externally shared or unknown place, leave a name-only emoji as shortcode text; do not guess which workspace supplied it or query other catalogs. No place lookup is performed here.
- **Emoji artwork and fallback:** An exact match for available, permitted artwork produces `accomplice://emoji/{workspace}/{shortcode}` with exact `:shortcode:` alt text. For a known custom emoji with no usable artwork, keep `:shortcode:`; do not substitute a standard emoji. In a known non-external place, a shortcode identified as standard by the supplied lookup may become its full Unicode sequence, including any supplied modifier. If the lookup cannot distinguish a standard name from a custom one, leave the shortcode.
- **Inline images:** Keep a supported top-level image block between the same neighbors. Emit its description or filename as a link if it has a permitted HTTPS source URL, or as plain text if it does not. Use `Image` if no useful description was supplied. A structured Slack file ID may match an entry in `files`; use that entry's eligible HTTPS source link at the inline position and do not append the same file again. Do not infer inline placement or identity from filename equality, and do not mint internal media URLs.
- **Other files:** Emit useful names, preferring `name` then `title`, after the body in Slack file order. Prefer the file's allowed `permalink`, then its allowed `url_private`. If neither is usable, link the filename to the containing message when its permalink is allowed; otherwise keep the filename as text. Deduplicate by explicit file ID or exact permitted file destination, never by name or shared containing-message fallback. A link that already represents that same file in the body counts as its occurrence. Do not rewrite or follow a URL, add credentials, or treat an allowed destination as an access grant.
- **Cards and previews:** If top-level blocks or `text` yield a body, omit secondary cards, attachment fallbacks, and unfurls. Otherwise, keep a standalone attachment or forwarded card's useful title and text, or a permitted destination if it lacks useful wording. Use `fallback` only when title and text are both unusable. For supported text blocks nested in an attachment, apply the same text-type rules as for message blocks, but treat the result as quoted content, not as selections made in the containing message. In card text, display user and channel tokens as plain labels or `@someone` / `#channel`, and keep broadcasts and group wording readable. Never call the identity resolver or emit selection evidence or account/place references for those tokens. Code stays literal. Preserve permitted ordinary links, not actions or embeds. Collapse duplicate standalone card copies with the same explicit destination or, without a destination, identical visible wording.

#### Validation, privacy, and verification

Use `classifyDestination` from the existing Markdown API on decoded source destinations. Accept only `external` results for ordinary Slack links; inline image source links also require HTTPS. If a destination is denied or absent, keep useful label text. Only trusted nodes may contain internal destinations. Keep source HTML literal. Do not fetch targets or add logging, metrics, or traces of Slack content, identifiers, URLs, or evidence. Current access checks and reader resolution remain outside this function.

Use small synthetic source-slack unit fixtures. Assert parsed meaning and evidence, not just Markdown string snapshots. Validate every translated fixture body, including empty and degraded cases. Expect well under one second of added unit test time in static-unit, excluding setup and builds; do not assert elapsed time in a test. Add no integration tests, browser tests, or service launches. Run `pnpm verify --only static-unit` or `pnpm nx run @accomplice/source-slack:test` before finishing implementation; the run's declared service-integration check does not cover these units.

Reusing `mapMarkup` alone would miss structured blocks and inline positions and cannot distinguish literal code from a selected mention. Translating in each consumer would let interpretations diverge. Keep the new code separate from both paths. Test mixed representations to guard against lost wording and duplicate fallback content without requiring complete Slack metadata.

## Task list

*(Added by task decomposition stage)*

This list is for review; it does not authorize implementation.

- [ ] **Story: Keep authored Slack content readable once**
  - [ ] **Task: Admit optional Slack content without changing legacy mapping**
    - **Description**: Extend the Slack read schema for supported blocks, block fallback fields, attachments, and file metadata with bounded, tolerant parsing.
    - **Acceptance criteria**:
      - [ ] Existing fixtures parse and produce the same `mapMessage` results, including attachment names.
      - [ ] Malformed new containers and children do not reject previously valid messages; readable siblings and existing fields survive.
    - **Dependencies**: None
  - [ ] **Task: Build the normalized body from rich blocks or Slack text**
    - **Description**: Add the pure entry point and draft writer. Implement representation precedence, in-place block fallbacks, formatting, code, ordinary links, and date and control-token fallbacks.
    - **Acceptance criteria**:
      - [ ] A rich message with duplicate `text`, attachment fallback, and preview reads once. A bot with top-level section blocks and duplicate notification `text` keeps the section wording and formatting once; a section-only detail survives a thinner `text` fallback. Header and context text stay in order, and text-only messages still read correctly.
      - [ ] A mixed block fixture keeps table values under the correct column labels between surrounding supported blocks, without appending the whole-message `text` fallback. An unsupported content block with no readable fields leaves an in-place placeholder and omission evidence when blocks win. The same unsupported block on its own does not displace readable top-level `text`.
      - [ ] Fixtures preserve nested lists, quotes, emphasis, intentional breaks, and literal inline and fenced code, including a fence delimiter inside code.
      - [ ] Legacy and rich-text dates emit fallback wording without tag evidence or links. Unsupported control tokens with labels keep readable text; escaped tokens, pasted internal addresses, incomplete markup, and denied URLs create no references.
    - **Dependencies**: Admit optional Slack content without changing legacy mapping; #140
- [ ] **Story: Keep real references and media without guessing**
  - [ ] **Task: Translate selected identities and emoji with evidence**
    - **Description**: Use fakeable connection-scoped identity and team-scoped emoji lookups. Record source occurrences and create only source-backed trusted nodes.
    - **Acceptance criteria**:
      - [ ] The same sentence as a selected mention, typed name, profile link, and code sample carries tag evidence only in the selected case. Rich user and channel elements and legacy tokens use the exact local IDs supplied by the resolver. A token after a supplementary Unicode character and an entity can be recovered exactly by slicing the original field at its UTF-16 evidence range.
      - [ ] Unresolved selections keep readable text and native evidence without an internal destination; broadcasts and user groups never become account references.
      - [ ] Two connections to one team agree; two teams sharing a shortcode differ, including teams in one Enterprise Grid organization. External or unknown sharing and missing artwork leave the shortcode. Unicode modifiers survive and a checkmark does not produce a task.
    - **Dependencies**: Build the normalized body from rich blocks or Slack text; #141
  - [ ] **Task: Preserve file destinations, image position, and standalone card content**
    - **Description**: Apply the link, deduplication, and fallback rules using documented message fields and the supplied message permalink.
    - **Acceptance criteria**:
      - [ ] A PDF keeps its permitted file link. A filename-only file links to the containing message or stays text when that link is unavailable or denied.
      - [ ] A screenshot stays between its text neighbors, with a permitted HTTPS link or readable fallback, and is not appended twice. Same-name distinct files survive.
      - [ ] A standalone forwarded card keeps useful text or a permitted link without repeating its fallback. User and channel tokens and a broadcast in its attachment text or fallback remain readable with no identity lookup, trusted account/place node, or tag evidence.
    - **Dependencies**: Build the normalized body from rich blocks or Slack text
  - [ ] **Task: Verify and document the connector boundary**
    - **Description**: Validate every fixture body using the public Markdown validator and its source-backed evidence. Run focused verification and document the entry point in the agent code map.
    - **Acceptance criteria**:
      - [ ] Every fixture validates and separately asserts intended content and evidence. No integration, browser, or service-launch tests are added.
      - [ ] Record the static-unit or focused unit result and report any checks that could not run; report no unrun check as passed.
      - [ ] The diff adds no normalized-body consumer or writer wiring and makes no change to Sources, the Markdown contract, or live delivery.
    - **Dependencies**: Translate selected identities and emoji with evidence; Preserve file destinations, image position, and standalone card content
