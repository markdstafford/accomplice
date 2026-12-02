---
created: 2026-12-02
last_updated: 2026-12-02
status: complete
issue: 19
specced_by: autocatalyst
---
# Default attention policy and To do

## What

Accomplice judges two things separately for every conversation a user can see: whether it needs their input, is worth watching, or needs no attention; and whether its importance is low, medium, or high. The judgment is personal. Its **why** explains which rules matched and what evidence they used. **To do** is the set of conversations whose effective attention is input.

Accomplice ships a read-only default policy. It applies rules it can check directly without waiting for a model. When a model assesses the remaining rules, its decisions update the judgment. A reply does not itself clear an obligation: the ask check determines what is still outstanding.

## Why

A mention can be an FYI, and a rollout decision can be waiting on Priya even if nobody tagged her. Counting mentions or unread messages makes her scan both kinds of conversation to find what people actually need from her. Separating attention from importance lets an important launch stay worth watching after Priya makes the decision. The why lets her verify that Accomplice noticed the right thing.

## Personas

- **Priya: product manager** — Owns launches and needs to distinguish decisions she owes from updates she should follow.
- **Curtis: customer support lead** — Needs to know when engineering has a support question covered and when he still owes an answer.

## Narratives

### Priya answers her manager

Priya's manager asks her a question in a Slack DM. Once the ask is recorded, the conversation is input and high importance. It appears in To do under “Manager asks you.” The full explanation also names the direct message from a person and the manager's participation.

Priya replies with the answer. The conversation stays in To do while Accomplice checks the reply. Once the ask clears, the conversation drops to watch and leaves To do; it remains high importance because her manager is still part of it. Had she replied with a clarifying question, the original ask would have stayed open.

### Priya and Curtis separate a decision from an update

An engineer asks whether to roll Priya's launch out to everyone or to five customers without tagging her. Accomplice identifies an outstanding decision on work Priya owns and includes it in her To do. A separate customer update reporting a decision already made is high importance but only needs watching.

On a support ticket, Priya's manager tags her while engineering answers the technical question. If Priya owes nothing, the conversation is watch and medium importance. If she still owes a rollout decision in that conversation, engineering's answer does not remove it from her To do. Curtis gets his own judgment based on what he can see and what he owes.

## User stories

**Priya answers her manager**

- Priya can find an outstanding manager ask in To do without waiting for the model to evaluate the policy's unstructured rules.
- Priya can read the headline and see every matching rule and its evidence.
- Priya can distinguish a reply being checked from an ask being cleared.
- Priya can reply with a clarifying question without losing the original obligation.
- Priya can finish an ask without losing the conversation's importance.

**Priya and Curtis separate a decision from an update**

- Priya can find an untagged decision on her launch once the relevant signals and model decision are available.
- Priya can distinguish that decision from an update on the same launch.
- Priya can see her remaining ask when someone else handles a different ask in the same conversation.
- Curtis can receive his own judgment without seeing Priya's judgments or evidence unavailable to him.
- Both can get formal judgments when no model credential is configured.

## Goals

- Publish a live formal judgment within five seconds of an accepted, placed change in a healthy, unsaturated service fixture, with the policy model job blocked. Measure ask-dependent speed from the accepted ask projection, not from arrival of a message that has yet to produce an ask.
- Reproduce every example in “Walking through the defaults” and “How rules combine.” Verify that changing evaluation order does not change values or the set of match explanations.
- Drive the manager DM through Slack intake and the service: input/high with the three specified rules, retained membership during checking, then watch/high outside To do after the ask clears.
- Withdraw the judgment and citations in the same writer transaction as a supporting access loss. No subsequent REST publication or live replay may expose the withdrawn value.
- Report local agreement with the owner's labels for both dimensions, with counts, confusion tables, and case-level disagreements. Agreement is not a release gate.

## Non-goals

