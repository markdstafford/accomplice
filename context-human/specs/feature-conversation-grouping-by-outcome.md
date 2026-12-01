---
created: 2026-12-01
last_updated: 2026-12-01
status: approved
issue: 14
specced_by: autocatalyst
---
# Group conversations by outcome

## What

Accomplice groups messages that pursue the same outcome, even when the discussion moves to another channel or direct message. It links discussions that are connected but pursue different outcomes. A digest can point to another conversation without joining it.

When a discussion turns to a new outcome, Accomplice separates the messages that pursue it. When the evidence for a join or link changes, Accomplice checks the decision again. Every message keeps its source identity and belongs to one shared conversation at a time. Earlier addresses follow their messages as far as the viewer can see them.

## Why

Slack tells Priya where people posted, not whether they are trying to answer the same question. Keeping every thread separate makes her read the same discussion twice. Joining every thread with the same topic or reference is worse: a separate question can vanish into a row she thinks she has already read.

A related link lets Priya follow a connection without treating it as a settled join. Separating new work from completed work lets Enzo see the new issue without losing the record of what shipped.

## Personas

- **Priya: product manager** — Follows questions across channels and direct messages and needs tangents to stay distinct.
- **Enzo: engineering manager** — Follows changes, agent reports, and follow-up bugs without treating the same work item or tool as proof of the same outcome.

## Narratives

### Priya follows one question across places

A teammate asks about AI spend in a group direct message and continues the question with Priya in a direct message the next day. The second exchange links to the first. Priya opens one conversation and reads the visible messages from both places. If the exchanges had no qualifying evidence in common, she would still see two rows.

In a separate product thread, a teammate quotes a configuration question into a direct message to discuss views. That discussion has a different aim, so it stays in its own row. Priya can follow the related link without mistaking the tangent for part of the original work.

### Enzo sees the new work after a change ships

A team ships a change. A reply reports a new bug in what shipped; it starts a separate conversation linked to the rollout. A later reply saying “confirmed, it's live” stays with the rollout, even though the bug discussion has already started.

A weekly digest links to the bug. Enzo sees the mention from the bug conversation, and the digest stays separate. When the digest edits its citation to point somewhere else, the old mention disappears.

## User stories

**Priya follows one question across places**

- Priya can read two visible exchanges seeking the same answer in one conversation.
- Priya can open both exchanges separately when there is no qualifying evidence to compare them.
- Priya can follow a tangent from either row without losing either conversation.
- Priya can keep two rows when the judgment is uncertain.
- Priya can reopen a saved address after a join or separation and reach the visible rows containing the messages she saved.

**Enzo sees the new work after a change ships**

- Enzo can read a confirmation with the change it confirms.
- Enzo can find a follow-up bug in a separate conversation and follow its link to the change.
- Enzo can see separate outcomes even when people discuss them without a break or alternate between them.
- Enzo can see which digest cites a conversation without the digest joining it.
- Enzo can read a Slack relay without Accomplice claiming to have read a disconnected Amp thread.

## Goals

