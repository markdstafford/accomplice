---
created: 2026-12-18
last_updated: 2026-12-18
status: approved
issue: 141
specced_by: autocatalyst
---
# Enhancement: Anchor authors, mentions and places to source identities

## Parent feature

[Participants: identity, relationships, and importance](feature-participants.md) gives source accounts stable identities and derives participant judgments from permitted evidence. This enhancement changes when those identities become available and what they prove before the source supplies a profile. It uses the writer shared by [Slack history import](feature-slack-history-backfill.md) and [Slack live intake](feature-slack-live-intake-and-gap-recovery.md).

## What

Accomplice records the source identity of an author, selected account, or selected place as soon as it observes it. A reply can join its thread in an admitted place even if the author’s profile is missing. An account first recorded as an anchor under this enhancement supplies no human, bot, or manager evidence until the source establishes its kind. A profile link remains a link, not a tag.

## Why

A failed profile lookup should not delay a conversation or turn an assumption into evidence. The same native identifier can name different accounts or places in different workspaces. Keeping the exact source identity lets later enrichment fill in missing details without changing who wrote a message or what its author selected.

## User stories

- Priya can find a reply in its thread even when Slack has not returned the author’s profile.
- Priya can rely on human and manager rules to wait for evidence about newly encountered accounts rather than assuming they are people.
- Curtis can keep authors and selections in two workspaces distinct even when the workspaces use the same identifier.
- Curtis can distinguish an account the sender tagged from a profile link the sender pasted.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

