---
created: 2026-12-23
last_updated: 2026-12-23
status: draft
issue: 151
specced_by: autocatalyst
---
# Enhancement: Migrate grouping, embeddings, and topic inputs to normalized content

**Two decisions need explicit owner sign-off at spec review.** First, add a private `consumer_revision` column to `source_message_bodies` and a notification in the accepted `CommonRecords` write transaction. Also split participant and source-account notifications into display and computation paths. These touch the storage and writer boundary: they do not change Slack acceptance, fetches, stored Markdown or original text, reply publication, or public reads. Second, preserve the existing scopes woken by real kind, join/split, and access changes, but stop those checks from re-embedding or calling a model solely because a removed name or roster input changed. The identity matrix below spells out which work remains. Do not implement either decision without sign-off; if either is declined, revise this spec rather than widening the change.

Include lifecycle’s outcome-status recipe because it is another model reader of original message text. This does not change what qualifies as activity or settles an outcome.

## Reader inventory

Verified at `b504e7d`, including direct column references, whole-row reads followed by `.text`, and handwritten SQL. Paths are relative to `packages/` unless otherwise noted.

| Reader | Reads today | After #151 |
| --- | --- | --- |
| `conversations/src/grouping/inputs.ts` `readSide`; `writer.ts` pair preparation and `#cutInput` | Original text plus place, author, and reference evidence | Normalized excerpts for pair and cut prompts; keep permitted structure and reference evidence separate from prose. |
| `conversations/src/grouping/writer.ts` `embeddingInput`; `apps/service/src/database-worker.ts` unit provider | Text and place labels from the prompt side, passed through the embedding recipe | Plain message text, with its own version and support; no prompt headers, aliases, people, or place labels. |
| `conversations/src/grouping/split-scan.ts` `captureMessage` and `fullWindow` | Original text; SQL sums its length for early rejection | Normalized excerpts; SQL counts only provable JSON overhead, and actual serialized size determines admission. |
| `conversations/src/grouping/writer.ts` `#recurs`, including its author-indexed SQL page | Original text for the start and comparison starts | Plain normalized text on both sides; same order, cosine, threshold, count, and explicit-signal exceptions. |
| `topics/src/assignment/rows.ts` `captureConversation` | Original text and author display names; one `recipeText(fields, 'unit:v1')` result serves the judge and `topics-row:` vectors | Plain text for vectors; separately budgeted excerpts and citation coverage for the judge. Neither uses display names. |
| `topics/src/assignment/vectors.ts`, `judge.ts`, and `topics.ts` evaluation | Topic name, description, and roster display names; names and proof affect evaluation identity | Topic name and description. No roster names or name proof in the vector or judgment; declared mappings, choices and roster display stay separate. |
| `embeddings/src/recipes.ts` `slackText`; `experiment9.ts` | Production reparses Slack syntax; the archive uses `unit:v1`, archive titles, places, and people | Remove the production parser. Preserve the historical checker with a private archived recipe; it is a v1 reproduction, not a v2 benchmark. |
| `lifecycle/src/{inputs,recipe,outcome-job}.ts` | Original message text, author identity, generated outcome excerpt, and serialized work-item activities | Normalized excerpts and selected permitted activity facts. Keep activity clocks, outcome precedence, and proof rules. |
| `topics/src/assignment/projection.ts` `Membership.assigned` | First readable original text for the assigned-row label | Unchanged; topic presentation owns this label. |
| `conversations/src/visibility/read-port.ts` `firstText`, `conversationViewText`, and original reply projection | Original text for list fallbacks and the existing reply contract | Unchanged; #153 owns list text, and conversation reading and preview own the reply. |
| Placement, reply links, explicit candidates, titles, summaries, asks, attention reasons | Source identities and `source_references` for structure; normalized bodies for generated text | Unchanged input contracts. Titles and asks are the precedent for missing bodies and aliases, not migrations in this slice. |

## Parent feature

[Group conversations by outcome](feature-conversation-grouping-by-outcome.md) forms conversations from source structure, explicit references, and permitted judgments. This enhancement also changes inputs for [Local embeddings](feature-local-embeddings.md), [Personal topics](feature-personal-topics.md), and [Conversation lifecycle](feature-conversation-lifecycle.md). It builds on [paired body storage](enhancement-store-original-and-normalized-bodies-together-on-ingestion.md), [paired edits and deletion](enhancement-apply-edits-recovery-and-deletion-to-both-stored-bodies.md), [bounded unit extension](enhancement-keep-the-database-small-when-one-conversation-gets-long.md), and [ADR-021](../adrs/adr-021-consumer-inputs.md). The [content](../concepts/content.md), [conversations](../concepts/conversations.md), [topics](../concepts/topics.md), and [participants](../concepts/participants.md) contracts still apply.

