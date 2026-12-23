---
created: 2026-12-23
last_updated: 2026-12-23
status: approved
issue: 151
specced_by: autocatalyst
---
# Enhancement: Migrate grouping, embeddings, and topic inputs to normalized content

**Scope.** Include lifecycle outcome status because its model still reads original message text. Beyond replacing inputs, wire the existing body-change notification and distinguish display changes from identity changes. No new body column or identity clock. Keep existing scopes for real kind, join/split, and access changes; a check does not rerun inference for a fact the recipe no longer reads. Do not change Slack intake, stored content, public reads, placement, candidate rules, thresholds, or models.

## Reader inventory

Verified on `b504e7d`, including direct column references, whole-row reads followed by `.text`, and handwritten SQL. Paths are relative to `packages/` unless otherwise noted.

| Reader | Reads today | After #151 |
| --- | --- | --- |
| `conversations/src/grouping/inputs.ts` `readSide`; `writer.ts` pair preparation and `#cutInput` | Original text plus place, author, and reference evidence | Normalized excerpts; keep permitted structure and witness evidence separate from prose. |
| `conversations/src/grouping/writer.ts` `embeddingInput`; unit provider in `apps/service/src/database-worker.ts` | Prompt-side text and place labels passed through the embedding recipe | Plain normalized text in the existing unit vector format, with permitted channel names and type-only labels for DMs. |
| `conversations/src/grouping/split-scan.ts` `captureMessage` and `fullWindow` | Original text; SQL sums its length for early rejection | Normalized excerpts; SQL uses a structural lower bound, then actual serialized size determines admission. |
| `conversations/src/grouping/writer.ts` `#recurs`, including the author-indexed SQL page | Original text for the start and comparison starts | Plain normalized text on both sides; same page order, cosine, threshold, count, and explicit-signal exceptions. |
| `topics/src/assignment/rows.ts` `captureConversation` | Original text and author display names; one `recipeText(fields, 'unit:v1')` result serves judge and `topics-row:` vectors | Preserve vector shape with `someone` instead of names. The judge reads separately budgeted normalized excerpts and exact citation coverage, also without names. |
| `topics/src/assignment/vectors.ts`, `judge.ts`, and `topics.ts` evaluation | Topic name, description and roster display names; name proof affects evaluation identity | Topic name and description only. Roster presentation, declared mappings and choices stay separate. |
| `embeddings/src/recipes.ts` `slackText`; `experiment9.ts` | A second Slack parser; the archive uses `unit:v1` and archived titles, places and names | Remove the production parser. Keep the historical checker with a private archive recipe, not as a v2 quality benchmark. |
| `lifecycle/src/{inputs,recipe,outcome-job}.ts` | Original message text, author identity, generated outcome excerpt, and serialized work-item activity | Normalized excerpts and permitted activity facts. Preserve activity clocks, outcome precedence and proof rules. |
| `topics/src/assignment/projection.ts` `Membership.assigned` | First readable original text as the assigned-row label | Unchanged; topic presentation owns it. |
| `conversations/src/visibility/read-port.ts` `firstText`, `conversationViewText`, and original reply projection | Original text for list fallbacks and the existing reply contract | Unchanged; #153 owns list text, and conversation reading and preview own the reply. |
| Placement, reply links and explicit candidates; titles, summaries, asks and attention reasons | Source identities and `source_references` for structure; normalized bodies for generated text | Keep these input contracts. Titles, summaries and asks also receive the production body-change notice through their existing paths. |

## Parent feature

[Group conversations by outcome](feature-conversation-grouping-by-outcome.md) forms conversations from source structure, explicit references, and permitted judgments. This enhancement also changes inputs for [Local embeddings](feature-local-embeddings.md), [Personal topics](feature-personal-topics.md) and [Conversation lifecycle](feature-conversation-lifecycle.md). It builds on [paired body storage](enhancement-store-original-and-normalized-bodies-together-on-ingestion.md), [paired edits and deletion](enhancement-apply-edits-recovery-and-deletion-to-both-stored-bodies.md), [bounded unit extension](enhancement-keep-the-database-small-when-one-conversation-gets-long.md), and [ADR-021](../adrs/adr-021-consumer-inputs.md). The [content](../concepts/content.md), [conversations](../concepts/conversations.md), [topics](../concepts/topics.md) and [participants](../concepts/participants.md) contracts still apply.

## What

