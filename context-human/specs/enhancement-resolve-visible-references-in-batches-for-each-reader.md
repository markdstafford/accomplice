---
created: 2026-12-22
last_updated: 2026-12-22
status: complete
issue: 149
specced_by: autocatalyst
---
# Enhancement: Resolve visible references in batches for each reader

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) lets readers select a conversation and see its authorized messages. This enhancement changes how that preview reads names and destinations, not which messages it shows or how it orders them.

## What

Show current author and reference labels throughout the selected conversation without waiting for Slack. Keep an unknown name readable and remove a destination when the reader loses access. A personal rename changes the label, not the account behind the mention.

## Why

Messages often arrive before their names, and a reader can lose access to a channel mentioned in an otherwise readable message. Resolving locally at read time avoids waiting for profiles and keeps stored messages independent of personal names and current permissions.

## User stories

- Priya can read a message before Accomplice knows every name in it.
- Priya can see her chosen name for Alex without changing the account the message mentions.
- Curtis can keep reading a permitted message after losing access to a channel it mentions, without seeing that channel's name or destination.
- Curtis can leave a preview open and see a rename, enrichment, or edit without reselecting the conversation.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

The first consumer is the **message list in the selected built-in conversation preview**, served by `GET /v1/items/:id/preview?view=<built-in-view-id>`. It already proves conversation access and refetches on live invalidation. Use the existing `PreviewMessage` plain-text and author slots. Keep every readable entry in the existing chronological order. Resolve recent bodies first internally so they have priority if optional work reaches the request cutoff. A long body shows a safe beginning followed by “Message shortened.” An unfinished entry keeps its place and timestamp with “Message not shown in this preview.”

If `Ask @Alex in #rollout :shipit:` loses only the referenced place grant, the message stays visible as `Ask @Alex in #channel :shipit:` and the new result has no destination for `#channel`. Hide the previous result when invalidated and use existing loading and withdrawal states. This slice does not add inline navigation, tooltips, a renderer, or layout changes.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `apps/service/src/reference-resolution.ts` (new), `view-rest.ts`, `view-cohort.ts`, and `live/{providers,transport}.ts` — read normalized messages, resolve locally, and stage the full preview in bounded reader turns.
- `packages/markdown/src/{index,references,plain-text}.ts` and a read projection helper — reuse the existing dialect, reference parser, and destination policy for safe display text and Markdown.
- `packages/participants/src/{projector,topology,index}.ts`, `packages/properties/src/`, and `packages/conversations/src/visibility/read-port.ts` — provide set-based reads with the existing account, personal-label, and place permits. Use the existing Sources schema for emoji.
- `packages/store/migrations/`, migration metadata, `packages/store/src/view-read-fence.ts`, and service writer composition in `apps/service/src/database-worker.ts` — extend the existing revision and register the coalesced preview notice. No changes to source body admission or writes.
- `apps/service/src/live/replay.ts`, `packages/contract/src/{views,live}.ts` and the generated contract, and `apps/mac/src/live/{use-live-view.ts,reducer.ts,item-actions.tsx}` — transport the additive field and refresh the shown preview.
- The tests below, `context-agent/wiki/code-map.md`, and `context-agent/decisions/viewer-scoped-reference-resolution.md` — document the implemented read, fence, and refresh rules.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and contract

Follow [Content](../concepts/content.md), [Participants](../concepts/participants.md), [Sources](../concepts/sources.md), and ADRs [018](../adrs/adr-018-account-references.md), [020](../adrs/adr-020-normalization-at-ingestion.md), and [024](../adrs/adr-024-markdown-renderer.md). Build on merged #170, #147/#171, #191, and #152. #149 blocks #153, #154, #155, #157, and #158. Do not implement list titles or snippets, Markdown rendering, name or photo editing, reading layout, emoji artwork fetching or storage, file serving, a directory, saved resolution, a reusable cache, legacy translation, backfill, source writer changes, or generation changes. Keep the 25 ms CPU guard, 2 s request deadline, retry count, and CI limits.

