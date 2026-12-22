---
created: 2026-12-22
last_updated: 2026-12-22
status: approved
issue: 173
specced_by: autocatalyst
---
# Enhancement: Normalize generated asks and attention reasons and validate their references

## Parent feature

[Conversation asks](feature-conversation-asks.md) tracks requests the user still owes. [Attention policy and To do](feature-attention-policy-and-to-do.md) combines formal rules and model decisions to explain why a conversation needs attention. This enhancement changes what their existing recipes read and publish.

## What

Accomplice uses normalized message excerpts to find asks, check replies, and judge attention. An ask can cite an account even before it has a name. Attention reasons still come from policy and evidence, not model-written prose. If any readable, nondeleted message in the conversation lacks a stored normalized body, Accomplice skips model work without changing what the user owes. A stored blank body does not stop model work.

## Why

A saved ask should retain who it refers to without freezing a display name or trusting an invented link. A missing body is not evidence that an ask was answered or that someone else took it on. Recording what the model read lets Accomplice reject late results that relied on replaced or withdrawn evidence.

## User stories

- Priya can have an ask cite an unnamed account and later rename it for herself without another model call.
- Curtis can keep an outstanding ask and its To do membership when a message lacks a normalized body.
- Curtis can still have asks and replies assessed when a message has a stored body but says nothing.
- Curtis can lose access to a citation without a late job restoring the withdrawn wording or reason.

## Design changes

*(Added by design specs stage — delta on the parent features.)*

No UI, view read, public response shape, or new freshness state. The existing ask `text` field stays literal to current callers: legacy wording may show Slack markup, and newly authored wording may show inline Markdown. Do not interpret either format or activate internal links in this slice.

**Reader handoff to #149, #159 and #161:** Use the private format from the same authorized snapshot as the description before enabling Markdown. Only `normalized-v1` is eligible for Markdown and reference resolution; render `legacy` and unknown formats as escaped literal text. Do not guess from the text or row-level prompt version. Until a downstream reader has that proof, keep both formats literal. Demonstrate the existing exact-account label boundary without wiring a view: an unenriched account resolves to `@someone`, and a personal rename changes the label without changing the destination, ask ID, or call count.

## Technical changes

### Affected files

- `packages/attention/src/asks/{inputs,recipe,reconcile,coordinator,schema,storage}.ts` — capture normalized inputs, gate model work on body presence, admit descriptions, and preserve the ledger and check lifecycle.
- `packages/attention/src/signals/{assemble,types}.ts`, `policy/unstructured/{recipe,schema}.ts`, `judgments.ts`, and `storage/schema.ts` — separate formal facts from model excerpts, validate rule decisions, and store private evidence.
- `packages/conversations/src/generated/{recipe,jobs}.ts` and internal exports as needed — share #152's occurrence lookup, place permit and body fence where the semantics match. Do not use the titles/summaries packer or change view reads.
- `packages/markdown/src/generated-references.ts` and `apps/service/src/database-worker.ts` — reuse `encodeGeneratedExcerpt`, `admitGeneratedMarkdown` and the existing permit wiring. Share alias allocation where appropriate; do not add a second mapper, validator or permit system, or edit `references.ts`.
- `packages/properties/src/{evidence,properties}.ts`, the ask schema and store migration — add backward-compatible private coverage and a per-description format marker. No public contract or search changes.
- `packages/ai/src/tasks.ts`, `packages/attention/src/{evaluation,evaluation-model}.ts` and `packages/attention/scripts/evaluate-defaults.ts` — bump recipe versions, align evaluation admission, and report missing normalized inputs separately from model failures.
- `context-agent/wiki/code-map.md` and `context-agent/decisions/attention-normalized-model-inputs.md` — record the whole-conversation gate, blank-body handling, the change notification and model-call contract, proof ownership, recipe compatibility and the reader/evaluation handoffs.

### Changes

#### Scope and model request audit