A message can join its thread immediately, even when it contains only a reference. Grouping, local vectors, topic assignment and outcome status use clean content and the facts each task is allowed to read. Code, a meaningful work-item title, a typed name and a confirmation emoji still mean what the author intended. Renaming a person for display does not rerun these tasks or change their results.

## Why

Connector codes and personal labels are poor evidence of what a discussion is about. Clean content keeps the words and references that matter without making judgments depend on display settings. The owner can import once and turn on AI once, without paying again because the app changed how it reads the same messages.

## User stories

- A reader can see a reference-only reply in its thread without waiting for an embedding.
- A reader can find a discussion by the work-item title its author included, even when the only words are in the link label.
- A reader can rename a person for display without triggering regrouping, topic assignment, or an outcome check.
- The operator can compare two made-up imports and see what an upgrade will recompute before enabling AI.

## Design changes

None. Names, original replies, previews, list fallbacks and topic labels keep their existing read paths. #171, #204 and the #212 import fix are present on the pinned baseline. #151 blocks #156 and #167 and can run alongside #149, #150 and #152. Keep edits in #208’s overlapping `rows.ts` and `topics.ts` local to input and invalidation. Leave presentation, `projection.ts`, `mappings.ts` and `visibility/read-port.ts` alone and recheck the overlap against the implementation baseline. No historical repair or reduction in whole-conversation rereads.

## Technical changes

### Affected files

- `packages/markdown/src/` and `packages/sources/src/records/writer.ts` — shared projection and a notification from the existing accepted body write/delete seam. No change to the body schema or Markdown bytes.
- `packages/conversations/src/{grouping/inputs,grouping/split-scan,grouping/writer,judge/prompt,conversations,schema/grouping}.ts` — capture clean input, fence results and retain used evidence. Test placement without changing its algorithm.
- `packages/topics/src/assignment/{rows,vectors,judge}.ts`, `packages/topics/src/{catalog,topics}.ts`, and `packages/lifecycle/src/{inputs,recipe,outcome-job,lifecycle}.ts` — task inputs and dependent work, not public reads.
- `packages/participants/src/projector.ts` and `apps/service/src/database-worker.ts` — preserve display updates, route real identity deltas and wire the body notice.
- `packages/embeddings/src/{recipes,embeddings}.ts`, the Experiment 9 checker and entry points, `packages/ai/src/{config,defaults,embedding-space}.ts`, and `packages/store/migrations/` — v2 recipes, no-vector completion, archive isolation and space cutover.
- `tools/reingestion/check-made-up.mjs` and existing measurement tools — compare grouping by native message identity and report costs. Update `context-agent/wiki/{code-map,conversations,embeddings,clean-reingestion}.md` and add a decision under `context-agent/decisions/`. Do not edit human concepts or ADRs.

### Changes

#### One extraction, two forms

Share one Markdown input projection. For pair, split, cut recheck, topic judge and outcome use `encodeGeneratedExcerpt(markdown, () => undefined)` with the existing excerpt budgets and partial-input handling. Do not add an alternate excerpt policy. The helper preserves authored code, emoji and permitted external links, and replaces internal references with neutral fallback words or shortcodes. No inline account/channel aliases or occurrence lookups in these tasks. Titles and asks keep their existing alias behavior.

For vectors and recurrence, use the tree-to-text behavior of `extractPlainText`, with a narrow prefilter of nodes or tokens that identify without describing. Drop internal reference fallbacks, bare URLs or links labelled only with their URL, custom emoji references/shortcodes, and neutral group/broadcast tokens. Add word boundaries where a removed token would join words. Keep code words, including fenced code, descriptive labels, filenames, standard emoji and ordinary names the author typed. The plain-text filter can distinguish generated reference fallbacks from text at the node boundary; do not delete an ordinary word like `reference` just because the same word is a fallback. Where a group label has already been stored as ordinary words, keep those words, never look up a group name. A standalone shortcode spelled like custom emoji adds no meaning to plain text even if it was typed literally; keep it in the excerpt. Do not add a Slack parser. When both forms are needed, reuse the parsed tree through the shared helper internals; the excerpt output must match the existing encoder.

Each row below is a fixture. `E(input)` denotes the exact Markdown returned by `encodeGeneratedExcerpt(input, () => undefined)`, including its normal serializer escaping or table padding; compare to that helper byte for byte in addition to the specified visible content. JSON escaping is applied only when building the wire prompt.