The shared resolver accepts ordered, authorized inputs `{ key, markdown, sourceAuthor?, containingPlace? }` under a trusted reader binding. The caller proves access and normalized provenance; neither legacy text nor an arbitrary pasted address establishes it. Return ordered `{ key, text, markdown: string | null, author: { label, target? } | null }` for a message, a page of inputs, or a conversation. #153 takes `text` for its proof-checked titles and snippets. #154 takes display `markdown` and `author`; it treats internal destinations as typed actions and rechecks access when opening them. #160 takes the ordered results with the original message keys and existing time/place envelope. Display output is not storage, quoting, or generation input.

Keep each preview entry's `id`, `at`, `text`, and `author`. Add optional `resolvedMarkdown: string | null`; the built-in endpoint sets it on every entry, and `author` is a label, not an ID. Keep the existing route, marker, `no-store`, validation, and errors. Update the strict schema and in-tree consumers together; do not add compatibility machinery.

- For a readable message without a normalized pair, return its `id` and `at`, `text: "Message unavailable."`, `author: null`, and `resolvedMarkdown: null`. Never read legacy message text for that entry; it can contain raw Slack IDs. A stored empty body instead returns empty `text` and `resolvedMarkdown`, with the usual author policy when resolved.
- At the request cutoff, unfinished nonempty entries return `text: "Message not shown in this preview."`, `resolvedMarkdown: null`, and a current author label if already resolved, otherwise `null`. Keep the missing-pair and empty-body states even at the cutoff.
- Keep the existing omission or not-found behavior for deleted, inaccessible, and source-original-missing messages. An entry never exposes a denied message's ID or timestamp.

Keep existing title and pin selection and property proofs. For generated Markdown already emitted in this preview's title or pins, strip internal destinations, reference metadata, and unsafe address spellings at serialization while retaining safe wording. Use the existing neutral title or unset pin if a field cannot be made safe within its bound. This is preview-wire safety only: do not run name resolution on these fields, change stored values, or touch the list title path. Record that boundary for #153 in the decision note.

#### Resolve references without changing identity

1. Keep the existing exact Browse row/cohort proof and message enumeration. In each message read recheck the binding, deletion, original availability, and current containing-place access before returning any content. Join `source_message_bodies` by message ID and read its Markdown, not original evidence. A retained pair is not permission. Collect the exact source-author tuple, never a participant representative.
2. Parse normalized Markdown with the shared remark dialect. Use `collectReferenceCandidates`, `parseReferenceAddress`, and the destination classifier. Collect only canonical occurrences, not code, literals, malformed internal addresses, or indirect internal links. Resolve native author tuples to their exact opaque account keys; deduplicate the account, place, and emoji keys across the attempt. Classify external file destinations locally without a file-record query.
3. Use indexed, set-based queries. Share `accountReferenceLabel`'s exact-account permit: matching connected binding and reader, current binding/health, and neither a local nor native deny. Use the eligible `personalReferenceLabel` before the trimmed source name, with the current slot visibility, clock, and support checks. Share `currentConversationPlace`'s opaque-ID predicates: exact source and place, current reader access, nonremoved, and known type. Joins, splits, and withdrawal never substitute another account, its name, or its link.
4. Rebuild the output from parsed nodes. Missing, denied, and unnamed mentions all become `@someone` or `#channel`; an unresolvable supplied author becomes `Unknown author`, and an absent author stays `null`. Emit `accomplice://accounts/...` or `accomplice://places/...` only for complete canonical occurrences with a current exact grant and name. Remove denied source labels, IDs, URLs, definitions, titles, and reason fields. Neutralize literal internal-address spellings in projected text, code, and labels so the wire cannot expose a denied address or turn it back into a link. Unsupported internal kinds use neutral wording; they do not gain a new permit here.
5. For `![:shortcode:](accomplice://emoji/<id>)`, batch-read the exact `source_emoji` record and match the verified workspace or containing source/place scope and shortcode. Return `:shortcode:` from the valid alt when the record or permitted picture is absent, or `:emoji:` for invalid alt. Never return the emoji ID as a media URL or search by shortcode for a replacement. The read projection has no artwork today; a later permitted picture on the same record can appear on reread without rewriting the message. Test with an injected record projection.
6. A stored file is wording alone, an ordinary external link (possibly to the containing message), or an image destination. Keep the original external target when allowed by the destination policy, plus safe wording. Otherwise keep wording alone. No file address, serving, proxying, credentials, or fetch. Preserving a source URL does not confer access to the remote file.