## What

A new message joins its thread immediately, even when it contains only a reference. Grouping, local vectors, topic assignment, and outcome status use the clean words and the facts each task can read. A named link still contributes its title, and a name typed into a message remains part of what was said. Changing a personal display label does not rerun these tasks or change their results.

## Why

Connector codes and display labels are poor evidence of what a discussion is about. Reading the same clean content across tasks removes that noise without losing reply structure or explicit links. It also lets the owner import once and turn on AI once, rather than paying again because the app changed how it reads the same messages.

## User stories

- A reader can see a reference-only reply in its thread without waiting for an embedding.
- A reader can find a discussion by the work-item title its author included, even when the only words are in the link label.
- A reader can rename a person for themselves without triggering regrouping, topic assignment, or an outcome check.
- The operator can compare two made-up imports and see what the upgrade will recompute before enabling AI.

## Design changes

None. The displayed name, original reply, preview, list fallback, and topic labels use existing read paths. #171 and #204 are present at the pinned revision, as is the #212 import fix. #151 blocks #156 and #167 and can run alongside #149, #150, and #152. Keep edits in #208’s overlapping `rows.ts` and `topics.ts` local to model input and invalidation; leave its presentation, mapping and read-port seams alone and recheck the overlap against the integration baseline. No new grouping rule, threshold, model, repair of old history, or reduction in the number of whole-conversation rereads.

## Technical changes

### Affected files

- `packages/markdown/src/` and `packages/sources/src/records/{tables,writer}.ts` — shared projection, atomic body revision, and private notification.
- `packages/conversations/src/{grouping/inputs,grouping/split-scan,grouping/writer,judge/prompt,conversations,schema/grouping}.ts` — text, access and revision fences, and used evidence. Placement code is a regression-test target, not an algorithm change.
- `packages/topics/src/assignment/{rows,vectors,judge}.ts`, `packages/topics/src/{catalog,topics}.ts`, and `packages/lifecycle/src/{inputs,recipe,outcome-job,lifecycle}.ts` — task inputs and dependent work; no presentation changes.
- `packages/participants/src/projector.ts`, source account proof wiring, and `apps/service/src/database-worker.ts` — distinguish display notifications and identity changes and wire the body wake.
- `packages/embeddings/src/{recipes,embeddings}.ts`, the Experiment 9 checker and its entry points, `packages/ai/src/{config,defaults,embedding-space}.ts`, and `packages/store/migrations/` — v2 recipes, no-vector completion, archive isolation, and space cutover.
- `tools/reingestion/check-made-up.mjs` and existing synthetic measurement tools — grouping comparison and cost counts. Update `context-agent/wiki/{code-map,conversations,embeddings,clean-reingestion}.md` and record the decision in `context-agent/decisions/`. Do not edit human concepts or ADRs.

### Changes

#### One extraction, two forms

Build one Markdown tree projection in `@accomplice/markdown`. Consumers do not parse Slack syntax or read original fields. Reuse the tree-to-text logic behind `extractPlainText` after filtering; its default behavior retains code payloads and reference fallbacks. Reuse the safe reference rewrite and request-local alias rules behind `encodeGeneratedExcerpt`, without changing titles or asks. Filter before clipping; do not emit fragments of addresses or aliases. Collapse whitespace, preserve word boundaries across removed nodes, flatten table cells in row order, and apply existing task limits. Empty output is `''`, not a fallback sentence or a place header.

The examples are independent. `r1` is the first alias in each example. The excerpt column is the text field unless explicitly noted.