The code audit is against `593bbc7`, the merged [#152 change](enhancement-normalize-generated-titles-and-summaries-and-validate-their-references.md). Follow [Content](../concepts/content.md), [Attention](../concepts/attention.md), [ADR-017](../adrs/adr-017-normalized-markdown.md), and [ADR-021](../adrs/adr-021-consumer-inputs.md). This work blocks #156, #159, #161 and #167.

**Out of scope:** grouping, embeddings and topics (#151); ask surfaces (#159/#161); view reads and reader-side resolution (#149); source writing and ingestion (#172); #111's request-size reduction; model selection; and spend controls. Coordinate shared recipe changes with #111. Retain the `attention` route, chronological selection, 8,192-token output allowance, and existing scheduling limits. Encode each selected excerpt separately. Add no message-count or total-request budget.

| Request and current input | New input | Output and constraints | Named unit test |
| --- | --- | --- | --- |
| Generate (`asks/inputs.ts`, `asks/recipe.ts`): legacy message text with ID, version, time, author/kind, own/deleted flags; self/accounts, manager and prior ask state/text. | Use separately encoded normalized excerpts with authorized participant authors. Retain authorized message boundaries and permitted tombstones for lineage only. Include prior identities, statuses, introductions, admitted witnesses and re-encoded wording. | Strict `outstanding` and `handled` arrays. Outstanding: kind (`answer`, `decision`, `action`), asker UUID, introduction UUID, distinct supporting UUIDs, nonblank inline text of at most 300 UTF-16 units before expansion, and nullable existing ask UUID. Handled: ask UUID, existing reason enum, nonempty distinct eligible witness UUIDs. Keep existing identity, role, continuity, restoration and prior-accounting checks. | `generate sends normalized excerpts and admits only canonical inline asks` — `packages/attention/src/asks/recipe.test.ts` |
| Reply check (same modules): legacy payload plus triggering reply UUID and current outstanding IDs. | Use the same normalized capture and prior-description encoding, retaining the current trigger and full accepted outstanding set. | Strict `decisions`: exactly one per outstanding UUID. `kept` carries no extras; `handled` requires the existing reason and nonempty distinct eligible witness UUIDs. No text, additions, restorations or reranking. | `reply check requires one decision per outstanding ask` — `packages/attention/src/asks/recipe.test.ts` |
| Attention rules (`signals/assemble.ts`, `policy/unstructured/recipe.ts`): self, legacy message text with ID, actor and own/mention/direct flags, raw ask `need`, topics and rule/ask pairs. The writer currently filters witness IDs after inference. | Keep authorized metadata and rule scope; replace message text with normalized excerpts and re-encode `need` with the same request-local map. | `decisionsSchema` authors **no free text**: nonempty `ruleId`, nonempty `askId` or `null`, boolean `matched`, and nonempty-string message IDs. Require each expected pair exactly once and distinct witness IDs from the text-bearing request. An empty witness list is allowed when admitted non-message evidence supports the decision. Reject an invalid matrix rather than stripping IDs. No Markdown output validation or reason field. | `rules send normalized excerpts and reject unknown or duplicate decision and witness IDs` — `packages/attention/src/policy/policy.test.ts` |
| Evaluation (`evaluation-model.ts`): ask generation from `msg.text` with synthetic UUIDs when asks are unknown, then the shared rules recipe; caches asks, topics and decisions. No reply check. | Require explicit normalized fixture bodies. Do not treat old `text` or `need` as normalized. Preserve synthetic UUID remapping; ordinary offline fixtures grant no internal reference permits. Leave topic assignment unchanged. | Use production generation and rules admission, cache canonical admitted wording, and revalidate cached rule pairs and witnesses. Version cache keys. | `evaluation shares admission and rejects legacy text and invalid cached witnesses` — `packages/attention/src/evaluation.test.ts` |

#### Body presence, blank bodies and model scheduling

Use one presence check for all three recipes. Look up `sourceMessageBodies` by message ID for **every current, readable, nondeleted message in the conversation, including messages outside the selected excerpts**. If any of those messages has no stored body row, make no generate, reply-check, or attention-rules model call. This is the approved whole-conversation rule: excerpt selection controls what a recipe sees, not whether the conversation qualifies. Record that distinction in the decision record. Test row presence, not Markdown truthiness, length, or encoded output. Permission loss and tombstones follow their own existing paths. Never fall back to legacy message text.

The presence check alone does not change accepted ask IDs, status, order, wording or support, the asks slot, or accepted model decisions. This applies whether all bodies are absent or just one is absent, including an introduction with newer normalized replies, a handling witness or a triggering reply. Do not publish `empty`, handle, restore or retire an ask on that basis. If no asks have been accepted, stay `pending`. An absent body contributes no text, mover or witness. Do not cite a missing witness or infer “no ask,” “Someone else has it,” or “FYI” from absence. Genuine changes still follow existing stale and withdrawal rules.

For a check that cannot run, clear only the matching pending generation/job and checking marker in the writer transaction. Use the existing cleanup path: no retry loop or poll, no model decision, and no effect on a newer generation. Other model jobs finish without a call for the same absent-body basis.

**Change notification and call volume:** A writer that changes stored body presence must notify the existing affected-conversation message-input path on commit, keyed by the changed source message ID. The notification must count as a model-input change even when legacy fields, author and conversation membership are unchanged; persisting the body row silently is insufficient. Treat it as an ordinary input refresh, not as a new reply. When the final absent body becomes present, the normal path schedules at most one coalesced ask-generation obligation and one coalesced attention-rules obligation per affected viewer/conversation, using existing job keys, debounce and prerequisites. Rules use the current authorized ask snapshot through the existing judgment path. This can mean one generation call and one rules call for each newly eligible conversation, subject to existing admission and reuse; it never replays a retired reply check. Duplicate notifications do not create extra obligations. A producer making many body changes owns the volume and pacing of those changes. This slice defines the consumer contract, not writer changes, a scan, a bulk scheduler or a new spend control.

Always recompute formal rules from independently authorized facts, including direct mentions, whether or not a prior judgment exists. An `input` result tied to a surviving ask stays in To do if the only reason for losing it would be an absent body. Keep the accepted model decision unchanged; do not cite missing text or invent a new reason. Real edits, deletions, access loss, independent formal evidence and user choices retain their normal effects.

A **present blank or textless body** counts as present. The Slack translator already emits valid empty Markdown (`packages/source-slack/src/map/translate.test.ts`, `no readable source content produces valid empty Markdown and no evidence`). A body with no usable text after encoding also supplies no excerpt or witness. Count both in private coverage and run the normal recipes, including a normally scheduled reply check with a blank trigger. A blank trigger cannot serve as handling evidence. A blank message cannot introduce a new ask. If an existing outstanding ask's introduction is blank, retain its identity, original introduction and accepted wording unless other admitted readable evidence handles it. Keep it in prior accounting and the full reply decision set. Reject a result that silently omits it or treats the blank introduction as evidence.

#### Capture and reference permission

1. Capture current viewer, row and source permission in the writer snapshot. For each admitted message, keep its material version separate from its accepted body revision and read the stored typed translation occurrences. Supply participant ID, kind and ownership under existing participant/profile proof. A text witness must be nondeleted, authorized and have usable normalized text. Body-independent formal facts keep their own authorization.
2. For **each message reference**, require a complete parsed occurrence in that message's selected excerpt, a matching typed target in that same body's stored translation occurrences, and current permission for the exact target. For accounts use `participants.captureAccountReference(tx, sourceId, viewer, id)` as in #152, including unenriched accounts. Names and participant merges grant no account permission. For places use #152's current-source lookup for the exact nonremoved place, the viewer's visible `placeAccessEvidence`, and the source-place and place-access material edges. Capture applicable parent visibility and source proof. Unsupported targets get no permit; do not fetch linked bodies.
3. For **each saved description reference**, first admit that ask and its description support for the current viewer and row. The parsed canonical link in writer-admitted `normalized-v1` wording is its occurrence proof. Recapture the same exact account or place permit and match its target-specific access and visibility epochs to the saved description's support. A raw URI, a link in the introduction, or a new grant after revocation is not enough. Re-encode permitted links in both ask prompts and rules `need`; never send canonical `accomplice://` addresses raw. Use the shared non-identifying fallback for an unoffered target in otherwise admitted wording. Omit wording whose saved support was withdrawn.
4. Default the private description format to `legacy` for existing rows; only an admitted generation write sets `normalized-v1`. Do not rewrite or parse old Slack markup. Keep authorized legacy wording as the accepted literal value, but send null for its `text`/`need`; send authorized identity, status and introduction instead. Status-only writes and permitted moves preserve the format and original description support.
5. Use one deterministic alias map per request across messages and prior descriptions; allocate by first retained occurrence and deduplicate by exact target. Check occurrence and permission at each use. Neutralize reserved literals and use the shared fallback for malformed, denied, clipped or unoffered references. Custom emoji remain shortcode text such as `:shipit:` and cannot be output references. Limit eligible canonical addresses to 128 UTF-16 units, above current account/place addresses, to bound expansion. Do not add a separate alias-count budget.

#### Ask admission and identity

Apply the existing nonblank, 300 UTF-16 unit limit to the **trimmed model response before expansion**. A canonical account link is about 70 characters; its address should not consume the writing limit. Admit the entire field with `admitGeneratedMarkdown(text, 'title', offeredAliases)` and enforce a separate nonblank, 4,096-unit canonical storage bound. Never clip. A fabricated or denied alias, pasted internal URI, block, emoji reference or invalid length rejects the whole result through the existing invalid-output path. Use the same admission in the broker callback and before guarded publication, including with fakes.

Keep existing IDs and introductions for continuations. Compare normalized prose and exact case-sensitive canonical targets for duplicate and restatement checks, not alias numbers, link labels or display names. When legacy wording is unavailable, use prior identity and the readable introduction where available and retain the ask on ambiguity. Remove both introduction-text fallbacks in `reconcile.ts`. Only generation can author a description. Kept, handled and unchanged handled paths retain authorized wording with its original proof and record new status/witness support separately. Never copy a substring or republish unsupported wording from an old ledger row.

#### Publication, provenance and recipe versions

- Store actual `messagesRead` and private coverage in `asksModelDetails` for generation/check and in the rules `inputManifest`. Reuse #152's ordered excerpt IDs, body revisions, extents and partial flags. Count absent, present-without-usable-text and omitted bodies separately; allow zero text-bearing excerpts. Record sent tombstones as lineage, not text; record the prior description IDs/revisions actually used and their support. Do not mistake a body checked for presence outside the excerpt selection for text read by the model. Keep existing manifests decodable; do not store prompts, alias maps or raw text in provenance, job payloads or change logs.
- Fingerprint semantic inputs, including stable participant and ask IDs, actual supplied text, and the ordered alias-target basis. Fence body presence, revision, content and occurrence evidence separately from material versions, even if the broad row clock is unchanged. Include present-but-textless members in the freshness basis so textless-to-text changes are not missed. Use batched lookups and the affected-conversation change path, not a corpus scan.
- Recheck the whole-conversation presence rule and existing lease, route, authorization, topology, sequence and ownership fences before dispatch and at writer commit. Reply checks also require the current pending generation, job, trigger version and body. Rules require the current admitted ask bases and policy ownership. A replaced, edited, cleared or withdrawn consumed body cannot publish a late result even as stale. Do not salvage a matrix by dropping witnesses. Ask mutations require a current attempt; an ordinary update can keep a previously accepted authorized result stale and refresh through the existing coalesced successor.
- Register account, place, source and parent visibility proof with existing withdrawal owners. Real access loss withdraws dependent wording, decisions and unsupported history; regain does not revive prior proofs. Keep existing pending, checking, handled, restored and moved behavior. A label-only or reaction-only change neither calls a model nor invalidates a still-valid witness. Keep reason wording in the canonical policy reducer.
- In `packages/ai/src/tasks.ts`, bump ask generation `1 → 2`, reply check `2 → 3`, and rules `1 → 2`. Keep unchanged, still-authorized accepted asks and decisions with **zero version-only production calls**. Do not seed a model refresh or advance the attention route generation solely for this change. Use persisted accepted-input, ownership and current support proof for compatibility, not a reconstructed raw prompt or a comparison across different version digests. Keep original provenance and computation time. A real input change, including a newly complete body set, is not a version-only change. The next eligible refresh uses the new recipe; real route and policy changes keep their normal effects. Evaluation cache keys intentionally change.

#### Verification and evaluation coverage

Use fake model calls, synthetic inputs and deferred completions only; no live calls or network. Add cases to static/unit verification, not integration shards. Update existing fixtures in **apps/service, packages/attention, packages/lifecycle and packages/conversations**: pass `normalizedMarkdown` through database-worker fixtures and explicit `body` pairs through direct message inputs. Cover existing service asks and source-attention scenarios, Attention policy and recipe fixtures, Lifecycle's short-properties helpers and `lifecycle.int.test.ts`, and Conversations' shared message inputs and `conversations.test.ts`. Leave intentional absence and blank cases distinct. Add no integration workload to shards 1 and 3. Run `pnpm verify` during implementation and report any groups that could not run.

Supply explicit `normalizedMarkdown` to checked-in synthetic evaluation cases intended for the model lane. Keep deliberate legacy-only cases. Do not read or modify private `data/lab` datasets for this work. Legacy-only local cases are excluded from the configured-model denominator and counted as `missingNormalized`, not provider failures. The separate formal-only run still uses its own denominator. Do not mix these scores or log fixture text.

| Named unit test | File | Key assertions |
| --- | --- | --- |
| `absent bodies skip all three model jobs without replacing accepted results` | `packages/attention/src/asks/coordinator.test.ts` and `packages/attention/src/judgments.test.ts` (new) | All-absent and mixed rows: zero generate/check/rules calls; unchanged IDs, orders, statuses, wording, support, slot and accepted matrix on the skip. Include absent introduction, witness and trigger, and a never-accepted slot staying pending. In a mixed row, put the sole absent body outside the excerpts selected by each recipe, with all selected bodies present; all three jobs still skip. |
| `formal rules still apply when a normalized body is absent` | `packages/attention/src/judgments.test.ts` (new) | A current direct mention changes formal attention; absence neither clears permitted To do for a surviving ask nor supplies a witness or absence match. Withdrawal and choices still apply. |
| `an unrunnable reply check clears only its marker once` | `packages/attention/src/asks/coordinator.test.ts` (new) | A missing trigger body or another absent body blocks the check; no poll, repeated job or decision; a newer generation keeps its marker. |
| `present blank bodies still allow generate reply check and rules` | `packages/attention/src/asks/coordinator.test.ts` and `packages/attention/src/judgments.test.ts` (new) | Test `''` and encoded textless content. All three normal lanes run; coverage counts the body without claiming a text witness. Reject a new blank introduction and a blank witness; retain an existing blank-introduced ask unless another readable witness proves handling. |
| `normal work resumes once when the last absent body becomes present` | `packages/attention/src/asks/coordinator.test.ts` and `packages/attention/src/judgments.test.ts` (new) | Simulate the producer notification through the existing affected-conversation path without changing legacy fields or membership. The first of two body writes leaves calls at zero; the final body may be blank and outside prompt selection. With routes configured and no reuse hit, repeated notifications coalesce to one generation call and one rules call after ordinary prerequisites, with no retired reply-check replay. |
| `prior ask links are reauthorized separately in generate check and rules` | `packages/attention/src/asks/inputs.test.ts` (new) | Exact per-excerpt occurrence, account and place proof, epoch mismatch, legacy markup, and shortcode-only emoji; no raw internal URI in any request. |
| `an unenriched account keeps its exact ask link across a personal rename` | `apps/service/src/sources/generated-references.test.ts` | An admitted account alias saves the exact canonical link; the existing label boundary changes fallback to personal label with no new call or view wiring. |
| `legacy and canonical ask wording remain literal to current callers` | `packages/attention/src/asks/coordinator.test.ts` (new) | Existing shape and literal bytes, private discriminator, legacy wording excluded from prompts, and status-only updates preserve original format and proof. |
| `rejects invalid ask Markdown without clipping or partial publication` | `packages/attention/src/asks/recipe.test.ts` | Reject fabricated/denied aliases, raw URIs, blocks, emoji references, blank/oversize responses and excessive expansion. Accept valid 300-unit wire text and permitted expansion beyond 300. |
| `keeps ask identity when aliases shift and never writes an introduction substring` | `packages/attention/src/asks/coordinator.test.ts` (new) | Alias reorder keeps ID and arrival; exact targets remain distinct; neither reconcile fallback can save a clipped or unvalidated description. |
| `late generate check and rules results cannot publish replaced or withdrawn evidence` | `packages/attention/src/asks/coordinator.test.ts` and `packages/attention/src/judgments.test.ts` (new) | Hold fakes across edit, body clear, deletion, account/place loss and regain, and a newer attempt. Assert no unsafe publication or newer-marker cleanup; an ordinary update keeps authorized stale output and uses one successor. Cover handled, restored and moved continuity. |
| `unchanged accepted recipes survive the version bump without dispatch` | `packages/attention/src/asks/coordinator.test.ts` and `packages/attention/src/judgments.test.ts` (new) | Keep old results and provenance without a call; next eligible change uses the new version and actual coverage. Real revocation or route change is not a compatibility hit. |
| `reports normalized model coverage separately from legacy fixtures and failed calls` | `packages/attention/src/evaluation.test.ts` | Explicit normalized case scores with a fake; legacy-only case makes no call and counts as `missingNormalized`; formal scoring stays separate and old cache keys miss. |

## Task list

*(Added by task decomposition stage. Planning only; these tasks do not authorize implementation.)*

- [ ] **Story: Normalize model inputs and saved descriptions**
  - [ ] **Task: Capture bodies and share reference proof**
    - **Description**: Read paired bodies for the admitted conversation, distinguish absence from blank content, and reuse #152's occurrence, alias and permit paths for excerpts and prior descriptions.
    - **Acceptance criteria**:
      - [ ] The prior-link proof test passes for both ask modes and rules, including denial, legacy wording and shortcode handling.
    - **Dependencies**: #152 (merged at `593bbc7`).
  - [ ] **Task: Admit ask descriptions and rule decisions**
    - **Description**: Validate inline ask Markdown and canonical identity, remove the reconcile fallbacks, preserve the private format marker, and validate rule IDs and witnesses without adding model-written reasons.
    - **Acceptance criteria**:
      - [ ] The three production audit tests, wording/identity tests and unenriched-account rename test pass.
    - **Dependencies**: Task: Capture bodies and share reference proof.
- [ ] **Story: Preserve accepted work and guard publication**
  - [ ] **Task: Apply the whole-conversation presence gate and preserve formal judgment**
    - **Description**: Gate all three recipes on body presence across the whole readable nondeleted conversation, settle the matching pending reply check once, leave accepted results intact on skips, and keep independent formal rules active.
    - **Acceptance criteria**:
      - [ ] The absent-body, formal-rule, marker cleanup and blank-body tests pass, including a sole absent body outside all selected excerpts.
      - [ ] The last-body resume test proves that a body-presence input notification alone wakes at most one normal generation and one normal rules obligation per affected viewer/conversation, with no retired reply-check replay.
    - **Dependencies**: Task: Capture bodies and share reference proof.
  - [ ] **Task: Store coverage and roll out fenced recipe versions**
    - **Description**: Persist actual coverage and proof, recheck it at dispatch and commit, and bump prompt versions without a version-only production call.
    - **Acceptance criteria**:
      - [ ] Late-result and unchanged-version tests pass for all applicable jobs.
    - **Dependencies**: Task: Apply the whole-conversation presence gate and preserve formal judgment; Task: Admit ask descriptions and rule decisions.
- [ ] **Story: Verify behavior and document the downstream contracts**
  - [ ] **Task: Align evaluation, fixtures and decision notes**
    - **Description**: Share admission in evaluation, update existing fixtures across the four areas, and record the presence rule, change notification, proof ownership and reader/evaluation contracts in the code map and decision record.
    - **Acceptance criteria**:
      - [ ] Evaluation tests pass with fakes, no private datasets change, no integration workload is added to shards 1 or 3, and implementation reports `pnpm verify` results and any unrun groups.
      - [ ] The decision record states that the approved gate includes messages outside excerpt selection, distinguishes blank bodies from absence, and documents the committed body-presence notification, coalesced generation/rules call consequence, no check replay, and producer ownership of volume and pacing. It distinguishes these calls from zero version-only calls and records literal rendering until a format-aware reader is available.
    - **Dependencies**: Task: Store coverage and roll out fenced recipe versions.