| Normalized input | Plain text | Excerpt |
| --- | --- | --- |
| `**Ship** ~~old~~ plan` | `Ship old plan` | `**Ship** ~~old~~ plan` |
| `` The `checkout-service` fails with `ECONNRESET` `` | `The checkout-service fails with ECONNRESET` | `` The `checkout-service` fails with `ECONNRESET` `` |
| Fenced code containing `FetchError: ECONNRESET` | `FetchError: ECONNRESET` | Opening fence, `FetchError: ECONNRESET`, closing fence; preserve the code payload. |
| GFM table with `Area`, `State` headers and `Checkout`, `Ready` cells | `Area State Checkout Ready` | `E(input)` with the same headers and cells, in table form. |
| `[Fix checkout timeout on Safari](https://tracker.example.test/item/42)` | `Fix checkout timeout on Safari` | `[Fix checkout timeout on Safari](https://tracker.example.test/item/42)` |
| `<https://git.example.test/team/app/pull/42>` | `''` | `<https://git.example.test/team/app/pull/42>`; two excerpts citing it still share the same URL. |
| `<https://team.slack.com/archives/C123/p1234567890000000>` | `''` | `<https://team.slack.com/archives/C123/p1234567890000000>`; the quoted link does not authorize a target read. |
| `[Private Name](accomplice://accounts/opaque-id)` | `''` | `E(input)`, rendering `@someone`, with no name or destination. |
| `[private-place](accomplice://places/opaque-id)` | `''` | `E(input)`, rendering `#channel`, with no label or destination. |
| `@group` or `@here` (broadcast variants `@channel` and `@everyone` follow the same rule) | `''` | `E(input)`, rendering the original neutral token. |
| `![:shipit:](accomplice://emoji/E1)` | `''` | `:shipit:` |
| `✅` | `✅` | `✅` |
| `[launch-notes.pdf](https://files.example.test/launch-notes.pdf)` | `launch-notes.pdf` | `[launch-notes.pdf](https://files.example.test/launch-notes.pdf)` |
| `Ask Robin Vale` typed as words | `Ask Robin Vale` | `Ask Robin Vale` |

A named work item contributes its link label under the message’s permission. A bare external link stays available to the checks but supplies no vector or recurrence words. Nothing fetches a URL, profile or work item, and a URL in prose never admits target content or creates a candidate. Do not enrich links from `source_work_items`; there is no new stored-title dependency or title-change wake. Lifecycle retains its existing association and activity evidence and wakes without importing a stored title into the message.

Mandatory pair witnesses still come from the existing admitted signals. For an external marker, use the existing marker-to-link matching and center the excerpt on a retained link; keep the whole link if it fits the existing budget. For an internal marker, locate and include the witness by message ID; use the existing witness type and a short request-local signal label when needed to distinguish signals, not the opaque target. Do not decode occurrences or add inline aliases. Retain existing witness order and budget admission. Split and cut keep the permitted external link in the excerpt itself, including a common pull-request link when both messages quote it. Model outputs cite validated message or entry IDs, not destinations.

#### Vector text and places

Preserve the unit recipe’s `Conversation in <places>:` header and each retained message’s `someone: ` prefix, including the existing order and length limits. Use permitted channel/private-channel names in the grouping header; use `dm` and `group-dm` types only for direct places. Keep the topic row’s existing header shape without injecting place labels it did not use before. For example, a grouping part in `launch` with one meaningful message sends `Conversation in launch: ` followed by a newline and `someone: checkout-service fails`; a topic row uses `Conversation in : ` and the same line. No actor name or bot label. A header alone does not count as content; omit empty message lines, retain meaningful siblings, and settle no-vector if there are none. Topic definitions use their authored name and description, not roster text.

The pair header can use a permitted channel name as a shared source fact and uses type, not name or handles, for direct places. A channel rename re-versions the affected grouping vectors and can wake pair work that reads the name. That vector work is free and local. A direct-place display name change changes neither header nor proof. Topic row/definition vectors, split and cut excerpts, and outcome do not acquire a new place-name dependency.

#### Personal labels and identity work

`Participants.setAccountReferenceLabel` writes `personalReferenceLabel` without calling author observers. `Participants.onVisibleAuthorsChanged` fires for new visible views and membership changes. Its service callback invalidates profile display, calls `formation.authorsChanged` and `topics.peopleChanged`, and can notify the ask profile. Formation invalidates author projection and queues grouping scope; reconciliation can refresh outcome and topics. `topics.peopleChanged` calls `catalog.refreshPeople`, whose current fingerprint includes `PersonLookup` names and material. A difference advances topic semantic/embedding revisions, removes bases, publishes, versions the vector, and scans. Source display-only account updates can also reach grouping invalidation, topic material work and vector support through coarse `source-account` changes. Separate display from computational changes at both routes.