| Normalized input | Plain text | Excerpt |
| --- | --- | --- |
| `**Ship** ~~old~~ plan` | `Ship old plan` | `Ship old plan` |
| `Run` followed by inline code `secret_call()` or a fenced code block | `Run` | `Run` |
| Table with cells `Area`, `State`, then `Checkout`, `Ready` | `Area State Checkout Ready` | `Area State Checkout Ready` |
| Work-item link labelled `Fix checkout timeout on Safari` | `Fix checkout timeout on Safari` | `Fix checkout timeout on Safari` |
| Bare URL or URL with itself as label, e.g. `https://example.test/x` | `''` | `''` |
| Bare Slack message permalink | `''` | `''`; an admitted pair witness can carry `link:r1` separately |
| Permitted canonical account mention | `''` | `[account](ac-ref:r1)` if offered by the task; otherwise `''` |
| Permitted canonical channel mention | `''` | `[channel](ac-ref:r1)` if offered; otherwise `''` |
| Group reference normalized to `@group` | `''` | `''` |
| Broadcast normalized to `@here`, `@channel`, or `@everyone` | `''` | `''` |
| Custom emoji reference or standard emoji `🎉` alone | `''` | `''` |
| Linked attachment named `launch-notes.pdf` | `launch-notes.pdf` | `launch-notes.pdf` |
| `Ask Robin Vale` typed as words | `Ask Robin Vale` | `Ask Robin Vale` |

Do not copy destinations, internal addresses, authored alias-like strings, transport identifiers, or Slack control codes into prose. Drop code nodes for these tasks, not from stored Markdown. Keep descriptive authored link labels, including on Slack links, without treating the label as target permission. Keep group words already emitted as ordinary prose, never resolve a group display name, and omit neutral group and broadcast tokens. A literal `:shipit:` that arrived as plain text is not a proved emoji reference. Do not strip an ordinary typed name by dictionary.

A named work item supplies its title through its normalized link label, under the message’s permission. An unlabeled link supplies no text but can still inform grouping through admitted `source_references`. Do not enrich it from `source_work_items`: no target fetch, stored-title permission dependency, or new title-change wake. Lifecycle keeps its existing work-item association and activity proofs and wakes, without reading the stored title as message text.

Use plain text for recurrence and all vectors. Use excerpts for pair, split, cut recheck, topic judge, and outcome. Only pair offers inline account/channel aliases, after typed occurrence matching and viewer permission. Pair also replaces admitted link/event markers on the wire with short witness aliases, shared across sides for the same signal. Preserve mandatory witnesses and locate their text by source occurrence, not by searching the stripped excerpt for the raw destination. Split, cut, topic, and outcome need ordered IDs or exact citation coverage, not inline aliases. All model outputs cite only validated supplied message or entry IDs, never alias URLs or internal addresses. Titles and asks retain their separate generated-reference contract.

#### Personal labels, places, and identity

On the baseline, `Participants.setAccountReferenceLabel` writes `personalReferenceLabel` without calling author observers. `Participants.onVisibleAuthorsChanged` fires for new visible views and membership changes. The service callback invalidates profile display, calls `formation.authorsChanged` and `topics.peopleChanged`, and can notify the ask profile. Formation invalidates author projection and queues grouping scope; its reconciliation can refresh outcome and topics. `topics.peopleChanged` calls `catalog.refreshPeople`, whose fingerprint includes `PersonLookup` names and material. A difference advances topic semantic/embedding revisions, removes bases, publishes, versions the vector, and scans. A source display-only account update can also reach grouping, topics and vector support through coarse `source-account` material changes. Fix both routes, not just the author callback.

Send only committed identity deltas to the computational branches. Keep existing display notifications and use the label-free account permit for references. Use a separate semantic identity clock for admitted kind and account membership, fenced by the same source and account access; initialize it from current admitted identity facts, not names. Route genuine kind, join/split, and access changes to their existing reverse-dependent scopes. Filter label-only updates before grouping withdrawal, topic basis invalidation and vector versioning, including notifications from legacy account material; do not rewrite historical judgments or their topology. `catalog.refreshPeople` can refresh roster presentation and admission without touching embedding or semantic revisions for a display update. Remove roster names and author names from all topic inputs. Keep authored topic names and descriptions, explicit choices, and mappings. Keep account relationship proof only where the lane actually consumes it.

A permitted channel/private-channel name is a shared source fact in the pair header; a channel rename wakes grouped work that reads it. For DMs and group DMs use a request-local place token and type, never a place name derived from handles. A direct-message name change is not a semantic version. No vector uses place names, and display/placement handling is unchanged.

**Identity work matrix.** Keep one coalesced admission check for each previously affected key/address; no global scan beyond an existing admission scope. The matrix describes the isolated identity events, without concurrent message edits or topology moves. Account-access rows below assume the messages themselves remain readable. If message or topic access also changes, apply the existing withdrawal/restore path for that content independently.

