---
created: 2026-12-21
last_updated: 2026-12-21
status: approved
issue: 147
specced_by: autocatalyst
---
# Enhancement: Store original and normalized bodies together on ingestion

## Parent feature

[Slack history backfill](feature-slack-history-backfill.md) defines the common writer for imported Slack records. [Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) uses that writer for live delivery. This enhancement connects the [Slack translator from #145](enhancement-translate-slack-messages-into-normalized-markdown.md) to the shared write path.

## What

When Accomplice accepts a Slack message body, it stores the original, its normalized Markdown, and the evidence behind that translation together. This applies to history import and live delivery alike. A reaction-only update leaves both bodies alone, and a reply joins its thread even if Accomplice does not yet know the names of the accounts or places it references.

## Why

Later readers need a normalized body that matches the original Accomplice accepted. Writing each form separately would let an interruption leave a new original beside an older translation. Keeping identity separate from names also lets ingestion proceed while Slack directory information is missing or delayed. This slice prepares the data for #171 without changing what anyone reads today.

## User stories

- Priya can receive a live reply in its thread before Slack supplies the names of the accounts or places it references.
- Enzo can rely on the same stored message content whether it first arrived through history import or live delivery.
- After an interrupted write, Mark can rely on the store to keep the previous complete body pair or, for a first insert, no message at all.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

No interface, rendering, or reader changes. Existing consumers continue using their current inputs; none reads normalized bodies in #147. Production custom emoji and alias-only standard emoji remain `:shortcode:` in stored normalized bodies. Standard emoji that Slack supplies as Unicode are unchanged.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/sources/src/records/{types,tables,writer}.ts`, the common-record schema, and `packages/store/migrations/` — add write-side storage and extend the existing accepted-body transaction.
- `packages/source-slack/src/map/index.ts` and `map/identities.ts` — carry parsed body input and place sharing evidence; bind the translator and reuse source identity anchors. `read.ts` already validates `is_ext_shared`; `map/translate.ts` needs no change to its output rules.
- `packages/source-slack/src/backfill.ts`, `live/intake.ts`, `catch-up/{reconciliation,recovery}.ts`, and `originals.ts` — supply the same deferred normalization input wherever an existing Slack path can write an original.
- `packages/sources/src/records/writer.test.ts`, Slack mapper tests, and existing service integration suites under `apps/service/src/sources/` — verify atomicity, preservation, context, both entry points, and reconciliation cost.
- `context-agent/wiki/code-map.md` — record the new ingestion boundary and storage wiring in the implementation change.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and dependencies

Follow [Sources](../concepts/sources.md), [Content](../concepts/content.md), [Lifecycle](../concepts/lifecycle.md), [ADR-019](../adrs/adr-019-connector-translation.md), [ADR-020](../adrs/adr-020-normalization-at-ingestion.md), and the [design decisions in PR #139](https://github.com/markdstafford/accomplice/pull/139). The current branch includes #145/PR #179 and the work for CI prerequisites #180, #181, and #182. #147 blocks #171 and can run alongside #148 once prerequisites land.

Out of scope:

- New edit, recovery, deletion, or tombstone semantics (#171); clean reingestion (#172); data resets, historical compatibility or upgrade machinery, backfill, and general replay of normalization fixes.
- Workspace emoji catalog (follow-up issue, not yet filed). Do not build, fetch, store, or refresh a catalog or download artwork. Messages stored before the catalog lands keep `:shortcode:` until clean reingestion (#172).
- Normalized-body readers, body selection for existing readers, view reads or their budgets, changes to `packages/markdown` or translator output rules, and CI workflows, shard plans, budgets, or timeouts.

Stop and ask if the work would require replacing an existing mechanism, changing a view read, or deciding which body a reader sees.

#### Acceptance and one transaction

Extend the existing acceptance path in `packages/sources/src/records/writer.ts`; no existing mechanism is replaced.

1. Slack mapping carries the bounded parsed body and a deferred call to `translateSlackMessage`; it does not translate during mapping or on provider reads. Keep the translator on the Slack side of the package boundary, with a connector-neutral write-side hook invoked by `CommonRecords.message`. Preserve the existing legacy original fields and reference handling.
2. Keep existing source-version ordering, receipt and access fences, and partial-update rules. Make the body decision after those rules determine which fields the writer accepts. Translate once on the successful path for an accepted body change, including first body admission, an allowed omission fill, or a body change that an existing edit, recovery, or exact-originals path already accepts. Any retry after rollback must make the existing acceptance decision again. A stale or duplicate delivery, a metadata-only advance, or reconciliation that accepts no body change never translates. An explicitly supplied empty body is not an omitted body.
3. Use the effective accepted body input, not the incoming envelope as a whole. For example, when `reconcileMessage` discards an equal-revision snapshot's text and only fills a missing link, it also discards that snapshot's translation input. When the existing writer allows a partial body update, it keeps fields the current rules preserve and takes only newly admitted fields from the observation. A replacement must not inherit superseded rich blocks or other evidence from a previous body. Retain bounded parsed source fields needed to interpret evidence paths and ranges alongside the existing original.
4. In the same existing SQLite transaction, persist the accepted revision, original, normalized body, and body evidence: the translator's representation, occurrences and block outcomes, plus the accepted body revision and context used for translation. Metadata-only advances can change the row's observation version without changing the stored body revision or evidence. A bodyless reaction observation preserves the whole body tuple, even if reaction state changes. If the existing writer clears an original, clear the normalized body and its evidence in that write without translating or adding a new deletion path. Preserve existing receipt, checkpoint and publication behavior: a failed write rolls back, and live delivery does not acknowledge failed intake.

#### Write-side storage and translation context

- Make the simplest additive schema change to the message and place records. A normalized body and its evidence must be present together or absent together. Absence is distinct from a successfully translated empty string. Pre-existing rows may have no normalized body; an accepted body change writes a fresh pair under the normal rules. Do not normalize an old row merely because it was read, reconciled with no body change, or updated by a reaction. Leave the physical layout to implementation; do not expose the new data in consumer, view, or API responses.
- Carry Slack's `is_ext_shared` through `mapPlace` to the stored place record as explicit `true`, explicit `false`, or unknown. An identity-only place and a place with no accepted sharing observation start unknown. An omitted or invalid field asserts neither value and does not overwrite existing explicit evidence; stale observations cannot override an accepted value. Use the accepted evidence for the containing place and keep the value used with the message's body evidence. Later changes to a place's sharing state do not rewrite older messages.
- Pass `sourceId`, the current binding's verified `SlackIdentity.workspaceId` from `auth.test.team_id`, the accepted `messagePermalink` when available, the containing place's `place.is_ext_shared`, and the source-bound `resolveIdentity` into `translateSlackMessage`. Leave `lookupEmoji` unsupplied in production. Explicit `false` permits an injected lookup to return an available-and-permitted workspace emoji reference in tests. Explicit `true` and unknown never consult that lookup. Neither a place label nor a guessed workspace ID is evidence.
- Reuse the transaction-scoped identity anchors keyed by source, kind, and native ID. The injected resolver returns existing local IDs or records identity-only accounts and places, including selections found only in rich blocks. It never resolves by name, returns a participant ID, or grants visibility. Write the reply and parent identity without waiting for account or place labels. Queue or coalesce missing-label work through the background enrichment path, independently of normalization and thread placement. No network call, per-mention profile lookup, or synchronous wait for enrichment belongs in the writer. Enrichment failure leaves the committed reply and its body evidence intact.

#### Reconciliation cost and operational safeguards

Reuse the context and identity work already available to the transaction. If more context is needed, load it once per place or in bounded page batches and reuse the results; do not add a database or provider read per reconciliation item, including per-mention lookups. An unchanged reconciliation pass does no translation. The expected cost is small CPU and storage work for accepted changes only, with no material regression in `source-reconciliation-deep.int.test.ts`. The [hosted timing baseline](../../context-agent/wiki/ci-timings.md) puts its solo shard at about 570 s on slow runners against a 600 s budget, including setup. Compare the existing hosted timing record with that baseline and investigate a regression in the write path rather than changing the shard plan, budget, or timeout.

Keep the current binding and access checks, treat stored translation evidence like the original Slack content, and retain only bounded parsed body fields and the context needed to explain the output. Do not store raw envelopes, credentials, or opaque Markdown trust tokens. Use the existing write-failure diagnostics and CI timing records; do not log bodies, labels, or translation evidence. Translating on reads would add work and permit different interpretations. Translating in a later job would leave an interval with missing or stale normalized content. Neither meets the write contract.

#### Pull request CI proof

Use synthetic fixtures in the existing Vitest unit and service integration groups that run in pull request CI, not Mac-only tests. Inspect committed storage, not a new product reader. Use commit and worker barriers rather than sleeps.

| Named test | What it proves |
| --- | --- |
| `rolls back both bodies when the write fails after staging the original` | Inject a failure after the original has been staged in the open transaction but before the complete body tuple commits. For an update, a fresh read sees the previous accepted body revision, both previous bodies, and previous evidence. For a first insert, it sees no message or body evidence. |
| `preserves both bodies and evidence on reaction-only observations` | Cover a bodyless import-side observation and a live reaction delta. Reaction state changes, both bodies and their evidence remain unchanged, and the translator is not called. |
| `normalizes only the body admitted by the existing ordering rules` | Cover a stale delivery, duplicate, metadata-only advance, equal-revision omission fill, accepted replacement, and explicit empty body. Assert call counts and the stored body revision and evidence. Exercise existing original-clearing behavior and prove that it clears the complete tuple. Verify a pre-existing row remains absent until it accepts a body change. |
| `passes explicit non-shared evidence and verified workspace ID to an injected emoji lookup` | Persist `false` through place mapping and ingestion. A permitted test lookup is called with the verified team ID and shortcode and produces a workspace emoji reference with supporting evidence. |
| `keeps shared and unknown place emoji as shortcodes without consulting the lookup` | Persist explicit `true` and exercise missing sharing evidence, including an identity-only place. A spy that could resolve the emoji is never called. Check that omitted and stale place updates do not overwrite accepted explicit evidence. |
| `keeps production custom and alias-only emoji as shortcodes` | Use production wiring in an explicit non-shared place with no lookup. Custom and alias-only standard emoji stay shortcodes, and Slack-supplied Unicode stays Unicode. |
| `places a reply before missing labels are enriched` | Hold the background enrichment worker. The committed reply has its parent and source-local anchors for unknown accounts and places, including rich-block selections. No profile or place-label request gates the commit; later enrichment does not rewrite the pair. |
| `imports both bodies and evidence through the common writer` | Drive history import and inspect the committed original, normalized body, and matching evidence for the accepted revision. |
| `accepts live delivery through the same body writer` | Drive live intake and inspect the same tuple before acknowledging success. An older import or duplicate live event cannot replace one half of the pair. |
| `reconciliation adds no per-item reads or repeat translations` | Instrument mixed accepted, unchanged, and stale observations across repeat pages. Verify translation calls match accepted body changes, that reads do not grow per item because of normalization, and that provider calls are unchanged. Keep the existing deep case on its current shard and compare hosted timings. |

## Task list

*(Added by task decomposition stage)*

This list is for planning and human review only. It does not authorize implementation.

- [ ] **Story: Store a consistent body pair**
  - [ ] **Task: Add optional ingestion storage**
    - **Description**: Add write-side storage for normalized Markdown, revision-bound evidence, and tri-state place sharing evidence using an additive schema change.
    - **Acceptance criteria**:
      - [ ] An earlier row can have neither normalized body nor evidence, while an accepted empty normalized body remains distinguishable from absence.
      - [ ] Schema changes do not backfill, reset data, add a reader, or change the view-read contract.
    - **Dependencies**: #145, #180, #181, #182.
  - [ ] **Task: Extend the existing body acceptance transaction**
    - **Description**: Invoke a deferred connector normalizer only for accepted body changes in the common writer. Apply existing ordering and partial-update rules to the original, normalized body, and evidence together.
    - **Acceptance criteria**:
      - [ ] `rolls back both bodies when the write fails after staging the original` proves rollback for a first insert and an update.
      - [ ] `preserves both bodies and evidence on reaction-only observations` and `normalizes only the body admitted by the existing ordering rules` prove preservation, replacement, omission fills, and existing clear behavior.
    - **Dependencies**: Task: Add optional ingestion storage.
- [ ] **Story: Normalize Slack intake without waiting for enrichment**
  - [ ] **Task: Bind Slack translation context and source identities**
    - **Description**: Map and store place sharing evidence. Wire the verified workspace context and source-local resolver into the translator. Schedule missing-label work independently and leave the production emoji lookup unsupplied.
    - **Acceptance criteria**:
      - [ ] The three named emoji tests prove explicit-false resolution with an injected lookup, no lookup for true or unknown, and production shortcode fallback without altering Slack-supplied Unicode.
      - [ ] `places a reply before missing labels are enriched` proves thread placement and source-local anchoring while enrichment is withheld.
    - **Dependencies**: Task: Extend the existing body acceptance transaction.
  - [ ] **Task: Wire existing Slack body writers and prove both entry points**
    - **Description**: Pass the deferred input from history import, live delivery, and every existing Slack path that can write an original. Keep current access, ordering, and publication semantics.
    - **Acceptance criteria**:
      - [ ] `imports both bodies and evidence through the common writer` and `accepts live delivery through the same body writer` pass in pull request CI.
      - [ ] Existing reconciliation, recovery, and exact-originals writes cannot change or clear the original without changing or clearing the normalized body and evidence in the same transaction. No new #171 semantics are introduced.
    - **Dependencies**: Task: Bind Slack translation context and source identities.
  - [ ] **Task: Verify reconciliation cost and record the write boundary**
    - **Description**: Check translation and read counts, compare hosted deep reconciliation timings, and update the agent code map. Run `pnpm verify` and report any group that cannot run.
    - **Acceptance criteria**:
      - [ ] `reconciliation adds no per-item reads or repeat translations` runs in pull request CI, and the existing deep test passes within the unchanged shard budget. Record the comparison to the baseline without changing workflows, shard plans, budgets, or timeouts.
      - [ ] The code map describes the write boundary, evidence and identity wiring, and the absence of any normalized-body consumer or production emoji catalog.
    - **Dependencies**: Task: Wire existing Slack body writers and prove both entry points.