#### Work within the existing preview deadline

Enumerate the full proved conversation as today. In the same bounded scan, stage the inexpensive fallback entry for each readable message using its key, time, and paired-body presence/empty classification. Do not copy Markdown in this scan. Work over those keys newest first, collecting candidates in rolling windows and looking up unseen keys in fixed chunks of up to 32 per namespace. Reuse decisions for repeated keys only within the same fenced attempt. Commit each finished projection to its entry slot; emit all slots in chronological order. There is no count limit on messages, bodies processed, candidate placements, total Markdown bytes, or references in a request.

Use small generator steps under `LiveTransport.advance`: read one body of up to 8,000 UTF-8 bytes; parse and collect from one such body; merge or rewrite up to 32 occurrences; issue one lookup batch of up to 32 distinct keys; or stage one entry or copy one existing `RestBody` block. These are atomic limits, not per-phase turn quotas. Pack steps until the existing 12 ms CPU soft target, including during cold history reconstruction. There is no per-turn step count limit. Check the unchanged 25 ms guard after every step. Release the committed read scope and permit at each actual turn boundary, yield to the event loop, and reenter the FIFO. Keep no live statement across turns.

For a body larger than 8,000 bytes, read only a bounded UTF-8 prefix from SQLite. Choose a complete Markdown boundary within it, allowing ordinary prose to end at a complete word. A bounded prefix scan must discard a trailing incomplete link, label, destination, definition, or other ambiguous construct as a unit; never let a clipped reference become raw prose. Apply the normal resolver and destination policy to the retained prefix and append “Message shortened.” in both display fields. If the opening construct has no safe wording within the prefix, return the shortened marker alone. Never include a partial address, promote a truncated destination to a link, parse the rest of the body, or use legacy text. Keep serialization bounded by folding reference expansions into the same shortened projection when necessary.

Use one optional-work cutoff at **1.2 s from request start**, leaving 800 ms of the current deadline for bounded final encoding, buffer assembly, FIFO wait, and admission. Once crossed, stop attempting unfinished projections and use their staged entries. Do not stop enumerating or truncate the result to meet that cutoff. Use existing chunked JSON staging and assembly, with the final fence check before sending any bytes. Exhausted optional work produces readable output; actual transport expiry, failed proof, or exhausted admission retries still use the existing error path.

The operator measured parse plus candidate collection on main `593bbc7`: 24 ms for 240 × 200 B, 70 ms for 240 × 600 B with 12 references per body, and 3.0 ms for one 8,000 B body. At 3×, the 240-body workloads represent about 6–18 turns of 12 ms CPU for parsing and collection alone; the 8,000 B parse is about 9 ms. These are sizing inputs, not end-to-end predictions. Measure proof, SQL, encoding, and permit wait too. The ordinary 240-message fixture must finish with all bodies resolved under the normal path, not by leaning on the cutoff. Validate that behavior without a tight wall-clock assertion.

#### Use the existing fence and one refresh signal

Add insert, delete, and value-changing update triggers on the existing view-read revision for `source_message_bodies` membership/Markdown and for the `source_emoji` fields read. Cover newly consumed permit and label inputs not already fenced, including participant binding access and any required slot clock, gate, or support. Evidence-only or identical updates and rollback do not advance the revision for these inputs. Keep the existing fence checks at every resumed turn and final admission: a relevant same-head body, emoji, or permit change discards the attempt and restarts under the existing policy. Migration 0033 already invalidates previews for ordinary changes to `source_messages`; do not invent an exception for body traffic. No body witnesses, final byte-comparison protocol, private head watermark, or targeted body notices. Discard attempt decisions and output on restart; do not reuse labels or grants.