`=` means no changed fingerprint, stale/withdrawal mark, inference or rescore. `W=` means the existing scoped check wakes once, with those four counts still zero. `R` means one changed fingerprint and one local recurrence/discovery refresh, no vector inference or model call. `J` means one new fingerprint, one scoped wake, one superseded/stale result if there was a prior dependent result, and one fake judge call **when** the changed proof leaves an admissible prompt and a ready route; a guard drop or no-prompt result settles locally. `X` means reject the in-flight old capture, withdraw/hide the dependent result rather than just marking it stale, and make zero calls using the denied evidence. A permitted replacement may run as `J`, independently of the withdrawal. Cells that say `used` refer to the stated evidence, not every message by the author. No cell dispatches vector inference for an account-only change.

| Lane | Person kind changes | Join or split | Account access lost | Account access restored |
| --- | --- | --- | --- | --- |
| Pair; split and cut recheck | Pair: `J` if the used author kind/guard changes; otherwise `W=`. Split/cut: `W=` only if reached by existing admission; no author text or proof in the split wire. | Pair: `J` if used identity/grouping proof changes; otherwise `W=`. Split/cut check only as today. | Pair: `X` for used account/join proof and wake affected pair scope. Split/cut: no new dirty window solely for account access; keep existing cut/projection reconsideration on actual visible membership changes. | Pair: scoped `J` if a proof becomes usable and leaves a prompt. Split/cut: no new work solely for the grant; existing membership reconsideration still applies. |
| Recurrence | `R` for the affected start/author scope, including changes to guard eligibility. | `R` for both old and new author scopes; rebuild the comparison set. | Evict the affected memo and `R` using only the still-permitted starts; no proof from the lost identity survives. | `R` in the restored author scope; reuse no memo from the denied epoch. |
| Grouping unit/part vectors | `W=` for the affected unit refresh; unchanged plain text and message access. | `W=` for the affected unit refresh. | `W=` for readable messages; the vector carries no account support. | `W=` for readable messages; no new vector version. |
| Topic row vectors and judge | `W=` through affected author-row admission; neither recipe reads kind. | `W=` through affected row and roster admission; do not prune a v2 model basis for an unused roster proof. | `W=` for model inputs when row and candidate access are unchanged; still withdraw any independently denied mapping/choice proof. | `W=` for the same readable row and candidates; recheck the existing mapping/choice admission. |
| Topic definition vectors | `W=` on the existing roster check for the affected topic; do not advance the vector clock. | `W=` on that roster check. | `W=` if the topic definition remains visible; roster access is not definition access. | `W=` for the same visible definition. |
| Outcome | `J` if the selected actor’s consumed kind/proof changes; otherwise `W=` in the existing affected row scope. | `J` if the selected actor or its used identity proof changes; otherwise `W=`. | `X` for a result using the lost actor proof; refresh the affected row and admit only remaining evidence. Unused support yields `W=`. | `J` if an authorized actor again enters selected evidence; otherwise `W=`. |

If recomputation changes real topology, visible coverage, or a topic candidate list, normal downstream admission applies: changed unit or topic-row text/coverage gets one new vector version and compute (or settled no-vector); changed admitted judge/outcome input gets one call on a ready route. This is not charged to a label-only edit. Verify the matrix with separate used-proof, unused-proof and no-prompt fixtures. For deterministic call counts, keep topology fixed with the fake judgments, choose one affected part/row/topic, and use a ready fake route. Add the message-access loss/restore control to show that unchanged readable text is not a loophole for retaining inaccessible vectors.

#### Empty, missing, and cited material

| Input | Required behavior |
| --- | --- |
| Present body with no words | Place it normally. Vectors belong to units/parts or topic rows, not individual messages: omit its line, keep meaningful siblings, and publish covered no-vector if the whole input is empty. Use the existing null-vector metadata and `none` semantics, including replacing an older vector. Classify emptiness before waiting for a model/file; no inference, retry or wait for an empty input. Do not require vector-table I/O to record the empty coverage outcome when vector storage is unavailable. |
| Pair, split, cut and recurrence | Preserve message positions and time. Pair may cite an empty row carrying an admitted explicit witness; an empty placeholder alone is not a citation. Split and cut account for all reviewed IDs including empty rows, but empty rows cannot be semantic citations. Context-only or omitted rows cannot be cited or moved. Empty text gives no trigram match and cannot veto an explicit candidate. |
| Topic row | Omit empty lines from judge coverage, not from structural membership or explicit mappings. Record a settled no-judge result for an all-empty row. A positive model assignment requires a rendered authorized message. Budget judge coverage independently of vector coverage. |
| Outcome | Retain qualifying activity, clocks, recovery, permitted reactions and existing linked activity facts. Text-free entries without independently used facts cannot be witnesses. With no admissible evidence, make no call and do not infer completion. Project structured activities to the fields used, such as allowed status and actor tokens; omit opaque member addresses and display-only renames. Sanitize generated outcome excerpts through the shared projection. |
| Missing body, missing original, or unusable basis | Like titles and asks, distinguish unavailable text from a successfully read empty body. Keep a missing sentinel for topology and freshness and use readable siblings and independently permitted structure or facts. Never use the raw text, raw attachment names or original payload in body evidence. Missing prose is never a semantic citation; deleted or unreadable rows are not citeable placeholders. A later accepted body wakes only its dependents. |

