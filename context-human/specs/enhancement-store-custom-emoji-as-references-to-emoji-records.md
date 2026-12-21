---
created: 2026-12-21
last_updated: 2026-12-21
status: draft
issue: 191
specced_by: autocatalyst
---
# Enhancement: Store custom emoji as references to emoji records

## Parent feature

[Slack history backfill](feature-slack-history-backfill.md) and [Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) share the message writer. This enhancement changes how [Slack translation](enhancement-translate-slack-messages-into-normalized-markdown.md) preserves custom emoji when that writer [stores an accepted body](enhancement-store-original-and-normalized-bodies-together-on-ingestion.md).

## What

When Slack identifies a custom emoji in an accepted new or edited message, Accomplice keeps the emoji distinct from text the author typed between colons. It preserves the shortcode even when no picture is known. A picture supplied later can change how the same stored message reads without importing or translating it again. An emoji from a shared channel never borrows the connected workspace’s identity just because the shortcodes match.

## Why

Today a selected custom emoji and a typed shortcode can become identical stored text. Once that distinction is lost, a later catalog cannot safely add pictures to those messages. Keeping the identity at ingestion preserves the author’s selection without waiting for artwork or guessing where it came from.

## User stories

- Priya can use a custom emoji in a new message or edit without waiting for Accomplice to know its picture.
- Enzo can write `:not-an-emoji:` in prose or show a shortcode in code without Accomplice treating it as a selection.
- Curtis can read the shortcode when artwork is unavailable and later see eligible artwork for the same selection, without a reimport or substitution from another workspace.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

No UI, navigation, or view-read changes. The display contract for #149 is: for `![:shipit:](accomplice://emoji/<id>)`, a renderer given the matching record and usable, reader-permitted artwork shows the picture with `:shipit:` as its alt text. If the record is missing or the artwork is absent, deleted in Slack, unavailable, or not permitted, it shows the exact `:shipit:` text. It never requests the internal URI as an image URL or substitutes another record by shortcode. A test fixture varies the supplied artwork while leaving the Markdown bytes unchanged. This slice does not build the renderer, picture storage, or permission checks.

**Text-only limit:** A Slack message with only text evidence, including a bot post without structured emoji elements, keeps `:shortcode:` as text. Neither the later catalog nor #172’s replay can turn those spellings into pictures from the same evidence. This preserves today’s production behavior and avoids turning typed prose into an emoji selection.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/sources/src/records/{tables,types,writer}.ts` — add the private emoji table and write-side resolver alongside the identity resolver. Keep the existing body comparison, with a narrow compatibility check for newly parsed evidence. The existing `packages/sources/src/schema/common-records.ts` barrel re-exports record tables.
- `packages/store/migrations/` — add the next SQLite migration and matching metadata; create an empty table with no row rewrite or seed.
- `packages/source-slack/src/message-content.ts` — retain bounded `skin_tone` evidence on parsed rich-text emoji elements.
- `packages/source-slack/src/map/{index,translate}.ts` — bind the resolver, distinguish structured emoji from ambiguous colon text, and supply the connector-specific comparison for tone evidence. Leave general `mrkdwn` parsing and legacy `mapMarkup` behavior intact.
- `packages/markdown/src/{references,destinations,fixtures,markdown.test}.ts` — replace the emoji address, preserve the alt fallback, and update fixtures. Leave unrelated reference kinds and generated-output policy unchanged.
- `packages/source-slack/src/map/translate.test.ts`, `packages/sources/src/records/writer.test.ts`, and `apps/service/src/sources/{live-mapping.test,source-live.int.test}.ts` — cover parsed Slack input, writer failure and cost, compatibility with stored bodies, offline replay, and emitted intake in existing PR suites. Replace tests that injected the artwork lookup.
- `context-agent/decisions/markdown-reference-and-destination-policy.md` and `context-agent/wiki/code-map.md` — record the new canonical address, evidence boundary, and write path when implemented.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and dependencies