Reuse existing item `preview-invalidated`, topology, and withdrawal events. Add one ID-free `preview-content-invalidated` notice on built-in streams for changes those events miss: account or place label/access changes (including references outside the conversation), personal reference-label or permit changes, emoji changes, or a changed Markdown pair with no covering item event. Coalesce at most one notice per successful transaction. At the existing writer transaction boundary, use narrow changed-input bookkeeping and the item invalidations already recorded to suppress a body-only notice when an item event covers that message. Any changed keys used for this comparison are transaction-local only, not new log payloads or a persisted index. A source-message write is not by itself proof an item event was emitted. Identical Markdown, evidence-only changes, unrelated property edits, and rollback emit no notice. A separate uncovered reference change in the same transaction still qualifies.

On a relevant notice, discard the shown preview and its destinations, abort the old request, and refetch only the current selection once live admission permits. Use the existing purge/holdback path so pending reconciliation or reconnect does not leave withdrawn content on screen. The notice carries a log position, no target details, and does not advance the checkpoint; `caught-up` still does. Compare the response marker with the latest relevant notice or withdrawal and reject late replies from old selections or sessions. Duplicate notices are idempotent. No reverse mention index or resolution cache is needed.

Renewing a source gate without interrupting access neither advances the revision nor sends a notice. Holds, reopening after a hold or expiry, and adding or removing a gate that affects access still trigger both. A body change with neither a former nor a current conversation row does not send a notice. If the message leaves or joins a row, that row still needs a covering item event to suppress the notice.

#### Measurement, tests, and risk

Compare one row with 240 synthetic rows repeating the same references through the store-backed resolver and preview. Assert zero network/model calls and identical reference lookup counts for the same distinct keys; new distinct keys grow in fixed batches, not per mention. Report aggregate reader-thread CPU total and maximum per turn, turns, SQL counts, elapsed time, permit wait, retries, and placeholders. Keep body, membership, and fence SQL counts separate from reference lookups. Do not log content or IDs. Use controlled clocks and barriers to assert yields, cutoff, and restart behavior, and report hosted timings without a tight wall-clock assertion.

The large Browse probe checks full text, display Markdown, and the exact title for both cold previews. It retries a partial response at most once, only if it witnessed the optional-work cutoff. The final response must have no placeholders.

| Test file | CI group | Proof |
| --- | --- | --- |
| `packages/markdown/src/markdown.test.ts` | `static-unit` | Denied/unknown equivalence in both display fields; safe shortening at UTF-8, link-label, definition, and destination boundaries; original allowed external URLs and emoji alt. |
| `apps/service/src/reference-resolution.test.ts` (new) | `static-unit` | One row vs. 240 repeated rows, distinct-key counts, exact permit parity, rename and join/split behavior, emoji scope and later eligible artwork. |
| `packages/store/src/view-read-fence.test.ts` | `static-unit` | Body insert/delete/Markdown edit, emoji and permit updates bump the revision; identical and evidence-only writes and rollback do not. |
| `apps/service/src/view-rest.test.ts` | `static-unit` | All 240 ordinary entries resolve with no placeholders, in existing order. A forced cutoff favors recent bodies and preserves every ID, time, empty state and missing-pair fallback. Long bodies expose a safe beginning, not a clipped address. A between-turn same-head change restarts and cannot leak stale content; denied containing places stay omitted. |
| `apps/service/src/live/transport.test.ts` | `static-unit` | Controlled clocks exercise multiple bounded steps per turn, cutoff and reserved finishing time, unchanged hard guard and retry count, and final fence admission. |
| `apps/service/src/live/replay.test.ts` | `static-unit` | One coalesced notice covers mention-only rename/access loss, emoji, and Markdown-only changes missing an item event. Covered message changes, no-ops and unrelated properties do not emit a second notice. Rollback emits none. |
| `apps/mac/src/live/use-live-view.test.ts` and `apps/mac/src/app.test.tsx` | `static-unit` | Visible enrichment, rename, edit, and target loss refresh the selection, purge the previous destinations, and reject stale responses without resetting the list. |