- No To do view, ranking, sidebar, preview, or client work (#21).
- No done, mute, breakthrough, reopening, undo, action record, or choice transfer across merges and splits (#20). No corrections, learning, or policy editing.
- No profile seeding or important-place API (#23), and no commitment signal or commitment membership in To do. The profile keeps an empty commitments slot.
- No producing or clearing asks; consume the #18 ask projection and checking lifecycle. No new connectors or non-conversation item kinds.

## Design spec

This backend-only feature defines the states API consumers can observe. It adds no UI components or visual designs.

```mermaid
flowchart LR
  A[Outstanding ask is judged input] --> B[Conversation is in To do]
  B --> C[User replies in Slack]
  C --> D[Keep last permitted judgment; you replied · checking]
  D --> E{Does the new judgment still need input?}
  E -->|Yes| B
  E -->|No| F[Leave To do; importance is judged separately]
  D -->|Supporting access lost| G[Withdraw judgment and citations immediately]
```

A pending judgment has no values or headline and is not in To do. A stale judgment can still be used while its evidence remains permitted. Reply checking is a separate flag, not a fourth attention value. The why distinguishes a policy rule awaiting a model result from one waiting for model setup; neither label implies a reply is being checked.

If the AI route loses setup, formal rules still run. Until setup is restored and a new model result is accepted, model-only reasons are absent and To do membership or importance may change. This is intentional; it does not mean an ask was cleared. An active reply check still holds the last permitted judgment until the check ends.

## Tech spec

### Introduction and overview

[Attention](../concepts/attention.md) defines the rules and [properties](../concepts/properties.md) defines personal scope, origin, freshness, and withdrawal. Use existing [persistence](../adrs/adr-004-persistence.md), [REST and live publication](../adrs/adr-005-api-and-live-updates.md), [AI routing](../adrs/adr-006-ai-provider-configuration.md), and [durable jobs](../adrs/adr-009-background-work.md). Follow the [technical overview's pipeline](../spec.md#the-pipeline). A **viewer row** is the current authorized conversation projection and its `itemId`, not a shared conversation ID or a historical alias. A **match** is one rule on one ask or one rule on the item. **Effective** means computed, then corrected, then suppressed; the last two steps are identity operations in this release.

Inputs come from [participants](../concepts/participants.md) (#11), [conversations](../concepts/conversations.md) (#13/#15), [lifecycle](../concepts/lifecycle.md) (#16), [topics](../concepts/topics.md) (#17), and the admitted [asks projection](feature-conversation-asks.md) (#18). Reuse the existing CommonRecords, Conversations visibility, Properties evidence, Jobs, and AI broker ports; do not read raw ask ledger rows as a parallel source of truth. This feature provides the judgment and membership contracts for #20 and #21. It needs no new ADR or client stack changes.

### System design and architecture

```mermaid
flowchart LR
  U[Conversations, Participants, Topics, Lifecycle, Asks] --> S[Service writer: transactional invalidation]
  S --> J[(SQLite: jobs and personal state)]
  J --> F[Attention: assemble, evaluate, combine]
  J --> M[Unstructured job via AI broker]
  M --> S
  F --> S
  S --> P[Permission-fenced reads and change log]
  P --> A[REST / SDK and future views]
```

`packages/attention` owns policy, profile, assembly, predicates, combination, judgment state, effective values, why, and membership. Upstream concepts do not import Attention. `apps/service/src/database-worker.ts` composes transaction-scoped observers and read ports, following the asks wiring. Only `views` and `apps/service` may import Attention as consumers; `contract` owns wire types and SDK imports the contract, not Attention. Keep the existing package boundary lint in force.

```mermaid
sequenceDiagram
  participant S as Slack / intake
  participant W as Service writer
  participant K as #18 ask check
  participant J as Judgment job
  participant R as REST / change log
  S->>W: Store own reply on an authorized row
  W->>W: Mark asks checking, enqueue priority check, record change
  R->>W: Read retained input/high with checking=true
  W->>K: Check whether the reply handles the ask
  K->>W: Accept cleared ask revision, enqueue judgment in same commit
  W->>J: Evaluate surviving asks and current formal signals
  J->>W: Publish watch/high and membership removal atomically
  R->>W: Read item and To do without the cleared obligation
```

### Detailed design

#### Policy and profile

Define Zod schemas in `packages/attention/src/policy/schema.ts`: a version and an ordered list of uniquely identified, named rules. A rule declares `ask` or `item` scope; its trigger is a registered formal predicate ID with predicate-specific validated parameters, or an unstructured description. An effect has independent optional fields for attention set, raise, and cap; importance set, raise, and shift (`-1` or `+1`). Require at least one effect and allow raise and cap in the same rule. In `policy/default-policy.ts`, ship these 14 rules in concept table order with fixed IDs and a default version:

| Rule | Scope / trigger kind | Effect |
| --- | --- | --- |
| Manager asks you | Ask / formal | Set input; raise importance to high |
| Question back to you | Ask / unstructured | Set input |
| Your decision on something you own | Ask / unstructured | Set input; raise importance to high |
| Something you own | Item / formal | Raise to watch; raise importance to high |
| Your manager is part of it | Item / formal | Raise importance to high |
| You were tagged | Item / formal | Raise to watch |
| You're part of it | Item / formal | Raise to watch; raise importance to medium |
| A message from a person | Item / formal | Raise to watch |
| Important place | Item / formal | Shift importance up one |
| Social or low-stakes ask | Ask / unstructured | Cap at watch |
| Automated request | Ask / formal | Set watch and cap at watch |
| Someone else has it | Item / unstructured | Cap at watch; shift importance down one |
| FYI to you | Item / unstructured | Cap at watch |
| Automated notification | Item / formal | Cap at none; set importance low |

In `profile/`, resolve the user's manager, VIPs, and team from personal participant relationship labels; owned, contributed-to, and followed topics from Topics; and important channels from a personal repository with idempotent add/remove functions. Do not invent a manager or a topic relation when none is known. The service observer enqueues recomputation for affected rows **in the same writer transaction that persists the profile change**, not in a post-commit callback. Use both the old and new endpoints plus reverse membership and support lookups: adding a manager or important channel can affect rows that never cited it. Include team and VIP changes when they affect resolved inputs; do not add default rules for them.

#### Signals and pure evaluation

`signals/assemble.ts` reads a consistent `ItemSignals` snapshot for one viewer row, with supporting references and accepted versions for every field. Include authorized messages with author kind, own-account authorship and direct mentions; visible item activities with attributed actors, including membership activities; channel, private channel, DM, or group DM placements and importance flags; topic relationships and effective weights; admitted outstanding asks with ID, requester, need, since, introduction and checking state; lifecycle and outcome status; and generated properties. Record the support of consumed upstream properties, not only their row IDs. Include membership and projection revisions to detect additions and removals even where there is no matching rule. A pending upstream input is unknown, not an invented negative fact. Optional inputs do not block unrelated predicates.

`policy/formal/` implements one pure predicate per formal trigger:

- **Manager asks you** and **Automated request** inspect the outstanding ask's requester, not the latest message author. An introducing source activity is valid evidence without a message.
- **Something you own** matches an assigned topic with the user's owner label. **Your manager is part of it** requires a visible authored message or visible membership activity where the manager added this user.
- **You were tagged** requires another participant's direct mention of one of the user's accounts; group and channel-wide mentions do not count. **You're part of it** requires that the user started or wrote in the item.
- **A message from a person** requires another `person` writing in a visible DM or group DM addressed to the user. **Important place** matches a visible channel marked important by the user.
- **Automated notification** checks only the authors of visible messages and actors of visible activities that belong to this item. A DM recipient, mention target, or passive channel or group member does not count by virtue of being present or addressed. The viewer counts only if they actually authored a message or acted in the item. The set must be nonempty, and every such author or actor must be a bot or agent; a human contribution or unclassified author or actor prevents the match. The item must also have no topic to which the viewer has a relationship and no outstanding ask. A pending ask or topic projection cannot establish absence.

Return typed evidence for each match. For absence-based rules, record the versions of the collections checked. For Automated notification, cite the visible author or actor records and their kinds; do not cite passive membership as evidence. Do not synthesize a message ID for an activity.

`policy/combine.ts` receives matched rule occurrences and canonical policy positions. Evaluate the maximum set or raise per ask (default none), then its minimum cap. Aggregate the maximum of those post-cap values and matching item sets/raises (default none), then apply the lowest item cap. For importance take the maximum base (default low), add all matching shifts once per occurrence, and clamp once. A rule matching two asks contributes once per ask; matching the same rule twice on one ask is invalid. A cap is not a candidate raise, and a cap on one ask never applies to another.

Record every match with rule ID/name, scope, ask ID if applicable, effect, status and typed evidence: ask or introduction, topic with effective weight/relationship, participant with label or kind, place/activity, and message references as applicable. For attention, track which set/raise contributed to the winning path, which lower candidates were overridden, and which candidates were lowered by a binding cap. A cap is applied only if it lowers its scoped maximum; a cap on a non-winning ask still explains that ask. Track importance base winners and net-shift contributions separately. Use effect-level outcomes for multi-effect rules; summarize as `capped` if an attention contribution was lowered, otherwise `applied` if any effect contributed, otherwise `overridden`. Equal contributing values may share credit; offsetting shifts with zero net do not decide the value. Sort matches and nested evidence canonically, independently of evaluation order.

For the headline, choose the lowest binding cap on the determining path if attention was lowered. An item cap that lowers the aggregate is on that path. An ask cap is eligible only if its post-cap ask wins or ties the pre-item-cap maximum; an unrelated capped invitation cannot headline an input rollout decision. Otherwise choose the set/raise that produced final attention, preferring contributing ask rules over item rules. Break ties by canonical policy position, then ask ID for multiple occurrences of the same rule. If matches exist but none decides attention, use the first applied importance rule in policy order, then the first matching rule if none applied. If no rule matched a computed judgment, use “No rule matched.” Policy positions affect presentation, not arithmetic. Reserve a nullable corrections/choices slot in the why and include reply-check state and separate per-rule model readiness indicators.

#### Persistence and effective state

Use the existing Drizzle discovery entry `packages/attention/src/schema/attention.ts` and a transactional store migration. IDs and enum values are SQLite text; timestamps are integer milliseconds, sequences and revisions are integers, and structured payloads are schema-validated JSON. Every row is personal. Use current-viewer references; a shared conversation ID is not authorization.

| Table | Key and fields | Constraints and indexes |
| --- | --- | --- |
| `attention_user_policies` | PK `viewerId`; `policyKey`, `policyVersion` | Default key only; positive version; one assignment per viewer. Rules live in code, not in editable rows. |
| `attention_important_places` | PK `(viewerId, placeId)` | Store only channel references; use an authorized channel/private-channel lookup for adds. Removing an opaque stored reference is idempotent. |
| `attention_judgments` | PK `(viewerId, itemId)`; topology generation, accepted trigger/revision, policy version, `state`, nullable computed attention/importance, nullable why, consumed-input manifest, nullable unstructured result revision and `computedAt` | `pending` carries no judgment payload; `set`/`stale` require values, why, provenance and time. Index viewer/attention/state for membership candidates. |
| `attention_unstructured_results` | PK `(viewerId, itemId)`; topology generation, policy version, accepted sequence and result revision, recipe fingerprint and version, captured ask bases and input manifest, validated decisions, stale flag, provider/route/profile/model and route-readiness provenance, completion time | One accepted result per current row. A stored result is not necessarily fresh or eligible. |

Use indexed Properties reverse support or a transactionally maintained companion index for both accepted payloads, keyed by viewer and supporting reference with owning row and payload kind. Keep opaque invalidation hints where needed for recovery, not withdrawn evidence or output. Store actual input versions separately from permission proof. Publish attention and importance as personal rule-origin projections under the Properties contract, with the judgment row as the coherent source for values, why, and To do. Update projections, support, and the judgment in one commit.

`effective.ts` applies computed → correction pass-through → suppression identity hook for #20. `todo.ts` filters for current visibility and effective `input`, including permitted stale and retained checking values. The most important outstanding ask is first in #18's admitted rank order, not necessarily the ask named by the headline. Use the minimum `since` across the current admitted outstanding asks for `oldestAskSince`. Both are null if no ask is admitted. To do has no product ordering here.

Seed policy assignments idempotently and seed missing authorized rows in bounded durable batches after projection is ready. Treat an unseeded authorized row as pending on read. A version upgrade fences old attempts, invalidates prior model results, marks every prior non-pending judgment stale, and records a durable recompute obligation covering every previously judged row. Persist the upgrade marker and cursor together; if physically updating individual rows in batches, compare versions on read so no old version appears current after activation. Resume the sweep after restart without blocking readiness on a model backfill. Prior values may remain visible as stale if permitted.

#### Scheduling, checking and publication

1. For new, edited or deleted visible evidence, topology, admitted asks/checking changes, generated properties, lifecycle, topic and profile updates, use service-composed writer callbacks and reverse indexes to identify affected rows. Mark prior permitted results stale as appropriate and enqueue keyed `attention.judge` work in the same transaction as the triggering write. Live formal work is high priority with zero debounce. Seed and large import fan-out use bounded background scheduling. Formal work uses current inputs without waiting for a model. A crash after an upstream write or between ask acceptance and judgment cannot lose the obligation. Duplicate and out-of-order deliveries do not revert accepted results.
2. On a #18 checking transition, expose `you replied · checking` with the last permitted computed judgment and preserve its membership. Read the admitted flag with detail and To do without waiting for a model or asynchronous judgment. Do not recombine potentially stale asks or replace the held judgment while checking, even if an unstructured result arrives. With no permitted prior judgment, keep pending and out of To do. Access withdrawal wins over the hold. When #18 accepts a clear, keep, restore, or terminal check transition, enqueue an immediate recompute from its admitted projection. Failure or cancellation does not imply clearance. Between check completion and recompute, expose the prior permitted judgment as stale, the current admitted ask summary, and `checking: false`.
3. Run `attention.unstructured` keyed by viewer row through a distinct structured recipe on the existing `attention` route (“Unstructured attention rules and asks”). In one call, assess the three unstructured ask rules separately for each outstanding ask and the two item rules once. Pass visible messages, admitted asks, topic names/descriptions with relationship, and rule descriptions. Include relevant own identity, authorship, and profile context when the recipe reads it. Do not send unrelated profile, lifecycle, or generated properties. Validate a complete matrix of exactly one boolean decision and cited message IDs per expected rule/ask pair in `policy/unstructured/schema.ts`. Reject missing, duplicate or unknown pairs. Drop citations outside the captured visible input set or no longer readable before publication. If supporting access was lost, reject the whole result; removing a citation cannot salvage an inaccessible input. Invalid structured output is a failed attempt, never a set of no-matches.
4. Enqueue model work only for changes to recipe inputs or a readiness transition that makes a new result necessary. Start with a five-second debounce and 30-second maximum wait for ordinary updates, stored in tuning. These numbers bound eligibility, not provider completion. Prioritize the user's live reply, then To do, then high importance, then ordinary/background work. Do not dispatch on a checking snapshot; preserve a refresh obligation and wake it on the check transition so #18's priority check goes first. Fingerprint exact semantic inputs, including rule and recipe versions and applicable route/profile revision. Skip unchanged settled recipes. An unrelated edit, reaction-only edit the recipe does not read, startup with unchanged settled inputs, or Slack liveness transition does not warrant a new call. Use the existing source hold dispatch gate, dispatch recheck, and scoped wake. A hold alone is not withdrawal or a failed attempt.
5. Use Jobs `commitIfCurrent` for lease, support permission, topology, policy/recipe and route identity, and accepted-sequence fences. If only ordinary inputs changed, accept a still-authorized, non-superseded result marked stale with a durable refresh; never overwrite a newer result. Enqueue formal recombination in the acceptance transaction. Combine stale matches only where their basis still applies: ask occurrences require the same outstanding ask ID and captured semantic basis; no-ask item rules cannot apply if any ask remains or the admitted ask set is unknown. Do not reuse item decisions across a changed ask-set basis. Use current formal signals even if the carried model result is stale; mark the judgment stale when it uses stale matches. With no usable result, use formal rules alone and mark affected model rules `checking` while awaiting a result.
6. A committed transition of the `attention` route into `needs-setup` suppresses prior model matches, even if their source evidence is still visible. The service records a durable, bounded reevaluation obligation with the readiness change, including for settled rows without an active model job. Judge jobs use the current readiness, park model work on the existing setup block reason, and publish formal-only judgments with `waiting for AI setup`. Accept changes to attention, importance, headline, or To do membership caused by removing model effects; publish them through the normal change path. The reply-check hold still takes precedence until it ends unless access is lost. When readiness returns, unblock parked work and refresh affected rows. Fence pre-block results and in-flight attempts with the route readiness generation; do not revive prior model matches before accepting a fresh result for the restored route. An unrelated settings change, an ordinary provider retry, or a Slack hold is not a setup transition.
7. On support loss, clear unsafe judgment and model payloads and all affected exposed citations in the revocation transaction. Record pending for a still-visible row and enqueue recompute from surviving support; retired/invisible rows are unreadable and cannot be revived by old attempts. Source deletion or edit that removes a witness must remove that citation and invalidate the affected match before exposure. Ordinary edits with retained readable support may keep a stale value. A later access grant requires fresh authorization, not republication of withdrawn payloads.
8. On each exposed effective attention, importance, headline, or membership change, write a value-change event and identifier-only change-log entry in the same transaction as the write. Also invalidate exposed checking, freshness, why, and ask-summary changes so consumers can re-read them without relying on membership movement. Do not emit on a no-op. Use existing withdrawal/resnapshot and publication rules for live consumers, including detail caches outside subscribed views. This issue supplies invalidations, not a new To do subscription or view projection.

#### REST and SDK

Use strict Zod schemas in `packages/contract` and expose catalog-derived typed reads in `packages/sdk`, with generated OpenAPI. Use the installation bearer and current viewer, typed errors, `no-store`, and the existing publication permit recheck before releasing response bytes. No viewer override or policy mutation. Use one authorized read snapshot per response.

| Request | `200` response |
| --- | --- |
| `GET /v1/items/:id/attention` | Viewer-row `itemId`; discriminated value state `pending`, `set`, or `stale`; effective attention, importance, and headline for set/stale; admitted top ask or null; checking flag and full why for set/stale. Pending returns no judgment or why, `checking: false`, and may include a separately admitted top ask. No hidden provenance fields. |
| `GET /v1/attention/policy` | Active version and ordered rules with IDs, names, scopes, triggers, and effects. No profile data or write route. |
| `GET /v1/attention/todo` | `{ items: [...] }`; each authorized member has `itemId`, effective values, state, headline, checking, top ask or null, and `oldestAskSince` or null. An empty list is a success. Stable opaque item-ID iteration is sufficient; it is not a user-facing order. |

Malformed IDs or unsupported request parameters produce `400`; missing/invalid bearer `401`; absent, retired, or inaccessible item `404` without confirming existence or exposing aliases. Storage or exhausted publication retries use `503`; unexpected failures use `500`. Model setup or pending work is response state, not an HTTP error. Preserve existing endpoint decoders.

#### Offline evaluation

`packages/attention/scripts/evaluate-defaults.ts`, exposed as the local Nx target `attention:evaluate`, joins cases in `data/lab/attention_review.json` with labels keyed by case ID in `data/lab/attention_answers.json`. Read participant kinds from `data/lab/conversations.json` and profile from `data/lab/attention_policy.json` when present. Report missing optional inputs and use unknown kinds or empty profile components, not guessed matches. Normalize attention `nothing → none`, `attention → watch`, and importance `normal → medium`. Validate inputs and report unmatched or invalid cases separately from the scored denominator.

Adapt local cases to the same signals and pure policy engine. With credentials, use the configured asks, topic-assignment, and unstructured-rule recipes for missing asks, owned-topic membership, and rule matches. Cache validated intermediate results in `data/lab/attention_eval_cache.json`, keyed by case input digest, policy/recipe versions and route/profile/model identity, so unchanged reruns reuse decisions. Report coverage rather than blending failed or unscored cases into a full-policy score. Without a credential, run formal rules only, label the report accordingly, and do not use cached AI outputs. Report agreement counts and denominators, expected-by-predicted confusion tables for each dimension, and disagreements by case ID with matching rule names. Never print source text, prompts, generated ask text, or credentials. Write only under `data/lab/`; do not add any input, cache, or report to version control. A guarded local Vitest suite uses `describe.skipIf` for CI or absent inputs. The eventual implementation PR description records local aggregate agreement, mode, and scored denominator, not case data.

### Security, privacy, and compliance

Scope every storage read and write to the viewer and current row. At capture, commit, and publication verify the support that justifies the payload, including activity and upstream property support. Use the existing writer/publication permit; a second read without the permit is not sufficient. Serve only currently permitted evidence and no private proof IDs. Model calls use the configured provider and only authorized inputs. Offline model use is explicit through the local evaluator and configured credential. Do not persist prompts in job payloads or change log. Treat source text as data, not instructions; only schema-validated decisions enter the reducer. Do not add a data export or telemetry service.

### Observability

Use existing private worker logs and AI usage accounting. Measure change-to-formal-publication time separately from debounce, queue, and provider time. Count model skips, invalid outputs, setup blocks, holds, stale accepts, superseded results, and withdrawals with fixed codes and durations. Distinguish formal-only changes caused by setup transitions from ask clearance. Investigate a check without a durable obligation, repeated breaches of the live formal target, or terminal failures that leave work stuck. Do not log source text, user labels, prompts, or raw provider errors.

### Testing plan

- **Unit:** Assert schema constraints and all 14 default rows against the concept. Test each formal predicate for matches, nonmatches and evidence, including direct versus broad mentions, another person versus self/bot/unknown, and a synthetic review activity with no message. For Automated notification, use both a bot DM to Priya and a bot channel post tagging Priya with passive human members: both match with known empty asks and no related topic, and both resolve to none/low. Add Priya's authored reply or another human actor and assert no match. Assert that an empty actor set, unknown actor kind, or pending absence evidence cannot match. Check that the why cites contributors, not recipients or passive members.
- **Combination and recorded fixtures:** Use `packages/attention/test/fixtures/walkthroughs.ts` with recorded model decisions in tests discovered by Vitest. Permute evaluation order over generated policies and signals; assert equal values, canonical match contents, and identical headlines with fixed policy positions. Cover cap ties, scope boundaries, net shifts and zero matches. The manager DM is input/high, headlined “Manager asks you,” with exactly “Manager asks you,” “A message from a person,” and “Your manager is part of it.” Owned untagged rollout is input/high; the customer update is watch/high. Manager cc on the support ticket with engineering answering is watch/medium with “You were tagged,” “Your manager is part of it,” and “Someone else has it.” Bot onboarding is none/low; bot review is watch for both message and activity introductions, and input with an independent rollout decision. A busy unrelated engineering thread is none/low. The peer's 1-1 invitation in an active thread has its input raise capped at watch and a person-to-person item raise to watch. Two optional invitations stay watch; an invitation cannot cap a separate input rollout decision.
- **Writer and REST:** Test profile fan-out for additions and removals. Force rollback after profile-triggered enqueue and assert neither the profile change nor its jobs persist; stop after a successful commit and verify the jobs survive restart. Cover policy upgrades, no-op invalidations, live formal publication with a blocked model, invalid matrix and invisible citations, changed inputs, supersession, revocation during a provider call and before HTTP publication, same-transaction value/change-log events, SDK decoding, and opaque 404. An input-neutral unrelated edit and an idle Slack hold/reopen produce no additional calls or judgment changes.
- **Setup-transition regression:** Start with a settled owned rollout at input/high whose input depends on a model match, and a manager-cc support item at watch/medium whose importance depends on “Someone else has it.” Remove the model credential while asks and source inputs stay unchanged. Assert jobs park without consuming retries, the rollout drops to watch/high and leaves To do, and the support item rises to watch/high. Assert the why says `waiting for AI setup`, old model matches are absent, and value/membership events reflect the changes. Restore setup; hold the replacement call and confirm old matches do not return, then accept fresh decisions and assert both original outcomes return. Also test cold startup without credentials and a readiness transition during a reply check, which preserves the permitted held judgment until the check ends.
- **Service walkthroughs:** Use emitted service fixtures, synthetic Slack and a scripted model. Hold the #18 reply check at a barrier, assert input/high and To do membership persist with checking, release it, then assert watch/high outside To do. Repeat for an owned rollout; verify “Which launch date should I use?” retains the manager ask, engineering's answer clears only its ask while the rollout decision keeps input, and a restored ask regains its policy result. Revoke a private-channel membership containing the manager's message while other visible material remains; observe pending and citation withdrawal before recompute, then confirm no manager evidence remains. Also cover full row loss (404 and no membership). Use controlled clocks and bounded waits rather than sleeps.
- **Evaluation:** Test vocabulary mapping, cache invalidation, counts, and text-free reporting with synthetic cases in CI. Run the guarded owner-data suite only locally; no CI fixture uses real messages or credentials.

### Alternatives considered

- **Wait for a model verdict before publishing anything.** Simpler to reconcile but leaves formal rules unavailable or slow when the model is blocked. Keep formal evaluation independent.
- **Retain model matches after setup is lost.** This reduces value and membership changes but conflicts with the requested formal-only behavior while the route needs setup. Accept the transitions and make the reason visible; this does not clear asks.
- **Stop at the first matching rule.** Easier to implement, but hides reasons and lets a social ask mask an unrelated decision. Combine all occurrences with scoped caps and record them all.
- **Compute To do from raw messages on every read.** Avoids a stored judgment but breaks consistent change publication and makes read latency depend on content. Query effective judgments under the current visibility fence instead.

### Risks

- **An old cap hides a new obligation.** Fence results and compare their ask basis; test a newly accepted ask while an old FYI result is in flight.
- **A broad invalidation slows imports or spends model budget.** Keep callbacks cheap, index affected-row lookups, batch version, readiness, and seed work, and skip unchanged recipes. Check the existing service import budget without increasing its test timeout.
- **Credential removal causes visible changes across settled rows.** Treat this as an explicit formal-only transition, not an ask change or permission withdrawal. Persist and resume its reevaluation work, and distinguish it from transient provider or Slack interruptions.
- **Checking masks access loss or gets stuck.** Treat permissions as stronger than retention and use #18's accepted state, retirement, and terminal events rather than a second local timer.
- **Owner labels cover only a sample.** Report mode and denominator and treat agreement as evidence for future tuning, not a shipping threshold.

## Task list

Land the deterministic stories first, with recorded unstructured matches in tests only. Land the model, checking, and evaluation stories second. These tasks describe the work for review; they do not authorize implementation.

- [ ] **Story: Ship a typed policy and collect personal signals**
  - [ ] **Task: Define and version the default policy**
    - **Description**: Add the Zod schema, predicate registry contract, and read-only default in `policy/`.
    - **Acceptance criteria**:
      - [ ] A row-by-row test checks the 14 names, scopes, trigger kinds, and parsed effects.
      - [ ] Tests reject duplicate IDs, invalid parameters, empty effects and invalid values, and accept a rule with both a raise and a cap.
    - **Dependencies**: None
  - [ ] **Task: Resolve the viewer profile**
    - **Description**: Add personal policy assignments and important-place persistence; resolve upstream labels and topic relationships via `profile/`.
    - **Acceptance criteria**:
      - [ ] The migration and seed path establish one default policy assignment per viewer; important-place add/remove is isolated and idempotent.
      - [ ] Manager, VIP, team, topic and channel signals resolve without guessing; commitments stay empty.
    - **Dependencies**: Task: Define and version the default policy; #11 and #17
  - [ ] **Task: Assemble authorized item signals**
    - **Description**: Implement `signals/assemble.ts` against current visible rows and admitted upstream projections.
    - **Acceptance criteria**:
      - [ ] A fixture covers all signal fields, their versioned support, visible activity actors, and an activity-only ask.
      - [ ] A second viewer or inaccessible source cannot contribute evidence; missing projections remain unknown. Boundary lint passes.
    - **Dependencies**: Task: Resolve the viewer profile; #13, #15, #16, #17 and #18
  - [ ] **Task: Implement and test formal predicates**
    - **Description**: Implement one pure evaluator per formal trigger with typed evidence.
    - **Acceptance criteria**:
      - [ ] Every predicate has match, no-match, and evidence assertions, including direct mentions and bot requests from source activities.
      - [ ] Bot DMs and bot channel reminders addressed to the viewer match Automated notification despite passive human members; a visible human message or item activity, including the viewer's, prevents the match.
      - [ ] Attribution and audience come from authorized records; notification evidence cites authors and actors, not passive recipients or members.
    - **Dependencies**: Task: Assemble authorized item signals; Task: Define and version the default policy
- [ ] **Story: Explain and publish the deterministic judgment**
  - [ ] **Task: Combine matches and choose the headline**
    - **Description**: Build the pure reducer, match statuses, stable why and headline; replay recorded model decisions in fixtures.
    - **Acceptance criteria**:
      - [ ] All walkthroughs and combination examples pass with expected values, explanations and specified headlines.
      - [ ] Generated permutations preserve values and canonical why; an unrelated capped ask does not headline an input decision.
    - **Dependencies**: Task: Implement and test formal predicates
  - [ ] **Task: Persist and fence computed judgments**
    - **Description**: Add schema and personal projections, provenance, reverse withdrawal support, and `effective.ts` with identity extension points.
    - **Acceptance criteria**:
      - [ ] Values, why, versions, support and effective change events commit together; failed transactions expose none of them.
      - [ ] Withdrawal drops the judgment and unsafe citations immediately, including while a refresh is running.
    - **Dependencies**: Task: Combine matches and choose the headline
  - [ ] **Task: Wire formal jobs and version recovery**
    - **Description**: Register `attention.judge`, writer observers, affected-row invalidation and durable seed/upgrade work.
    - **Acceptance criteria**:
      - [ ] Live formal updates meet the five-second fixture deadline without policy model progress.
      - [ ] Profile writes and affected-row enqueue commit or roll back together. Test manager/VIP, topic and important-place additions and removals, including new matches, unrelated rows, and restart after commit.
      - [ ] Bumping the version stales judgments and queues each previously judged item, including after restart; old results cannot replace the new version.
    - **Dependencies**: Task: Persist and fence computed judgments; Task: Resolve the viewer profile
  - [ ] **Task: Expose detail, policy and To do reads**
    - **Description**: Implement `todo.ts`, strict REST and SDK contracts, permission-fenced handlers, and change-log integration.
    - **Acceptance criteria**:
      - [ ] Contract tests cover all three routes, authorization/errors, pending and stale values, full why, ranked top ask, and oldest outstanding time.
      - [ ] Only currently visible effective input items appear; membership and headline changes emit transactional invalidations; no policy write route exists.
    - **Dependencies**: Task: Wire formal jobs and version recovery
- [ ] **Story: Incorporate model decisions and ask checks**
  - [ ] **Task: Define the structured policy recipe**
    - **Description**: Add the `attention` route recipe for one call per item with the complete rule/ask matrix and strict output validation.
    - **Acceptance criteria**:
      - [ ] Tests reject malformed, missing, duplicate and unknown decisions without publication and drop disallowed citations from otherwise permitted results.
      - [ ] Prompt and fingerprint contain only the defined recipe inputs; asks are assessed individually.
    - **Dependencies**: Task: Expose detail, policy and To do reads; #7
  - [ ] **Task: Run and publish unstructured jobs**
    - **Description**: Register the keyed job, debounce and live priorities, broker dispatch guards, persisted results, and conditional recombination.
    - **Acceptance criteria**:
      - [ ] Changed inputs yield a permitted stale result with refresh where applicable; superseded or no-longer-authorized output cannot publish. Old caps cannot hide new asks.
      - [ ] Unchanged inputs, an unrelated record edit and an idle Slack hold/reopen make zero calls and do not change judgment state.
    - **Dependencies**: Task: Define the structured policy recipe
  - [ ] **Task: Publish formal fallback on setup transitions**
    - **Description**: Connect route readiness to durable reevaluation, Jobs setup blocking, and result fencing across credential removal and restoration.
    - **Acceptance criteria**:
      - [ ] Without credentials formal values publish, and jobs park without spending retries.
      - [ ] Credential removal reevaluates previously settled rows: the model-only rollout leaves To do, removal of the support shift raises importance, unchanged asks remain admitted, and the why says `waiting for AI setup`.
      - [ ] Restoring setup wakes parked work; old model matches cannot return before a fresh result is accepted. These transitions publish normal value and membership invalidations.
    - **Dependencies**: Task: Run and publish unstructured jobs
  - [ ] **Task: Hold the prior judgment during reply checks**
    - **Description**: Consume #18 checking state; preserve the last permitted judgment, then recompute from accepted asks after each terminal transition.
    - **Acceptance criteria**:
      - [ ] The marker and retained membership are visible during checking, including through a setup transition. Pending without a prior judgment remains out of To do, and revocation overrides retention.
      - [ ] Clear, clarify, selective clear, terminal failure, and restoration fixtures produce the specified membership changes without delaying the ask check behind unstructured work.
    - **Dependencies**: Task: Publish formal fallback on setup transitions; #18
  - [ ] **Task: Verify the Slack-to-To-do service path**
    - **Description**: Drive intake, admitted asks, judge jobs and API responses in the emitted service with a scripted model and withdrawal barrier.
    - **Acceptance criteria**:
      - [ ] The manager DM reads input/high with exactly the three expected matches, remains in To do during checking, and leaves at watch/high after clearance.
      - [ ] Private-channel revocation withdraws first, then recomputes from remaining evidence. A late model result or pending REST publication cannot re-expose it.
    - **Dependencies**: Task: Hold the prior judgment during reply checks
- [ ] **Story: Measure and document the defaults**
  - [ ] **Task: Build the local agreement evaluator**
    - **Description**: Add `evaluate-defaults.ts` and the Nx target with vocabulary normalization, configured AI and local caching, or explicit formal-only evaluation.
    - **Acceptance criteria**:
      - [ ] Synthetic tests cover counts, confusion tables, per-case reasons, cache invalidation and missing inputs without printing message text.
      - [ ] Local owner-data suite is skipped in CI and without files; writes stay under `data/lab/`. The eventual implementation PR records aggregate numbers with mode and denominator and does not gate release on agreement.
    - **Dependencies**: Task: Run and publish unstructured jobs
  - [ ] **Task: Update the agent code map and decisions**
    - **Description**: Record package layout and operational decisions as part of the later implementation changes.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` covers policy, profile, signals, triggers, reducer, judgments, why, To do and evaluation; command guidance documents the local target.
      - [ ] New durable decisions, including headline ties, mention and notification actor semantics, and the setup fallback, use the repository decision format. No Slack data or generated evaluation artifacts are committed.
    - **Dependencies**: Task: Verify the Slack-to-To-do service path; Task: Build the local agreement evaluator