No interface, navigation, or rendering changes. Keep identity, attribution, selections, and display facts separate. The [content contract](../concepts/content.md#when-a-name-is-missing) governs fallbacks. This slice records source-seeded name and photo defaults but adds no editing controls. Reference resolution, label rendering, and view reads remain #149.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/sources/src/records/` — extend `tables.ts` and `types.ts` with identity-only inputs, stored kinds and types, and provenance stamps. Export the transaction lookup and place-type guard outside `writer.ts`. Limit edits inside `writer.ts` to `account()`, `place()`, and their inputs and private helpers.
- `packages/source-slack/src/map/`, `backfill.ts`, `live/intake.ts`, `catch-up/{recovery,reconciliation}.ts`, and `originals.ts` — anchor admitted observations without changing message shapes or ordering. Extend `directory.ts` and `read.ts` for enrichment through existing reads.
- `packages/participants/src/{projector,relationships,behavior,topology,trust,joins,schema}.ts`, `packages/contract/src/participants/`, and the profile, attention, and conversation consumers listed below — carry `unknown` and fence judgments that need a known kind. No new route or response field.
- `packages/conversations/src/{units,visibility,identity,grouping,generated}/`, `packages/topics/src/{mappings.ts,assignment/}`, and the existing place lookups in Participants, Lifecycle, and service profile suggestions — apply the known-place guard where an existing lookup requires typed metadata.
- `packages/store/migrations/` — generate additive schema changes. `context-agent/wiki/{code-map,participants}.md` and `context-agent/decisions/account-kind-provenance.md` document the kind rule, historical exception, place guard, and #145 lookup.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and dependencies

Follow [Participants](../concepts/participants.md), [Sources](../concepts/sources.md), [Content](../concepts/content.md), [ADR-018](../adrs/adr-018-account-references.md), and the [Markdown reference policy](../../context-agent/decisions/markdown-reference-and-destination-policy.md). #141 needs no earlier issue. It supplies the lookup to #145 and leaves per-reader membership to #170. #140 owns trusted-reference construction. Do not translate Slack content (#145), change `writer.message()`, `source_messages`, or message revision ordering (#147), change reference resolution, labels, or the view read path (#149), or add manual joins, splits, or personal editing. Limit `topology.ts` and `joins.ts` changes to handling unknown. Stop and ask if implementation needs an excluded change.

#### Identity on the write path

1. Keep `source_accounts.id` and `source_places.id` as the local UUIDs and retain each table’s `(source_id, identifier)` unique key. `source_id` is the Accomplice connection ID, not a workspace name or global native ID. An existing key always returns the same UUID, including an inaccessible or removed row. Do not add a parallel identity table or use a participant ID as the target.
2. Export `ensureSourceIdentity(records, tx, target, key, now, viewer): string` as a Sources function outside `writer.ts`. `target` is `account` or `place`; `key` is a validated `RecordIdentity` for the admitted connector write’s connection. The helper only dispatches to the identity-only input of `records.account()` or `records.place()` and returns the row’s UUID. Do not add a public method to `CommonRecords`. The two methods own the indexed lookup and insert. An existing row returns with no write, event, access change, or version advance. There is no provider I/O. Failure rolls back with the observation. #145 can supply the UUID as the account or place target of #140’s `createTrustedReference` only when it also has genuine source evidence of the selection. A UUID alone grants neither access nor trust.
3. Ensure identities before writing the mapped observation, within its admitted connector transaction. Cover historical pages and replies, live delivery including edits, positive gap recovery and reconciliation, exact-original recovery, and structural-only writes with an admitted author or place. Use the mapped author for attribution, `markup.mentions` entries of kind `user` for selected accounts, and entries of kind `channel` for selected places. Deduplicate by target and key within a batch. Leave user groups and broadcasts on their existing path. Do not derive a selection from free text, names, profile URLs, or pasted internal addresses. Do not extract new reference targets from deletion payloads or negative reconciliation. The existing message writer alone decides which attribution and mention fields survive a replay.
4. A new identity-only account starts `unknown` with no profile facts. A reference-only place starts with literal `unknown` in the existing non-null TEXT `type` column, a `reference_only` marker, and no peer, name, or destination. This is a stored state, not a valid provider place type. `reference_only` defaults to false on existing places. The insert establishes neither place access nor typed metadata. Authorized positive metadata sets the real type and clears the marker on the same UUID. An access event by itself cannot do that.

Identity-only insertion does not establish a provider version. Distinguish an untouched anchor from an ordered observation so a first authorized snapshot can promote the row without comparing against an immutable placeholder. Once an ordered observation exists, use the existing comparator, removal precedence, and access fences. A deletion may tombstone an existing place anchor without supplying its type. Enrichment cannot restore a tombstone or reopen access.

#### Account kind and judgment boundaries

Remove the `'person'` fallback from `account()`. Only the identity-only branch creates an unknown row. A kind-less update preserves the kind of an existing row; an ordinary write must not create a row without a kind. If an admitted partial live account event lacks classification and the row may not exist, `SlackIntake.#apply()` ensures the anchor first and then uses the existing partial-update path. A missing kind or a display-only profile never overwrites either unknown or an observed kind.

**Historical exception for human review.** On main, `SlackIntake.#apply()` strips `kind` from a partial member event with no `is_bot`, `is_app_user`, or `profile.bot_id`. If the account is new, `CommonRecords.account()` falls back to `person`. The stored row does not distinguish a defaulted `person` from an observed `person`; the row’s source version does not establish the origin of that field. It is therefore incorrect to assume that all existing `person` rows were classified by Slack.

Mark’s December 18, 2026 review direction explicitly said that existing rows keep their kinds and are treated as observed, and that this issue should not add data-upgrade machinery. This draft follows that direction as an exception to the original brief’s conservative handling of ambiguous historical rows. It leaves existing kinds in use without stamping them as newly verified or adding a data rewrite, cache invalidation, or refresh job. **Residual risk:** a pre-change partial live event may have created a false `person` row that can still supply false human or manager evidence until a normal authorized classification corrects it. The direction was given on the premise that production writes always supplied kind. Human review must confirm that the exception still stands now that the partial-live path is known; the earlier direction is not a separate approval of that newly identified risk. The no-false-human-or-manager test covers new anchors and does not claim to repair historical rows.

Keep the current participant singleton and authorized membership model. Carry `unknown` through Properties and the participant response enum. To avoid changing the existing `participants.kind` CHECK, use one additive unknown marker for new unknown singleton projections, default false, with any required storage filler private to the insert and update paths. Derive the exposed and judged kind from the account graph, never the filler. The marker requires no backfill. Promotion to a known kind on the same UUID uses existing account material and author-change hooks; it does not trigger a special upgrade job or rekey the singleton.

| Judgment entry point | Rule for new unknown anchors |
| --- | --- |
| `Participants.#ensureSingleton`, `#identity`, and `#refresh`; `topology.ts` `graph()`, `reconcileTopology()`, and `nameOf()` | Preserve unknown in the graph and projection, and use a neutral fallback when no display fact is available. Do not take the existing non-person-to-bot shortcut for unknown. `visibleAuthor()`, `visiblePerson()`, `lookupAuthor()`, and participant responses carry the value without relabeling it. |
| `Trust.admits()` and `resolveIdentity()` | Do not admit a known-kind proof for an unknown endpoint. Keep the account separate until the existing proof admits it. Do not change proof criteria for known kinds, allocation, or membership rules. |
| `directoryObservations()`, `Participants.askProfile()`, and `attentionProfile()` | Check person kind at the endpoints for Manager, Report, and Peer. Direct directory fallback and projected or manual manager candidates pass that fence before exposing a manager to judgments. A pointer or saved label alone cannot classify an unknown account. Preserve the native self binding and independent facts such as workspace-based External. |
| `Participants.#score()` and `projectReplyPlace()` | Pass no scored author for an unknown account, but keep its message in the turn sequence. Do not call `importanceRule()` with unknown or give it the person or bot baseline. Computed importance stays pending while an otherwise valid direct choice can stand. |
| `Participants.listVisible()` and `profilePersonError()`; `suggestProfile()`, the service profile writer, and Mac person pickers | Keep the existing positive `person` checks; only widen types where needed. Unknown may appear in a general participant list but not in a person picker or person-only profile action. |
| Attention `contributorKind()` and `evaluateFormal()` predicates `person-direct-message`, `manager-asks`, and `manager-participates` | Carry unknown as no contributor kind at the attention boundary. Keep the explicit person predicate and use only the fenced manager from `askProfile()` or `attentionProfile()`. Unknown does not qualify as automated either. Preserve actual direct mentions and own participation. |
| Conversation grouping `readSide()` and `#pairInput()` | Carry authorized attribution without converting unknown to person or bot. The existing shared-human check still requires `person` on both sides. Leave bot/agent guards positive-only and preserve explicit signals and structural placement. |

Remaining consumers tolerate the enum rather than branching on it: `readAccountWithEvidence`, conversation identity/proof and generated inputs, topic mappings and assignment inputs, and lifecycle capture and actor wiring keep their existing authorization and structural behavior. They must not infer human evidence from the presence of an account or profile. No topic, lifecycle, or thread-placement rule waits for account classification.

#### Place-type guard

Export one Sources rule with a loaded-row decoder and an equivalent SQL predicate. A known type requires a concrete provider type and `reference_only = false`. The guard is not an access check. Apply it in existing lookups; where eligibility is paged, apply it before the limit. No new place lookup or resolution path.

- `place()` keeps `dmPeer` unset until a typed DM observation supplies it. Slack `live/intake.ts` must not recycle the stored placeholder type as event evidence. The writer’s existing exact channel checks outside `place()` already exclude literal `unknown` and do not need edits.
- `conversations/src/units/placement.ts` treats an anchor like missing type: use existing provisional handling for independently admitted content, not a channel run or a DM gap rule. A typed promotion uses the existing place-change hook. An unknown author in a typed place is not a provisional place.
- In `conversations/src/visibility/read-port.ts`, `currentConversationPlace()` can add the scalar guard to the existing unique-key lookup’s `WHERE` clause. It uses columns on the place row already looked up and requires no additional query, join, scan, or read-budget allocation. Retain the same indexed lookup and the 25 ms/503 contract. If verification cannot retain that query plan without new read work, leave the read path unchanged and raise it as an open question for the owner. Existing visibility, proof, grouping, and generation metadata lookups can omit unsupported location metadata without dropping independently permitted text or structural evidence.
- Slack `catch-up/reconciliation.ts` excludes anchors from place enrollment and type-based lane selection. Topics `mappings.ts` and assignment place lookups exclude them from channel options, place targets, and mapping support. In Participants `behavior.ts`, service `profile-suggestions.ts`, and Lifecycle `inputs.ts`, an anchor supplies no channel, DM, or location metadata. Existing access and structural activity remain independent.

#### Enrichment and provenance

Extend the existing Slack directory/profile cycle in `directory.ts`, not its schedule or transport. Reuse validated `users.list`, account events, and existing bot lookup for account classification. Keep the established classification from complete member records; a partial event with no kind evidence, a successful display-only profile, and ID spelling do not assign a kind. `SlackDirectory.#nextAccount()` may select eligible unknown user accounts for bounded display enrichment through `users.profile.get`, even without a selected manager field. Keep manager-field work separately conditional on its existing checks and the person fence. Do not send bot/app targets to the user profile endpoint. Enrich place names and destinations through existing authorized place discovery/access; a place known only by reference may stay unclassified indefinitely.

Use small, validated stamps on existing records or the existing local projection. New observed kinds carry their source connection, observation class, and version. Seeded name and photo each retain their creating account and source observation because they can arrive separately. Each stored destination needs only a single source/observation stamp. Keep narrower permission scope where it applies. Do not create a generic provenance ledger or retain raw profiles. Validate destinations against the existing policy and photos as permitted HTTPS URLs. A pasted profile link is never directory data.

Seed an initial name and photo independently from the account that introduced the participant. A fallback is not a seed. A later profile update or another account does not overwrite a filled default; explicit withdrawal or access loss makes the affected seed unavailable. Keep seeds separate from choices and do not move them through joins or splits. Reuse existing broker pacing, binding and generation checks, access checks, and ordering. Omission preserves existing fields and stamps; failures or stale responses do not clear data or reopen access. A still-current response can fill a previously unobserved field without replacing an ordered fact. Add no provider methods, scopes, independent fetch loop, or per-message fetches.

#### Privacy and verification

Permission to read the containing message permits recording the observed identity, not reading the referenced profile or place. Keep current permission gates when promoting an anchor or using metadata. Use existing job outcomes for diagnostics; do not log native IDs, URLs, profile fields, message content, or tokens.

Prefer writer, mapper/intake, and in-memory consumer tests. Extend existing integration files such as `apps/service/src/sources/source-directory.int.test.ts` only for wiring. Keep fixtures small and use commit/job barriers instead of sleeps. Generate the schema migration with `pnpm nx run @accomplice/store:generate-migrations`; include the SQL, journal, and snapshots. Standard migration assets travel with the store payload and retain static, service integration, and native service coverage without forcing signed packaging on their own. Do not change check selection. Run `pnpm verify` during implementation and report any groups that could not run.

Rejected alternatives: Parallel identity tables break existing anchors. A concrete channel placeholder leaks a type the source did not supply. Synchronous profile reads delay placement, and a second directory loop duplicates pacing, restart, and access logic.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Anchor admitted observations**
  - [ ] **Task: Add identity-only writes and the transactional lookup**
    - **Description**: Add identity-only inputs and the standalone lookup with the existing unique keys and additive schema. Remove the person fallback from `account()`.
    - **Acceptance criteria**:
      - [ ] `keeps the same native account and place IDs distinct across connections` covers both target kinds in two connections.
      - [ ] `reuses one local ID on repeated observation` covers both target kinds, no material churn on replay, and promotion on the same UUID.
      - [ ] Rollback leaves no orphan; a removed place is not restored; a new account anchor is unknown; a kind-less update retains the existing kind; the generated migration contains no data rewrite.
    - **Dependencies**: None
  - [ ] **Task: Anchor Slack observations before message projection**
    - **Description**: Use the lookup at admitted positive connector writes without changing attribution or mention fields.
    - **Acceptance criteria**:
      - [ ] Import and live fixtures observe the author, mentions, and selected places in the message commit while profile reads are held or fail; positive recovery paths reuse the same helper.
      - [ ] `records a first partial live member event without defaulting to person` covers the verified pre-change failure path and checks that a later classified write preserves the UUID.
      - [ ] `keeps a Slack profile link ordinary and does not create a tag` contrasts a profile link with a genuine user mention and checks both identity creation and tag evidence.
    - **Dependencies**: Add identity-only writes and the transactional lookup
  - [ ] **Task: Guard type-dependent place lookups**
    - **Description**: Apply the shared known-place rule at the existing lookup and admission boundaries without changing view reads.
    - **Acceptance criteria**:
      - [ ] `never treats a reference-only place as a channel in placement, reconciliation, or topic mapping` verifies no typed run, enrollment, or mapping even when a separate access row exists.
      - [ ] Authorized promotion enables existing typed paths on the same UUID; `currentConversationPlace()` retains its indexed query plan and existing query count and budget.
    - **Dependencies**: Add identity-only writes and the transactional lookup

- [ ] **Story: Enrich anchors without unsupported judgments**
  - [ ] **Task: Fence judgments that need observed kind**
    - **Description**: Carry unknown through existing attribution and participant contracts. Apply the named judgment-entry fences and retain evidence-independent behavior.
    - **Acceptance criteria**:
      - [ ] `places a Slack reply while its author and mentioned account are unknown and gives no human or manager evidence` asserts same-commit anchors, the existing thread, genuine mention evidence, and no person or manager signal before enrichment.
      - [ ] Unknown cannot satisfy a known-kind proof, person picker, scored reply, human overlap, or automated classification. Confirming kind reuses the current refresh hooks without changing UUIDs or authorship.
    - **Dependencies**: Anchor Slack observations before message projection; Guard type-dependent place lookups
  - [ ] **Task: Enrich and seed through existing source cycles**
    - **Description**: Extend the bounded directory pass and existing place discovery, retain the narrow stamps, and seed name and photo independently from the creating account.
    - **Acceptance criteria**:
      - [ ] A display-only success without a manager-field selection fills permitted values but does not infer kind. Authorized classification records its origin on the same UUID.
      - [ ] A late photo can fill its seed without changing the name. A superseded or failed response does not clear fields, another account does not replace a seed, and access loss makes the affected seed unavailable.
    - **Dependencies**: Add identity-only writes and the transactional lookup

- [ ] **Story: Verify and document the identity contract**
  - [ ] **Task: Verify the slice and document the lookup**
    - **Description**: Extend existing tests where wiring requires it. Update the code map and participants wiki and add the agent provenance decision note with the confirmed historical treatment.
    - **Acceptance criteria**:
      - [ ] Generated migrations apply with existing IDs, kinds, and message tables intact. Expected verification groups remain selected and results or blockers are recorded.
      - [ ] The #145 handoff documents the standalone lookup, the stable UUID, and the separate source selection evidence required by #140.
    - **Dependencies**: Fence judgments that need observed kind; Enrich and seed through existing source cycles