#### Capture, cost of reading, and commit fences

Add `consumer_revision TEXT NOT NULL DEFAULT 'legacy'` to `source_message_bodies`. Assign a new token on accepted changes to Markdown or the typed occurrence basis, including creation and restore; keep it for identical consumer input. Existing pairs need no backfill. Read the token and its body from the same SQLite snapshot; a missing row uses a different sentinel. Do not substitute raw edit timestamps or the source row’s `materialVersion`.

Batch by admitted message ID: read IDs and tokens first, then Markdown and the needed typed occurrence subset for misses in that same snapshot. Do not call `normalizedBodyFields` or decode all evidence on every reread. Cache permission-free projections in a worker-local LRU keyed by message ID, token and projection version, capped at 4,096 entries and 16 MiB of charged text/descriptor storage; bypass an oversized entry. Do not populate the shared cache from uncommitted writes. Purge on committed delete/withdrawal and clear on binding change. Recompute permission and alias admission each time. Keep the indexed recurrence page, batch projected starts after access filtering, and evict and wake the author’s dependent recurrence work when a candidate body token changes.

For `fullWindow`, keep `minMessageChars + length(source_messages.id)` per non-deleted row and set the text contribution to zero. `minMessageChars` is the JSON length of `{id:'',text:'',time:0}`; stored UUIDs are ASCII and their JSON encoding cannot be shorter than their stored length. Commas, headers, extra time digits and escaping can only add characters. Use the bound only on the path that must render every such row or fail admission, and keep the bounded SQL limit. This rejects more true oversized windows than an empty-ID estimate without rejecting one that fits. Medium-sized rows with long retained excerpts can still pass the bound and pay for a full projection before falling back; measure that cost, keep warm rereads cheap, and decide using the actual serialized prompt. Never estimate unprojected text from raw or Markdown length. Leave paging order, bounds and overlap unchanged.

`CommonRecords` can change a pair even when the original row is `same`. `formation.messageBodyChanged` has no production caller and currently collects generated/observer work. Add a coalesced notification at accepted write/delete and use that hook for model-input invalidation. Resolve indexed dependents before commit, coalesce with ordinary edits/deletes and use existing import drains. No synthetic reply event, placement, history entry, unread change, or qualifying activity.

| Lane | Wake and last check before publication |
| --- | --- |
| Pair, discovery, recurrence, split and cut | Invalidate indexed support and changed part/anchor; dirty the affected reviewed window or owned cut, not all previous work. Fence current access, topology and ordered consumed body tokens, including missing slots. Add the exact budgeted pair prompt and admitted witness basis to its fingerprint. |
| Grouping unit vectors | Re-version the affected part from its own plain text basis and body tokens, not the pair prompt. Recheck input version and authorized support before put or promotion. |
| Topic row vectors and judge | Wake `rowChanged` on the affected row, not the topic definition. Capture body tokens with the text and actual coverage. Recompute the evaluation basis for dispatch and commit, including eligible candidates and current permissions, rather than relying solely on topology equality. Preserve explicit mappings and choices. |
| Lifecycle outcome | Refresh the affected row through existing admission. Fence body tokens, selected entries and missing observations affecting selection, topology, route, activity support and upstream outcome. Keep the first-evidence gate. |

An edit or body replacement supersedes the corresponding capture even when original text is unchanged. A delete retires or versions the input and withdraws support under existing rules. Access loss rejects late publication even if text and version still match; restored access wakes only the relevant scope. Apply the current checks to no-call publications as well as fake or real results. A cache hit is not proof of access, and an obsolete attempt is not a transient delivery failure.

#### Grouping evidence at judgment time

