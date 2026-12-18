---
created: 2026-12-18
last_updated: 2026-12-18
status: draft
issue: 141
specced_by: autocatalyst
---
# Enhancement: Anchor authors, mentions and places to source identities

## Parent feature

[Participants: identity, relationships, and importance](feature-participants.md) gives source accounts stable identities and derives participant judgments from permitted evidence. This enhancement changes when those identities become available and what they prove before the source supplies a profile. It uses the existing writer shared by [Slack history import](feature-slack-history-backfill.md) and [Slack live intake](feature-slack-live-intake-and-gap-recovery.md).

## What

Accomplice records the source identity of an author, selected account, or selected place as soon as it observes it. A reply can join its thread in an admitted place even if the author’s profile is missing. Until the source supplies evidence of the account’s kind, Accomplice does not treat it as a person, a bot, or a manager. A profile link remains a link, not a tag.

## Why

A failed profile lookup should not delay a conversation or turn an assumption into evidence. The same native identifier can name different accounts or places in different workspaces. Keeping the exact source identity lets later enrichment fill in missing details without changing who wrote a message or what its author selected.

## User stories

- Priya can find a reply in its thread even when Slack has not returned a profile for the author.
- Priya can rely on human and manager rules to wait for evidence rather than treating an unclassified account as a person.
- Curtis can keep authors and selections in two workspaces distinct even when the workspaces use the same identifier.
- Curtis can distinguish an account the sender tagged from a profile link the sender pasted.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