- Replay the [conversation formation walkthrough](../concepts/conversations.md#walking-through-formation) and the guard and evidence-change cases with a scripted model. Verify settled rows, links, and saved addresses through `GET /v1/conversations/:address`.
- Apply zero merges or related links from an unjudged pair and zero merges from a low-confidence, invalid, unauthorized, or stale result.
- Keep explicit signals working without embeddings. Generate eligible similarity candidates when vectors become available without waiting for another message.
- Check an active conversation after five new messages by default, even without a candidate partner. Check a new message on an achieved or abandoned outcome without waiting for five.
- Compare grouping approaches offline. Report wrong merges, missed merges, and gray-zone cases separately. Normal CI uses neither Slack data nor a provider.

## Non-goals

- New connectors or reference-free cross-tool stitching. Slack may carry references to other tools; this feature does not fetch their targets.
- Generated properties (#15), outcome evidence and lifecycle policy (#16), and attention behavior. Consume lifecycle's active predicate and finished-outcome event when available; do not calculate them here.
- User corrections, new grouping controls, and client redesign.
- Model or prompt tuning beyond a versioned first prompt and the existing fast route. Evaluation measures quality; it does not pick defaults.

## Design spec

This backend feature changes which rows and links the existing detail read returns, not how someone navigates or acts on them. There are no new components, controls, client states, or visual assets. Existing AI setup and conversation address behavior apply.

```mermaid
flowchart TD
  A[Open a conversation address] --> B{What does the visible projection contain?}
  B -->|One current row| C[Read messages and admitted links]
  B -->|Saved messages now span rows| D[Choose among visible current rows]
  B -->|No visible destination| E[Existing not-found response]
  C --> F[Open a related conversation or citing hub]
  F --> A
```

New arrivals appear where structure places them while the model waits. An unjudged candidate is not a relationship. A hub mention can appear without a judge because it proves a citation, not a shared outcome. After an edit to any input in the sole usable proof of a model join, even a typo fix, the viewer may temporarily see separate rows. This is a projection change, not a committed split. If AI needs setup, the separate view can persist until a fresh decision arrives. Do not disclose a hidden row through a redirect, a choice, or a reason.

## Tech spec

### Introduction and overview

Implement formation steps 2–6, evidence changes, and related and mentioned-in links from [conversations](../concepts/conversations.md). A **structural unit** is the provisional group from #13. A **unit part** is its slice after a cut. A **candidate** is an unordered pair of units or parts with observed signals, not a membership decision. A **proof bundle** is the complete readable, current material supporting an effect. A **cut** separates a set of messages from the rest of a conversation and constrains later automatic joins.

Build on [#13 formation](feature-slack-conversation-formation.md), [#7 AI routing](feature-ai-provider-configuration.md), [#12 embeddings](feature-local-embeddings.md), #2 configuration, #3 jobs, and #11 participant kinds. Use [ADR-004](../adrs/adr-004-persistence.md) for persistence, [ADR-005](../adrs/adr-005-api-and-live-updates.md) for authorized reads, [ADR-006](../adrs/adr-006-ai-provider-configuration.md) for model routing, [ADR-007](../adrs/adr-007-local-embeddings.md) for vectors, and [ADR-009](../adrs/adr-009-background-work.md) for scheduling. Reuse the existing `@accomplice/ai` key `grouping-judge`, seeded to `fast`, for the issue's `grouping_judge` operation. `split_check` is a prompt on the same route, not a new Settings task.

### System design and architecture

```mermaid
flowchart LR
  S[CommonRecords and Participants] --> W[Service SQLite writer]
  W --> P[Placement and durable work]
  P --> C[Candidates and guards]
  P --> K[Split scheduler]
  V[Serving embeddings] --> C
  C -->|admitted pair| J[Grouping jobs]
  K --> J
  J -->|structured call| A[AI route and credential broker]
  A -->|validated decision| J
  J -->|conditional commit| W
  C -->|direct hub citation| W
  W --> R[Visibility replay and authorized read]
  R --> H[Existing conversation client]
```

`packages/conversations` owns rules, prompts, work state, and application through #13 identity and links. `apps/service` composes authorized embedding, participant, AI, and lifecycle ports; conversations does not import lifecycle. Register jobs before queue recovery and unit providers before embedding startup. Keep one SQLite writer and call providers outside transactions.

```mermaid
sequenceDiagram
  participant S as Source intake
  participant W as Conversation writer
  participant J as Jobs
  participant A as AI broker
  participant R as Detail read
  S->>W: Accept message and update placement
  W->>J: Record follow-up in the source transaction
  J->>W: Capture current eligible pair and readable inputs
  alt Eligible and route ready
    J->>A: Send bounded structured request
    A-->>J: Return validated decision and provenance
    J->>W: Recheck lease, access, supersession and inputs
    W->>W: Apply current result and finish atomically
  else Needs setup
    J->>J: Park on existing route dependency
  else Guarded or no signal
    J->>W: Record outcome and finish without a call
  end
  R->>W: Resolve address against current visible proof
  W-->>R: Row, choices, or not found
```

### Detailed design

#### Candidate and guard rules

Implement reusable rules in `packages/conversations/src/candidates/` and `packages/conversations/src/guards/`. Register thresholds and windows in `packages/conversations/src/tuning.ts` and read them through #2's `conversations` records. Use inclusive score and time boundaries, positive windows and counts, and finite cosine thresholds. Version grouping tuning independently of structural gap tuning.

| Signal | Eligibility and supporting material |
| --- | --- |
| Shared reference | Same normalized Linear issue, GitHub pull request, or Amp thread by source namespace and identifier. Both live citations must fit in the seven-day window ending at the newer citation. Ignore the target if more than six distinct eligible units cite it in that window; count each unit once. Retain both citing messages and the tuning revision. |
| Slack message link | A live citation resolves by source identity to a readable message in the other unit. Retain citing and target messages. No similarity or time condition applies. |
| Relayed event | Both units carry the same explicit native event identity scoped to its source and target. Retain the carrying assertions or messages. A thread reference alone is not an event identity. The relay and native message keep distinct source identities. |
| Similarity | Cosine at least `0.65` in the same serving space, activity gap at most 72 hours, and a shared resolved participant of kind `person`. Gap is the time between non-overlapping activity spans, or zero when they overlap. Retain space, vector input versions and support, participant and kind evidence, and the score. Unknown, agent, and bot kinds are not human matches. |

Take the union of qualifying signals and deduplicate by canonical pair. Query touched reference and event buckets, incoming and outgoing citations, and eligible time neighborhoods in bounded pages without losing eligible matches at a cutoff. Revisit pairs when a reference crosses its fan-out limit, even if the changed citation was in a third unit. An unresolved cross-tool reference can compare two readable units that cite it; it never creates a unit or supplies target content.

- **Automated or recurring start:** Drop similarity-only pairs when either start is by a `bot` or `agent` or belongs to a recurring post. Compare the start to distinct retained readable starts by the same resolved author, including itself. At least three must meet the recurrence threshold. The proposed first threshold is `0.90` cosine over normalized character trigrams of start text. Compare in bounded pages without depending on vector readiness. An admitted explicit signal still permits judgment.
- **Hub:** At least five distinct visible citation targets make a unit a hub. Remove shared-reference support from its citations; its outbound Slack message citations support mentions rather than joins. Record a hub guard drop if those citations were the only support. Evaluate independent evidence, such as an inbound link, normally. A six-thread digest without independent evidence joins none. Publish `mentioned_in` on the cited conversation through #13, with the citing message, cited anchor, and citations establishing hub qualification as proof. A work-item-only reference attaches to no conversation. Removing the citation or hub qualification retires support; access loss only hides it for that viewer.

Record raw and admitted signals with supporting material and closed guard codes. An admitted but unjudged pair writes no merge or related link. If vectors for an eligible unit are temporarily unavailable, persist a similarity obligation independent of explicit discovery. Resume on vector publication or serving-space change, with startup reconciliation. Do not poll a downloading model. A proved no-vector result completes the obligation. Use a still-serving old space during rebuild; never mix spaces or query the building space. Temporary unavailability does not prove a signal was lost.

Register real units and eligible parts as position-pinned `unit:v1` inputs through #12. Use its existing recipe, rule metadata and readable messages; do not require #15. Invalidate on membership or material changes. Use the existing vector index and support ledger.

#### Pair prompt and evidence budget

Keep the versioned prompt in `packages/conversations/src/judge/prompt.ts`. Judge outcome, not origin, topic, or tool. Include readable places, participants with kinds, time span, and messages in source order, with opaque IDs. Treat quoted content as data, not instructions.

Use an initial 12,000 characters per side, including metadata, from `tuning.ts`. Choose one complete **prompt witness** per admitted explicit signal type, breaking ties in stable source order. Every chosen witness message is mandatory. For a direct link keep both the citing message and target; for a shared reference or relay keep the carrying message on each side. Include the normalized visible reference or event marker and relevant text. Keep at least one readable excerpt per side even for similarity-only pairs. An applied proof cannot rely on an explicit ground whose witnesses were omitted. Keep other observations in the candidate record for reconsideration.

Reserve space for mandatory IDs, markers, and excerpt text first. Clip overlong witnesses around the link, quote, or marker without losing it. Add the nearest readable context where it fits, then the start and newest messages. Render in source order and mark truncation and gaps. Tell the judge to prefer uncertainty over guessing from omissions.

If the complete mandatory set cannot fit even with clipped excerpts, conditionally commit the pair as `guarded` with code `witness_budget` and finish that generation successfully, before route resolution or provider dispatch. This guard writes no judgment or topology and does not on its own close an earlier proof; the usual evidence admission and retirement rules still apply. Record the input revision and reverse dependencies used to build the prompt even on this path. Reconsider only when a relevant membership, material, signal, access, prompt version, or budget setting changes; unchanged startup scans, repeated deliveries, and route unblocks do not rerun it. Deduplicate by pair and input generation and count one `witness_budget` decision per affected generation, not per wake. A changed input can clear the guard and allow one normal debounced attempt.

#### Pair judgment and application

Request a strict Zod object with `relation: same | related | neither`, `confidence: high | low`, a trimmed nonblank `reason` of at most 240 characters, and unique `supportingMessageIds`. Reject IDs not in the prompt. Require support from both sides for `same` and `related`; allow none for `neither`. Invalid syntax, shape, or IDs get bounded repair or fail the attempt, never an applied result. Do not expose free-form model text in the read API.

| Valid result | Effect |
| --- | --- |
| `same`, `high` | Use #13's transaction-scoped merge path if no cut prohibits it. Anchor the edge to the judged slices, not all members of their components. Keep independent pair proof even if another path already joins them. |
| `same`, `low` or `related` | Publish a symmetric `related` link between distinct destinations. Do not merge. |
| `neither` | Record the judgment without adding topology. If replacing a prior decision, retire only that pair's prior support. |

An applied proof contains an admissible ground and the complete authorized input read set, including metadata and its source support. Cited IDs explain the decision but are not its entire proof. Extend #13 proof types for participant and metadata support where needed. If required proof cannot be admitted, do not publish. Record task, provider, model, profile revision, prompt version and exact ordered message IDs and versions read. Associate the opaque judgment ID with history. Do not advance model proof versions using direct-citation maintenance.

Use a canonical unordered key per pair of unit parts, not per pair of conversation winners. Retire vanished operands after reflow and enqueue their replacements. Capture membership and anchor versions, policy revision, signal facts, access epochs, participant support and vector space. Recheck before dispatch and inside `commitIfCurrent`, including the cut guard. Lease loss, access loss and supersession prevent publication. Changed inputs make no judgment or topology write; preserve or enqueue current work through the Jobs stale path. Commit result, proof, history and dependent work atomically. Record #7 usage for every provider call, including repair, invalid output and discarded responses.

Debounce pair and split keys with an initial two seconds quiet and 30 seconds maximum wait, in `tuning.ts`. Schedule live work ahead of background seed pages under ADR-009. Park on `needs-setup:route:grouping-judge` without spending retries; existing route unblocks wake parked jobs. A language profile change alone does not rejudge existing grouping.

#### Split checks

Count distinct newly placed messages in an active conversation since its last successful check. Queue at five by default, without needing a partner. Edits and duplicate deliveries do not increase the count. Advance the watermark only after valid, current work, including a valid no-split result. Keep new arrivals pending. Seed existing eligible conversations with enough readable messages. On merge or split, carry progress by checked membership, not a whole-conversation count copied to every descendant.

`reconsiderAfterOutcome(conversationId, messageIds)` is an internal writer entry point. Enqueue after structural placement when new messages enter a conversation whose outcome **before arrival** was achieved or abandoned. A status change without new messages does not invoke it, and repeat deliveries do not duplicate it. Whichever of #14 and #16 lands second wires the lifecycle event in `apps/service` with durable follow-up. Until then, ordinary checks treat conversations receiving messages as eligible; they do not infer lifecycle status. Once wired, use lifecycle's active predicate for the count-based path. Test the hook with a fake event independently of #16.

Use a versioned `split_check` prompt under the same route, with the same lease, access, validation, provenance and usage rules. Return `segments` with nonempty `messageIds` and a one-line outcome. Each later segment declares `related` or `unrelated` **to the first** and lists `supportingMessageIds`.

1. Segments partition the exact reviewed IDs; reject missing, duplicate and foreign IDs. Within each segment use source order; order segments by earliest member. Segments may interleave because #13 splits explicit subsets. A late confirmation that moves the old outcome stays with it even after a bug discussion starts.
2. A single segment means no split. For a valid partition, apply each later subset through #13 in one current transaction. The earliest-message part keeps the identity. The operation does not make later-to-later links: if segment 3 relates only to segment 2, neither that relation nor a 2–3 link is inferred from the split.
3. For `related`, accept either cited evidence from both segments that the judge identifies as connecting them, or one message from the later segment with a verifiable reply or citation to a reviewed first-segment message. A bug report replying to what shipped can qualify on its own. Keep a valid split without a link if support is empty or insufficient. Foreign or wrong-segment IDs invalidate the result. Shared topic, place, or timing alone does not qualify.

For over-budget conversations, scan bounded chronological windows with prior readable context and overlap. Validate the partition over reviewed IDs; keep comparison-only context out of the movable set. Apply a partition only when both outcomes and their boundary evidence were reviewed. Never move omitted messages by inference. Persist scan progress, leave inconclusive placement unchanged, and advance the conversation watermark only after a successful current scan.

#### Cut precedence and stability

A current cut takes precedence over automatic pair judgments, even with a new explicit citation. Preserve side constraints through structural reflow. Guard a pair without a provider call if joining its **current components**, not just its anchors, would connect opposite sides of a cut. Recheck at commit so an in-flight `same, high` cannot undo it. Check components as each edge is added, including paths through a third unit. A citation may still back the split's related link but does not authorize crossing the cut.

A merged conversation is still checked at the five-message threshold so a new outcome can split off. A regular split check only partitions current reviewed membership; it cannot reunite parts or split off an already-separated segment again. No-split, retry, or equivalent results leave identity and history unchanged. New arrivals, pair signals and vector refreshes do not retire a cut. Authoritative invalidation of supporting facts schedules a recheck of the original cut cohort. Keep the writer fence pending that check; a current cut recheck can replace or explicitly withdraw the cut. If no reviewed basis remains, retire the invalid cut without applying a previous join judgment. Start any subsequent discovery fresh.

Apply a model cut and its associated edge rewrites together in viewer replay, only when the proof is current and readable. With stale or hidden proof, project without that cut and its rewrites; other topology still needs its own proof. A viewer's lack of proof does not remove the writer fence or shared history. Trusted non-model cuts retain #13 semantics.

#### Evidence changes, projection, and identity

In #13's CommonRecords writer hook use a reverse support index to dirty affected work and enqueue reconsideration in the source transaction. Include authoritative edits or deletions of a signal or any judge input, even if uncited. Re-evaluate affected participant, vector, tuning and placement dependencies. An edit can invalidate one signal and propose another pair. Treat access loss and inferred deletions from coverage gaps as admission changes, not shared source withdrawal.

**While dirty:** Require exact published input versions for reads. An uncited edit can make a sole proof inadmissible. Debounce refresh; do not relabel proof with current versions without a fresh result. Keep a join visible if another independently current proof or graph path supports it. Otherwise project separate rows and hide the invalid explanation, including while waiting for AI setup. Loss of access always hides a proof that read the lost material, whether cited or not.

Temporary suppression creates no shared split, edge closure, replacement shared ID, membership change or regrouping history. The source version change invalidates projection. Use #13's deterministic viewer addresses and retirement cohorts: the surviving anchor retains its address where possible, other visible parts are addressable, and older addresses follow their authorized cohorts. These viewer records are not shared identities. When proof returns the combined view resumes without a shared split/merge cycle. Temporary addresses still follow their visible messages after rejoin and projection rebuild.

**After reconsideration:** Recompute the original pair on its current anchors. If no admissible signal remains and none is pending, close the owned effect with a reason. If signals survive, judge again and replace the pair's decision; if only pending similarity could survive, defer without showing invalid proof. A current uncertain, `related`, or `neither` result replaces an earlier merge. Remove a related link only when its last independent proof is gone.

Retire a merge edge through #13's graph and history, not by writing a semantic cut. Recompute components from structural placement, cuts and remaining edges. If the edge was the last bridge, preserve the earliest part's identity and record the separated lineage. If another path still joins the pair, record edge retirement without a separation. Keep source identity and earlier memberships. Test A–B–C so removing B–C cannot leave C joined through an incorrectly widened A–B proof.

#### Storage and migration

Add Drizzle records under `packages/conversations/src/schema/` and an additive store migration for grouping. Reuse #13 history, edge, link and proof storage. Validate typed JSON at the writer boundary.

| Record | Fields and constraints |
| --- | --- |
| `conversation_grouping_work` | Text `work_key` primary key; checked kind (`pair`, `similarity`, `split`); typed operands; nonnegative generation; checked state (`dirty`, `pending_vectors`, `guarded`, `none`, `judged`); revision of captured inputs; closed signal and guard codes including `witness_budget`; optional last judgment, watermark and cursor. Index state and kind. Setup wait and retries stay in Jobs. |
| `conversation_grouping_judgments` | Text ID primary key; work key and generation unique together; completion time; task, provider, model, profile revision, prompt version and kind; validated decision and ordered input reference/version manifest. Store only bounded derived reason/outcome text privately, never prompts or raw responses. Withdraw derived text when access to supporting material is lost; retain content-free lineage. |
| `conversation_grouping_support` | Composite key on work key, support role, and material reference; observed version and access epoch where provided. Roles distinguish signals, all inputs (including uncited data), and applied proof. Reverse index on material reference. Keep dependencies for `witness_budget` even when no judgment exists. |
| `conversation_grouping_effects` | Composite key on work key, effect kind and existing effect or proof ID; index by effect ID. Retire only the owner's bundle. Persist model-cut side constraints and guarded activation and edge deltas in existing replay and history. |

Version content-free replay deltas. Migrate existing bases with an empty model-cut set while retaining cohorts, IDs and trusted facts. After placement seeding, page through discovery and eligible split work without blocking service readiness. Verify upgrade and restart without duplicate effects or lost obligations.

**#7 usage migration:** Add a separate forward migration after `0006_ai_configuration.sql`; do not modify the shipped migration. Rebuild `ai_usage` transactionally to make `job_id` nullable and add `attempt_kind` as `TEXT NOT NULL DEFAULT 'job'`. Add a check requiring `attempt_kind = 'job'` with a non-null job ID, or `attempt_kind = 'maintenance'` with a null job ID. Keep `attempt_id` non-null; maintenance uses an opaque generated ID, not a case ID. Copy every existing row with `attempt_kind = 'job'`, preserving IDs and all usage values. Preserve the primary key, profile and endpoint foreign keys, task/outcome/cost checks, and both task and revision time indexes. Recreate those indexes on the replacement table. Update the Drizzle schema and the #7 reservation identity type to distinguish the two kinds; do not invent a job or reserve a sentinel job ID. Keep the usage read contract unchanged: aggregation by task or profile revision includes both kinds. Service startup applies this migration; the one-shot command requires an already-upgraded installation and does not migrate it.

#### Read contract

No new HTTP endpoint or payload variant. `GET /v1/conversations/:address` keeps the installation bearer, authorized `row` or `choices`, uniform not-found for missing or inaccessible addresses, publication permit and `no-store`. Return #13's `related` and `mentioned_in` values with admitted proof. Keep candidate state, guard codes, job state, model text, private dependencies and hidden rows out of the response.

#### Offline evaluation

Add `packages/conversations/scripts/eval-grouping.ts` and an uncached `conversations:eval-grouping` Nx tool target using the `tools/embeddings` pattern. `pnpm nx run conversations:eval-grouping` reads `data/lab/grouping_review.json` without a running service, installation store, vector runtime or provider by default. Validate unique case IDs, `a` and `b` (place, title, span, participants, count and excerpt), cosine, gap in hours, shared references, and prior approach decisions and model relation where recorded. Normalize the archive at the boundary. Run production candidate and guard rules on recorded observations, using guard metadata where supplied. Count incomplete guard inputs rather than inventing missing facts from excerpts.

Prefer each case's inline `label`, then `data/lab/grouping_labels.json` keyed by case ID. Owner labels are `same`, `related` and `unrelated` with optional gray-zone flag. Normalize `neither` to `unrelated`. Without owner labels, say so and report agreement with the earlier model, not ground truth. Report owner and fallback cohorts separately for partial labels. Missing files or malformed inputs yield safe diagnostics naming only the expected file or field.

For **candidates only**, score admitted pairs as predicted `same`, the rest as `unrelated`; this measures candidate quality, not applied merges. For **candidates plus judge**, use archived judgments by default and label that row archived replay. Do not infer confidence from an archived final relation. With `--model`, send only admitted cases through the configured `grouping-judge` route, using the live prompt and confidence rules on the supplied archive inputs. Missing archived decisions for admitted pairs, blocked routes, failed calls, and admitted pairs whose prompt hits `witness_budget` in model mode are reported as unscored, not unrelated. Keep earlier approach comparisons distinct.

**Dispatch for `--model`: stop the service first.** The eval script invokes a one-shot maintenance entry point in `apps/service`, not an HTTP endpoint. Resolve the same canonical account and configured data directories as service boot. Acquire both existing service locks before opening the existing installation database or accessing Keychain. Fail on contention before any call or usage write; do not start HTTP, Slack, the production job pump or a grouping writer. Reject a missing or incompatible store without bootstrapping a new one. Hold the locks until database and credential handles close.

Reuse or factor #7 route resolution, readiness, `ManagedSecrets`, provider transport and structured validation. Pin the actual `grouping-judge` revision before dispatch. Send admitted cases serially with bounded timeouts and provider delay rules. Keep excerpts and results in memory. Reserve each call before dispatch as a maintenance usage row and finalize it in the same ledger, including repairs, invalid output and failures. Recover interrupted reservations as `indeterminate` with unknown cost on normal #7 startup, or on the next locked maintenance invocation for abandoned maintenance rows only; never replay them. No lab payload or eval job enters the installation queue. If setup or Keychain is unavailable, report it without a call or fallback provider.

Print an experiment-style table with case count, scored count, correct, wrong merges (predicted `same` against non-`same`), and missed merges (expected `same`, predicted otherwise). Print matrices with actual rows and predicted columns in `same`, `related`, `unrelated` order. Count and score gray-zone cases separately. Atomically write the same aggregates and skip counts to `data/lab/grouping-eval-report.json`. Keep source or case content, case IDs, raw errors and credentials out of logs, reports, snapshots and tracked files. Disable Nx caching and remote artifact capture. Document that `--model` sends selected excerpts to the configured provider and stores usage in the installation database; default scoring requires neither the database nor the locks.

### Security, privacy, and compliance

Apply the [properties permission rule](../concepts/properties.md#scope) at signal read, prompt assembly and dispatch, commit, and response publication. Recheck every input, not only returned citations or endpoints. Access changes alter the viewer's projection immediately without editing shared history. Protect a cut and its rewrites as one effect. Log identifiers and closed codes, never source text, secrets or arbitrary model strings. Eval model dispatch is local-owner opt-in for the supplied archive and configured route only.

### Observability

Track candidate and guard counts, including `witness_budget` as a completed guard outcome rather than a stuck job or model error. Track pending vector age, debounce lag, route blocks, retries, invalid results, stale or denied commits, split checks and proof withdrawals. Distinguish placement lag from model backlog. Use existing Jobs diagnostics and #7 usage; do not add an alert service or log private content.

### Testing plan

- **Unit:** Pin threshold boundaries, reference and relay identity, recurrence and hub decisions, serving-space eligibility, prompt budgeting, and semantic validation. In an over-budget fixture retain the mid-thread citation, target and nearby context in source order. An impossible witness budget emits one guard decision and no model call.
- **Writer and Jobs integration:** Use barriers for stale input, access loss, lease expiry, cut precedence and restart. Verify atomic evidence updates and work, no duplicate history, and current usage. For `witness_budget`, repeat the same trigger and restart without dispatch or another guard count, then change the budget or witness so fresh eligible work runs. For an uncited typo, verify projection-only separation, saved addresses, and rejoin without a shared split/merge cycle.
- **Service walkthrough:** Use the emitted service, synthetic intake and #7's scripted fake. Assert settled detail responses and count fake calls on negative paths. Exercise late confirmation, repeated five-message checks, new explicit links, a third-unit bridge, and an in-flight pre-cut result.
- **Evaluation and upgrade:** Use a synthetic fixture in `packages/conversations/scripts/__fixtures__/` and a real-file `describe.skipIf` suite skipped in CI or when the archive is absent. Neither suite calls a model unless `ACCOMPLICE_EVAL_MODEL=1` is set. Inject secrets and transport for maintenance tests. Upgrade a fixture with pre-existing job usage, prove both usage kinds can be written and queried, reject mismatched kind and job ID, and verify running-service refusal before opening the store.

### Alternatives considered

- **Merge on citations or cosine alone.** Fast, but can hide independent outcomes. Use cheap signals only to find pairs worth judging.
- **Judge every pair or refresh all history periodically.** Can find more pairs, but costs more, sends more text and competes with intake. Use indexed discovery and evidence-driven refresh; measure misses offline.
- **Keep topology visible after an uncited edit.** Reduces churn but would require distinguishing harmless changes from changed reasoning. Require exact proof in the first version and keep temporary projection changes out of shared lineage.
- **Use a public evaluation endpoint or invent a job ID for usage.** Both increase coupling to live service behavior. Use stopped-service maintenance and explicit usage identity instead.

### Risks

- **Wrong merges hide work.** Require high confidence and current proof. Report wrong merges separately from missed merges.
- **Stale proof can temporarily separate rows.** Preserve shared identity and readable address scopes; debounce but do not let setup or wait time override proof requirements.
- **Cuts and joins can conflict or reveal hidden material.** Fence cuts at discovery and commit and gate cut and edge replay together.
- **Archive guard data can be incomplete.** Report coverage and fallback counts. Verify guard boundaries with synthetic data. The proposed recurrence score and prompt budgets are not measured here.
- **Large input can compete with intake or fail to fit.** Bound scans and prompts, finish impossible pair prompts as guarded, and leave inconclusive split placement unchanged.

## Task list

Land candidates, guards, hub mentions, pair judgment and evaluation in the first slice. Land split checks and evidence reconsideration in the second. This is release order, not an engineering dependency on evaluation. The task list does not authorize implementation.

- [ ] **Story: Discover and judge promising pairs**
  - [ ] **Task: Add grouping tuning and durable work records**
    - **Description**: Add typed grouping configuration, additive work and proof records, and bounded seed and resume hooks.
    - **Acceptance criteria**:
      - [ ] Defaults, boundary validation and grouping revisions do not change structural gap behavior.
      - [ ] Upgrade retains #13 addresses, history and memberships; startup resumes work without requiring a model.
    - **Dependencies**: #2 configuration, #3 jobs, #13 formation.
  - [ ] **Task: Discover and record explicit candidates**
    - **Description**: Discover shared references, Slack citations and relay events using canonical pair keys and recorded signals.
    - **Acceptance criteria**:
      - [ ] Tests cover seven days, six distinct units, fan-out changes, links in both directions and explicit event identity versus a thread reference.
      - [ ] An unjudged shared-reference pair stays separate without a link; an unresolved target creates no unit.
    - **Dependencies**: Task: Add grouping tuning and durable work records.
  - [ ] **Task: Connect unit embeddings to candidate discovery**
    - **Description**: Register position-pinned unit inputs, use serving vectors and durably resume pending work.
    - **Acceptance criteria**:
      - [ ] `0.65` and 72 hours qualify at equality with a shared person; wrong kind, stale input or mixed space does not qualify.
      - [ ] Explicit discovery works through download and rebuild. Ready vectors resume pending work, including after restart, without duplicate pairs.
    - **Dependencies**: Task: Discover and record explicit candidates; #11 participants, #12 embeddings.
  - [ ] **Task: Apply guards and publish hub mentions**
    - **Description**: Record automated, recurrence and hub guard decisions and publish proof-backed mentions independently of AI.
    - **Acceptance criteria**:
      - [ ] Similarity alone cannot admit an automated or recurring pair; an explicit non-hub link can. Hub citations alone cannot trigger a judge.
      - [ ] A six-thread digest joins none. Direct cited threads show one-way mentions; work-item-only references do not attach rows. Removed citation or hub qualification withdraws the unsupported mention.
    - **Dependencies**: Task: Discover and record explicit candidates; Task: Connect unit embeddings to candidate discovery.
  - [ ] **Task: Run the routed pair prompt as keyed work**
    - **Description**: Build the evidence-first prompt and validation path. Compose keyed jobs with route, usage, guards and conditional commit.
    - **Acceptance criteria**:
      - [ ] The budget keeps a middle citation, target and nearby context in order. If mandatory witnesses cannot fit, the attempt finishes as `guarded` with `witness_budget`, zero provider calls and one guard count per input generation.
      - [ ] The budget guard survives duplicate triggers, restart and unrelated setup unblocks without rerunning. Changing relevant membership, proof or budget wakes it and permits dispatch once admissible.
      - [ ] Fast routing, pinned revisions, exact inputs, debounce, setup block and usage match the spec. Invalid, stale or denied results cannot publish; stale work requeues.
    - **Dependencies**: Task: Apply guards and publish hub mentions; #7 AI routing.
  - [ ] **Task: Apply pair decisions through formation proof**
    - **Description**: Apply current judgments through #13 with independent slice anchors and complete proof.
    - **Acceptance criteria**:
      - [ ] Only `same, high` joins. Low-confidence `same` and `related` only link; `neither` adds nothing. Independent paths keep their own proof.
      - [ ] Unjudged pairs are not exposed. Hidden or stale inputs hide unsupported effects without a shared split.
    - **Dependencies**: Task: Run the routed pair prompt as keyed work.
  - [ ] **Task: Replay join and link walkthroughs through the detail API**
    - **Description**: Drive synthetic intake and scripted decisions through the emitted service and assert detail reads.
    - **Acceptance criteria**:
      - [ ] The same question across channels merges by similarity; group DM to DM merges with a link but stays separate with zero calls without qualifying evidence.
      - [ ] A tangent and uncertain `same` only link. The disconnected Amp scenario returns only one Slack conversation and no phantom target.
      - [ ] The agent reports and weekly reminders are guarded; an explicit link admits the issue-thread pair. A separate digest yields `mentioned_in` on its cited thread.
    - **Dependencies**: Task: Apply pair decisions through formation proof.
- [ ] **Story: Compare grouping decisions offline**
  - [ ] **Task: Build the archive adapter and scorer**
    - **Description**: Normalize archive observations and labels, reuse live rules and score the approaches separately.
    - **Acceptance criteria**:
      - [ ] Synthetic cases cover inline and keyed labels, missing or partial labels, incomplete guards, unscored cases, gray zones, wrong and missed merges, and matrix orientation.
      - [ ] Default scoring does not need a model, vector runtime or installation store.
    - **Dependencies**: Task: Apply guards and publish hub mentions.
  - [ ] **Task: Add stopped-service evaluation dispatch**
    - **Description**: Add the locked one-shot maintenance path and update #7 reservation and storage to support explicit maintenance usage without fake jobs.
    - **Acceptance criteria**:
      - [ ] A forward migration transactionally rebuilds `ai_usage` with nullable `job_id` and checked `attempt_kind`. An upgrade fixture preserves existing job usage, IDs, foreign keys, checks and time indexes, and rejects either kind paired with the wrong job-ID nullability.
      - [ ] A stopped-service run uses the installed route and profile revision without listeners or a production job pump. A running-service lock fails before opening the store, using Keychain or calling a model. Missing, outdated or unready installations fail safely.
      - [ ] Task and profile-revision queries count both job and maintenance rows. Repairs and invalid output are accounted for; interrupted maintenance reservations recover as indeterminate and are never replayed. No eval job or private case payload persists.
    - **Dependencies**: Task: Run the routed pair prompt as keyed work; #7 AI routing and usage.
  - [ ] **Task: Expose the uncached evaluation command**
    - **Description**: Add the script, Nx target, aggregate report, synthetic and gated archive suites, and maintenance invocation.
    - **Acceptance criteria**:
      - [ ] `pnpm nx run conversations:eval-grouping` prints the comparison and writes the aggregate report. Missing or malformed files yield content-free diagnostics.
      - [ ] `--model` documents the stopped-service requirement and sends only admitted cases through maintenance. No private content enters logs, cache or snapshots; CI skips the real-file suite, and neither suite can call a model without `ACCOMPLICE_EVAL_MODEL=1`.
    - **Dependencies**: Task: Build the archive adapter and scorer; Task: Add stopped-service evaluation dispatch.
- [ ] **Story: Check for a new outcome inside a conversation**
  - [ ] **Task: Schedule active and finished-outcome checks**
    - **Description**: Add durable membership progress and `reconsiderAfterOutcome(conversationId, messageIds)`; wire lifecycle once both features exist.
    - **Acceptance criteria**:
      - [ ] Four messages do not meet the default threshold; the fifth does without a partner. Duplicates, edits and failed calls do not consume progress.
      - [ ] One new message after achieved or abandoned status triggers a check. A fake event exercises the hook before #16; setup, debounce and restart preserve work.
    - **Dependencies**: Task: Run the routed pair prompt as keyed work; #16 only for live lifecycle wiring.
  - [ ] **Task: Validate and apply outcome splits**
    - **Description**: Add `split_check`, bounded windows, semantic validation and proof-gated #13 subset splits and links.
    - **Acceptance criteria**:
      - [ ] Reject missing, foreign, duplicate and out-of-order IDs; accept interleaved ordered segments. A late confirmation stays in the first outcome. Omitted material is not moved.
      - [ ] Three segments with a relation only between 2 and 3 produce no split link for 2–3. Test both two-sided support and one verified reply, plus an otherwise valid split with insufficient link evidence.
      - [ ] The earliest part keeps its identity. An unauthorized viewer sees neither cut nor edge rewrites after replay. Stale attempts do not apply.
    - **Dependencies**: Task: Schedule active and finished-outcome checks; Task: Apply pair decisions through formation proof.
  - [ ] **Task: Enforce cut precedence in pair discovery and commit**
    - **Description**: Persist side constraints, block component joins across them and preserve the fence during revalidation.
    - **Acceptance criteria**:
      - [ ] A new citation, vector refresh, third-unit path or in-flight pre-cut merge cannot cross a cut.
      - [ ] New arrivals and a regular five-message check do not repeat an equivalent split or churn identities. Only current cut reconsideration can replace or withdraw a model cut.
    - **Dependencies**: Task: Validate and apply outcome splits.
- [ ] **Story: Reconsider grouping when evidence changes**
  - [ ] **Task: Enqueue reconsideration from evidence changes**
    - **Description**: Use reverse support to dirty affected effects and queue work in the source transaction.
    - **Acceptance criteria**:
      - [ ] Editing or deleting any signal or judge input enqueues affected work atomically. Rollback loses neither operation in isolation; restart drains committed work.
      - [ ] Retargeted citations discover new candidates. Access loss hides affected effects without shared withdrawal; restoration schedules eligible work.
    - **Dependencies**: Task: Apply pair decisions through formation proof; Task: Enforce cut precedence in pair discovery and commit.
  - [ ] **Task: Retire and replace proof without losing lineage**
    - **Description**: Recompute signals, replace decisions, close only owned effects, and recompute components and replay without changing source identity.
    - **Acceptance criteria**:
      - [ ] Closing a last bridge records separation; closing a redundant bridge does not. A current downgrade replaces a merge. A related link disappears only when its last proof is gone.
      - [ ] An uncited typo hides the sole join proof during recheck, including blocked setup, without a shared identity, membership or history change. Accepted fresh proof restores one row without a shared split/merge cycle; saved and temporary addresses still follow authorized cohorts after replay.
    - **Dependencies**: Task: Enqueue reconsideration from evidence changes.
  - [ ] **Task: Replay split, reversal, and access races through the detail API**
    - **Description**: Extend emitted-service fixtures with completed outcomes, evidence changes, cut stability and permission races.
    - **Acceptance criteria**:
      - [ ] A finished-change bug becomes a related row and confirmation stays. An unrelated hiring tangent splits without a link. Further arrivals, explicit evidence and renewed similarity do not undo the bug split.
      - [ ] Editing a sole joining link separates its parts; if a second signal survives and is accepted, they settle as one. Verify deletions, saved addresses and redundant paths.
      - [ ] In-flight results racing a cut, edit or access loss cannot publish unauthorized or obsolete topology. Access recovery affects the authorized projection and fresh eligible work.
    - **Dependencies**: Task: Replay join and link walkthroughs through the detail API; Task: Retire and replace proof without losing lineage.
  - [ ] **Task: Document grouping modules and evaluation operation**
    - **Description**: Update `context-agent/wiki/code-map.md` and record tuning, proof and replay rules, evaluation and usage changes in the agent wiki and decision notes.
    - **Acceptance criteria**:
      - [ ] The code map locates rules, hooks, jobs, migrations, replay and tests. The wiki explains cut precedence, temporary projection, `witness_budget` and setup or pending-vector diagnostics.
      - [ ] Docs record evaluation defaults, label precedence, lock and migration prerequisites, provider opt-in and test gating without private content.
    - **Dependencies**: Task: Expose the uncached evaluation command; Task: Replay split, reversal, and access races through the detail API.
