---
created: 2026-12-04
last_updated: 2026-12-04
status: draft
issue: 23
specced_by: autocatalyst
---
# First-run Slack setup and attention profile

## What

Accomplice guides a new user from an empty app to To do. The user connects Slack, sees what has arrived and what is still loading, and decides whether to finish AI setup now or later. They can tell Accomplice who their manager is, who their VIPs are, which channels matter, and which topics they own.

Accomplice suggests people and channels from Slack activity the user can see. It never applies a suggestion for them. Setup resumes after a restart, and the user can change their choices later. Existing conversations are re-judged when a choice changes a signal that applies to them.

## Why

An empty To do gives a new user no way to tell whether Accomplice is working. Even after messages arrive, the app cannot know which person is the user's manager or which project the user owns. Asking for a few explicit choices makes To do useful sooner. Saving each choice as it is made lets the user stop and return without starting over.

## Personas

- **Priya: product manager** — Owns multiple features and needs to see decisions that wait on her, even when nobody tags her.
- **Enzo: engineering manager** — Wants useful Slack triage while he waits for AI setup or older history, and expects to change his choices as his work changes.

## Narratives

### Priya gets to a working To do

Priya opens Accomplice on a fresh database and chooses Slack. She follows the setup checklist in place and returns from Slack's site to the same checklist item. Once live activity is covered, she can continue even though older messages are still loading. She opens AI settings and validates the language routes.

Priya picks her manager from the suggested people: she has replied to the manager in a visible planning channel, though she's never written in their DM. She leaves an imported Slack VIP checked, marks `#platform` important, and creates Launch with a description, Owner as her relationship, and `#platform` as a mapping. In To do, her manager's open DM question rises to input, high, with “Manager asks you” as the reason. An untagged rollout discussion enters To do too: it belongs to Launch, and a decision is waiting on Priya.

### Enzo stops and comes back

Enzo quits after installing the Slack app but before submitting the tokens. On reopening, he returns to Connect Slack at the checklist item where he stopped. He connects Slack, sees a rate-limit delay for older history, and skips AI and the profile steps for now. To do opens without waiting for backfill; views and formal rules work, while jobs that need language models report that setup is needed.

Later, Enzo opens Settings. Profile opens first, where he removes a Slack-imported VIP and sees “Removed by you.” A subsequent Slack sync does not restore the label. He manages important Slack channels under Sources, next to the source they belong to.

## User stories

**Priya gets to a working To do**

- Priya can choose Slack and connect it without leaving first run for Settings.
- Priya can tell whether older history is still loading, new activity is behind, or Slack has asked Accomplice to wait.
- Priya can validate AI routes in Settings and return to setup.
- Priya can find her manager by suggestion or search and keep or remove imported VIPs.
- Priya can mark a channel important and create a topic with a relationship and optional mappings.
- Priya can open To do and see why existing conversations moved there.

**Enzo stops and comes back**

- Enzo can close the app during the Slack checklist and resume without storing token drafts.
- Enzo can skip steps, revisit them, and finish without requiring a source or configured AI.
- Enzo can see which features are waiting for AI and use the ones that are not.
- Enzo can edit his profile in Settings and important channels on the Slack source.
- Enzo can see a value's origin and trust that Slack sync won't undo his VIP removal.

## Goals

- On a fresh database, open Welcome. After a client and service restart, open the first applicable pending step and restore the Slack checklist position, even before credentials have been submitted.
- Let the user finish while history is loading or after skipping setup. Finish opens the shipped To do. No suggestion is written without an explicit edit.
- In a synthetic fixture, move the manager's open DM from watch to input, high; raise and restore channel importance on add and remove; add the topic ownership match as Owner and remove it as Following.
- Exclude inaccessible records from suggestions and profile outputs. Test revocation and restoration of access, plus exclusion of bots and agents from suggested people.
- Pass keyboard and automated accessibility checks for each first-run step and Profile; verify layouts at 1280, 900, 680, and 360px in both themes and densities.

## Non-goals