For a recipe that uses identity, capture the admitted account and participant IDs, kind, grouping facts and relevant source/account access epochs. Compare those exact facts and epochs in its fingerprint and stored support validation, including at reuse, dispatch and save. For account edges used only for identity, ignore display-driven `source-account.observedVersion` differences, not the access epochs. Re-resolve the same authorized facts for comparison, keep the existing scoped reverse keys, and do not relax general material checks for other edge types or display consumers. No semantic clock: a rename changes none of the compared values, a kind change changes kind, a join/split changes admitted membership or its proof, and access loss/restore changes the access basis even if the grant later looks the same. If one of these cases cannot be fenced with existing facts, stop and identify the missing fact rather than introducing a clock implicitly. Keep history unchanged. Account-only proofs are not attached to vectors or topic bases that no longer use them. `catalog.refreshPeople` can still refresh presentation and run existing roster admission, but stops bumping topic semantic or embedding revisions for roster changes. Explicit topic edits/mappings and access retain their existing semantics.

| Lane | Kind or join/split | Account access loss/restore with content still readable | Label or place-name control |
| --- | --- | --- | --- |
| Pair, split and cut | Check existing scopes. Re-version pair only when a used identity fact, admitted signal or prompt changes; stale the dependent result and call once if a new prompt passes existing admission. Split/cut do not consume author labels; unchanged reviewed inputs stay settled. | Reject old results and withdraw used denied proofs. Recheck only the affected scope; restore can admit a new pair prompt. Account-only access does not create a split window. | Personal/DM rename: zero. Permitted channel name change can refresh the pair prompt. |
| Recurrence | Invalidate affected author memo and recompute the applicable guard using old/new authorized author scopes as needed. No inference. | Evict stale proof and use only currently permitted starts, including restored starts. No inference. | Zero for any name-only change. |
| Grouping unit/part vectors | Keep scoped refresh; no new fingerprint or compute if text, channel context and coverage are unchanged. | Same if messages and channel proof remain permitted; message/place access loss withdraws vectors and restore admits current coverage. | Personal/DM rename: zero. Channel rename: one new version and local compute per changed nonempty part. |
| Topic row vectors and judge | Keep affected-row admission; no new fingerprint, stale mark, rescore or call solely for the unused author/roster fact. | Recheck existing row/candidate and mapping/choice admission. No model or vector change if visible inputs are identical. | Zero for all these rename controls. |
| Topic definition vectors | Roster check does not advance semantic or vector revisions. | A roster grant is not definition access; unchanged readable definition does not re-embed. | Zero for all these rename controls. |
| Outcome | Check the affected row, re-version and stale the prior dependent result only if a selected actor or its used facts change; call only for a newly admissible prompt. | Withdraw a dependent result on proof loss; check a permitted replacement or restored actor through existing gates. Unused account proof does not rescore. | Zero for all these rename controls. |

A personal or source display-only rename must produce zero new fingerprints, wakes, rescores, stale marks, vector computes or calls, even if display refreshes. Genuine topology, coverage, or candidate changes still trigger the usual downstream work. Test once per lane and kind of change that produces a distinct result, not every cell: isolate one scoped target with fakes, count effects and cover a used proof, an unused proof, access withdrawal/restore, and the channel versus DM contrast where applicable.

#### Empty, missing, and cited material