Follow [Content](../concepts/content.md), [Sources](../concepts/sources.md), [ADR-017](../adrs/adr-017-normalized-markdown.md), [ADR-018](../adrs/adr-018-account-references.md), [ADR-020](../adrs/adr-020-normalization-at-ingestion.md), and the [design decisions in PR #139](https://github.com/markdstafford/accomplice/pull/139). Build on [#171’s accepted-body writer](enhancement-apply-edits-recovery-and-deletion-to-both-stored-bodies.md). Keep its admission, ordering, recovery, and publication rules. #191 supplies the new write form before #172 rebuilds older messages and before the later catalog issue supplies artwork.

Out of scope: rebuilding or backfilling existing rows (#172); reference resolution, view reads, and rendering in real views (#149); generated-output reference validation (#152); fetching, storing, or refreshing a workspace’s emoji list or pictures, and picture permissions (later catalog issue, not filed); changes to standard Unicode emoji; CI workflows, shard plans, budgets, and timeouts. No API, legacy body, mention, account, place, or reader changes are needed.

#### Decide what counts as emoji evidence

- Only a non-code Slack `rich_text` `emoji` element in the selected message body can anchor an emoji. Keep block precedence: do not mine unused top-level fallback text, attachment or unfurl content, or discarded representations. A text leaf is not an emoji element even if its wording matches an existing record.
- Keep valid Slack-supplied Unicode and raw Unicode text on the existing paths, including variation selectors, joiners, and skin-tone modifiers. Do not add a modifier to usable Unicode supplied by Slack. Without usable Unicode, only a valid bare name (`[A-Za-z0-9_+-]+`, case preserved) with no tone evidence can anchor a record. A malformed name cannot anchor.
- Preserve the separate rich-text `skin_tone` field in the parsed original. Accept integer tones 2–6; if the field is supplied but invalid, retain `null`, not the raw value. Absent and invalid are distinct. Without usable Unicode, `{ type: 'emoji', name: 'wave', skin_tone: 3 }` becomes literal `:wave::skin-tone-3:`. With an invalid tone and a usable name, keep the name as literal shortcode text. A name already carrying a `::skin-tone-N` suffix stays literal in full. None of these non-Unicode variants calls the resolver, anchors the base name, or creates a variant record.
- Top-level Slack `text` parsed as `mrkdwn`, block `mrkdwn` text, and `plain_text` strings cannot distinguish a selection from typed `:name:`. Keep those spellings literal, even if a record with that shortcode already exists. Keep the existing handling of inline and fenced code, rich-text code style, and preformatted blocks; none calls the resolver.
- Remove `lookupEmoji` from the translator and mapper. It has no production caller and combines artwork admission with translation. Retire its test-only shortcode-to-Unicode injection as well; production never used it. Preserve the existing Unicode decoding and serialization for the same Unicode input.

#### Do not mistake newly parsed tone evidence for an edit

The pre-#191 parser discarded `skin_tone`. A newly parsed observation of the same Slack revision must not retranslate or rewrite an existing body just because the field is now present. Keep the writer’s existing admission checks and exact comparison. If exact comparison differs, apply the Slack-specific compatibility check only when a stored body exists, there is no legacy text or filename change, and the accepted observation is neither a newer provider edit nor a restoration under the existing rules. An advance in the observation sequence alone is not a newer provider edit.

Use a connector-supplied comparison projection at that point, with no effect on non-Slack bodies. On a temporary copy of the effective incoming body, omit only `skin_tone` fields on rich-text emoji leaves whose counterparts at the same path in the stored body are also emoji leaves and lack that field. Compare the result using the existing equality check. Do not omit a changed or removed tone that was already stored, or ignore any other differences. If the projected bodies match, leave the entire stored body tuple and its evidence revision untouched: no normalization, body upsert, resolver call, or emoji SQL. Do not gate this behavior on a row’s creation date or add a new read.

The projection is for comparison only. A new body, a genuine difference in another admitted field, or a newer edit or restoration whose body differs must normalize and store the unprojected effective body, with any newly supplied tone. Keep the existing reconciliation rule that discards formatting not admitted at an equal provider revision. Do not route around it to populate `skin_tone`.

#### Key the local record without guessing ownership

Add private `source_emoji` rows with an opaque local `id` (text UUID primary key), `shortcode` (non-null text), and one of two disjoint scopes:

| Scope | Key | When used |
| --- | --- | --- |
| Workspace | `(workspace_id, shortcode)` | Accepted place evidence explicitly says `is_ext_shared: false`, and the verified Slack `auth.test.team_id` is available. Use the team, not the connection, domain, user, or Grid organization. |
| Place, owner unknown | `(source_id, place_identifier, shortcode)` | The place is externally shared, sharing is unknown, or the workspace cannot be verified. Use the containing Slack place’s native ID under its source connection. Leave `workspace_id` null. |

Use a check constraint: workspace rows require `workspace_id` and leave `source_id` and `place_identifier` null; place rows require `source_id` and `place_identifier` and leave `workspace_id` null. The place-scoped `source_id` references `sources.id`. Define the workspace partial unique index with `WHERE workspace_id IS NOT NULL` and the place partial unique index with `WHERE workspace_id IS NULL`.

Preserve shortcode case; do not infer aliases or collapse equal names across scopes. `:shipit:` in a shared place and `:shipit:` in the home workspace always get different IDs. Different unknown-owner places do not share an ID merely because their spellings match. Later sharing observations do not re-key, merge, or rewrite previous references. Keep committed empty records stable across edits and message deletion; an emoji reference does not prove its source message or artwork is still accessible. Do not add picture bytes, URLs, catalog metadata, an artwork route, or a change-log event for an emoji anchor.

#### Anchor in the accepted message transaction

Extend the deferred `MessageBodyWrite.normalize` context with a synchronous `resolveEmoji` beside `resolveIdentity`. The Slack mapper passes it to `translateSlackMessage` with the accepted source, workspace, place ID, and sharing evidence. Keep the translator independent of SQLite: it selects the scope from those inputs, asks for an ID only for eligible occurrences, and records the source path, original shortcode, and `{ kind: 'emoji', id }` target. The writer binds the request to the accepted source and place; it does not accept a connection or place supplied by message text.

1. Call the deferred normalizer only after the writer accepts a body change. Reuse the writer’s accepted place-sharing evidence; add no place read for emoji. A rejected edit, unchanged reconciliation row, parser-only tone difference, reaction-only update, or body clear never anchors a new record.
2. Use a transaction-local cache keyed by the complete scoped tuple, following the identity-anchor cache lifetime. A cache hit performs no SQL. On a miss, use one `INSERT … ON CONFLICT … DO UPDATE SET shortcode = excluded.shortcode RETURNING id`. Repeat the selected partial index’s columns and `WHERE` predicate in the SQLite conflict target, before `DO UPDATE`. The update is a no-op on record values because the shortcode is part of the unique key; it returns the existing ID without replacing it. `DO NOTHING RETURNING` would return no row on conflict. Do not add a follow-up `SELECT`, cache IDs across transactions, or make Slack or catalog calls.
3. Save the Markdown, parsed original, and evidence inside the transaction that creates or reuses the anchors. If anchoring or saving the body fails, use the existing rollback-only path. A failed first save leaves neither body nor new emoji row. A failed edit leaves the previous pair and existing anchors intact, with no new anchor from the failed edit. A retry uses a new transaction cache.

#### Store an ID and preserve the shortcode

Replace `workspace-emoji` with `{ kind: 'emoji', id }` in `packages/markdown/src/references.ts`. The canonical destination is `accomplice://emoji/<id>` with exactly one ID segment using the existing ID grammar. Only a direct image may carry it. Links, autolinks, reference definitions, indirect images, malformed IDs, and the former workspace/shortcode address do not admit an emoji target. Keep the parser and builder change local to the emoji branch so #152 can change generated-output policy separately.

Use the existing trusted-reference mechanism. The translator supplies `:shortcode:` explicitly to the image builder from the same occurrence that returned the ID. The shared code validates shortcode-shaped alt text (`^:[A-Za-z0-9_+-]+:$`) and preserves it exactly. `internalImageFallback` returns valid shortcode alt for a canonical emoji image and keeps the neutral `:emoji:` fallback for other internal images. An address or its alt alone confers neither trust nor permission. Do not change non-emoji destinations.

With an opaque ID, the shared parser and fallback can check alt syntax but cannot verify that the alt names the record. Ingestion guarantees that the ID and alt come from the same occurrence. Generated output has no such guarantee: #152 owns admission and handling of mismatched alt for generated emoji references, if those references are admitted at all. #191 does not add a lookup or extend generated-output permissions to solve that mismatch.

#### Replay from stored evidence, not Slack

Keep `source_message_bodies.evidence.original` as the parsed original. Keep the accepted source ID, verified workspace, permalink, and tri-state sharing evidence in the body context, and record the native place ID for new saves. For older tuples without a place ID in evidence, use the owning `source_messages.place_id` with its source ID. Use the sharing value recorded at translation time, not current channel metadata. Do not use old Markdown or its occurrence list as evidence of a selection.

A replay test seeds a pre-#191 tuple with structured `:shipit:` evidence but shortcode-only Markdown. Replay its saved original and context twice with the real transaction-bound anchor, changing current place-sharing metadata between runs. The replay emits the new image form and resolves the same scoped row and ID on both runs without Slack calls. Exercise this directly in the fixture; do not send the unchanged revision back through normal admission or add a production rebuild path. Replay can use only the fields the original parser retained. Pre-#191 originals did not retain `skin_tone`: when no modifier survives in Unicode or the name, replay cannot distinguish that old variant from the recorded bare name. Do not infer the lost modifier or claim that #172 restores it.

#### Cost, privacy, and verification

Expect no material slowdown on the existing deep reconciliation case. Unchanged or rejected bodies do no emoji writes or extra reads, even when the new parser observes a tone that the stored body lacks. The compatibility check is in memory and only runs on eligible comparison misses. For accepted bodies with eligible emoji, SQL work grows with distinct scoped keys per transaction, not occurrences; an existing key also costs only one returning upsert on a cache miss. The solo `source-reconciliation-deep.int.test.ts` CI shard took 317 s and 490 s on #171’s runs against a 600 s budget. Keep that fixture and its shard, budget, and timeouts unchanged. Prove statement counts in a small writer fixture and compare ordinary hosted timings; do not assert elapsed time. No production logging of source content, shortcodes, identifiers, or evidence is needed.

Run the named unit tests in PR static/unit CI and the named emitted-service integration test in PR common integration CI. Local Mac host verification alone is not evidence that package integration tests ran. Run `pnpm verify` during implementation and report any groups that could not run; do not replace PR CI coverage with local checks.

## Task list

*(Added by task decomposition stage)*

This list is for planning and human review only. It does not authorize implementation.

- [ ] **Story: Preserve the author’s emoji selection**
  - [ ] **Task: Change the shared emoji image address**
    - **Description**: Replace the workspace/shortcode target with an ID-based image target. Update its parser, builder, fallback, fixtures, and the canonical-address decision without changing non-emoji reference behavior or generated-output policy.
    - **Acceptance criteria**:
      - [ ] `round-trips an ID-based emoji image with its exact shortcode alt` proves draft creation with evidence, stored readback, exact mixed-case alt, and rejection of old, malformed, indirect, and link forms.
      - [ ] `uses supplied artwork or exact shortcode for the same stored emoji image` uses a test-only renderer fixture to switch between missing, available, and withdrawn artwork for the same ID and unchanged Markdown. It exercises the shared fallback without adding view reads or picture storage.
    - **Dependencies**: None.
  - [ ] **Task: Separate structured emoji from literal colon text**
    - **Description**: Retain rich-text tone evidence in the parsed Slack body, pass a fakeable emoji resolver into translation, anchor only eligible structured elements, and remove the old artwork lookup.
    - **Acceptance criteria**:
      - [ ] `keeps typed :not-an-emoji: as text beside a structured emoji` checks that only the structured occurrence asks for an ID and that evidence points to that element.
      - [ ] `leaves ambiguous mrkdwn shortcodes and code spans and blocks untouched` covers top-level fallback, block text, rich-text code, and fenced code; none calls the resolver, even for `:shipit:`.
      - [ ] `preserves supplied Unicode and leaves unsupported tone shortcodes literal` exercises the Slack parser and translator together. It covers usable Unicode with a tone, a name with a tone suffix, a `wave` element with `skin_tone: 3` but no usable Unicode yielding literal `:wave::skin-tone-3:`, and an invalid tone that stays literal. None of these cases calls the resolver.
    - **Dependencies**: Task: Change the shared emoji image address.
- [ ] **Story: Save stable emoji IDs with accepted Slack bodies**
  - [ ] **Task: Add scoped emoji storage and transactional anchoring**
    - **Description**: Add the migration, constraints, and cached anchor operation. Bind it alongside `resolveIdentity` only in the accepted-body transaction, and document the write path in the code map.
    - **Acceptance criteria**:
      - [ ] `gives shared-channel and home-workspace :shipit: different records` covers explicit non-shared, shared, and unknown scope, reuse of the same scoped key across transactions, and separation across different places or workspaces.
      - [ ] `rolls back a new emoji anchor when saving the body fails` injects a body insert or update failure, checks first-save and edit rollback, and retries without a stale cached ID.
      - [ ] `adds no per-item emoji reads during reconciliation` checks zero emoji SQL for stale, unchanged, or literal-only input. For each scope it checks one returning upsert per distinct admitted key per transaction, including a pre-existing row that returns its original ID, with no extra `SELECT` or provider calls. Leave the deep CI shard unchanged.
    - **Dependencies**: #171; Task: Separate structured emoji from literal colon text.
  - [ ] **Task: Preserve unchanged originals when the parser learns about tones**
    - **Description**: Add the comparison-only Slack projection at the existing original equality check. Preserve reconciliation admission and normalize from the full effective original whenever an actual body write proceeds.
    - **Acceptance criteria**:
      - [ ] `does not rewrite a pre-191 body when reconciliation sees a skin tone` in `live-mapping.test.ts` seeds an original in the old parser shape with both a toned `wave` whose tone was discarded and a structured `shipit` whose stored Markdown is plain text. Reobserve the same Slack revision with `skin_tone: 3` and a later observation sequence. Assert byte-for-byte preservation of the body tuple, no normalization, no emoji SQL, and no extra reads. Exercise both reconciliation’s equal-revision admission and the common writer with a full, already-admitted body so the test reaches the comparison instead of passing solely because reconciliation discarded the formatting.
      - [ ] `keeps tone evidence on genuine edits and restorations` uses a newer accepted edit with unchanged legacy text and a separate accepted missing-original restoration. Both retain the newly parsed tone, render the toned shortcode as text, and anchor the eligible `shipit`. Also verify the comparison does not hide an independently admitted formatting change or a change to a tone already stored.
    - **Dependencies**: Task: Add scoped emoji storage and transactional anchoring.
  - [ ] **Task: Prove production intake and offline replay**
    - **Description**: Extend a focused emitted live intake fixture and add a stored-evidence replay fixture in the existing live mapping suite.
    - **Acceptance criteria**:
      - [ ] `commits emoji references with new and edited Slack messages` in `source-live.int.test.ts` observes the accepted body after acknowledgement, checks exact Markdown and matching emoji rows for both revisions, and confirms a stale or bodyless observation does not replace the body or create an anchor.
      - [ ] `replays a stored Slack original to the same emoji ID without Slack` uses a pre-change body tuple, including the owning place ID fallback, to prove repeatable anchoring with stored context. No production rows are rebuilt.
    - **Dependencies**: Task: Add scoped emoji storage and transactional anchoring; Task: Preserve unchanged originals when the parser learns about tones.