`conversation_grouping_judgments.manifest` already records versioned material and prompt ordinals, including participant/join proof when used. `conversation_grouping_work.raw` and `admitted` have signals but change at reconsideration. They cannot identify the exact links a previous judge saw. Extend the existing private JSON manifest with optional signal details; no new ledger or table. Capture the actual admitted and used signal codes, witness message IDs, typed marker and wire alias where sent, and proof edges the guard or prompt read. Keep legacy manifests readable. Keep markers private, never store the prompt in the record, and apply withdrawal/redaction to target-bearing details.

Synthetic example: an invented Slack post and a second post relay the same Amp event and cite a Linear item labelled `Fix checkout timeout on Safari`; one also links to a readable source message. Supply explicit reference/native-event rows, one permitted account join, and one unrelated denied relationship. Assert the saved snapshot identifies the actual selected link/event witnesses, records the join only where it was used, and omits denied and unused evidence. Rejudge after a reference changes and prove historical links are not reconstructed from mutable work rows. Assert zero profile fetches.

#### Versions, cutover, and cost

- Bump production `grouping-pair:v1`, `grouping-split:v1`, `unit:v1` and `topic:v1` to `:v2`, and lifecycle `recipeVersion` from 1 to 2. Grouping parts and `topics-row:` vectors **both** continue to use `unit:v2`; topic-definition vectors use `topic:v2`. No separate row-vector recipe or space.
- At this revision topic judge has task `topic-assignment` and an evaluation fingerprint with format marker `1`, not a `topic-assignment:v1` recipe string. Keep the route/task name. Define `topic-assignment:v2` in the judge recipe, stamp it in the prompt and use it in place of marker `1` in the evaluation fingerprint. Carry the fingerprint through queued work, dispatch and `personal_topic_evaluations.fingerprint`; no new version column. Link the accepted model basis to the v2 evaluation by its input fingerprint and record the recipe tag in private model-basis provenance. An older basis may remain as a historical result, but cannot satisfy a new v2 evaluation. Do not expose a new field in public replies or change topic candidate rules.
- Move the Experiment 9 checker and NPZ helper into `packages/embeddings/src/archive/experiment9/`. Move the v1 parser and its exact recipe into a private archive module there. Only the checker and its offline tests can import it; neither production exports nor the service may reach it. Repoint `scripts/check-experiment9.ts` and the `test-local-model` entry at the archived checker; keep the existing opt-in commands. `pnpm verify` still builds/type-checks the archive with embeddings but does not run the owner-corpus inference; add a static/unit check of the production import boundary and synthetic archive formatting. Document that this reproduces the archived v1 experiment, not v2 quality.

Migrations end at `0045` on the pinned revision. Use `0046` if free at implementation, otherwise the next available number with matching store metadata. Leave `0006`, `0009`, and their historical generator unchanged. Fresh installations run the new migration before starting workers; current profile config/defaults accept and emit only v2. Existing current embedding profiles with the old pair get immutable new revisions, preserving model, file, target, dimension and profile IDs. Advance the embedding route revision and create the selected revision’s building space from `identityKey` using the new settings. Retire old serving and discard obsolete building spaces under existing cleanup fences before any v2 dispatch; vectors are unavailable until v2 coverage promotes. Keep old revisions as history, not as runnable compatibility. Use normal artifact verification/reuse and rebuild; no new download if the pinned artifact is valid. Confirm new DB, active-v1, empty-result and restart-mid-rebuild cases with fakes.

Do not add an upgrade-only paid replay, reset lifecycle values, clear split review markers, or delete accepted topic/grouping history en masse. Startup, pending work, promotion and changed inputs can still reach a v2 fingerprint miss. Promotion already wakes grouping discovery and a topic scan. Keep language AI off for the owner’s upgrade and rehearsal. If paid routes are already enabled, pause rollout for the owner to review cost; installation is not consent to replay. No new setting or spending bypass.