No integration additions, shard or timeout changes, or live Slack/model calls. Leave `source-reconciliation-deep.int.test.ts` untouched. During implementation run `pnpm verify` and report any group that could not run and why. Per-occurrence lookup and stored resolution are rejected because they increase SQL work or create withdrawal races. The main implementation risks are malformed shortening and an unnecessary notice on ordinary writes; cover both before widening the patch. If an atomic step cannot fit on hosted runners, reduce that step's size or split its work, not the number of preview entries or the hard guard.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Resolve one reader's references locally**
  - [ ] **Task: Batch exact reference permits and labels**
    - **Description**: Share the existing account, personal-label, and place checks and batch emoji by exact record and scope.
    - **Acceptance criteria**:
      - [ ] Batch permits match the existing single-key behavior; renames and joins/splits preserve the exact selected account.
      - [ ] Repeated mentions add no network calls or per-occurrence SQL.
    - **Dependencies**: #170, #171, and #191 (merged).
  - [ ] **Task: Build safe display projections**
    - **Description**: Reuse the Markdown dialect and reference grammar to project safe text, Markdown, and shortened prefixes.
    - **Acceptance criteria**:
      - [ ] Denied and unknown targets have indistinguishable neutral output; clipping cannot expose an ID, old label, or partial URL.
      - [ ] Eligible external file targets stay unchanged; later eligible emoji artwork requires no message rewrite.
    - **Dependencies**: Task: Batch exact reference permits and labels.
- [ ] **Story: Read the whole preview within the current budget**
  - [ ] **Task: Fence the new read inputs**
    - **Description**: Extend the existing revision triggers for paired Markdown, emoji, and uncovered lookup inputs.
    - **Acceptance criteria**:
      - [ ] A relevant change between turns restarts the read without stale output; no-op and rolled-back changes do not.
    - **Dependencies**: None.
  - [ ] **Task: Integrate bounded resolution into the full preview**
    - **Description**: Stage all authorized entries, enrich recent bodies first, and assemble them in existing order under the current turn and request limits.
    - **Acceptance criteria**:
      - [ ] The ordinary 240-message fixture resolves fully; a controlled cutoff preserves all entries and uses fallbacks only for unfinished bodies.
      - [ ] Missing pairs never use legacy text, long bodies show safe shortened wording, and no deadline or budget changes.
    - **Dependencies**: Task: Build safe display projections; Task: Fence the new read inputs.
- [ ] **Story: Refresh the shown preview**
  - [ ] **Task: Coalesce notices for gaps in existing invalidation**
    - **Description**: Add one ID-free notice for uncovered reference or body changes and reuse covering item events.
    - **Acceptance criteria**:
      - [ ] Mention-only changes and uncovered Markdown edits purge the shown result; covered writes, identical updates, unrelated properties, and rollbacks do not broadcast.
      - [ ] Late replies cannot restore withdrawn destinations, and the notice does not acknowledge a list checkpoint.
    - **Dependencies**: Task: Fence the new read inputs; Task: Integrate bounded resolution into the full preview.
  - [ ] **Task: Record and verify the patch**
    - **Description**: Update `context-agent/wiki/code-map.md` and `context-agent/decisions/viewer-scoped-reference-resolution.md`. Record the measurement comparison and actual verification results.
    - **Acceptance criteria**:
      - [ ] The docs locate the batch path, existing fence and notice, and distinguish preview-wire destination safety from #153.
      - [ ] Report measured work and actual verification status without changing CI groups, shards, or timeouts.
    - **Dependencies**: Task: Coalesce notices for gaps in existing invalidation.