| Input | Required behavior |
| --- | --- |
| Present body with no meaningful plain text | Place structurally. Vectors belong to parts and topic rows, not each reply: omit the reply’s empty line, keep siblings and write covered no-vector when the whole input is empty. Use existing null-vector metadata and `none` semantics, replacing a previously stored vector if needed. Classify emptiness before waiting for the model or file. No inference, retry, hold, or vector-table write required for empty coverage. |
| Pair, split, cut and recurrence | Preserve message positions and time. Pair may cite an identifier-only line that is a permitted explicit witness; a neutral placeholder alone is not semantic support. Split/cut must account for all reviewed IDs, but a placeholder alone cannot support a semantic citation. Context-only or omitted rows cannot be cited or moved. A retained external link, code example or confirmation emoji is not an empty excerpt. Empty plain text gives no trigram match and cannot veto explicit signals. |
| Topic row | Use excerpt evidence, not vector emptiness, to determine judge coverage. A retained meaningful excerpt can be cited even when its plain projection is empty. Exclude placeholder-only rows from coverage, not structural membership or mappings. An all-unusable row settles without a judge call. Positive assignments require a rendered authorized message; compute coverage from the budgeted judge input. |
| Outcome | Retain qualifying activity, clocks, recovery, reactions and permitted linked activity. Keep code, emoji and links in excerpts; a confirmation such as `✅` can be evidence under the existing rules, not an automatic completion. Placeholder-only entries are not witnesses unless a separately used permitted fact supports them. With no admissible evidence make no call and do not infer completion. For structured activities retain facts used by the recipe, not opaque actor addresses or display-only renames. Use the same excerpt encoder for an upstream outcome. |
| Missing body, missing original, or unusable basis | Distinguish unavailable from present-empty as titles and asks do. Retain the missing slot in freshness and topology where applicable, not as quoted evidence. Use readable siblings and independently permitted structure/facts; never fall back to original text, raw attachment names or the original payload in evidence. Deleted or unreadable rows are not citeable placeholders. An accepted body arriving later wakes dependent inputs. |

#### Capture, cost of reading, and commit fences

Batch admitted message IDs and select `markdown` only from the body table; distinguish absent row from an empty string. Do not select or decode `evidence` or `normalizedBodyFields` in the migrated readers. Text and its value basis come from the same SQLite read snapshot. Cache the pure projection in a worker-local LRU keyed by the exact Markdown, following `rememberEncoded` in asks. Cap it at 4,096 entries and 16 MiB of charged input and output storage; bypass oversized entries. No message IDs, authorization, admitted witness facts or job results in the cache, and no purge protocol or schema migration. Withdrawal changes admission, not the pure mapping from Markdown to text.

Fingerprint the projected text or its digest and the relevant missing/present state, coverage and permitted structured proof. Re-read and compare the consumed projection and the current access basis at dispatch and commit; preserve independent source deletion, topology, route and access-epoch checks. An excerpt-only change can invalidate a judge while leaving its vector unchanged. Identical consumed projections do not create an inference revision. For recurrence keep the indexed page, batch candidate bodies after access filtering, include the start’s projected text in the memo basis and evict the affected author memo on a candidate body change. No retained raw-text page.

`fullWindow` uses `minMessageChars + length(source_messages.id)` for each non-deleted row and zero for its text contribution. The minimum JSON object is `{id:'',text:'',time:0}`; actual serialized UUIDs cannot take fewer characters than their stored ASCII length. Commas, extra time digits, headers and escaping only add length. Apply this bound only when the full path must include all those rows or fail admission. Keep the bounded SQL limit, then use actual serialized size; some long excerpts will still make the full projection fall back to paging. Cache the projections rather than estimating text from raw or Markdown length. Keep paging, overlap and caps unchanged.

`CommonRecords` can change or remove a pair while the source row is `same`. In that accepted write transaction notify `formation.messageBodyChanged` for that otherwise unannounced change. Do not call it for equal writes; coalesce with accepted edit/delete notices and existing import drains. The hook has no production caller on the baseline. It already adds affected addresses to `changed`, `asksChanged`, and where applicable `bodyOnly`: generated reconciliation can recheck title and summary input and asks uses its existing body-only refresh or missing-body clearing path. Their existing exact fences and dedupe decide whether work runs; do not synthesize an own-reply trigger. Extend this same notice to the migrated grouping and observer scopes. No new Slack acceptance behavior, reply event, placement, history entry, unread change or qualifying activity.

| Lane | Wake and last check before publication |
| --- | --- |
| Pair, discovery, recurrence, split and cut | Invalidate indexed message support and affected part/anchor or reviewed window/cut, not all prior work. Compare current access, topology, consumed excerpts or recurrence text, missing state and exact budgeted pair prompt/witness basis. |
| Grouping vectors | Refresh the affected part; re-version from the actual plain vector input, its permitted places and coverage, not the pair prompt. Recheck version and authorized support before put or promotion. |
| Topic row vector and judge | Use affected-row `rowChanged`/admission, not topic-definition versioning. Compare exact vector text or judge excerpt, coverage, candidates and permissions; topology equality alone is insufficient. Preserve mappings and choices. |
| Lifecycle outcome | Refresh the affected row through existing gates. Compare actual selected entries, excerpts and missing state affecting selection, topology, route, permitted activity and upstream outcome. |