- Directory integration, editing Team, learning profile values beyond suggestions, or proposing corrections to the profile or policy.
- Automatic topic extraction or changes to the default judgment rules, To do, grouped views, pins, or triage.
- Connecting a source other than Slack, switching a locked Slack identity, or installing the app or background service (#24).
- Backward compatibility, data migration for existing settings, or importing legacy client drafts. Use normal schema additions for new service data only.

## Design spec

### First-run flow

```mermaid
flowchart TD
    W[Welcome] --> S[Choose source and connect in place]
    S -->|Live current or Skip| A[AI setup]
    S -->|Still behind| S
    A -->|Open AI settings| AI[Settings › AI]
    AI -->|Back to Get started| A
    A -->|Ready or Skip| M[Manager]
    M --> V[VIPs]
    V -->|Slack selected| C[Important channels]
    V -->|No source selected| O[Owned topics]
    C --> O
    O --> D[Done]
    D -->|Finish or Skip| T[To do]
```

This is the default order, not a wizard lock. Any shown step can be opened from the left column. Continue completes the step and goes to the first remaining applicable pending step; Skip records a separate status without undoing edits or disconnecting Slack. Revisit a skipped step to complete it. Done can be opened early, but cannot exit first run until other applicable steps are completed or skipped; show what remains and link to the first pending step. After Done, normal app launch does not reopen first run. A **Get started** link in Settings › Profile reopens the recorded steps without resetting them. Leaving this voluntary revisit returns to the app without restoring the mandatory gate.

### Shell and visual reference

Use the shipped [Settings page](enhancement-settings-page.md) and its design lab specimens as the visual reference. First run takes the whole window, hides the app settings button and normal view actions, and uses the title `Get started › <step>`. The left column is one flat list: empty rings for pending steps and green checks for completed steps. Skipped steps keep a ring and a visible and spoken “Skipped” label. Use the active tint and 500-weight text for the current row, and mute later steps without disabling navigation. Once Slack is selected, show its supported steps inline with squared Slack tags, including Important channels. Omit unsupported steps. Unavailable sources appear in the chooser as “Coming later” and cannot be selected.

The content uses the same 680px maximum width and 16px text edge as Settings. At narrow sizes, wrap navigation above content and stack full-width controls and reserved feedback beneath labels. All steps remain reachable at 360px without page-wide horizontal scrolling. The example uses the existing Settings frame and field edges:

```text
Get started › Important channels

Welcome                          Important channels
Connect Slack  [Slack]           Choose the channels Accomplice should treat as more important.
AI setup                         [Search Slack channels                       ]
Manager                          [✓] platform  [User]                  Saved
VIPs
Important channels  [Slack]      [Continue]  Skip
Owned topics
Done
```

### Step content and shared controls

| Step | Behavior |
| --- | --- |
| Welcome | Explain that Accomplice shows conversations that may need attention. Primary action: Get started. |
| Connect Slack | Choose the source and render the same checklist as Settings › Sources, in place. Finished checklist items collapse to a green-mark line; the current item opens on a sunken panel; later items are muted. Opening Slack and copying the manifest do not verify setup. On return, use the server-confirmed item without repopulating tokens. After credential save, show coverage; Continue is available once the live milestone is met, without waiting for history. A completed milestone doesn't hide later trouble. |
| AI setup | Open Settings › AI as the primary action while unready. Back to Get started returns to the same step and refreshes readiness. Explain that summaries, asks, and model rules wait on AI; Slack, views, and formal rules still work. Show Continue when the milestone is met. Skip does not edit routes or cancel work. |
| Manager | Reuse the Profile single-person picker. Offer suggestions and type-ahead across visible people. Save on selection, not on suggestion. |
| VIPs | Reuse the Profile picker and list. Effective imported Slack VIPs appear checked with a Source tag; leaving them checked does not write a user label. A user removal unchecks the VIP and shows “Removed by you” with a User tag, including after later syncs. |
| Important channels | Reuse the Slack source control. Show saved values, suggestions, and search over currently visible Slack channels. Toggle one channel at a time; DMs are not choices. |
| Owned topics | Reuse the Profile editor. Allow multiple topics with a name, description, status (default Active), and relationship (default Owner in this step; Contributor and Following are alternatives). Offer suggested channels as optional mappings, never preselected. Skip never submits a new-topic draft. |
| Done | Say what can still be set up later. Finish, or Skip after other applicable steps are terminal, opens To do. |

Use one primary action at the current point in each step and a secondary Skip control. Use US English, no slogans or step counts. After credential save, keep the shared progress panel available during first run. Show committed import progress, a retry time when rate limited, historical limits when applicable, and separate “Older history is still loading” from “New activity is behind.” Use existing view data for a read-only summary of recent imported results, and the usual live views once first run exits. Use the shared loading and failure patterns and the amber toolbar control for degraded health. It opens Connect Slack in first run and Sources in the normal app. Add no banner style and no trouble affordance when healthy; import progress is not a trouble notice.

### Settings, save feedback, and accessibility

- Show the main sections **Profile, Sources, AI, Keyboard, Appearance** in that order. Normal entry opens Profile. The source warning opens Sources; the shortcuts sheet still opens Keyboard directly. Keep the existing installed-only Background Service entry after the main sections. Move the existing Topics UI into Profile; remove its separate nav entry.
- Profile holds manager, VIPs, and topics. Important channels are edited on the Slack source in Sources. Team has no control. Keep `Settings › <section>` in the toolbar. All fields in Profile share the same left and right edges. Use squared Source, Inference, and User tags, not pills.
- Save selections and toggles as they change and existing topic text on blur. **Intentional exception for new topics:** require an explicit **Create topic** action to commit a valid draft, so typing a name does not create an unfinished topic. In onboarding this is a secondary editor action, never a second primary button; Continue is the primary step action. A user with an unsubmitted draft can create it or discard it before Continue, or use Skip to discard it and leave the step. Edits to an existing topic still save as they change. Keep existing destructive confirmations.
- Reserve a feedback slot beside the field (below at narrow widths). Show “Saved” only after confirmation and “Could not save” with Retry on failure. Do not claim a failed mapping saved just because topic creation succeeded. Settle an in-flight write before navigating; unresolved attempted writes block Continue until retried or discarded. Skip preserves confirmed edits and discards unsent drafts, not saved data.
- Use `@accomplice/ui` components, shared menus, fields, Radix primitives, and token utilities. Place overlays inside the themed scope and outside the scroller. Add any missing pattern to the library, lab, and design-system doc together. No new style-lint exceptions.
- Focus the step heading on entry and step changes; return focus after an overlay or AI round trip. Keep hidden app controls inert. Tab reaches every control with visible focus, arrows navigate lists and menus, Return activates the focused action, and Escape dismisses the active overlay first without silently leaving or skipping first run. Announce changed status without stealing focus.
- Add synthetic lab specimens for all steps and Profile, including paused setup, empty suggestions, imported and removed VIPs, and pending, saved, and failed edits. Check both themes, both densities, reduced motion, keyboard use, WCAG AA, and measured field alignment at the specified widths.

## Tech spec

### Introduction and overview

Use the per-user service and SQLite writer (ADR-003/004), typed REST and publication checks (ADR-005), AI readiness (ADR-006), Slack setup (ADR-008), durable jobs (ADR-009), and the Mac and design-system stack (ADR-010/012–015). Build on [Slack setup](feature-slack-app-setup-and-connector-health.md), [backfill](feature-slack-history-backfill.md), [live recovery](feature-slack-live-intake-and-gap-recovery.md), [participants](feature-participants.md), [Topics](feature-personal-topics.md), [Attention](feature-attention-policy-and-to-do.md), [AI](feature-ai-provider-configuration.md), the [Settings page](enhancement-settings-page.md), and [grouped views, pins, and triage](feature-grouped-views-pins-and-triage.md) at `88b5699`. Land the service and prove the workflow through the API before landing the client. Use the existing rule set and source authorization model.

**Terms:** Backfill imports older Slack history. Live coverage says whether new activity is covered. An effective profile value is the currently visible choice after applying per-label evidence precedence. An action identity is the `Idempotency-Key` of one write intent; replaying it must not reapply that intent.

### System design and architecture

```mermaid
flowchart LR
    Mac[Mac shell and shared editors] --> API[Contract and SDK over REST]
    API --> W[Service routes and SQLite writer]
    W --> State[Installation setup state]
    W --> Health[Sources coverage and AI route readiness]
    W --> Profile[Participants, Topics, important places]
    W --> Suggest[Suggestions from authorized source records]
    Profile --> Jobs[Durable attention refresh]
    Jobs --> Views[Existing To do and view projections]
    Views --> Mac
```

`apps/service` owns onboarding reconciliation, Slack checklist progress, profile composition, and suggestion reads. Use participant choices, Topics, and the attention important-place repository for edits. `packages/contract` owns strict wire schemas and `packages/sdk` exposes catalog-derived methods. `apps/mac` owns the mode, navigation, editor composition, and existing connection/cache lifecycle. `packages/ui` presents data without calling the API. There is no second policy engine or special onboarding To do.

```mermaid
sequenceDiagram
    participant Mac
    participant API as Service API
    participant W as SQLite writer
    participant J as Attention and views
    Mac->>API: GET onboarding
    API->>W: Read installation state and reconcile readiness
    W-->>Mac: First applicable pending step
    Mac->>API: GET Slack setup progress when opening checklist
    API-->>Mac: Confirmed checklist position
    Mac->>API: PUT manager with action identity after Slack setup
    API->>W: Authorize against current source binding
    W->>W: Commit label replacement, receipt and refresh obligation
    W-->>Mac: Confirmed write
    Mac->>API: POST complete manager with separate action identity
    API-->>Mac: Updated onboarding state
    J->>W: Drain affected rows with priority
    J-->>Mac: Publish judgment and To do through existing live views
```

### Detailed design

#### Installation identity and storage

A per-installation service database is the scope of onboarding and the shared Slack checklist. Every authenticated client of that installation accesses the same records under the constant integer key `1`. This is not the installation secret, a client-supplied ID, a Conversations viewer, a Slack ID, or a source ID. Initialization and pre-connect writes must work before any Conversations viewer or Slack record exists. Profile data still resolves through each domain's current authorized scope; it does not inherit permissions from the setup singleton. With no current Slack binding, return no Slack-backed profile or suggestion data and reject Slack-backed profile writes; personal Topics continue to use their existing viewer scope.

Use migration-discovered Drizzle schemas and normal additive DDL. No seed, legacy conversion, or settings migration. Epoch timestamps use service milliseconds.

| Table | Columns and constraints |
| --- | --- |
| `onboarding` | `installation_key INTEGER PRIMARY KEY CHECK (installation_key = 1)`; `selected_source TEXT NULL CHECK (selected_source IN ('slack'))`; `finished_at INTEGER NULL`. Lazily create on first authenticated read or write; a null finish time means first run has not exited. |
| `onboarding_steps` | `installation_key INTEGER NOT NULL` foreign key to `onboarding` with cascade; `step TEXT NOT NULL` checked against the eight step IDs; `status TEXT NOT NULL` checked against `pending`, `completed`, `skipped`; primary key `(installation_key, step)`. Materialize all eight pending rows in the initialization transaction. |
| `slack_setup_progress` | `installation_key INTEGER PRIMARY KEY CHECK (installation_key = 1)`; `current_step TEXT NOT NULL` checked against `create-app`, `install-app`, `enter-tokens`; `app_created INTEGER NOT NULL` and `app_installed INTEGER NOT NULL` checked booleans defaulting to 0; `revision INTEGER NOT NULL CHECK (revision > 0)`. No row means initial position and revision 0. This can be written from Sources independently of onboarding initialization. |

Any first valid Slack connection uses the same installation records, without copying or rekeying them. Ordinary disconnect and same-identity reconnect preserve the checklist, onboarding milestones, and finish state. A mismatched workspace or Slack account follows existing Sources rejection rules and changes none of this state. Only a successful **Forget setup** under the existing disconnected, unlocked, tombstoned-source guard clears checklist flags and restores the first checklist item; do this in the same writer transaction as Forget, advancing the checklist revision even if the draft was absent. This fences older writes, including writes based on revision 0. Receipt replays return current progress without reapplying the old effect. Forget preserves the selected source kind, other onboarding milestones, and finish state. If Sources then permits a different account or workspace to connect, it uses the reset checklist and the same onboarding record, but no prior Slack-bound choices, suggestions, or coverage are transferred to the replacement binding. An identity locked by ingestion cannot be forgotten or switched in this feature.

Persist checklist position on explicit navigation and advance on “Mark done” for the first two items. “I already have both tokens” jumps to token entry without checking earlier items. Opening Slack or copying the manifest does not change completion. Token verification comes from the committed Sources connection; don't store it as a checklist flag. Failed validation preserves position and uses existing guidance. Restart never restores unsaved tokens.

#### Onboarding transitions

Step order: `welcome`, `connect-slack`, `ai-setup`, `manager`, `vips`, `important-channels`, `owned-topics`, `done`. Connect Slack starts as a source chooser. Important channels is pending but inapplicable until Slack is selected; exclude it from resume and finish eligibility before then. Selecting Slack during a voluntary revisit makes the step available without reopening mandatory first run. Each pending applicable step may be skipped. Manager, VIPs, channels, and topics can be completed without adding values. Navigation alone changes no top-level status. Skipping a completed step is a no-op. A new Complete on a skipped step replaces Skipped if its guard holds.

Reconcile pending Connect Slack when the selected Slack source is connected and `health.live.status === 'current'`; credential validation, a socket open, or backfill completion alone does not qualify. Reconcile pending AI setup when all language-task routes report `ready` through existing readiness resolution; exclude embeddings. On onboarding reads and actions, reconcile in the writer using committed state without running network probes. Explicit completion uses the same guard when the milestone is not already completed. Completed steps are milestones, not ongoing health indicators. Skipped stays sticky until explicit completion on revisit. Serialize Skip and readiness decisions; if completion already committed, Skip does not overwrite it. The waiting client refreshes without repeatedly sending Complete writes.

Return `nextStep` as the first applicable pending step or null. Done Complete or Skip sets `finished_at` with its terminal status only after the other applicable steps are terminal. Resume from `nextStep`, not the last tab; the Slack checklist has its own position. Read errors show shared loading/error and Retry, not a fresh Welcome over unknown state.

#### REST contract

Use installation authentication, strict route schemas, and existing error envelopes. All writes require `Idempotency-Key` bound to method, path, normalized params, and body. Identical replay does not repeat the effect; reused key with a different intent returns 409. For authorized reads and sensitive replays use current visibility, not details stored in receipts. Validate participant and place IDs using the corresponding domain schemas.

| Method and path | Request and success response |
| --- | --- |
| `GET /v1/onboarding` | `200 Onboarding`: ordered `steps: [{id, status, applicable}]`, `selectedSource: 'slack' \| null`, `nextStep: StepId \| null`, `finishedAt: timestamp \| null`. |
| `POST /v1/onboarding/steps/:step` | `{action: 'complete' \| 'skip'}`. Connect Slack alone also accepts `{action: 'select-source', source: 'slack'}` before credentials exist. `200 Onboarding`; 409 for unmet guards or inapplicable steps. |
| `GET /v1/sources/slack/setup-progress` | `200 Checklist`: `{currentStep, appCreated, appInstalled, revision}`. Absent draft uses initial defaults and revision 0. Existing Sources read supplies connection, validation, and health. |
| `PUT /v1/sources/slack/setup-progress` | `{revision, action: 'visit' \| 'mark-done', step: ChecklistStepId}`. `visit` changes position; `mark-done` accepts only the first two items and sets the corresponding flag and advances. `200 Checklist`; exact replay precedes the revision check, a new write at a stale revision gets 409. Refetch before retrying a conflicting new intent. |
| `GET /v1/profile` | `200 Profile`: `manager: PersonValue \| null`, `vips: PersonValue[]`, `team: PersonValue[]`, `importantChannels: ChannelValue[]`, `topicsByRelationship: {owner: TopicValue[], contributor: TopicValue[], following: TopicValue[]}`. `PersonValue`: `participantId`, `name`, `origin`, `state: 'present' \| 'removed'` (removed entries only in VIPs). `ChannelValue`: `placeId`, `sourceId`, `name`, `origin`. `TopicValue`: `topicId`, `name`, `description`, `status`, `origin` of the specified relationship. Origin is `source`, `inference`, or `user`. Existing Topics detail supplies edit revisions and mappings. |
| `PUT /v1/profile/manager` | `{participantId}`; `204`. Set one user-origin Manager, replacing all other user-origin Manager choices. No directory override or clear-manager action in this release. |
| `POST` / `DELETE /v1/profile/vips/:participantId` | No body; `204`. Add or remove VIP with user origin. |
| `POST` / `DELETE /v1/profile/important-places/:placeId` | No body; `204`. Add or remove the viewer's important flag on a currently visible Slack channel. |
| `GET /v1/profile/suggestions` | `200 Suggestions`: `people: [{participantId, name, score, importedVip}]`, `channels: [{placeId, sourceId, name, score}]`, `topicStarters: [{placeId, sourceId, name}]`, `history: {from: timestamp \| null, to: timestamp \| null, messagesConsidered: nonnegative integer, status: 'not-started' \| 'loading' \| 'complete' \| 'limited'}`. No visible history yields empty lists and honest coverage. |

Use 400 for malformed input or visible but ineligible targets, 401 for missing or invalid installation authentication, 404 for missing or inaccessible target IDs without distinction, 409 for conflicts, and the existing 503/unexpected 5xx envelopes. Check current visibility in the transaction before adds, deletes, and no-op deletes; do not expose a successful sensitive replay for a now-inaccessible target. For search, reuse paginated Participants and Slack mapping-options reads; restrict people pickers to visible human participants other than the user and channel pickers to visible public/private channels. Existing credential, AI, participant, and topic contracts otherwise remain unchanged.

#### Profile edits, access, and affected work

- Compose reads from effective labels and authorized topic and important-place projections. No separate profile store. Show user removal from the VIP ledger for a visible person even if the effective label is absent. A suggestion's imported VIP flag describes Slack evidence, not the winning label. Read the visible user Manager choice first, then the effective relationship. Manager replacement is one transaction, preserving other labels and source facts. An unchanged intent does not add a ledger entry or duplicate work; setting a source-supplied label directly is a user-origin edit.
- **Loss of access is not a profile edit.** Keep VIP additions and removals and important-channel flags in their original scopes. While a target is inaccessible, omit it from every profile and search response and do not use its choice as a judgment signal. Do not clean it up or allow a delete by hidden ID; a delete returns the same 404 as a missing target. If access returns to the same authorized participant anchor or source place, resolve the retained choice against current evidence again. A VIP removal still suppresses a source VIP; an important-channel flag becomes effective again. Use existing access withdrawal and re-admission paths to re-judge permitted affected items. Never transfer a choice across a different Slack binding or expose a lost target in its why.
- Use existing topic create and revisioned patch routes, supplying the chosen relationship explicitly. Use existing topic mapping routes. If creation succeeds but a mapping fails, keep the created topic and show the mapping failure at that field. Retry only that mapping against the current revision. Replay uncertain creation using the original key. Explicit channel mappings work without AI and do not override a user's explicit exclusion.
- Commit the effective edit and its affected-row work or durable discovery obligation together. Reuse participant relationship observers and author/support lookups, Topics' membership and relationship hooks, and Attention's important-place lookup. Include old and new manager rows, including visible asks and activity used by those rules; for VIPs, include rows consuming affected participant signals. Include rows with qualifying placements for a channel; for topics, cover prior and new membership and refresh existing members on relationship-only edits. Mapping edits queue existing reassignment at commit; each resulting membership change queues Attention in its publication transaction.
- Use the existing Attention backlog and drain, not one live job per matched row. For large impact scopes, store a keyed scope and cursor in the durable jobs mechanism at commit; page through authorized indexes and deduplicate row triggers. Schedule affected rows currently in To do or judged high ahead of ordinary affected rows, with stable row-ID order within each tier; keep the eight-row judge drain bound and yield between batches. Recheck binding, access, and profile/topic inputs at execution and publication. A rollback leaves neither an edit nor work. Existing live projections move rows without changing done/mute choices. No new judgment rules are introduced.

#### Suggestion ranking and refresh

Use committed records within the current Slack binding's initial backfill window. Read only locally stored, currently visible, nondeleted messages. Deduplicate canonical Slack message identities and use typed reply and mention references instead of parsing text or assuming channel co-membership means direct interaction. Exclude the viewer, bots, agents, and inaccessible participants before ranking people.

- **People:** Count one point per user message to that person in a one-to-one DM, by typed direct mention, or by reply to their visible message. Count a person at most once per user message. Return the top 20 positive scores, descending score then ascending canonical participant ID. Mark current permitted imported VIP evidence. An already imported VIP need not rank to appear in Profile.
- **Channels:** For each visible public/private channel, count the user's messages plus others' messages that mention the user (at most one point per message). Return the top 20 positive scores, descending score then ascending place ID. Topic starters are the top five positive channels by the user's own message count, with the same tie-break. These are mapping options, not inferred topics.
- **Coverage and refresh:** Report the timestamps of the oldest and newest admitted messages examined and the distinct count, not a promise of continuous coverage. Sources health supplies import progress and limits. On the existing five-second loading cadence, refresh suggestions for the active step as committed history arrives; also refresh on mount, reconnection, and access invalidation. Coalesce reads, hold permission-sensitive cached data until reconciliation, preserve focused options when still permitted, and never overwrite a draft with a suggestion. When results are empty, explain that no suggestions are available and leave search or Skip usable.

### Security, privacy, and compliance

Use per-installation auth, SQLite writer fencing, and the committed-log publication permit for profile, searches, and suggestions. Filter supporting evidence before counting scores. If access changes between read and publication, reject or rebuild the result. Keep names, ranks, content, tokens, and secret references out of change events, logs, and receipts. Use parameterized queries and render topic and Slack text as text. Keep token input and activation on the existing masked input and Keychain path, never in setup state or query caches. Fixtures and screenshots use invented data only.

### Observability

Record operation, outcome code, and duration using existing service logging. Track suggestion read failures, pending profile refresh obligations, drained rows, and age of the oldest queued refresh through existing job diagnostics. Expose readiness and delays through existing health. Use existing failure reporting for exhausted retries or stalls; no new hosted alerts or analytics.

### Testing plan

- **Unit and contract:** Pin transition order, applicability, skips and revisits, independent gates, validation, and idempotent retries. Verify checklist reset revisions and conflict behavior. Pin score ties, incremental coverage, deduplication, and effective versus imported VIP state. Exercise priority and drain bounds with more than eight affected rows.
- **Service setup and recovery:** Start the emitted service on a fresh database. Assert no Slack record or Conversations binding, choose Slack, move to `enter-tokens`, stop and restart, and assert the client-facing next step is Connect Slack and the checklist still opens on token entry. Connect the first valid identity with no change to the setup key. Test same-identity reconnect and rejection of mismatched reconnect; where Forget is allowed before the identity lock, assert defaults at a greater revision, stale-write rejection, preserved onboarding state, and permitted replacement connection without transfer of Slack-bound data. Once locked, Forget remains rejected. Verify behind versus current-plus-loading, AI skip with needs-setup jobs, and crash recovery of committed re-judgment work.
- **Access and suggestions:** Include a bot, an agent, and a private channel that is left during the fixture. Assert the channel and its evidence disappear from all suggestion results, including people scores. Revoke access after marking a channel important and recording VIP choices; assert that hidden values neither appear nor affect judgments and hidden deletes get 404. Restore access to the same targets and assert that important status and user VIP add/remove behavior return without a new write. Fence revocation between read and publication.
- **Judgment walkthrough:** Seed Priya's outgoing reply to the future manager in a separate visible planning channel inside the imported window and assert the manager ranks in suggestions. In the distinct DM, seed the manager's admitted open question and assert zero messages from Priya and no other input rule. Before the profile edit assert watch with “A message from a person”; after setting the manager by API assert input/high, “Manager asks you,” and To do membership. On a separate stable non-high conversation, add and remove important-channel status and assert a one-level shift and reversal with “Important place” only while set. Create Launch as Owner and map `#platform`; assert the rollout belongs and matches “Something you own.” With deterministic model/ask evidence and AI ready, assert input with “Your decision on something you own.” Switch to Following and assert the ownership match goes away without removing mapping membership. Ownership alone does not manufacture an ask. Remove an imported VIP and sync the unchanged source evidence; verify the user removal still wins. Wait on commits or bounded helpers, not sleeps.
- **Client and lab:** Drive the full flow with a fake SDK that includes the suggested manager and the pre-seeded imported VIP. Verify manager selection from the suggestions list, each Skip, restart before credentials, resume after setup, voluntary revisit, AI return, backfill notices, and failed or uncertain saves. Verify one primary action during new-topic creation, no automatic creation while typing, and save-on-change of existing topics. Check Settings entry and field edges, shared controls, lab accessibility at the specified sizes and preferences, and no regression to grouped views, pins, or triage. Use documented Nx targets and integration phases.

### Alternatives considered

- **Key progress by Slack viewer or keep it in the client:** A Slack viewer does not exist at the point when setup starts; local state also fails to keep both checklist entry points in sync. Use the per-installation database singleton.
- **Save a single profile form at the end:** Simpler batching, but risks losing progress and conflicts with the shared Settings editors. Save independent edits; commit a new topic draft explicitly before autosaving its edits.
- **Delete choices on access loss:** That would turn a source permission change into an unasked-for profile edit and lose user VIP removals on restoration. Keep choices dormant and authorized reads fail closed.
- **Re-judge everything on every edit:** Simpler dispatch, but delays relevant work during imports. Target and prioritize affected rows.

### Risks and mitigations

- **Slow Slack or AI setup feels blocked.** Separate the two coverage axes, show retry guidance, and let the user skip without claiming readiness.
- **A late response leaks a withdrawn option or restores a stale judgment.** Reuse current-binding checks, authorization publication fences, and cache holds during reconciliation.
- **Shared Settings and onboarding controls diverge.** Use the same editor and SDK code, then test both placements, confirmation feedback, keyboard navigation, and restore focus.

## Task list

Land the service stories and synthetic integration proof before the client stories. This list describes planned work only.

- [ ] **Story: Durable setup state**
  - [ ] **Task: Add installation-scoped onboarding state and routes**
    - **Description**: Add the singleton and step schema, writer transitions, readiness reconciliation, Contract entries, and SDK methods.
    - **Acceptance criteria**:
      - [ ] Fresh reads with no source or Conversations viewer return Welcome and all eight statuses; the Slack-only profile step is inapplicable before source selection.
      - [ ] Contract tests cover Complete, Skip, selection, Finish, readiness conflicts, exact retries, and revisit without resetting finish state.
    - **Dependencies**: None
  - [ ] **Task: Persist and reset the shared Slack checklist**
    - **Description**: Add singleton checklist reads and revisioned writes, and reset the draft in the successful Forget transaction.
    - **Acceptance criteria**:
      - [ ] Pre-connect restart preserves position and flags, without storing token drafts; both callers read the same records.
      - [ ] Permitted Forget resets the draft and advances its revision without resetting onboarding; stale writes and replays do not restore an old draft.
      - [ ] First connection, same-identity reconnect, and rejected identity mismatch never rekey or orphan setup records.
    - **Dependencies**: None
- [ ] **Story: Authorized profile APIs and refresh**
  - [ ] **Task: Compose Profile and participant edits**
    - **Description**: Add the typed profile read and Manager and VIP actions using existing per-label choices and authorized projections.
    - **Acceptance criteria**:
      - [ ] Profile returns origins for manager, VIPs, team, important channels, and topics by relationship, and shows visible user VIP removals.
      - [ ] Manager replacement is atomic and preserves unrelated labels and source evidence; idempotent retries don't duplicate choices.
      - [ ] A hidden VIP's retained choice has no effect, direct deletion returns 404, and same-target re-admission restores user precedence through sync.
    - **Dependencies**: None
  - [ ] **Task: Wire important-channel edits**
    - **Description**: Use the attention important-place repository for authorized flag changes and readback.
    - **Acceptance criteria**:
      - [ ] Only currently visible Slack channels can be added or removed; DMs are ineligible and withdrawn IDs return 404.
      - [ ] A withdrawn flag is not exposed or applied, returns on access restoration to the same place, and never transfers to a new Slack binding.
    - **Dependencies**: Task: Compose Profile and participant edits
  - [ ] **Task: Prioritize durable re-judging**
    - **Description**: Route participant, channel, and topic impact through targeted, transactional obligations and bounded Attention work.
    - **Acceptance criteria**:
      - [ ] Tests cover both manager endpoints of replacement, channel removal, relationship-only and mapping edits, cancellation by rollback, restart, and access changes.
      - [ ] Affected To do and high items dispatch before ordinary affected rows; the drain admits at most eight rows at once and excludes unaffected rows.
    - **Dependencies**: Task: Compose Profile and participant edits; Task: Wire important-channel edits
  - [ ] **Task: Rank authorized Slack suggestions**
    - **Description**: Add the typed suggestion response from currently permitted backfill records, with rank, starter mappings, VIP flag, and history covered.
    - **Acceptance criteria**:
      - [ ] Fixtures pin the scores, order, limits, imported VIP flag, and growing coverage.
      - [ ] A left channel contributes neither an option nor a score, bots and agents are absent from people results, and revoked data cannot publish late.
    - **Dependencies**: Task: Compose Profile and participant edits
  - [ ] **Task: Prove setup and profile through the service API**
    - **Description**: Run synthetic SDK scenarios against the emitted service for setup, restart, and profile-driven judgment changes.
    - **Acceptance criteria**:
      - [ ] Restart before any viewer exists resumes Connect Slack and exact checklist position; reconnect and permitted Forget/replacement follow installation scope and Sources guards.
      - [ ] Priya's manager ranks via a reply outside the DM; the DM remains unwritten by Priya. The DM, important place, launch topic, and imported VIP cases assert the specified judgments and provenance.
    - **Dependencies**: Task: Add installation-scoped onboarding state and routes; Task: Persist and reset the shared Slack checklist; Task: Prioritize durable re-judging; Task: Rank authorized Slack suggestions
- [ ] **Story: First-run shell and source setup**
  - [ ] **Task: Add the full-window first-run shell**
    - **Description**: Drive first run from service state, render flat navigation and Done, and keep the hidden app inert.
    - **Acceptance criteria**:
      - [ ] Welcome, source tags, status treatments, skip and revisit, Done eligibility, and routing to To do follow the design.
      - [ ] Fake SDK tests cover every Skip and a fresh client reading recorded progress; unavailable service does not show a false fresh Welcome.
    - **Dependencies**: Task: Prove setup and profile through the service API
  - [ ] **Task: Share the Slack checklist and progress panel**
    - **Description**: Mount one checklist in first run and Sources and use shared progress and health UI.
    - **Acceptance criteria**:
      - [ ] Connect stays in place and resumes after leaving for Slack or restarting without re-entering the checklist position.
      - [ ] Recent results, backfill progress, rate limits, and live lag are distinguishable without a new banner or waiting for all history.
    - **Dependencies**: Task: Add the full-window first-run shell
  - [ ] **Task: Route to AI settings and back**
    - **Description**: Open existing AI Settings and restore the onboarding step on return with refreshed readiness.
    - **Acceptance criteria**:
      - [ ] Copy distinguishes model-dependent work from working formal views; returning ready, returning unready, and skipping are covered.
    - **Dependencies**: Task: Add the full-window first-run shell
- [ ] **Story: Shared editors and interface verification**
  - [ ] **Task: Share manager, VIP, and channel editors**
    - **Description**: Mount the same controls in onboarding and their Settings homes, using visible search, suggestions, and field feedback.
    - **Acceptance criteria**:
      - [ ] Edits save with origins, reserved feedback, and Retry; suggestions arrive without applying values or stealing focus.
      - [ ] Profile and pickers withhold withdrawn values during reconciliation, including previously saved VIPs and channels.
    - **Dependencies**: Task: Share the Slack checklist and progress panel
  - [ ] **Task: Share topic editing and update Settings navigation**
    - **Description**: Move Topics into Profile, reuse its editor in first run, and update Settings order and entry behavior.
    - **Acceptance criteria**:
      - [ ] A new draft creates only on explicit Create topic, which is secondary to Continue in first run; existing topic edits save on change and mapping retry cannot duplicate creation.
      - [ ] Profile opens first; the five main sections appear in the specified order. Important channels live in Sources; source-warning and direct Keyboard entry still work.
    - **Dependencies**: Task: Share manager, VIP, and channel editors
  - [ ] **Task: Verify the walkthrough and design system**
    - **Description**: Add synthetic fake-SDK and lab browser cases for the finished UI, including keyboard, failures, field edges, and widths.
    - **Acceptance criteria**:
      - [ ] A fake-SDK user picks the proposed manager from suggestions and completes Priya's flow; skip, voluntary revisit, failed saves, and restart are usable without a pointer.
      - [ ] Style lint has no new exceptions. Lab passes accessibility and alignment in both themes and densities at 1280, 900, 680, and 360px and respects reduced motion.
    - **Dependencies**: Task: Route to AI settings and back; Task: Share topic editing and update Settings navigation
  - [ ] **Task: Update agent documentation**
    - **Description**: Record the new service, profile and client wiring in the code map and supporting wiki notes.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` maps installation setup state, the profile and suggestion routes, the refresh path, and first-run and Settings › Profile modules.
      - [ ] Storage and API notes cover the singleton and permission rules; the design-system doc covers shared controls, specimens and revised Settings behavior.
    - **Dependencies**: Task: Verify the walkthrough and design system