No interface, navigation, or rendering changes. The backend keeps identity, attribution, selections, and display facts separate. Missing account display facts do not block placement. The existing [content contract](../concepts/content.md#when-a-name-is-missing) governs fallbacks; reference resolution, label rendering, and view reads remain #149. This slice records source-seeded name and photo defaults with their support but adds no editing controls.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/sources/src/records/{tables,types,writer}.ts` — extend account and place records with provenance and identity-only inputs. Limit edits in `writer.ts` to `account()`, `place()`, and their inputs and private helpers. Export the public transaction-scoped lookup and shared place-type guards from the Sources records package, outside `writer.ts`.
- `packages/source-slack/src/map/`, `backfill.ts`, `live/intake.ts`, `catch-up/{recovery,reconciliation}.ts`, and `originals.ts` — anchor positive observations without changing message shapes or admission rules. `directory.ts` and `read.ts` extend the existing cycle and response validation for enrichment.
- `packages/participants/src/{projector,relationships,behavior,importance,topology,trust,joins,schema}.ts` and participant schema modules — project unknown, seed defaults, and fence judgments that require a known kind. `packages/contract/src/participants/` admits `unknown` in the existing participant kind enum; no new route or response field.
- `packages/conversations/src/{units,identity,visibility,grouping,guards,judge,generated}/`, `packages/topics/src/{mappings.ts,assignment/}`, `packages/lifecycle/src/`, `packages/attention/src/{signals,policy,asks}/`, and `apps/service/src/{database-worker,profile-suggestions,profile-writer}.ts` — apply the consumer rules below. Keep changes to type handling, evidence admission, and invalidation; leave independent behavior alone.
- `packages/store/migrations/` — generate additive schema changes and include the SQL, journal, and snapshots. `context-agent/wiki/{code-map,participants}.md` and `context-agent/decisions/account-kind-provenance.md` document the provenance rule, place-type guard, and #145 handoff.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and dependencies

Follow [Participants](../concepts/participants.md), [Sources](../concepts/sources.md), [Content](../concepts/content.md), [ADR-018](../adrs/adr-018-account-references.md), and the [Markdown reference policy](../../context-agent/decisions/markdown-reference-and-destination-policy.md). #141 needs no earlier issue. It supplies the stable identity lookup to #145 and leaves per-reader membership to #170. #140 owns trusted-reference construction. Do not add translation (#145), alter `writer.message()`, `source_messages`, or message revision ordering (#147), redesign view reads or resolve references (#149), add manual joins or splits, or add personal editing. In `topology.ts` and `joins.ts`, change only what unknown requires. If implementation needs any excluded change, stop and ask rather than extending this slice.

#### Identity on the write path

1. Keep `source_accounts.id` and `source_places.id` as the local UUIDs. Use the existing `(source_id, identifier)` key in each table; `source_id` is the Accomplice connection ID, not a workspace name or global native ID. Never mint a second identity for an existing key, including a removed or inaccessible row. Do not add a second identity table, change existing UUIDs, or use a participant ID as the target.
2. Export `ensureSourceIdentity(records, tx, target, key, now, viewer): string` as a function from Sources records, outside `writer.ts`. `target` is `account` or `place`; `key` is a validated `RecordIdentity` for the admitted connector write’s connection. The helper only dispatches to the identity-only input of `records.account()` or `records.place()` and returns the existing or newly inserted row’s UUID. The writer is named `CommonRecords` in this checkout; do not add a public method to it. The two methods own the indexed lookup and insert. An existing row returns without a write, change event, access change, or ordering advance. There is no provider I/O. Failure rolls back with the observation. The UUID identifies the target; it does not establish access or prove a selection. #145 can supply it to #140’s `createTrustedReference` only with genuine source reference evidence.
3. Ensure identities inside the admitted connector transaction before writing the mapped observation, so same-transaction consumers can find them. Cover historical pages and replies, live delivery including edits, positive gap recovery and reconciliation, exact-original recovery, and structural-only writes with an admitted author or place. Use the mapped author for attribution, `markup.mentions` entries of kind `user` for selected accounts, and entries of kind `channel` for selected places. Deduplicate within a batch by target and key. Keep user groups and broadcasts on their existing path. Do not derive targets or mentions from free text, display names, profile URLs, or imported internal-looking addresses. Do not mine deletions or negative reconciliation results for new reference targets. Only the existing message writer decides which attribution and mention fields survive a replay; ensuring a target never creates tag evidence.
4. An identity-only account is `unknown` with no profile facts. An identity-only place has no known type, peer, name, destination, or access. Store literal `unknown` in the existing non-null TEXT `source_places.type` column rather than a fake `channel`. Extend the stored type, not the set of provider types that can establish place metadata. Use an additive `reference_only` marker, default false for existing rows, to distinguish an anchor from an ordered place observation. The insert publishes no metadata and grants no access. Existing authorized Slack discovery or a positive typed place observation sets the real type and clears the marker on the same UUID. A reference does not enroll its target for history or admit messages from it.

Identity-only insertion does not establish a provider version. The first authorized metadata write can promote the anchor in place, even if it uses a snapshot. Do not send a placeholder version through the ordinary comparator as though it were a provider observation: an immutable version compares equal to both snapshots and revisions. Once an ordered observation exists, retain the current comparator, removal precedence, and access fences. A deletion may tombstone an existing anchor without supplying a type; later enrichment cannot resurrect it. Neither an access event by itself nor a retry establishes the type of a reference-only row.

#### Place-type consumer audit

Define one Sources rule for known place type, exposed as a decoder for loaded rows and an equivalent SQL predicate for queries. A row supplies a type only when it is not `reference_only` and has an admitted concrete type. Otherwise the decoder returns no type. Use the predicate before selection limits or paging when eligibility requires known metadata. Keep connection, removal, and access checks separate: a valid type is not a permission grant, and an access row does not prove a valid type. Tests must cover a reference-only row even when a separate access row exists.

| Consumer | Treatment of a reference-only place |
| --- | --- |
| `sources/src/records/writer.ts` and Slack `live/intake.ts` | `place()` keeps `dmPeer` null until a typed DM observation supplies it. Live place-state handling never feeds a placeholder type back into the writer as evidence; use an independently validated source type or leave it unknown. The existing reply-collection code’s exact channel/private-channel checks cannot match literal `unknown`; it keeps the existing missing-type branch without edits. |
| `conversations/src/units/placement.ts` and its place-change hook | Treat missing metadata as no place kind and retain existing provisional handling for any independently admitted content. Do not create channel runs or select DM/channel gap rules from an anchor. An authorized promotion uses the existing place-change hook to reconsider placement; an unknown author in an already typed, admitted place does not take the provisional path. |
| `conversations/src/visibility/read-port.ts`, `visibility/properties.ts`, `identity/proof.ts`, `grouping/{inputs,writer}.ts`, and `generated/{recipe,jobs}.ts` | Use the guard when admitting existing source-place metadata, type, or metadata proof. `currentConversationPlace` does not return an anchor as a typed place; grouping and generation omit unsupported location claims while retaining independently permitted text and structural evidence. Apply the guard in existing lookups and joins only; no additional queries, resolver, view shape, or read-budget changes. |
| `source-slack/src/catch-up/reconciliation.ts` | The eligible-place query excludes anchors before paging. An anchor is not an ordinary channel candidate or a preferred DM; it cannot start or advance a place lane. Authorized metadata promotion makes the same ID eligible subject to existing access and scheduler checks. |
| `topics/src/mappings.ts` and `assignment/record-impact.ts` | Exclude anchors from channel options, direct place targets, and mapping support. A selected place or UUID alone cannot assign a topic or supply its label. Existing mappings with authorized typed targets behave as before. |
| `participants/src/behavior.ts`, participant place-change projection, `apps/service/src/profile-suggestions.ts`, and `lifecycle/src/inputs.ts` | Do not count an anchor as channel or DM evidence in reply eligibility or profile suggestions, or as a location metadata input in lifecycle. Keep independently authorized lifecycle activity and structural access support. A metadata promotion can trigger existing recomputation; existence alone is not new activity. |

#### Provenance, upgrades, and enrichment

- Add explicit `unknown` to the source-account record kind. Require new known kinds to carry a normalized origin and source observation version. Store per-field provenance for account kind, name, photo and destination and for place name and destination on existing records, using additive, validated metadata columns. Include the asserting connection, observation class, version, and any narrower permission scope. Do not keep raw profile bodies. An anchor records existence, not a kind assertion. Distinguish omitted fields, explicit supported clears, and failed or unavailable lookups. Omission preserves both the previous value and its provenance. Identical observations do not churn material versions or judgments.
- On upgrade, an unstamped `person` is effectively `unknown`. The row cannot tell whether `person` came from Slack or the former default; the latest row version does not establish the origin of a retained field. Existing `bot` and `app` values could not come from that default; retain them with an explicit legacy classification origin without claiming a specific response or time. Preserve UUIDs, keys, source versions, messages, and user choices. Legacy display data does not become a provenance-backed seed merely because it is stored. Use one effective-kind rule, including in query predicates, so an unstamped `person` never qualifies before refresh.
- Keep the existing participant singleton and authorized membership model. Use `unknown` in participant properties and the participant wire enum, with a neutral fallback. The current SQLite `participants.kind` check accepts only `person`, `bot`, and `agent`; use an additive unknown marker if needed to preserve that constraint and table in place. Any compatibility value is inert while marked unknown. Use the effective graph kind at admission and projection boundaries. Do not rebuild the participant table or recalculate an ID solely because kind changes.
- On upgrade, use existing projection recovery and invalidation to withdraw stale kind-dependent support and queue bounded refreshes, including relationships, computed importance, grouping, and attention. Do not serve a stored human or manager claim while waiting for refresh: enforce effective kind when admitting proof and invalidate affected cached support before it can be reused. Preserve independent evidence and direct choices; a temporarily ineligible manager choice remains saved. Do not force a new history import or full provider scan. On a real kind change, including legacy unknown becoming confirmed person, use the existing account material and author-change hooks even if the raw kind text stays the same.
- Extend the current Slack directory/profile cycle, not its schedule or transport. Reuse `users.list`, account events, and existing bot lookup when they return authorized metadata. A bot or app marker is positive evidence; ID spelling, profile existence, and absent flags in a partial response are not human evidence. Require explicit classification in a validated source response. The bounded `users.profile.get` pass can fill missing names, photos, or validated destinations for eligible accounts even if no manager field was selected; keep the manager-field path separately conditional. Do not send bot/app IDs to the user profile endpoint or guess kind from a display-only read. Keep place enrichment on existing authorized discovery and access paths. An inaccessible referenced place can stay unknown indefinitely.
- Validate destinations against the existing destination policy and photos as permitted HTTPS URLs. Store only destinations established by the source or its verified connection mapping, never by a pasted link. Reuse broker pacing, binding and generation checks, access checks, and observation ordering. A successful current enrichment can fill a previously unobserved field without replacing any ordered fact; if the row changed after dispatch, discard or replan in the same cycle. Older or failed responses cannot overwrite populated fields, clear by omission, change record order, or publish after access loss. Add no scopes, provider methods, per-message fetches, or preview fetches in the write path.
- Seed the local reader’s initial name and photo independently from the exact account that introduced the participant. Retain the creating account and the permitted value’s provenance with each seed, even when it arrives later. A fallback is not a seed. A later profile update or another account does not overwrite a filled default. Explicit withdrawal or access loss makes the affected source seed unavailable; an old seed is never a grant. Store the seeds on the existing local projection with additive metadata, separate from choices. Do not guess a creator for a historical multi-account participant or move defaults across joins or splits in this slice.

#### Account-kind consumer audit

| Consumer | Treatment of unknown |
| --- | --- |
| Source record schemas, `readAccountWithEvidence`, Slack `mapMember`/`mapBot`, live account updates, and `SlackDirectory` | Decode effective kind consistently. Account existence and permitted profile enrichment can proceed; the person-only manager scan must not use an unstamped legacy person. Accept kind only with source evidence. |
| Participant singleton, visible author/person lookup, Properties kind, and participant API/picker | Keep an authorized singleton and attribution with `unknown` and a neutral fallback. Do not treat the catch-all case as a bot or agent. Person pickers exclude it; service and Mac filters tolerate the new enum. Native self binding is independent of kind. |
| `trust.ts`, `joins.ts`, and `topology.ts` | Unknown cannot satisfy a known-kind trust entry, email person predicate, relay/kind classification, or positive join requiring known kind. Keep accounts separate when kind-dependent proof cannot be admitted. Independently admitted typed assertions keep existing behavior. Re-evaluate when evidence changes, without changing precedence, history, allocation, or per-reader membership rules. |
| `relationships.ts`, profile suggestions/writes, and projector’s `askProfile`/effective profile | Require proven eligible persons for Manager, Report, and Peer at all relevant endpoints, including the connected account and referenced manager. Neither a directory pointer alone nor a stale cached or saved selection supplies current manager evidence for an unknown account. Preserve choices and independent facts such as verified-workspace External. |
| `behavior.ts` and `importance.ts` | Do not count unknown as a human reply sample or give it a person or bot starting score. Leave kind-dependent computed importance pending, withdraw unsupported reasons, and keep any otherwise valid direct importance choice. Recompute through existing dirty-author/place hooks. |
| Conversation placement, `identity/proof.ts`, and authorized visibility attribution | Place replies from admitted place and parent structure, not author kind. Native authorship and permitted account material can support attribution without proving a person. A stable ID alone is not same-person proof. |
| Conversation grouping (`grouping/inputs.ts`, `grouping/writer.ts`, `guards/`, judge/evaluation) and generated recipes | Keep authorized text and attribution. No shared-human or person-dependent similarity signal from unknown, and no automated-start classification without bot/agent evidence. Continue independent structural or explicit signals and kind-independent recurrence. Omit the kind claim or mark it unknown in model input. Recheck affected proof and recipes via existing author and material hooks. |
| Topics mapping, `visiblePerson`, and assignment rows/vectors | Keep mappings supported by authorized place, group, or explicit facts. A topic can use permitted attribution as context without treating it as a human owner or member. Do not infer membership from kind, a mention, or a name. |
| Lifecycle `inputs.ts`, outcome/fidelity, and service actor wiring | Keep eligible messages, activity, and permitted actor identity. Do not infer human action or drop activity for lack of kind. Map unknown to no contributor kind at the attention handoff. |
| Attention asks, signal assembly, and formal policy | Keep authorized text, own participation, and genuine direct mentions eligible. No person-DM rule, manager ask or participation, automated requester, or all-automated notification from unknown. Manager predicates require current proven manager support, not an ID match to a stale profile. A link-only message never creates `mentionedViewer`. |

#### Privacy, operations, and verification

Access to a containing message permits recording the observed native identity, not access to the referenced profile or place. Keep source, viewer, place, account, and binding checks for enrichment and downstream support. Do not add logs containing native IDs, URLs, profile fields, message content, or tokens. Use existing job outcomes and commit signals to diagnose restricted, failed, or superseded reads.

Prefer `records/writer.test.ts`, existing Slack mapper/intake tests, and in-memory consumer suites. Add integration coverage only for wiring that needs it, by extending existing files such as `apps/service/src/sources/source-directory.int.test.ts`. Use small synthetic fixtures, controlled broker replies, and commit/job barriers. The fixed 25 ms view read budget and 503 behavior do not change. Generate migrations with `pnpm nx run @accomplice/store:generate-migrations` and exercise fresh and upgraded databases. Standard SQL, journal, and snapshot assets travel with the store payload; migration changes keep static, service integration, and native service coverage selected. Standard migration assets alone do not force signed packaging. Leave native and packaging selection rules intact. Run `pnpm verify` during implementation and report any group that could not run.

Rejected alternatives: Replacing identity tables breaks existing anchors. Keeping legacy human claims guesses at missing evidence. A concrete channel filler invites downstream inference from a placeholder. Inline profile lookup makes thread placement depend on provider latency; a second directory loop duplicates pacing, restart, and access logic.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Anchor admitted observations**
  - [ ] **Task: Extend source records and the transactional identity lookup**
    - **Description**: Add identity-only inputs, effective kind, place-type guards, and per-field provenance. Export a standalone lookup that delegates only to `account()` or `place()`.
    - **Acceptance criteria**:
      - [ ] `keeps the same native account and place IDs distinct across connections` covers both target kinds and two connections.
      - [ ] `reuses one local ID on repeated observation` covers both kinds, confirms no material churn, and confirms later enrichment returns the same UUID.
      - [ ] Rollback leaves no orphan; a removed place is not restored; an unstamped legacy `person` decodes as unknown and retains its UUID; a place anchor decodes to no known type or peer.
    - **Dependencies**: None
  - [ ] **Task: Anchor Slack observations before message projection**
    - **Description**: Call the standalone lookup at positive connector write boundaries. Keep native author and mention data unchanged, and never use ordinary links as selections.
    - **Acceptance criteria**:
      - [ ] Import and live fixtures see account and selected place rows in the message commit while profile replies are held or fail.
      - [ ] `keeps a Slack profile link ordinary and does not create a tag` contrasts a profile link with a real user mention and checks both identity creation and tag evidence.
      - [ ] Positive recovery and original-fetch paths use the same lookup; unauthorized delivery and negative message observations do not introduce reference targets.
    - **Dependencies**: Extend source records and the transactional identity lookup
  - [ ] **Task: Exclude place anchors from type-dependent consumers**
    - **Description**: Apply the shared place-type rule at the audited reads and admission boundaries. Leave existing untyped or structural paths intact.
    - **Acceptance criteria**:
      - [ ] `never treats a reference-only place as a channel in placement, reconciliation, or topic mapping` asserts no channel run or typed gap behavior, no reconciliation enrollment, and no channel option or direct mapping. Include a separate access row to show the type guard, not just lack of access, prevents admission.
      - [ ] Authorized promotion with a concrete type enables the existing typed paths on the same UUID. Untyped rows contribute no DM peer, location metadata, or channel proof before promotion.
    - **Dependencies**: Extend source records and the transactional identity lookup; Anchor Slack observations before message projection

- [ ] **Story: Keep identity separate from kind and display evidence**
  - [ ] **Task: Enrich and seed through the existing source cycles**
    - **Description**: Map supported Slack kind and display facts, extend the bounded profile pass, and seed the creating account’s permitted name and photo independently.
    - **Acceptance criteria**:
      - [ ] Missing manager-field selection does not prevent eligible display enrichment, and a display-only success does not establish human kind.
      - [ ] Failed, omitted, late, and revoked responses cannot publish unsupported data; permitted responses fill missing facts on the same UUID with per-field provenance.
      - [ ] A late permitted photo can fill its seed without changing the name; an alternate account or later update cannot replace an existing seed; access loss makes the seed unavailable without changing identity.
    - **Dependencies**: Extend source records and the transactional identity lookup
  - [ ] **Task: Project unknown without human or manager claims**
    - **Description**: Apply the participant, trust, relationships, profile, and importance rules in the account-kind audit, including effective kind at startup and proof admission.
    - **Acceptance criteria**:
      - [ ] Authorized unknowns have a singleton and neutral kind. They do not qualify for person pickers, known-kind join proofs, human scores, or manager support.
      - [ ] A legacy fixture cannot reuse previously derived human or manager support while refresh is pending. A subsequent authorized kind assertion recomputes eligible judgments without rekeying.
    - **Dependencies**: Extend source records and the transactional identity lookup
  - [ ] **Task: Keep conversation and other consumers working without account kind**
    - **Description**: Apply the account-kind audit to placement, proof, grouping, generated inputs, topics, lifecycle, and attention. Preserve independent evidence and use existing invalidation hooks.
    - **Acceptance criteria**:
      - [ ] `places a Slack reply while its author and mentioned account are unknown and gives no human or manager evidence` asserts same-commit anchors, placement in the existing thread, a genuine selection, and no person or manager signal before enrichment.
      - [ ] Unknown supplies no shared-human or automated grouping evidence. Explicit structure, permitted topic mapping, and lifecycle activity still work. Confirmed kind triggers a recheck without changing historical attribution.
    - **Dependencies**: Anchor Slack observations before message projection; Exclude place anchors from type-dependent consumers; Project unknown without human or manager claims

- [ ] **Story: Verify the slice and document the identity contract**
  - [ ] **Task: Verify the upgrade and document the lookup**
    - **Description**: Fill any remaining wiring coverage in existing test files. Document the standalone write-transaction lookup, effective kind and type guards, and provenance rule in the code map, participants wiki, and agent decision note.
    - **Acceptance criteria**:
      - [ ] Generated migrations apply to fresh and pre-enhancement fixtures without rewriting IDs or message tables. Verification selects the expected groups, and `pnpm verify` results or blockers are recorded.
      - [ ] The #145 documentation shows how to use the local UUID and separate source selection evidence with #140. It states that the lookup grants neither access nor trust.
    - **Dependencies**: Enrich and seed through the existing source cycles; Keep conversation and other consumers working without account kind
