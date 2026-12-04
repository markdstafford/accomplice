---
created: 2026-12-04
last_updated: 2026-12-04
status: complete
issue: 23
specced_by: autocatalyst
---
# First-run Slack setup and attention profile

## What

Accomplice guides a new user from an empty app to To do. The user chooses a source, connects Slack, and sees which activity has arrived and what is still loading. They can set up AI without leaving first run, then tell Accomplice who their manager is, who their VIPs are, which channels matter, and which topics they own.

Accomplice suggests people and channels from Slack activity the user can see. It never applies a suggestion for them. Setup resumes after a restart. The user can change their choices later, and Accomplice re-judges the conversations that those changes can affect.

## Why

An empty To do gives a new user no way to tell whether Accomplice is working. Even after messages arrive, the app cannot know which person is the user's manager or which project the user owns. A few explicit choices make To do useful sooner. Saving progress lets the user stop and return without starting over.

## Personas

- **Priya: product manager** — Owns several features and needs to see decisions that wait on her, even when nobody tags her.
- **Enzo: engineering manager** — Wants useful Slack triage while waiting for AI setup or older history, and expects to change his choices as his work changes.

## Narratives

### Priya gets to a working To do

Priya opens Accomplice on a fresh database and picks Slack on Choose a source. Connect Slack and Important channels appear next to each other. She follows the Slack checklist in place and returns from Slack's site to the same item. When live coverage is current, she continues to Important channels and marks `#platform` important as older messages arrive.

Priya validates the language routes in Set up AI without leaving first run. She picks her manager from suggested people: she replied to the manager in a visible planning channel, though she's never written in their DM. She keeps an imported Slack VIP and creates Launch with a description, Owner as her relationship, and `#platform` as a mapping. From Topics you own, she presses Finish. In To do, her manager's open DM question rises to input, high, with “Manager asks you” as the reason. An untagged rollout discussion also enters To do because it belongs to Launch and a decision is waiting on Priya.

### Enzo stops and comes back

Enzo quits after installing the Slack app but before submitting tokens. On reopening, he returns to Connect Slack at the checklist item where he stopped. He connects Slack, sees a rate-limit delay for older history, and skips Important channels and AI. He skips the remaining profile choices and presses Finish on Topics you own. To do opens without waiting for history; views and formal rules work while jobs that need language models report that setup is needed.

Later, Enzo opens Settings, which opens on Profile. He removes a Slack-imported VIP and sees “Removed by you.” A subsequent Slack sync does not restore the label. He manages important Slack channels under Sources, next to the source they belong to.

## User stories

**Priya gets to a working To do**

- Priya can choose Slack and see its steps appear in the same list.
- Priya can connect in place and distinguish older history loading, new activity lag, and Slack rate-limit delays.
- Priya can mark important channels while suggestions are still arriving.
- Priya can validate AI routes in place without switching to Settings.
- Priya can find her manager by suggestion or search and keep or remove imported VIPs.
- Priya can create a topic with a relationship and optional mappings, then finish on To do and see why existing conversations moved there.

**Enzo stops and comes back**

- Enzo can close the app during the checklist and resume without stored token drafts.
- Enzo can skip steps, revisit them, and finish without requiring Slack or AI setup.
- Enzo can see which features wait for AI and use the ones that do not.
- Enzo can edit his profile in Settings and important channels with the Slack source.
- Enzo can see the origin of a value and trust that Slack sync won't undo his VIP removal.

## Goals

- Start on Welcome on a fresh database with no source. After client and service restart, resume the first applicable pending step and the saved checklist position even before credential submission.
- Show no Slack-specific steps until Slack is selected. After selection, show Connect Slack and Important channels next to each other before Set up AI.
- Validate language routes inside first run. Allow Finish from Topics you own after the other applicable steps are terminal, even if history is loading or setup was skipped. Open the shipped To do; never write a suggested profile value automatically.
- In a synthetic fixture, move an open manager DM from watch to input, high; raise and restore channel importance on add and remove; and add the ownership match as Owner and remove it as Following. Exclude inaccessible data and nonhuman people candidates from suggestions.
- Pass keyboard and automated accessibility checks on each first-run step and Profile. Verify layouts at 1280, 900, 680, and 360px in both themes and densities.

## Non-goals