An edit or body replacement with changed consumed input supersedes the previous capture even if the original text is unchanged. A delete removes the observation and retires or versions the input and withdraws support under existing rules. Loss of access rejects even byte-identical late results. Restore only the admitted scope. Apply the fences to no-call completion too; a cache hit does not prove access, and an obsolete attempt is not a provider failure.

#### Grouping evidence at judgment time

`conversation_grouping_judgments.manifest` already holds versioned material and prompt ordinals, including participant/join proof when read. `conversation_grouping_work.raw` and `admitted` hold signals but change on reconsideration; they do not identify the exact links a past judge saw. Extend the existing private JSON manifest with optional signal details, not a separate ledger. Record the used signal type, witnessing message IDs, typed marker and any short label sent, plus the relationship and access proof actually consumed. Keep legacy manifests readable; do not store prompts, expose raw markers through replies or retain target-bearing details past withdrawal/redaction.

Use an invented Slack post and a second post relaying the same Amp event, both citing a Linear item labelled `Fix checkout timeout on Safari`. One also points to a readable source message. Supply explicit reference/native-event rows, one permitted account join and one unrelated denied relationship. The judgment must identify the actual selected link/event witnesses, record the join only where used, and omit denied or unused evidence. Rejudge after replacing a reference and verify history is not reconstructed from mutable work rows. Count zero profile fetches.

#### Versions, cutover, and cost

- Bump `grouping-pair:v1`, `grouping-split:v1`, `unit:v1` and `topic:v1` to `:v2`, and lifecycle `recipeVersion` from 1 to 2. Grouping parts and `topics-row:` vectors both use `unit:v2`; topic definitions use `topic:v2`. Keep models, dimension, routes and tuning.
- Topic judge currently has task `topic-assignment` and evaluation format marker `1`, not a `topic-assignment:v1` recipe string. Define `topic-assignment:v2` in the judge recipe, stamp the prompt and put the tag in place of marker `1` in the evaluation fingerprint. Carry the fingerprint through queued work, dispatch and `personal_topic_evaluations.fingerprint`; tie the accepted model basis to it and record the tag in private model-basis provenance. No public field or new version column. A historical basis cannot satisfy a new evaluation.
- Move the Experiment 9 checker and NPZ helper into `packages/embeddings/src/archive/experiment9/`. Keep the exact v1 recipe and Slack parser private there; only the checker and its offline tests import them. Repoint `scripts/check-experiment9.ts` and the `test-local-model` entry while preserving existing opt-in commands. Normal `pnpm verify` builds/type-checks the archive with embeddings but does not run owner-corpus inference. Test the import boundary and archived formatting with a synthetic fixture. Document this as v1 reproduction, not v2 quality evidence.

Migrations end at `0045` on the pinned baseline; use `0046` if free at implementation, otherwise the next available number and matching store metadata. Do not edit `0006`, `0009` or their historical generator. Fresh installations run the migration before workers start; current profile config/defaults accept and emit only v2. Existing current embedding profiles with the old pair receive immutable replacement revisions preserving IDs of the profiles and preserving model, file, target and dimension. Advance the embedding route revision and create the selected revision’s building space with `identityKey` over the new settings. Retire old serving and discard obsolete building spaces with existing fences before v2 dispatch; vectors are unavailable until v2 coverage promotes. Keep old revisions as history, not runnable v1 compatibility. Reuse the valid existing model file. Verify fresh, active-v1, empty-result and restart-mid-rebuild scenarios with fakes.

Do not add an upgrade-only paid replay, clear prior split review marks, reset lifecycle values or delete accepted topic/grouping history en masse. Startup, pending work and promotion still reach ordinary admission; promotion already wakes grouping discovery and a topic scan. Keep language AI off for the owner’s upgrade and rehearsal. If paid routes are enabled, pause rollout for the operator to review cost. Installation is not consent to replay.