| Work on an existing clean profile | Approximate count per 1,000 messages |
| --- | --- |
| Free local work | Example: 1,000 visible messages, 160 live parts, 100 topic rows, 10 eligible topics. About 1,000 distinct initial body projections and 270 vector targets, fewer actual inferences when some are empty. Re-version parts and topic rows, rebuild coverage, and run local discovery, ranking and split admission. Rereads and eviction may add local work. Actual paid calls with language AI off: **zero**, including promotion. |
| Paid if enabled: pair judging | One call per admitted changed pair with no reusable decision. About 50–200 if the fixture yields that many pairs; dense candidates can exceed this. Guard drops and no-prompt results do not call a model. |
| Paid if enabled: split and cut | One call per admitted unchecked window or dirty cut. About 0–100 windows for 100 short conversations, more for long rows if they need extra pages, plus eligible dirty cuts. No reset of reviewed windows. |
| Paid if enabled: topic judging | About 0–100 initial calls for 100 rows with usable text and eligible topics; one per row evaluation, not per candidate. |
| Paid if enabled: outcome and dependent work | About 0–100 initial outcome calls for 100 normally eligible rows; no outcome sweep just for the upgrade. Actual changes in topology or other consumed inputs can trigger the existing title/property, summary, ask, attention, and follow-on grouping/topic/outcome work. For example, 10 changed rows can mean roughly 0–10 more calls per downstream task if eligible once, plus separate ask/attention evaluations and retries. Count each separately. |

These are workload examples, not caps or measured billing. Report synthetic counts per recipe for startup, rebuild, promotion and downstream effects, separately from actual paid usage. A clean #147/#171 profile needs no second Slack import: paired bodies and source structure are already local. Pre-#147 unpaired history remains unavailable; the previous clean import procedure is for that gap. Update the wiki to distinguish input reinterpretation from changing stored text or replaying paid work.

#### Verification and stop conditions

- Extend `tools/reingestion/check-made-up.mjs` without removing its clean-message checks. Compare fresh pinned-main and candidate imports with service jobs settled and language AI off. Compare conversation partitions and ordered units/parts, parent and boundary membership by stable source/workspace, native place and native message identifier; ignore local IDs, not order. Verify coverage and uniqueness. On the first difference, exit nonzero, report it, and stop for the owner. Do not retune anything to make parity pass.
- Exercise both ends of `units/extension.ts` and forced full `placement.ts`. A grown unit keeps its ID, changes its key, wakes grouping for its previous first message, and adds history only for first placements or moves. Include identifier-only replies, named links, empty-only inputs, and a missing body that later arrives.
- Use invented data and fake models/vectors. Capture exact wire texts, including explicit witnesses and coverage. Assert no original Slack code, code payload, internal address, raw marker or personal display name; typed names and work-item labels survive. For personal rename and source display-only update count zero changed fingerprints, wakes, rescores, stale marks, vector computes and model calls while display still refreshes. For real kind, join/split, loss and restore, count each matrix outcome by lane; cover direct-message versus channel renames.
- With transaction barriers test edit, deletion, access withdrawal and body-only replacement after capture and before save in every migrated lane, using topic-definition equivalents for its vector. Assert the stale result does not publish and the latest attempt or skip settles. Test equal writes and rollback. Verify used-evidence audit and redaction separately.
- Count parse/cache misses, occurrence decodes and body reads at 750 and 1,500 messages across repeated captures. Warm fitting fixtures add no parses or occurrence decodes; distinct cold bodies, not total rows reread, drive counts. Verify SQL early-out avoids body reads for an obviously oversized window and that long stripped bodies do not force pagination when their actual prompt fits. Record in-process processor work without timing assertions. The operator runs `tools/reingestion/rehearse.mjs` on each build with a fresh synthetic root and `--messages 1500 --places 4 --one-conversation`. Compare service user-plus-system CPU through the same settled point, jobs on and language AI off. A clear repeatable slowdown blocks rollout.
- Use unit or existing in-process suites. Do not add slow integration-shard-1 work, move shards, raise budgets, add retries or sleeps. Touch the #97 order-sensitive unchanged-pair case only if this change already needs that case. Run `pnpm verify` during implementation and report unrun groups in implementation notes. Log counts and versions, not text, names or destinations.

Do not keep a second live Slack parser, materialize another full body per message, or use original text as fallback. Stop for any change beyond the two explicitly reviewed decisions that would alter ingestion, stored clean text, public reads, grouping rules, thresholds, model, or history. Also stop for an AI-off grouping mismatch or unexplained paid traffic. This task list does not authorize implementation.

## Task list

