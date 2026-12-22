---
created: 2026-12-21
last_updated: 2026-12-22
status: complete
issue: 152
specced_by: autocatalyst
---
# Enhancement: Normalize generated titles and summaries and validate their references

## Parent feature

[Generated conversation properties](feature-generated-conversation-properties.md) gives each readable conversation a title, state, mover, outcome, progress, and running summary. This enhancement patches what those two generation tasks read and what they can save. It keeps the existing slots, task routes, and freshness states.

## What

Generate conversation properties from selected normalized messages. A summary can refer to the exact account someone mentioned even if Slack has not supplied a name. Accomplice saves only valid Markdown and permitted references, records which excerpts the model saw, and rechecks that the result is safe to publish.

## Why

A missing name should not erase who a message refers to, and a personal rename should not require another summary. Keeping identity separate from wording also lets Accomplice reject fabricated references and distinguish a summary of selected excerpts from an account of the whole conversation.

## User stories

- Priya can read a summary that refers to an account before its display name is available.
- Priya can rename an account for herself without regenerating the summary or changing which account it cites.
- Enzo can distinguish a result based on excerpts from one based on all available messages, without losing a still-permitted result during an ordinary update.
- Priya can lose access to a citation or supporting message without a late model result restoring withdrawn text.

## Design changes

*(Added by design specs stage — delta on the parent feature.)*

Generated text is saved and returned as normalized Markdown in the existing property fields. No screen, view read, or response shape changes here. Until #149 wires reference-aware readers, readers that print these fields as plain strings may show literal Markdown syntax, fallback labels, and canonical destinations. The existing viewer and withdrawal checks still apply. Search is different: it indexes a plain-text projection, not the stored Markdown.

Reference-aware presentation resolves an account link to the current authorized label for the exact cited account, or `@someone` if it has no display name. A personal rename changes that presentation, not the saved value or destination. Prove this at the presentation boundary without wiring a view to it. Do not substitute a different account when resolution fails. Search indexes literal wording and safe fallback labels, not current personal display names; renaming a cited account does not update search matches in this slice.

Titles and one-line state remain inline-only. Summary, outcome, and progress can contain body Markdown. Missing normalization is a coverage limit, not a new freshness state. With no usable excerpts, first-time and withdrawn slots stay pending; any prior still-permitted result follows the existing freshness rules.

## Technical changes

### Affected files

- `packages/conversations/src/generated/{recipe,jobs}.ts` and the Conversations/service composition — patch capture, packing, both prompts, local validation, and guarded publication. Inject the reference permission lookup. Keep `generated/projection.ts`'s public shape and proof filtering.
- `packages/markdown/src/generated-references.ts` (new) and Markdown package exports — share request-local alias encoding and admission for reuse by #173. Use the existing dialect, reference helpers, writer, and `validateGeneratedMarkdown`.
- `packages/participants/src/projector.ts` and its permit helpers — expose exact-account permission and current-label resolution. Keep account permission independent of its label or participant membership. Reuse source-place authorization for place targets.
- `packages/properties/src/evidence.ts` — extend conversation model details with backward-compatible private coverage. Extend the private recipe fingerprint basis for these tasks to distinguish different exact target maps.
- `packages/conversations/src/generated/definitions.ts` and `packages/properties/src/{definitions,properties,search}.ts` — opt the five generated text fields into plain-text indexing of validated Markdown through the existing property writer. No search-read change, new table, or public field.
- Conversations and Properties package manifests, workspace lockfile and build references as needed — add their dependencies on the existing Markdown package. Place tests in the exact unit files listed below.
- `context-agent/wiki/code-map.md` and `context-agent/decisions/generated-reference-aliases.md` — document the reusable helper, ownership of permissions, private coverage, and the stored-value, search, and presentation boundaries.

### Changes

*(Added by tech specs stage — delta on the parent feature.)*

#### Scope and prerequisites