| Work on an existing clean profile | Approximate count per 1,000 messages |
| --- | --- |
| Free local work | Example: 1,000 visible messages, 160 parts, 100 topic rows and 10 eligible topics. About 1,000 distinct initial body projections and 270 vector targets, fewer computes for empty targets. Re-version affected inputs, rebuild coverage and run local discovery, ranking and split admission. Warming and eviction may add reads. Actual paid usage with language AI off is zero, including promotion. |
| Paid if enabled: pair judge | One call per newly admissible pair with no reusable decision. About 50–200 if discovery yields that many; dense links or similarities can exceed it. No call for guard drops or no-prompt work. |
| Paid if enabled: split/cut | One call per admitted unchecked window or dirty cut. About 0–100 windows for 100 short conversations, more if long rows page, plus eligible dirty cuts. No reset of checked windows. |
| Paid if enabled: topic judge | About 0–100 initial calls for 100 rows with usable excerpts and eligible candidates, one per row evaluation, not per topic. |
| Paid if enabled: outcome and dependent work | About 0–100 initial outcome calls for 100 normally eligible rows, with no upgrade-only sweep. Affected titles, summaries and asks also recheck genuine body-only writes through their existing dedupe, not because of migration alone. Actual changes in topology or consumed input can trigger title/property, summary, ask, attention and follow-on grouping/topic/outcome jobs. For 10 affected rows, an example is 0–10 more calls per downstream task if eligible once, plus separate ask/attention evaluations and provider retries. Count them separately. |

These examples are not caps or measured billing. Report synthetic counts by recipe for startup, rebuild, promotion and downstream effects separately from actual paid use. A clean #147/#171 profile needs no second Slack import: the body pairs and source structure are already local and only the interpretation and indexes change. Pre-#147 unpaired history is still unavailable; the existing clean import procedure addresses that gap. Update the reingestion wiki accordingly.

#### Verification and stop conditions

- Extend `tools/reingestion/check-made-up.mjs` without removing clean-message checks. Compare fresh pinned-main and candidate imports with jobs settled and language AI off. Compare conversation partitions, ordered units/parts, thread parents and boundaries by stable source/workspace, native place and native message ID; ignore local IDs, not order. Check coverage and uniqueness. Exit nonzero, report the first difference and stop for the owner if anything moves. Do not retune.
- Cover both ends of `units/extension.ts` and forced full `placement.ts`. A grown unit keeps its ID, changes its key, wakes prior-first-message grouping, and records only first placements and moves in `conversation_history_members`. Include identifier-only replies, named work items, empty-only parts/rows and late-arriving clean bodies.
- Capture exact excerpts and vector strings with invented data and fakes. Assert no raw Slack transport codes, internal addresses or injected display names; code words, typed names, `✅`, work-item labels and external links survive in the specified forms. Assert grouping/row vector headers and prefixes, mandatory witnesses and exact citation coverage. Verify the identity matrix by distinct outcome and check personal rename counters are all zero while display refreshes.
- At capture/save transaction barriers cover access withdrawal, edit and delete for every moved lane, using the topic-definition equivalents for that vector. Test body-only change with unchanged original text, excerpt-only change with unchanged vector, semantically equal writes, no-op writes and rollback. Assert no stale publication and one current result or settled skip. Verify used-evidence redaction separately. Assert body-only title/summary and ask reconciliation occurs without an own-reply trigger.
- At 750 and 1,500 messages count body reads, Markdown parses and cache misses; warm fitting fixtures add no parsing and migrated rereads do not decode body evidence. Verify the structural SQL early-out avoids body reads for an obviously oversized window and that long Markdown that actually fits does not force pagination. Record bounded in-process processor work without timing assertions. The operator runs `tools/reingestion/rehearse.mjs` with a fresh synthetic root and `--messages 1500 --places 4 --one-conversation` on each build. Compare service user-plus-system CPU through the same settled point with jobs on and language AI off. A clear repeatable slowdown blocks rollout.
- Use unit or existing in-process suites; no slow additions to integration shard 1, shard moves, budget increases, new retries or sleeps. Touch the #97 unchanged-pair case only if this change already needs it. During implementation run `pnpm verify` and report unrun groups in implementation notes. Log counts and recipe versions, not text, names or destinations.

Do not revive original-text fallback or add a second live parser, body schema, new clock, or target fetch. Stop for changes to ingestion decisions, stored content, public reads, grouping rules, model or historical repair. Also stop for AI-off grouping mismatch or unexplained paid traffic. The task list is planning output only.

## Task list

- [ ] **Story: Read normalized content without rewriting it**
  - [ ] **Task: Project normalized bodies for computation**
    - **Description**: Share the excerpt encoder and filtered plain text, and cache pure projections by Markdown value.
    - **Acceptance criteria**:
      - [ ] Fixtures match the excerpt helper and expected plain output, including inline/fenced code, emoji, external links, typed names and reference-only input.
      - [ ] Both test sizes stay within cache bounds; warm rereads do not parse or decode body evidence.
    - **Dependencies**: None.
  - [ ] **Task: Notify dependents of accepted body changes**
    - **Description**: Connect the accepted writer to the existing body-only hook without a new column.
    - **Acceptance criteria**:
      - [ ] Changed pairs with unchanged original rows reach affected model inputs, including existing title/summary and ask refresh paths, without a synthetic reply or placement.
      - [ ] Equal writes and rollbacks do not wake work; restoration and removal are fenced by current values and access.
    - **Dependencies**: None.