- [ ] **Story: Read normalized text without rewriting it**
  - [ ] **Task: Project normalized bodies for computation**
    - **Description**: Implement the shared two-form projection, exact fixture table, and bounded permission-free cache.
    - **Acceptance criteria**:
      - [ ] Exact fixtures cover code, references, denied targets, typed names, named work items, attachments, empty and missing.
      - [ ] Both fitting test sizes stay within cache bounds and warm rereads add no parses or occurrence decodes.
    - **Dependencies**: None.
  - [ ] **Task: Version and notify accepted body changes**
    - **Description**: After owner sign-off, add the private token and notify dependents inside the accepted writer transaction.
    - **Acceptance criteria**:
      - [ ] Body-only change wakes affected input keys and capture reads the matching token and text.
      - [ ] Equal writes and rollbacks cause no wake; delete/restoration cause no synthetic reply or placement event.
    - **Dependencies**: None.
- [ ] **Story: Preserve grouping structure and evidence**
  - [ ] **Task: Migrate grouping prompts and recurrence**
    - **Description**: Migrate pair, cut, split and recurrence including the SQL page; retain used witnesses and a safe full-window bound.
    - **Acceptance criteria**:
      - [ ] Prompt, citation, lower-bound and capture/save race fixtures pass.
      - [ ] Multi-source judgments record the used links and relationships without fetching profiles or leaking denied evidence.
    - **Dependencies**: Project normalized bodies for computation; Version and notify accepted body changes.
  - [ ] **Task: Prove AI-off structural parity**
    - **Description**: Compare settled imports and exercise indexed extension and forced full placement.
    - **Acceptance criteria**:
      - [ ] The comparator detects source-key partition or boundary changes without relying on local IDs.
      - [ ] Both placement paths preserve unit identity, previous-first wake and first-placement-or-move history.
    - **Dependencies**: Migrate grouping prompts and recurrence; Cut over embedding profiles and coverage.
- [ ] **Story: Separate labels from derived work**
  - [ ] **Task: Separate display and identity notifications**
    - **Description**: After owner sign-off, route display changes separately and preserve scoped identity admission with label-free proofs.
    - **Acceptance criteria**:
      - [ ] Rename fixtures count zero computational effects, and kind, join/split, loss and restore match the identity matrix for every lane when wired.
      - [ ] Channel rename and direct-message display changes follow distinct rules.
    - **Dependencies**: None.
  - [ ] **Task: Cut over embedding profiles and coverage**
    - **Description**: Wire shared v2 recipes, settle empty vectors, and move fresh and upgraded profiles to the new space.
    - **Acceptance criteria**:
      - [ ] Fresh and upgraded profiles converge on v2 without altering shipped migrations or running v1 inputs in production.
      - [ ] Fakes prove exact vector text, no-model empty completion, rebuild restart, and edit/delete/withdrawal fences.
    - **Dependencies**: Project normalized bodies for computation; Version and notify accepted body changes; Migrate grouping prompts and recurrence; Separate display and identity notifications.
  - [ ] **Task: Isolate the archived Experiment 9 recipe**
    - **Description**: Move the checker and exact v1 recipe to the archive, repoint the local entry points and remove production Slack parsing.
    - **Acceptance criteria**:
      - [ ] Normal build and typecheck include the archive, production imports cannot reach it, and a synthetic fixture preserves v1 formatting.
      - [ ] The owner-only command is documented as a v1 reproduction and is not run by ordinary verification.
    - **Dependencies**: None.
  - [ ] **Task: Migrate topic judgment and outcome status**
    - **Description**: Use v2 captures, exact citation coverage, private provenance and guarded publication without changing presentation or activity rules.
    - **Acceptance criteria**:
      - [ ] An old topic evaluation cannot satisfy a v2 fingerprint; the persisted evaluation and basis reflect the new recipe without changing the route.
      - [ ] Topic and outcome fakes enforce current access and revisions, preserve explicit membership/activity rules and match the empty and identity contracts.
    - **Dependencies**: Project normalized bodies for computation; Version and notify accepted body changes; Separate display and identity notifications; Cut over embedding profiles and coverage.
- [ ] **Story: Make rollout cost and readiness visible**
  - [ ] **Task: Measure and document cutover**
    - **Description**: Record local counters and host rehearsal results; update the reingestion, code map, conversation and embedding notes and agent decision.
    - **Acceptance criteria**:
      - [ ] Rehearsals prove AI-off parity, report processor comparison and zero actual paid calls, and enumerate configured-route exposure before AI enablement.
      - [ ] Documentation explains no second clean-profile import, archive usage and the implementation’s scope decisions; verification reports passed and unrun groups without increasing budgets.
    - **Dependencies**: Prove AI-off structural parity; Cut over embedding profiles and coverage; Isolate the archived Experiment 9 recipe; Migrate topic judgment and outcome status.