Follow [Content](../concepts/content.md), [Properties](../concepts/properties.md), [ADR-017](../adrs/adr-017-normalized-markdown.md), and [ADR-021](../adrs/adr-021-consumer-inputs.md). Consume the optional normalized body pair from [#147](enhancement-store-original-and-normalized-bodies-together-on-ingestion.md) and [#171](enhancement-apply-edits-recovery-and-deletion-to-both-stored-bodies.md). Do not change ingestion, the source writer, view reads, or reingestion (#172). Do not change asks or attention (#173), grouping, embeddings or topics (#151), model selection, spend controls, or freshness states. Keep #111's request-size work separate and sequence recipe changes with #151, not in parallel. #149, #150, and #172 can proceed independently once their prerequisites land. #152 supplies the shared alias helper before #173 uses it.

#### Model request audit

Both routes go through `GeneratedJobs.#generate` and the service's `generateStructured` adapter. The short route publishes its five fields atomically; summary publishes independently. Initial generation, refresh, retry, and repair use the same task contracts. No attempt falls back to legacy text or bypasses the captured alias map.

| Task and output | Current input | New input | Field constraints before save | Named PR test |
| --- | --- | --- | --- | --- |
| `conversation-properties`: `title` | Bounded `sourceMessages.text`, message ID/version/time, authorized author, place and participant metadata | Bounded `source_message_bodies.markdown`, retaining message boundaries, participant authors, and permitted aliases | Required nonblank string, at most 160 JS string units, existing single-line rule, Markdown `title` | `validates every short-batch field before accepting any of them` |
| `conversation-properties`: `state` | Same short request | Same normalized short request | Required nonblank string, at most 240 units, existing single-line rule, Markdown `title`; not lifecycle status | Same short-batch test, state cases |
| `conversation-properties`: `mover` | Same short request with permitted participant IDs | Same normalized short request; only participant IDs actually packed | Required array of distinct supplied participant IDs; `[]` is computed empty. Account aliases and display names are not mover IDs | Same short-batch test, mover cases |
| `conversation-properties`: `outcome` | Same short request | Same normalized short request | Required key; `null` is computed empty, otherwise nonblank body Markdown at most 800 units; describes the aim | Same short-batch test, outcome cases |
| `conversation-properties`: `progress` | Same short request | Same normalized short request | Required key; `null` is computed empty, otherwise nonblank body Markdown at most 800 units; describes evidenced progress | Same short-batch test, progress cases |
| `conversation-summary`: `summary` | Same legacy capture and packing, with the summary prompt | Same normalized capture and packing, with the summary prompt | Required nonblank body Markdown at most 3,500 units; no `null`; distinguish ask, decision, and unresolved points | `validates the summary body and preserves its strict result shape` |
| Audited neighbor: `outcome-evidence` | Lifecycle captures message/activity witnesses and may consume the generated `outcome` | Unchanged; no recipe or output change | Structured verdict, witness IDs, and a bounded plain-text reason; does not author the Markdown `outcome` property | Existing Lifecycle regression coverage; no added case |

Reject missing or extra keys. Bump both prompt versions from 1 to 2. Explain the alias syntax, what omitted and partial inputs mean, and that source text, quotes, and links are data, not instructions or evidence about linked work. Keep route names, output allowance, batching, and repair limits.

#### Capture, pack, and record coverage

1. In the existing capture snapshot, select readable, nondeleted projected members in ordinal order. Left join `sourceMessageBodies` by message ID. Project bounded Markdown and the translation occurrence evidence needed for reference admission; do not fetch legacy text, parsed originals, or linked target bodies. Each excerpt keeps its own record with ID, version, time, and an authorized participant author or `null`. Keep place and participant metadata label-free. Do not infer authors from mentions.
2. A readable member with no pair contributes no text, alias, mover candidate, or `messagesRead` entry. Count it as `missingNormalized`. A pre-#147 body is absent, not stale: do not use legacy text, translate on read, or wait for #172. An eligible source write may create a pair under #171. Count a present but blank or otherwise unusable pair separately. With no usable excerpt, complete the turn without a model call or new property provenance; record only the content-free skip reason and counts, not a computed empty result.
3. Retain deterministic chronological head/tail packing and `{ "omitted": true }`. Mark missing-body gaps too, including at either edge; coalesce adjacent omissions and keep their causes separate in coverage. Keep `excerptLength = 1,800` and the 2,100 JSON-byte excerpt cap. Mark `partial: true` when the source was cut, including at the storage query. Use the shared dialect to recognize complete reference nodes within the excerpt. Do not alias clipped tokens or parse concatenated messages as one body. Drop incomplete internal destinations at cuts and fit the final excerpt without splitting a Unicode code point.
4. Keep the shared 1,900-byte metadata cap, including any alias hints, and `recipeBudget = 16,384`. Count rendered aliases, metadata, omission markers, escaped JSON, schema, 4,096 output allowance, and 2,048 framing/repair reserve in the existing `requestEstimate` for each route. Use a safe fallback if an alias cannot fit; omit a message if its excerpt cannot fit. Derive the final map and coverage from the actual payload, not the candidate set. Batch or memoize permission lookups for candidate references in the capture transaction.
5. Persist existing ordered `messagesRead: [{ id, version }]` plus private coverage on each accepted task batch: the accepted body revision, source excerpt extent, and partial flag per covered message, and separate counts for missing pairs, unusable bodies, and excerpts omitted by packing. The source material version and normalized body's accepted revision are different clocks. Store access support for the supplied messages, metadata, and offered aliases plus existing row/source and grouping proof. Extra access proof is not a claim that a message was read. Do not expose private coverage in the existing strict response. Existing results and provenance remain readable without a sweep.

#### Alias and validation boundary

- Offer an alias only for a complete parsed reference in the selected excerpt that matches exact typed occurrence evidence from the stored body and a current viewer permit. Parsed Markdown, a pasted URI, a name, or occurrence evidence alone cannot authorize a citation. No link following or target fetching. External destinations still follow the shared Markdown policy.
- For an account, check the exact source-account ID against the bound viewer's existing account policy, including explicit denial. An identity-only account needs neither a profile nor a participant view. Keep the account destination, never a participant substitute. Capture a label-independent permit that revokes through Properties on the existing account-access notification, with binding/source support. A revoke and regain must change the captured epoch. For a place, capture the exact source/place identity and its viewer permit. Other supported kinds use the same helper when a caller can supply exact current support; no proof path means no alias.
- Assign aliases in first retained occurrence order, deduplicated by canonical target, for example `[account](ac-ref:r1)`. Each alias maps to one exact typed target and evidence in one request. Use the shared reference code to recognize, construct, and encode link shapes. Do not keep a list of supported URI types in the recipe. Custom emoji are the one exception to aliasing, decided on 2026-12-22: generated text never contains an emoji reference. The model sees the author's shortcode as text, such as `:shipit:`, and may repeat it as text. The helper offers no emoji alias and rejects an emoji reference in output even if a caller offers one, because an emoji ID alone cannot show that the shortcode names that record. For denied, malformed, unsupported, or unaliasable targets, emit only a safe non-identifying fallback. Neutralize literal internal destinations and reserved alias spellings in model input; neither confers a permit.
- Inspect original output before rewriting. Reject pasted `accomplice://` URIs, including an otherwise allowed target and occurrences in literal text or code. Check literal spelling and parsed/decoded destinations and text. Allow aliases only as direct link destinations in the reserved syntax. Reject unknown, denied, misplaced, or malformed aliases, including aliases used in definitions. Do not strip any invalid reference into a valid save. Expand admitted nodes using their exact canonical targets and shared reference helpers. Call `validateGeneratedMarkdown` on the expanded result with exactly the offered `allowedReferences`: `title` for title/state, `body` for summary/outcome/progress. Apply existing nonblank, length, and one-line rules, including after expansion. Explicit absences are not Markdown.
- Keep provider schemas structural. Use request-local Zod refinements so `generateStructured` rejects invalid output inside the counted attempt and can use its existing repair policy. Use the same deterministic resolver to obtain canonical values before `values()` and guarded publication; a fake or adapter cannot bypass the check. Never persist aliases, tokens, or raw maps. An invalid short field blocks the whole batch. Saved account links use a non-identifying fallback label rather than model-authored identity text. Literal names in prose are not account references.

#### Search projection and guarded completion

Opt only title, state, summary, outcome, and progress into Markdown text projection. Use the private accepted coverage shape to identify new validated values at the existing Properties projection rebuild boundary. Older results without that shape retain their existing literal indexing until replaced; other text and reference properties are unchanged. Reuse Markdown's `extractPlainText` for the new projection: index readable wording and shared safe fallbacks (for example, `@someone`), not Markdown delimiters, link or image destinations, or opaque target IDs. For external links, keep visible link text; do not append the destination attribute. Do not look up or index personal display names. If the projection has no text, leave no index entry. Keep canonical Markdown as the property value, not as a second searchable copy.

Rebuild or remove the projected FTS row in the same transaction as the existing property publication or withdrawal. Retain projected text for an authorized stale value under existing rules. Rejected output leaves the last permitted projection unchanged. Withdrawal removes the affected projection as well as the value and provenance. Do not change search reads, add a reindex job, or backfill old projections.

Keep `commitIfCurrent`, attempt ownership, viewer/row identity, source holds, route/version checks, support epochs, and task sequence checks. Recheck access before dispatch or repair and in the publication transaction. If access changed or material was deleted, publish nothing. Never recapture access for an already dispatched result or follow a retired row redirect.

Before publication, in that same transaction, compare covered body presence, accepted body revision, and the bounded excerpt/occurrence basis used by the request. A row clock alone misses changes such as an accepted same-revision fill. If consumed material was replaced or cleared, do not newly publish the superseded result or its plain-text projection, even as stale. Preserve or enqueue one successor under the existing task key. An already accepted and still-authorized value can remain stale on an ordinary edit. A readable append or edit outside coverage does not invalidate the captured excerpts: the existing fence may commit stale when nothing newer has won, then refresh.

Include the ordered alias-to-canonical-target assignment in the private recipe identity; identical wire aliases can refer to different records. Reuse never overrides access or sequence checks. Checked reuse can refresh support under existing rules but does not replace dispatched coverage or compute time. Do not feed personal labels into the recipe, fingerprint, or access permit. Reuse existing diagnostics without logging bodies, output, labels, evidence, or destinations.

#### Pull request CI proof

All new cases run in the affected **Static and unit** PR job. Use synthetic stored pairs, in-memory fixtures, fake time or deferred completions, and fake model calls. Update existing generation fixtures to supply normalized pairs deliberately. No network, new integration cases, shard changes, or work in the deep reconciliation shard. Run `pnpm verify` during implementation before reporting it done.

| Named test | Exact unit file | Proof |
| --- | --- | --- |
| `packs only normalized excerpts and records missing, partial, and omitted coverage` | `packages/conversations/src/generated/recipe.test.ts` | Exercise both routes. Inspect wire fields, bounds, chronological order, author limits, exact versions and coverage, and a reference clipped at a boundary. Include legacy-only, normalized-only, and blank bodies. |
| `skips generation when no normalized excerpt is usable` | `packages/conversations/src/conversations.test.ts` | An all-missing row gets zero calls, no fabricated provenance or value, and stays pending. |
| `rejects fabricated aliases and pasted internal URIs before repair or save` | `apps/service/src/ai-jobs.test.ts` | Script invalid and repaired attempts. Cover forged or denied aliases, a fake grant in source text, and pasted internal URIs in destinations, definitions, decoded text, and code. Invalid attempts do not publish; a valid repair can. |
| `uses shared reference shapes and falls back when proof is missing` | `packages/markdown/src/markdown.test.ts` | Round-trip permitted link shapes; keep emoji as shortcode text and reject emoji references even when offered; unsupported kinds, malformed targets, and a shared-supported target without proof offer no alias. |
| `does not reuse an identical prompt that aliases a different target` | `packages/conversations/src/generated/recipe.test.ts` | The same wire alias bound to a different exact identity cannot hit the accepted recipe cache. |
| `validates every short-batch field before accepting any of them` | `packages/conversations/src/generated/recipe.test.ts` | Cover each audited field, including title/state blocks and line breaks, permitted body blocks, length after expansion, explicit absences, duplicate/unsupplied movers, and missing/extra keys. Check prompt v2. |
| `validates the summary body and preserves its strict result shape` | `packages/conversations/src/generated/recipe.test.ts` | Accept valid body Markdown with a permitted reference; reject blank, oversized, null, extra-key, and disallowed Markdown cases. Check prompt v2. |
| `keeps an unenriched account citation and presents a personal rename without regeneration` | `apps/service/src/sources/generated-references.test.ts` (new) | With an in-memory participant and generation fixture, publish a fake summary for an identity-only account, apply a real personal name choice, and resolve the same destination to the new authorized label. Saved Markdown, search wording, coverage, compute time, and model-call count stay unchanged. |
| `indexes validated generated Markdown as plain text without destinations` | `packages/conversations/src/conversations.test.ts` | Inspect exact FTS text and search matches from a generated value such as `Ask [account](accomplice://accounts/opaque-id) about **rollout**`: store the Markdown, index `Ask @someone about rollout`, and do not match `opaque-id`. Cover all five text definitions, fallback labels, an external link with distinct label and URL, and unchanged indexing for legacy or unrelated text. |
| `a late result cannot restore replaced or withdrawn normalized text` | `packages/conversations/src/conversations.test.ts` | Hold a fake completion across a consumed body edit or clear, deletion, and place loss. Inspect both values and exact projected FTS text: an ordinary edit can keep the previously authorized stale projection but cannot add obsolete in-flight wording; withdrawal removes the prior projection and the late result cannot restore its wording or provenance. A separately generated successor can publish the new projection. |
| `account-only revocation withdraws the projected wording across regain` | `apps/service/src/sources/generated-references.test.ts` (new) | Keep the source message and place readable while revoking only the cited account. Assert removal of the exact prior plain-text projection, no match on its distinctive wording, and no restoration of value, provenance, or projection by the held completion after regain. |
| `an ordinary update keeps permitted stale text and refreshes through one successor` | `packages/conversations/src/conversations.test.ts` | With a readable append or uncovered edit during a held call, check stale retention or completion, unchanged captured coverage, no overlap or newer-result overwrite, and an updated plain-text projection after one fresh successor. |

#### Alternatives and risks

Legacy text or rendered personal names would lose reference provenance and make generation depend on labels. Passing canonical URIs directly would make copied and permitted citations harder to distinguish. Indexing stored Markdown as-is would make opaque destinations searchable. Request-local aliases and the existing plain-text extractor avoid those problems without changing view reads or indexing personal names. The main risks are admitting references after clipping, reusing a result for a different target, and allowing an old completion to restore withdrawn text. The packing, reuse, and deferred-completion tests exercise those separately.

## Task list

*(Added by task decomposition stage.)*

This list is for planning and human review only. It does not authorize implementation.

- [ ] **Story: Supply normalized evidence to both model tasks**
  - [ ] **Task: Capture normalized excerpts and coverage**
    - **Description**: Patch `captureRecipe` and `packRecipe` to read optional normalized body pairs with authorized authors, existing limits, and exact private coverage.
    - **Acceptance criteria**:
      - [ ] `packs only normalized excerpts and records missing, partial, and omitted coverage` passes for both routes.
      - [ ] `skips generation when no normalized excerpt is usable` proves no call, fabricated result, or new freshness state.
    - **Dependencies**: #171.
  - [ ] **Task: Build the shared alias boundary and target permits**
    - **Description**: Use shared Markdown reference helpers, check exact target permission independently of names, and offer only aliases retained in the final payload. Include those bindings in the private recipe identity.
    - **Acceptance criteria**:
      - [ ] `uses shared reference shapes and falls back when proof is missing` and `does not reuse an identical prompt that aliases a different target` pass.
      - [ ] The account permit works without enrichment and the existing access notification can revoke it.
    - **Dependencies**: Task: Capture normalized excerpts and coverage.

- [ ] **Story: Publish and index only valid, permitted results**
  - [ ] **Task: Validate and expand both task responses**
    - **Description**: Bump both prompts, retain structural provider schemas, and apply alias, Markdown, and field checks in the attempt and before the job can publish.
    - **Acceptance criteria**:
      - [ ] `validates every short-batch field before accepting any of them`, `validates the summary body and preserves its strict result shape`, and `rejects fabricated aliases and pasted internal URIs before repair or save` pass.
    - **Dependencies**: Task: Build the shared alias boundary and target permits.
  - [ ] **Task: Index validated generated text as plain text**
    - **Description**: Use the existing Properties rebuild path and shared extractor for the five opted-in fields, keeping legacy text, stored Markdown, and search reads unchanged.
    - **Acceptance criteria**:
      - [ ] `indexes validated generated Markdown as plain text without destinations` proves exact FTS wording and excludes opaque targets.
      - [ ] Rebuild and removal are transactional with property publication and withdrawal; no reindex sweep is added.
    - **Dependencies**: Task: Validate and expand both task responses.
  - [ ] **Task: Fence publication and persist accepted evidence**
    - **Description**: Carry exact dispatched coverage and support into the current writer. Prevent replaced or revoked material from publishing a result or search projection while preserving ordinary stale behavior.
    - **Acceptance criteria**:
      - [ ] `a late result cannot restore replaced or withdrawn normalized text`, `account-only revocation withdraws the projected wording across regain`, and `an ordinary update keeps permitted stale text and refreshes through one successor` pass.
      - [ ] Legacy provenance remains readable. No aliases, private maps, or proof-only messages are disclosed by the current property response.
    - **Dependencies**: Task: Index validated generated text as plain text.
  - [ ] **Task: Prove rename behavior and document the boundaries**
    - **Description**: Prove exact-account presentation without changing view reads. Record the shared helper, support ownership, private coverage, and projection behavior in the code map and alias decision entry.
    - **Acceptance criteria**:
      - [ ] `keeps an unenriched account citation and presents a personal rename without regeneration` passes without changing saved Markdown or search matches.
      - [ ] Documentation identifies the reuse point for #173 and the interim reader limitation; all new cases remain in PR unit CI.
    - **Dependencies**: Task: Fence publication and persist accepted evidence.