- [ ] **Story: Preserve grouping structure and audit evidence**
  - [ ] **Task: Migrate grouping prompts and recurrence**
    - **Description**: Move pair, split, cut and recurrence reads, including indexed SQL, to the shared projection and retain immutable used signals.
    - **Acceptance criteria**:
      - [ ] Exact prompt, citation, lower-bound and capture/save race fixtures pass, including a shared external link in split and a mandatory internal witness by ID.
      - [ ] Multi-source judgment identifies used links and permitted relationships without a profile fetch or denied evidence leak.
    - **Dependencies**: Project normalized bodies for computation; Notify dependents of accepted body changes.
  - [ ] **Task: Prove AI-off structural parity**
    - **Description**: Compare source-key membership and exercise both extension and full placement.
    - **Acceptance criteria**:
      - [ ] Comparator detects a partition or boundary difference without relying on local IDs.
      - [ ] Both placement paths preserve surviving unit ID, changed key, previous-first wake and first-placement-or-move history.
    - **Dependencies**: Migrate grouping prompts and recurrence; Cut over embedding profiles and coverage.
- [ ] **Story: Separate display labels from background work**
  - [ ] **Task: Separate display and identity notifications**
    - **Description**: Route label-only changes to presentation and compare existing admitted identity facts and access epochs for computation.
    - **Acceptance criteria**:
      - [ ] Rename counters are zero, and representative kind, join/split and access changes match each distinct lane outcome in the matrix.
      - [ ] Topic roster refresh causes no semantic/vector revision solely for an unused roster input. Channel rename and DM display change follow distinct rules.
    - **Dependencies**: None.
  - [ ] **Task: Cut over embedding profiles and coverage**
    - **Description**: Keep vector text shape, settle empty inputs, and migrate current profiles to the v2 space.
    - **Acceptance criteria**:
      - [ ] Fresh and existing profiles converge on v2 without editing shipped migrations or serving v1 inputs.
      - [ ] Exact header and prefix, channel rename, settled-empty, restart and edit/delete/access race fixtures pass with fakes.
    - **Dependencies**: Project normalized bodies for computation; Notify dependents of accepted body changes; Migrate grouping prompts and recurrence; Separate display and identity notifications.
  - [ ] **Task: Isolate the archived Experiment 9 recipe**
    - **Description**: Move the checker and v1 recipe to the archive, repoint local entry points and remove production Slack parsing.
    - **Acceptance criteria**:
      - [ ] Normal build/typecheck includes the archive; production imports cannot reach it and a synthetic fixture preserves v1 formatting.
      - [ ] Owner-only inference remains opt-in and is documented as v1 reproduction.
    - **Dependencies**: None.
  - [ ] **Task: Migrate topic judgment and outcome status**
    - **Description**: Use v2 excerpts and value-based fences without changing replies, explicit assignments or activity rules.
    - **Acceptance criteria**:
      - [ ] Old topic evaluations cannot satisfy v2; the stored evaluation and basis reflect the new recipe without a route change.
      - [ ] Topic and outcome tests retain meaningful link/code/emoji evidence, reject late stale results and preserve existing admission rules.
    - **Dependencies**: Project normalized bodies for computation; Notify dependents of accepted body changes; Separate display and identity notifications; Cut over embedding profiles and coverage.
- [ ] **Story: Make rollout readiness and cost visible**
  - [ ] **Task: Measure and document cutover**
    - **Description**: Report in-process counters and host rehearsal results; update reingestion, code map, conversation and embedding notes and the agent decision.
    - **Acceptance criteria**:
      - [ ] Rehearsals show AI-off parity, processor comparison and zero actual paid calls; possible configured-route cost is listed by task.
      - [ ] Documentation explains why no second clean-profile import is needed; verification names passed and unrun groups without increasing budgets.
    - **Dependencies**: Prove AI-off structural parity; Cut over embedding profiles and coverage; Isolate the archived Experiment 9 recipe; Migrate topic judgment and outcome status.