- Directory integration, editing Team, learning profile values beyond suggestions, or proposing corrections to the profile or policy.
- Automatic topic extraction or changes to the default judgment rules, To do, grouped views, pins, or triage.
- Connecting a source other than Slack, switching a locked Slack identity, or installing the app or background service (#24).
- Compatibility or migration paths for stored settings, or importing legacy client drafts. Use normal schema additions for new service data only.

## Design spec

### First-run flow

```mermaid
flowchart TD
    W[Welcome] --> S[Choose a source]
    S -->|Select Slack| C[Connect Slack]
    S -->|Skip| A[Set up AI in place]
    C -->|Live current or Skip| I[Important channels]
    I -->|Continue or Skip| A
    A -->|Ready and Continue, or Skip| M[Manager]
    M --> V[VIPs]
    V --> T[Topics you own]
    T -->|Finish and other applicable steps terminal| D[To do]
    T -->|Finish with another step pending| P[List remaining steps and link to first]
    P -->|Resolve remaining steps| T
```

This is the default order, not a wizard lock. Any visible step can be opened from the flat left column. Continue completes the step and opens the first applicable pending step; Skip sets a separate status without undoing saved edits. Leaving a step through the column is not Skip. Before Slack is selected, show only Welcome, Choose a source, Set up AI, Manager, VIPs, and Topics you own. Selecting Slack inserts **Connect Slack** and **Important channels**, in that order, between Choose a source and Set up AI. Both new rows carry a squared Slack tag. Neither row nor tag is shown before selection. Skipping Connect Slack does not deselect Slack; Important channels still appears and can be skipped even if there is no connection yet.

The last row is **Topics you own**, whose primary action is **Finish**. There is no visible Done row. If other applicable steps remain pending, Finish leaves the user on Topics you own, names the steps that remain, and links to the first. Skipping Topics you own records the skip and discards its unsent draft; it goes to the first pending step, or stays on Topics you own if none remain. Finish is still required. After finishing, ordinary launch opens the app. A **Get started** link in Settings › Profile reopens recorded steps without clearing them; leaving a voluntary revisit returns to the app without making first run mandatory again.

### Shell and visual reference

Use the shipped [Settings page](enhancement-settings-page.md) and lab specimens as the visual reference. First run takes the whole window, hides the app settings button and normal view actions, and uses the toolbar title `Get started › <step>`. Use a flat list, empty rings for pending steps, and green checks for completed steps. Give skipped rows an empty ring and visible and spoken “Skipped” status. The current row uses the tint and 500-weight text; mute later rows without disabling them.

Use the Settings content column, at most 680px wide and aligned to the 16px text edge. At narrow widths, wrap navigation above the content, stack full-width controls, and reserve feedback space under labels. The page must not require horizontal scrolling at 360px.

```text
Before selection                         After selecting Slack
Get started › Choose a source            Get started › Important channels

Welcome                                  Welcome
Choose a source                          Choose a source
Set up AI                                Connect Slack        [Slack]
Manager                                  Important channels  [Slack]
VIPs                                     Set up AI
Topics you own                           Manager
                                         VIPs
Slack                                    Topics you own
Other sources   Coming later
[Continue]  Skip                         [Search Slack channels                 ]
                                         Suggestions will appear as history loads.
                                         [Continue]  Skip
```

### Step content and shared controls

| Step | Behavior |
| --- | --- |
| Welcome | Explain that Accomplice shows conversations that may need attention. Primary action: Get started. |
| Choose a source | Offer Slack as the only selectable source and show unavailable sources as “Coming later.” Continue with Slack selected records the choice and opens the first pending step. Skip without a selection leaves Slack steps hidden. |
| Connect Slack | Mount the same checklist as Settings › Sources, in place. Finished items collapse to lines with green marks; the current item is open on a sunken panel; later items are muted. Opening Slack or copying the manifest does not verify setup. Restore the confirmed item on return without repopulating tokens. After credential save, show progress; allow Continue once the live milestone is met, without waiting for history. |
| Important channels | Reuse the control from the Slack source in Settings. Show saved values, suggestions and search across currently visible Slack channels, not DMs. If suggestions are empty and import is still loading or starting, say “Suggestions will appear as history loads.” Keep search available before suggestions arrive and Skip usable even before a connection. Without a connection, explain that search needs Slack and link to Connect Slack. |
| Set up AI | Mount the existing Settings › AI setup editor within this step, in the same 680px column. Share the component, save and validation feedback, and credential handling. Say that summaries, asks, and model rules wait for AI, and that Slack, views, and formal rules still work. When language routes report ready, show Continue. Leaving unready through the list keeps the step pending. Skip leaves route settings and model jobs alone. Do not open Settings or add a return screen. |
| Manager | Reuse the Profile single-person picker; offer suggestions and type-ahead across visible people. Save on selection, not on suggestion. |
| VIPs | Reuse the Profile picker and list. Effective imported VIPs appear checked with a Source tag. Leaving them checked writes nothing. A removal unchecks the VIP and shows “Removed by you” with a User tag, including after later sync. |
| Topics you own | Reuse the Profile editor. Allow multiple topics with name, description, status (default Active), relationship (default Owner here; Contributor and Following are alternatives), and optional suggested channel mappings. Never preselect a mapping. Finish checks remaining steps. Skip never submits a new-topic draft. |

Use one primary action at the current point in each step and a secondary Skip. Keep the current editor action primary while Slack or AI needs an explicit save/check; after readiness, Continue is primary and further editor actions are secondary. Use US English, without slogans or step counts. After credential save, show committed import progress, retry times, and history limits through shared source patterns. Separate “Older history is still loading” from “New activity is behind.” Use existing view data for a read-only summary of recent imported results; use the usual live views once first run exits. Use the amber toolbar control for degraded health, routing to Connect Slack during first run and Sources in the normal app. Add no new banner style or trouble affordance when healthy; import progress is not a trouble notice.

### Settings, save feedback, and accessibility

- Show **Profile, Sources, AI, Keyboard, Appearance** in that order. Normal entry opens Profile. The source warning opens Sources directly and the shortcuts sheet still opens Keyboard. Keep the installed-only Background Service entry after the main sections. Move Topics into Profile rather than keeping a separate nav entry.
- Profile holds manager, VIPs, and topics. Important channels are edited on the Slack source in Settings, not Profile. Team has no control. Keep `Settings › <section>` in the toolbar and align Profile fields on both edges. Use squared Source, Inference, and User tags, not pills.
- Save selections and toggles on change and existing topic text on blur. **Exception for new topics:** use an explicit **Create topic** action to commit a valid draft so typing does not create an unfinished topic. It is a secondary editor action during first run; Finish is the primary step action. Create or discard an unsubmitted draft before Finish, or use Skip to discard it. Existing topics still save as edited. Preserve existing destructive confirmations.
- Reserve field feedback space. Show “Saved” only on confirmation and “Could not save” with Retry on failure. Settle an in-flight write before navigation; block Continue or Finish on unresolved attempted writes until retried or discarded. Skip preserves confirmed edits. Topic creation success does not imply that a separate mapping saved. In AI, retain the existing field save and route validation feedback; distinguish a saved configuration from a ready route.
- Use `@accomplice/ui`, shared menus and fields, Radix primitives, and token utilities. Overlays stay within the themed scope and outside the scroller. Add missing patterns to the library, lab, and design-system doc together. No new style-lint exceptions.
- Focus the step heading on entry and transitions; restore focus after overlays. Keep the hidden app inert. Tab reaches every control with visible focus, arrows navigate lists and menus, Return activates the focused action, and Escape dismisses overlays first without silently leaving or skipping first run. Announce changes without stealing focus during background refresh. Include synthetic lab specimens for all steps and Profile, with pre-choice and post-choice lists, early channel loading, AI validation states, and edit feedback.

## Tech spec

### Introduction and overview

Use the per-user service and SQLite writer (ADR-003/004), typed REST and publication checks (ADR-005), AI readiness (ADR-006), Slack setup (ADR-008), durable jobs (ADR-009), and the Mac and design-system stack (ADR-010/012–015). Build on [Slack setup](feature-slack-app-setup-and-connector-health.md), [backfill](feature-slack-history-backfill.md), [live recovery](feature-slack-live-intake-and-gap-recovery.md), [participants](feature-participants.md), [Topics](feature-personal-topics.md), [Attention](feature-attention-policy-and-to-do.md), [AI](feature-ai-provider-configuration.md), the [Settings page](enhancement-settings-page.md), and [grouped views, pins, and triage](feature-grouped-views-pins-and-triage.md) at `88b5699`. Land the service and API integration proofs before the client. Use the existing rule set and source authorization model.

**Terms:** Backfill imports older Slack history. Live coverage says whether new activity is covered. An effective profile value is the currently visible choice after per-label evidence precedence. An action identity is the `Idempotency-Key` of one write intent; replaying it must not reapply that intent.

### System design and architecture

```mermaid
flowchart LR
    Mac[Mac shell and shared Slack, AI and profile editors] --> API[Contract and SDK over REST]
    API --> W[Service routes and SQLite writer]
    W --> State[Installation setup state]
    W --> Health[Sources coverage and AI route readiness]
    W --> Profile[Participants, Topics, important places]
    W --> Suggest[Suggestions from authorized records]
    Profile --> Jobs[Durable attention refresh]
    Jobs --> Views[Existing To do and view projections]
    Views --> Mac
```

`apps/service` owns onboarding reconciliation, Slack checklist progress, profile composition, and suggestion reads. Use participant choices, Topics, and the attention important-place repository for edits. The Contract owns wire schemas and the SDK exposes catalog-derived methods. `apps/mac` owns navigation, editor composition, and the existing connection/cache lifecycle; `packages/ui` renders data without calling the API. Extract the setup portion of the existing AI Settings component as needed, reusing the same provider, credential, and route editor and SDK calls in both places. Settings-only views such as usage are not extra onboarding steps. There is no second editor, policy engine, or onboarding To do.

```mermaid
sequenceDiagram
    participant Mac
    participant API as Service API
    participant W as SQLite writer
    participant J as Attention and views
    Mac->>API: GET onboarding
    API-->>Mac: Applicable steps and next step
    Mac->>API: POST choose-source with select-source slack
    API->>W: Persist selection and complete chooser atomically
    API-->>Mac: Connect Slack and Important channels applicable
    Mac->>API: GET Slack setup progress when opening checklist
    API-->>Mac: Confirmed checklist position
    Mac->>API: Save and validate AI using existing routes in place
    Mac->>API: GET onboarding
    API-->>Mac: AI milestone reconciled from committed readiness
    Mac->>API: PUT manager with action identity
    API->>W: Authorize and commit label replacement, receipt and refresh
    J-->>Mac: Publish updated judgment through existing live views
    Mac->>API: POST owned-topics with finish
    API->>W: Verify other applicable statuses and commit finish marker
    API-->>Mac: Finished state; open To do
```

### Detailed design

#### Installation identity and storage

The per-installation database scopes onboarding and the shared Slack checklist. Authenticated clients of that installation use the constant integer key `1`. It is not a secret, a client-supplied ID, a Conversations viewer, or a Slack/source ID. Pre-connect reads and writes work without a Slack record or Conversations binding. Profile data still resolves within each domain's current authorized scope. Without a Slack binding, return no Slack-backed profile or suggestion data and reject Slack-backed profile writes; personal Topics keep their existing viewer scope.

Use migration-discovered Drizzle schemas and additive DDL, with no legacy conversion, seed, or settings migration. Timestamps use service epoch milliseconds.

| Table | Columns and constraints |
| --- | --- |
| `onboarding` | `installation_key INTEGER PRIMARY KEY CHECK (installation_key = 1)`; `selected_source TEXT NULL CHECK (selected_source IN ('slack'))`; `finished_at INTEGER NULL`, the only finish marker. Lazily initialize on authenticated read or write. |
| `onboarding_steps` | `installation_key INTEGER NOT NULL` foreign key to `onboarding` with cascade; `step TEXT NOT NULL` checked against the eight IDs below; `status TEXT NOT NULL` checked against `pending`, `completed`, `skipped`; primary key `(installation_key, step)`. Initialize all eight rows as pending in the same transaction. No `done` row. |
| `slack_setup_progress` | `installation_key INTEGER PRIMARY KEY CHECK (installation_key = 1)`; `current_step TEXT NOT NULL` checked against `create-app`, `install-app`, `enter-tokens`; `app_created INTEGER NOT NULL` and `app_installed INTEGER NOT NULL` checked booleans defaulting to 0; `revision INTEGER NOT NULL CHECK (revision > 0)`. Absence means initial position and revision 0. Sources can write this independently of onboarding initialization. |

The first valid Slack connection uses those records without rekeying. Disconnect and same-identity reconnect preserve progress, milestones, and finish state. A mismatched account or workspace follows existing rejection rules and changes none of them. Successful **Forget setup**, under the existing disconnected, unlocked, tombstoned-source guard, resets the checklist in the same transaction and advances its revision even if no draft existed. Stale writes and receipt replays cannot restore an old draft. Forget preserves selected source kind, other onboarding milestones, and finish state. An allowed replacement connection uses the reset checklist and the same onboarding record; do not transfer choices, suggestions, or coverage to a different Slack binding. Locked identity switching remains unsupported.

Persist checklist position on explicit navigation; “Mark done” sets the corresponding manual flag and advances the first two items. “I already have both tokens” jumps to token entry without checking earlier items. Opening Slack or copying the manifest does not change completion. Credential verification comes from committed Sources state. Failed validation preserves position and existing guidance. Never restore unsaved tokens after restart.

#### Onboarding transitions and finish

Stable order: `welcome`, `choose-source`, `connect-slack`, `important-channels`, `ai-setup`, `manager`, `vips`, `owned-topics`. `connect-slack` and `important-channels` are pending but inapplicable until the source choice is Slack. Exclude inapplicable steps from display, resume, and finish eligibility. Choosing Slack during a voluntary revisit makes both available without reopening mandatory first run. `select-source` on `choose-source` commits the selection and completes that step atomically, including on revisit after Skip. `complete` alone cannot choose a source. Skipping a previously completed step does not clear it or the choice.

Reconcile pending Connect Slack only when Slack is selected, connected, and `health.live.status === 'current'`. A credential probe, open socket, or history completion alone is insufficient. Reconcile pending Set up AI when every language-task route reports `ready` through the existing resolver; embeddings are not required. The shared AI editor saves and validates through existing routes; after validation, invalidation or a readiness refresh triggers `GET /v1/onboarding`. The onboarding read and actions reconcile committed state in the writer without probing a provider. Already completed steps are milestones, not ongoing health indicators. Skip stays sticky until the user explicitly completes a ready step on revisit; the client then submits Complete. Serialize readiness and Skip; Skip does not overwrite a milestone that already committed. Merely navigating away unready does not change status or delete confirmed data.

Return `nextStep` as the first applicable pending step or null. On unfinished launch, open `nextStep`; if null, open Topics you own to offer Finish. A Slack checklist has its own saved position. Read errors show shared loading/error and Retry rather than a false Welcome. A generic `complete` is for intermediate steps, not Topics you own; `skip` on `owned-topics` records Skipped but does not finish. `finish` is accepted only on `owned-topics`. After reconciliation, if another applicable step is pending, reject with a 409 and do not mark Topics completed or write `finished_at`. The client uses the current onboarding snapshot to name pending steps and link to the first; refetch on a guard conflict. On success atomically mark Topics completed if pending, preserve Skipped if explicitly skipped, and set `finished_at` if absent. Exact retries never change the timestamp. After voluntary re-entry, this marker remains set even when new steps are pending or the user leaves without resolving them.

#### REST contract

Use installation authentication, strict Contract schemas, and existing error envelopes. All writes require `Idempotency-Key` bound to method, path, normalized params, and body. Exact replay does not repeat the effect; reused key with a different intent returns 409. Use current visibility on reads and sensitive replays. Validate target IDs with the corresponding domain schemas.

| Method and path | Request and success response |
| --- | --- |
| `GET /v1/onboarding` | `200 Onboarding`: `steps: [{id: StepId, status, applicable}]` in the stable order above, `selectedSource: 'slack' \| null`, `nextStep: StepId \| null`, `finishedAt: timestamp \| null`. |
| `POST /v1/onboarding/steps/:step` | `200 Onboarding`. Strict action union: `{action: 'skip'}` on any applicable step; `{action: 'complete'}` on applicable steps other than `choose-source` and `owned-topics`; `{action: 'select-source', source: 'slack'}` only on `choose-source`; `{action: 'finish'}` only on `owned-topics`. Use 409 for unmet readiness/finish guards or inapplicable steps. |
| `GET /v1/sources/slack/setup-progress` | `200 Checklist`: `{currentStep, appCreated, appInstalled, revision}`. Absent draft uses initial defaults and revision 0. Existing Sources read supplies connection, validation, and health. |
| `PUT /v1/sources/slack/setup-progress` | `{revision, action: 'visit' \| 'mark-done', step: ChecklistStepId}`. Visit changes position; mark-done accepts only the first two items, sets the flag, and advances. `200 Checklist`; exact replay precedes revision validation. Stale revisions for a new write return 409; refetch before retrying the intent. |
| `GET /v1/profile` | `200 Profile`: `manager: PersonValue \| null`, `vips: PersonValue[]`, `team: PersonValue[]`, `importantChannels: ChannelValue[]`, `topicsByRelationship: {owner: TopicValue[], contributor: TopicValue[], following: TopicValue[]}`. `PersonValue`: `participantId`, `name`, `origin`, `state: 'present' \| 'removed'` (removed only in VIPs). `ChannelValue`: `placeId`, `sourceId`, `name`, `origin`. `TopicValue`: `topicId`, `name`, `description`, `status`, `origin` of the indicated relationship. Origins are `source`, `inference`, or `user`. Existing Topics detail supplies revisions and mappings. |
| `PUT /v1/profile/manager` | `{participantId}`; `204`. Set one user-origin Manager, replacing all other user-origin Manager choices. No directory override or clear-manager action in this release. |
| `POST` / `DELETE /v1/profile/vips/:participantId` | No body; `204`. Add or remove VIP with user origin through participant choices. |
| `POST` / `DELETE /v1/profile/important-places/:placeId` | No body; `204`. Add or remove an important flag on a currently visible Slack channel through `attention_important_places`. |
| `GET /v1/profile/suggestions` | `200 Suggestions`: `people: [{participantId, name, score, importedVip}]`, `channels: [{placeId, sourceId, name, score}]`, `topicStarters: [{placeId, sourceId, name}]`, `history: {from: timestamp \| null, to: timestamp \| null, messagesConsidered: nonnegative integer, status: 'not-started' \| 'loading' \| 'complete' \| 'limited'}`. No visible history yields empty lists and honest coverage. |

Use 400 for malformed input, invalid step/action pairs, or visible but ineligible targets; 401 for missing or invalid installation authentication; 404 for missing or inaccessible targets without distinction; 409 for conflicts; and existing 503/unexpected 5xx envelopes. Check current visibility in the write transaction, including no-op deletes. Don't expose a successful sensitive replay for a target that is now inaccessible. Reuse paginated Participants and Slack mapping-options search; restrict people pickers to visible humans other than the user, and channel pickers to visible public and private channels. Existing credential, AI, participant, and topic routes retain their contracts.

#### Profile edits, access, and affected work

- Compose reads from effective labels and authorized topic and important-place projections. Show the user removal from the VIP ledger for a visible person even when the label is not effective. The suggestion VIP flag describes current permitted Slack evidence, not the winning label. Read the visible user Manager choice first, then the effective relationship. Replace user-origin Manager choices atomically, preserving other labels and source facts. An unchanged intent does not add a choice entry or duplicate work; explicitly setting a source-supplied label changes its origin to user.
- Loss of access is not a profile edit. Keep VIP additions/removals and important flags in their original scopes. While inaccessible, exclude the target from output and judgments and return 404 on deletes, even by a known ID. On re-admission of the same authorized participant anchor or source place, resolve the retained choice against current evidence: VIP removals still suppress the source label and important flags can apply again. Use existing withdrawal and re-admission re-judgment paths. Never transfer choices to a different Slack binding or show lost evidence in the why.
- Use existing topic create and revisioned patch routes, supplying the chosen relationship explicitly. Use existing mapping routes. If creation succeeds but mapping fails, keep the topic and retry only that mapping at the current revision. Replay uncertain creation with the original key. An explicit mapping works without AI and respects the user's explicit exclusions.
- Commit each effective edit and its affected-row work or durable discovery obligation together. Reuse participant relationship observers and author/support indexes, Topics membership and relationship hooks, and Attention's important-place lookup. Include outgoing and incoming manager rows, visible ask/activity evidence used by manager rules, rows consuming affected VIP signals, qualifying channel placements, and previous/new topic memberships. Relationship-only edits refresh existing members. Mapping edits queue assignment work at commit; each resulting membership change queues Attention in its publication transaction.
- Use the existing Attention backlog and drain rather than one live job per match. Persist a keyed scope and cursor for large discovery, page through authorized indexes, and deduplicate row triggers. Dispatch affected To do and high-importance rows first, then remaining affected rows, with stable row-ID order within each tier and the existing eight-row drain bound. Recheck binding, access, and current inputs at execution and publication. Rollback leaves neither the edit nor its work. Existing live projections move rows without changing done or mute choices.

#### Suggestion ranking and refresh

Use committed local records in the current Slack binding's initial backfill window. Include only currently visible, nondeleted messages. Deduplicate canonical message identities and use typed reply and mention references. Exclude the viewer, bots, agents, and inaccessible participants before people scoring.

- **People:** One point per user message to a person in a one-to-one DM, by typed direct mention, or by reply to their visible message. Count the person at most once per message. Return the top 20 positive scores, descending score then ascending canonical participant ID, with permitted imported VIP evidence marked. A VIP need not rank to appear in Profile.
- **Channels:** Count each user's own message plus each message by someone else that mentions the user, at most one point per message. Return the top 20 positive scores, descending score then ascending place ID, from visible channels only. Topic starters are the top five positive channels by the user's own message count with the same tie-break. These are mapping options, not inferred topics.
- **Coverage and refresh:** Return the oldest and newest admitted timestamps and distinct count, not a claim of continuous coverage. Refresh on mount, reconnect, and access invalidation, and on the existing five-second source cadence while backfill is loading, including on the early Important channels step. Coalesce reads, hold permission-sensitive cached values until reconciliation, preserve focused options when permitted, and don't overwrite drafts. Distinguish no connection, suggestions still loading, and a settled empty result. Loading never blocks channel search or Skip.

### Security, privacy, and compliance

Use installation auth, SQLite writer fencing, and the committed-log publication permit for profile, searches, and suggestions. Filter supporting evidence before counting it; reject or rebuild a response if access changes between read and publication. Don't put names, ranks, message content, credentials, or secret references in events, logs, or receipts. Use parameterized queries and render names and text as text. Keep Slack and AI credentials on existing masked-input and Keychain paths, out of setup state and query caches. Use only synthetic data in tests, specimens, and screenshots.

### Observability

Use existing diagnostics for operation, outcome, and duration. Track suggestion failures, pending and drained refresh work, and age of the oldest obligation. Expose readiness and rate limits through existing health. Reuse failure reporting for stalls and exhausted retries; no new hosted alerts or analytics.

### Testing plan

- **Unit and contract:** Assert exact order and applicability before selection, after chooser Skip, and after selecting Slack. Verify `select-source` rejection on `connect-slack`, no `done` enum value, atomic choice/finish, premature Finish without timestamp or topic completion, retained Topics Skip, and successful exact Finish replay. Test return to Topics when no steps are pending but Finish has not run. Cover independent readiness guards, checklist revision conflicts, scoring ties and deduplication, and priority with more than eight affected rows.
- **Service recovery:** On a fresh database with no Slack record or Conversations binding, complete Welcome, select Slack through Choose a source, move to token entry, and restart the emitted service. Assert Connect Slack and exact checklist position. Test same-identity reconnect, mismatched rejection, permitted Forget before lock with increased revision and stale-write rejection, and allowed replacement without transfer. After lock, Forget is rejected. Assert behind does not complete Connect Slack, current-plus-history-loading does, and AI skip leaves model jobs in needs setup while formal views work. Verify durable refresh recovery after a committed edit.
- **Access and suggestions:** Test incremental backfill and exclude bots and agents from people. A left private channel contributes no option or score. Revoke access after recording VIP choices and an important flag; assert no output or judgment signal and hidden deletes return 404. Restoring the same targets restores the choices without a new write. Fence revocation between read and publication.
- **Judgment walkthrough:** Seed Priya's reply to the future manager in a separate visible planning channel within the import window; assert the manager ranks. Seed the manager's admitted open DM question with no Priya messages in that DM and no other input rule. Before setting Manager assert watch and “A message from a person”; after the API edit assert input, high, “Manager asks you,” and To do membership. On a separate stable non-high conversation, assert important-channel add/remove shifts importance up one and restores it, with “Important place” only while marked. Create Launch as Owner and map `#platform`; the rollout belongs and matches “Something you own.” With deterministic model/ask evidence and AI ready, assert input with “Your decision on something you own.” Following removes the ownership match without removing mapping membership; ownership alone does not create an ask. Remove an imported VIP and verify unchanged Slack evidence does not undo the removal. Wait for commits or bounded helpers, not sleeps.
- **Client and lab:** Use a fake SDK for the entire flow, all skips, and restart. Assert no Slack rows or tags before choosing, adjacency and order after choosing, channel-loading copy with search and Skip usable, and no Done row. Finish early from Topics and verify the pending names and link; finish after resolving or skipping required steps and verify To do. Validate AI in place and assert the same success/failure feedback as Settings; move away unready and assert Pending, then Skip and assert Skipped with needs-setup jobs. Do not navigate to Settings during AI setup. Also test voluntary revisit, uncertain saves, explicit topic creation with one primary action, and Profile-first Settings with direct warning and keyboard entry. Run keyboard, accessibility, field-edge and layout checks at 1280, 900, 680 and 360px in both themes and densities, including reduced motion. Use documented Nx targets and service integration phases.

### Alternatives considered

- **Key progress by Slack viewer or keep it in the client:** No Slack viewer exists at setup start, and client state cannot be shared reliably across the two checklist placements. Use the installation database singleton.
- **Route from first run into Settings:** It adds a second navigation context while setup is unfinished. Mount shared setup components in place so they behave the same in both modes.
- **Save a single profile form at the end:** It risks losing completed choices on exit. Save independent edits; explicitly commit a new topic draft before autosaving edits to it.
- **Delete choices on access loss or refresh every row:** Deleting loses user intent; broad refresh delays relevant work. Retain dormant choices and queue targeted, prioritized work.

### Risks and mitigations

- **Important channels appears before enough history arrives.** Explain the loading state and leave search and Skip usable without waiting for a ranked list.
- **A saved AI configuration looks ready when validation failed.** Share the editor's distinct feedback for saving and readiness; use only committed readiness to complete the milestone.
- **A late response leaks an option or restores a stale judgment.** Fence publications and hold affected caches during permission reconciliation.
- **First run becomes stuck after the last skip or restart.** With no applicable pending steps and no finish marker, resume on Topics you own with Finish available. Test the null-next-step case.

## Task list

Land the service stories and synthetic integration proofs before the client stories. This list describes planned work only.

- [ ] **Story: Durable setup state**
  - [ ] **Task: Add onboarding storage and source selection**
    - **Description**: Add the installation singleton, ordered step schema, chooser action, and Contract/SDK routes.
    - **Acceptance criteria**:
      - [ ] Fresh reads work without a Slack record or viewer. The eight stored steps include `choose-source` and exclude `done`.
      - [ ] Choosing Slack is idempotent and makes Connect Slack and Important channels adjacent and applicable before AI. Skipping the chooser before selection leaves both inapplicable.
    - **Dependencies**: None
  - [ ] **Task: Reconcile readiness and persist finish**
    - **Description**: Implement guarded completion, skip, resume, and atomic Finish on Topics you own using committed readiness.
    - **Acceptance criteria**:
      - [ ] Live and language readiness gates are independent of backfill and embeddings; navigating away unready does not skip AI.
      - [ ] Premature Finish preserves state, valid Finish preserves a Topics skip and records the timestamp once, and null `nextStep` on unfinished state leads to Topics you own.
    - **Dependencies**: Task: Add onboarding storage and source selection
  - [ ] **Task: Persist and reset the Slack checklist**
    - **Description**: Add revisioned checklist routes and reset progress in the successful Forget transaction.
    - **Acceptance criteria**:
      - [ ] Both callers read the same confirmed item; restart before credentials preserves position without storing tokens.
      - [ ] Forget increases the revision without resetting other onboarding state; stale writes and replays cannot restore an old draft. First connect and reconnect never orphan progress.
    - **Dependencies**: None
- [ ] **Story: Authorized profile APIs and refresh**
  - [ ] **Task: Compose Profile and participant edits**
    - **Description**: Implement profile aggregation and Manager and VIP actions through existing choices.
    - **Acceptance criteria**:
      - [ ] Profile returns origins for manager, VIPs including visible removals, team, important channels, and topics by relationship.
      - [ ] Manager replacement is atomic, retries don't add duplicate choices, and a retained hidden VIP choice is omitted until re-admission and still takes precedence over the source then.
    - **Dependencies**: None
  - [ ] **Task: Wire important-channel edits**
    - **Description**: Expose authorized add/remove and readback using the attention repository.
    - **Acceptance criteria**:
      - [ ] Only currently visible Slack channels can be edited, hidden deletes return 404, and a retained flag only applies again when the same authorized place returns.
    - **Dependencies**: Task: Compose Profile and participant edits
  - [ ] **Task: Prioritize durable re-judging**
    - **Description**: Route profile and topic impacts through targeted transactional jobs and bounded Attention work.
    - **Acceptance criteria**:
      - [ ] Tests cover incoming and outgoing manager rows, channel removal, topic relationship and mapping edits, rollback, restart, and access change.
      - [ ] Affected To do and high rows dispatch first; drain admits at most eight at once and excludes unaffected rows.
    - **Dependencies**: Task: Compose Profile and participant edits; Task: Wire important-channel edits
  - [ ] **Task: Rank authorized Slack suggestions**
    - **Description**: Add the suggestion response from committed, permitted activity with ranks, mapping starters, VIP flags, and observed coverage.
    - **Acceptance criteria**:
      - [ ] Fixtures pin ranking and coverage as pages arrive; left-channel evidence never contributes and bots/agents are not suggested people.
    - **Dependencies**: Task: Compose Profile and participant edits
  - [ ] **Task: Prove setup and judgments through the service API**
    - **Description**: Drive synthetic setup, restart, and profile judgment scenarios against the emitted service through the SDK.
    - **Acceptance criteria**:
      - [ ] Pre-connect restart resumes Connect Slack at the saved item, and reconnect/Forget scenarios preserve installation state and binding isolation.
      - [ ] The separately seeded planning reply makes the manager suggestable without a user DM message. The DM, channel, rollout, and VIP scenarios prove the expected judgment, why, and precedence changes.
    - **Dependencies**: Task: Reconcile readiness and persist finish; Task: Persist and reset the Slack checklist; Task: Prioritize durable re-judging; Task: Rank authorized Slack suggestions
- [ ] **Story: First-run shell and shared setup editors**
  - [ ] **Task: Add the full-window first-run shell**
    - **Description**: Render the source chooser and flat steps from service state; route Finish from Topics you own to To do and keep the hidden app inert.
    - **Acceptance criteria**:
      - [ ] No Slack rows or tags appear before selection. After selection both tagged rows appear together before AI; there is no Done row.
      - [ ] Premature Finish names remaining steps and links to the first; valid Finish opens To do. Fake SDK tests cover skip, resume, and voluntary revisit.
    - **Dependencies**: Task: Prove setup and judgments through the service API
  - [ ] **Task: Share the Slack checklist and progress panel**
    - **Description**: Mount one checklist in Connect Slack and Sources and use existing coverage, loading, and trouble patterns.
    - **Acceptance criteria**:
      - [ ] Slack setup stays in place and resumes after leaving for Slack or restarting. The progress UI separates older loading, live lag, and rate-limit delay without blocking on all history.
    - **Dependencies**: Task: Add the full-window first-run shell
  - [ ] **Task: Mount the shared AI editor in first run**
    - **Description**: Reuse the Settings › AI setup component, SDK calls, and feedback directly in Set up AI.
    - **Acceptance criteria**:
      - [ ] Validating language routes in place leads to the ready milestone, with no Settings route or return action.
      - [ ] Unready departure leaves Pending; Skip sets Skipped without resetting AI settings or job readiness. Fake SDK tests cover success, validation feedback, unready departure, and Skip.
    - **Dependencies**: Task: Add the full-window first-run shell
- [ ] **Story: Profile editors and interface verification**
  - [ ] **Task: Share manager, VIP, and channel editors**
    - **Description**: Use the same controls in onboarding and their Settings homes, with origin tags, search, suggestion refresh, and save feedback.
    - **Acceptance criteria**:
      - [ ] Important channels explains that suggestions will appear as history loads, preserves supported search and Skip, and refreshes options without applying them.
      - [ ] Edits show reserved feedback and Retry; profile and search controls withhold withdrawn data during reconciliation.
    - **Dependencies**: Task: Share the Slack checklist and progress panel
  - [ ] **Task: Share topic editing and update Settings navigation**
    - **Description**: Move Topics into Profile and reuse the editor on Topics you own; update Settings entry and order.
    - **Acceptance criteria**:
      - [ ] Create topic is secondary to Finish in first run. Existing topics save on change; a failed mapping retry cannot duplicate the topic.
      - [ ] Profile opens first, Sources owns important channels, and explicit Sources-warning and Keyboard entry work.
    - **Dependencies**: Task: Share manager, VIP, and channel editors
  - [ ] **Task: Verify the walkthrough and design system**
    - **Description**: Add synthetic fake-SDK and lab browser cases for the finished flow, including empty history and AI validation.
    - **Acceptance criteria**:
      - [ ] Priya's full flow picks a suggested manager, validates AI in place, and finishes from Topics you own. Skip and all steps are usable by keyboard.
      - [ ] Style lint passes without exceptions; lab covers both themes and densities, accessibility and field edges at 1280, 900, 680, and 360px, and reduced motion.
    - **Dependencies**: Task: Mount the shared AI editor in first run; Task: Share topic editing and update Settings navigation
  - [ ] **Task: Update agent documentation**
    - **Description**: Document the setup state, profile APIs, job wiring, shared editors, and Settings changes.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` maps the installation record, checklist, profile routes and suggestions, refresh path, and Mac first-run and Profile modules.
      - [ ] Storage/API notes capture identity and permission rules; the design-system doc records shared components and specimens.
    - **Dependencies**: Task: Verify the walkthrough and design system
