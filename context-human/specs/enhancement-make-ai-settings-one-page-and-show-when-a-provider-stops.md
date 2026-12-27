---
created: 2026-12-27
last_updated: 2026-12-27
status: draft
issue: 236
specced_by: autocatalyst
---
# Enhancement: Make AI settings one page, and show when a provider stops

## Parent feature

[Configure AI providers, profiles, and task routing](feature-ai-provider-configuration.md), as changed by [Let each type of check use any provider](enhancement-let-each-type-of-check-use-any-provider.md) (#234, landed in #241 at `9334b2c`). Reuse its connections, model lists, check choices, and repair actions. This enhancement lands before #108.

## What

Settings › AI becomes one page for connecting providers, choosing one model for everything, and turning AI on. Model exceptions are optional. First run uses the same connection and model controls without the advanced sections. The toolbar reports stopped providers, and a dismissible banner appears when an active part of the app needs the owner to act.

## Why

Most owners need one provider and one model. They should not have to learn how Accomplice stores model choices before AI can work, or open Settings to find out a provider stopped.

## User stories

- The owner can connect a provider, choose one model, and turn AI on from Settings or first run.
- The owner can pick a different model for an area and tell two accounts of the same provider apart before choosing where messages go.
- The owner can see what stopped, whether Accomplice is retrying, and what they can do about it.
- The owner can dismiss a banner without losing access to the repair or seeing the same unresolved warning on relaunch.

**Out of scope:** New adapters, including ChatGPT; prices, daily limits, and Usage redesign (#108); choosing a similarity model; reading mode itself (#165); the other Settings fixes in #215; compatibility screens and data upgrades. Do not change send authorization, retry policy, or which saved results remain valid. One change to retry timing is approved: when Claude refuses a call because the whole account reached a limit, and says when that limit ends, the saved next check is the later of that time and the usual delay.

## Design changes

### Setup and repair flows

```mermaid
flowchart TD
  Start[Settings AI or Set up AI] --> Company[Choose a company]
  Company --> Method{Connect with}
  Method -->|API key| Key[Submit key]
  Method -->|Subscription| Login[Finish sign-in in browser]
  Login -->|Cancel or refusal| Start
  Login -->|Verified| Model[Choose Use for everything]
  Key -->|Connected| Model
  Model --> Enable[Turn on AI explicitly]
  Start -->|First run only| Skip[Skip]
  Model -->|Settings only| Except[Optionally add an exception]
```

```mermaid
flowchart LR
  Stop[Source or provider stops] --> Icon[Needs attention in toolbar]
  Stop --> Owner{Undismissed stop affects active work and needs action?}
  Owner -->|Yes| Banner[Banner above conversation content]
  Banner -->|One Settings page needs action| Settings[Open that page]
  Banner -->|Both pages need action| Icon
  Banner -->|Dismiss| Icon
  Icon --> Settings
```

### Settings › AI, top to bottom

1. **Provider warnings.** One warning per stopped provider, including providers Accomplice is retrying. Use the same status, reason, and action in its provider entry. The warning adds the number of waiting checks: “ChatGPT signed you out. 340 checks are waiting.” [Sign in again…]; “OpenRouter isn't answering. Accomplice will keep trying. 93 checks are waiting.” [Try now]. ChatGPT is a wording example, not a connect option. Share pending state: “Waiting…” during browser sign-in and “Trying…” during Try now. If the action opens an inline editor or review, move focus to it. Omit an unknown count rather than showing zero. A storage-only stop has no immediate repair button; see the health table.
2. **Use AI.** Disabled until the main model choice has been saved. A stopped provider doesn't remove the choice or turn AI off; the owner can still turn it off. Show On only after the service accepts the write. Leave room below the switch for Daily limit (#108), but render no placeholder or control.
3. **Model.** “Use for everything” searches every connected provider's language-model list, including typed names, by model, provider, or visible account. Fresh setup starts empty; connecting never selects a model. Restore the saved choice on reopen and show it until clicked or typed into. Escape or blur without selecting keeps the saved choice. Show disabled “Connect a provider first” if no provider is active; otherwise show “Choose a model” when unset. Keep an unavailable saved model visible with its reason, but don't offer a removed model as a new choice. Once connected, show “AI is on. 1,250 conversations are waiting to be checked.” or “AI is off. Nothing is sent to your providers.” Off prevents new conversation sends; deliberate setup and account checks still work.
4. **Except.** Show once main is chosen. “Use a different model for…” lists areas without an exception: Grouping, Requests and attention, Summaries and outcomes, Topics. Open and focus one field at a time. Leaving a new field without saving returns its area to the menu. “Same as everything else” is first and clears all overrides in that area. Choosing the current main explicitly stays put when main changes. Settings always writes a whole area, so its checks never differ. If a saved area does differ, show “Different models” until the owner sets or clears it, and do nothing else about it.
5. **Providers.** Empty: “Connect a subscription or an API key to use AI in Accomplice.” Show the name and “…” menu, a line such as “Subscription · sam@example.com · Example Co” or “Pay as you go · Key ending 4f2a”, then any stop status and action. Menu: “Sign in again…” or “Replace key…”, “Edit models” only when listing is unsupported, a separator, and “Disconnect…”. A provider that cannot list shows “Models: a, b” with a pencil or “No models yet, so checks can't use it.” The pencil and menu open the same one-line comma-separated editor inside its entry. A temporary listing failure doesn't authorize typed names. Retain the last list on refresh failure; distinguish loading, empty, and failed reads.
   - “Connect a provider…” is left-aligned below the list. Choose the company first and open the form as the last entry; hide the add button while an entry is open. Ask “Connect with”, offering “Subscription” or “API key” only where supported. “Another address” asks for “Name”, “Address”, and “Works like”. Keep the current secure address rules and keyless literal-loopback case. Don't add a credential picker.
   - While signing in, show “Waiting for you to sign in. Finish in your browser, then come back.”, the paid-plan hint, and Cancel. Keep #241's five-minute limit, refusals, duplicate-account checks, and restart behavior. A successful first sign-in needs no second confirmation. If signing in again finds another account, ask “Use sam@home.example instead?” and say “You signed in as sam@home.example. This provider uses sam@example.com. If you switch, your messages go to the new account.” [Use this account]. Cancel keeps the old account. The candidate is not the active account until confirmed.
   - When names collide, add the login wherever a provider or model is named, including warnings and dialogs: “Haiku 5.5 · sam@home.example · Anthropic subscription” or “Claude signed out sam@home.example.” For API keys without logins, use the key ending if available; use a safe organization/address label or stable local ordinal if labels still collide. Never show the full key.
   - Confirm Disconnect for subscriptions and API keys. For example, “Disconnect Anthropic subscription?” If it supplies main, use the On or Off wording in **New wording**. In either case, choosing the next main never turns AI on. If only overrides are lost and main remains, name the destination: “Topics will use Haiku 5.5 · Anthropic subscription instead.” If main and overrides are lost, say the affected areas will use the next main. If nothing uses it, say “No checks use it.” Use saved choices even while Off. If the connection changed while the question was open, refresh and ask again. Retain waiting checks and history under #241's rules; no failover.
6. **Supporting models.** Always show read-only “Similar text” and “Finds related messages for grouping and topics”. Show “Ready · Qwen3 0.6B · Runs on this Mac” only when the model can serve similarity queries, not just when its file is verified. Otherwise show the applicable status from **New wording**. During download keep the existing byte, rate, and progress display; show indeterminate progress if the total is unknown. When preparing similarity, use covered and remaining counts if known, without exposing internal change positions. If an existing model is still serving while work proceeds, keep its Ready line and show the work as a separate status. If status refresh fails, don't present a cached Ready line as current: show the status-unavailable copy. Leave room for another model type without adding a selector. This model works independently of Use AI.

7. **Usage.** The last section, always shown, also while AI is off. A “Show usage” button opens today's dates and table in place, and becomes “Hide usage”. It starts closed on every visit and requests nothing until opened. Keep its filters, figures, and charge wording.

Remove the AI tab strip: Routing, Profiles, Endpoints and credentials, Subscriptions, and Usage. Keep the existing first-run screen until the first-run stage replaces it.

### Stopped states and repair

Top warnings and rows use the same mapping. The toolbar shows both dispositions. **Yes** means a stop can contribute to the banner, subject to dismissal and the active-use rule below. When several blockers coexist on one provider, show review first, then another owner-action stop, then a retry-only stop. A storage write or inspection must not mask an actionable blocker or imply the underlying stop ended.

| Existing reason or runtime class | Disposition | Settings status and action | Banner eligible? |
| --- | --- | --- | --- |
| `sign-in-required` requiring a new login | Owner must act | Signed out; Sign in again… | Yes |
| `account-changed` | Owner must act | Needs you to sign in again; Sign in again…; explicitly confirm any different account | Yes |
| `account-unverified`, `version-unsupported`, `isolation-unverified` | Owner must act | Safe verification, version, or safety reason; Check connection. Keep applicable installation instructions. | Yes |
| `key-rejected` or API `unauthorized`; known missing required key for an active provider | Owner must act | Key rejected or missing; Replace key… | Yes |
| `review-required` | Owner must act | Keep existing held-request copy. Check connection when fresh matching evidence is missing. When ready, open the review; enable Acknowledge and resume only after explicit acknowledgement. Signing in alone doesn't clear the hold. | Yes |
| `allowance-reached` or API `quota` | Retrying | Usage or spending limit reason; Try now. On a subscription it may ask before Claude's reset time. On an API provider it respects a delay the provider asked for. | No |
| API `rate-limited` | Retrying | Rate-limit reason and when Accomplice tries again; no Try now, which would only add a request | No |
| `not-responding`, API `server-error` or `network` | Retrying | Not answering; Try now | No |
| API `provider-rejected` | Retrying | Provider rejected requests; Try now. This is not refusal of one check or model. | No |
| `storage-unavailable` or API `storage` | Retrying | Accomplice can't save answers right now; checks resume when it can; no repair button | No |

A temporary Keychain-presence error doesn't prove the key is missing; show the existing Keychain guidance. A model-only rejection stays beside the choice even while Off, with a replacement choice or Check connection. It isn't a provider stop. Neither are Off, missing setup, local download, and individual check timeouts or refusals. Keep incomplete-check detail but update obsolete copy and links.

### Warnings outside Settings

- **Toolbar.** Extend the existing warning icon to cover sources and AI. “Needs attention” groups them, with one “Open Sources” or “Open AI settings” button per included section. List source problems and up to three distinct providers, then “+N more”. Put providers that need action first; keep order stable within each group. Settings shows all providers. Include triage. If service failure holds back conversation content, use the existing centered unavailable state instead.
- **Focus.** Hover opens without moving keyboard focus or suspending shortcuts in the current pane. The panel stays open as the pointer travels between it and the icon; leaving both closes an unpinned preview unless it has focus. Click or Return pins it, including an open hover preview. Return moves focus into it. Escape, trigger toggle, or outside interaction closes it. Restore focus only if the panel had it and navigation or an outside focus move hasn't taken over. Settings focuses its heading. If recovery removes a focused icon or panel, use the existing shell fallback.
- **Banner.** Mount one shared banner above list and preview, outside the sidebar, including triage and the slot for future reading mode. In a narrow window it sits above the visible pane. Include undismissed incidents that require action. An AI incident, including a held request, qualifies only while AI is On and at least one language check currently selects that provider, directly or through the main choice. It needn't have a nonzero wait count. A stop on an unused provider or while AI is Off still appears in Settings and the toolbar. That filter doesn't apply to sources. Examples: “Claude signed you out. Some things may be missing or out of date.” [Open AI settings]; “3 AI providers have stopped. Some things may be missing or out of date.”; “Slack and 2 AI providers have stopped. Some things may be missing or out of date.” [See problems]. Sources alone links to Sources. If only one category qualifies for the banner, link to its Settings page even if the toolbar lists another category. See problems pins the toolbar panel and moves focus into it. The banner has one repair button plus dismiss. Arrival never steals focus. If the focused dismiss button is removed, focus the warning icon or shell fallback.
- **Dismissal.** Dismiss the incidents represented by the banner, not the warning system. Keep dismissal across views, Settings, service reconnects, and app relaunch. A changed label, wait count, action, On/Off state, or assignment doesn't end the episode. Turning AI back on or using a provider again can show a still-undismissed stop, but cannot revive a dismissed one. Only confirmed recovery or removal ends an ongoing incident; a distinct incident can appear on its own. The toolbar remains available.

### First run

“Set up AI”: “AI groups conversations, finds requests and writes summaries. Without it, you still get Slack and your views.” Show the same provider list and inline flows, then “Use for everything”. Once a provider is active, show “Nothing is sent until you turn on AI.” and “Turn on AI”, disabled until a main model is saved. Pending sign-in isn't an active connection. No exceptions, supporting models, Use AI switch, or Usage. Skip is always visible. Cancel any pending candidate through the existing action on Skip; retain verified connections and saved choices without enabling AI. If Enable is already in flight, resolve it before navigation so Skip can't race a committed enable. Advance after successful Enable using the current onboarding action. To do distinguishes missing setup from deliberate Off in its empty or import state; don't hide existing items or change formal rules.

### New wording

These strings supplement or correct the supplied copy. Braces mark values. Keep existing safe text where it fits, but never pass raw errors, internal identifiers, or retired screen names to the interface. Use the same approved mapping for a row, warning, and toolbar entry; the banner uses its summary or fallback.

| Where | Proposed wording |
| --- | --- |
| Usage section | “Usage”; “Show usage”; “Hide usage” |
| Company and method fields | “Anthropic”, “OpenAI”, “OpenRouter”, “Another address”; reuse “Anthropic Messages” and “OpenAI-compatible” for Works like |
| Keyless line and duplicate fallback | “No API key”; “{provider} {number}” |
| Pencil and provider menu accessible names | “Edit models”; “Actions for {provider}” |
| Typed editor and sign-in hint | “Enter model names separated by commas.”; “You need a paid plan to connect a subscription.” |
| Counts | “1 check is waiting.” / “{n} checks are waiting.”; “AI is on. 1 conversation is waiting to be checked.”; “AI is on.” while count is unavailable |
| Runtime network and server error | “{provider} isn't answering. Accomplice will keep trying.”; “{provider} reported an error. Accomplice will keep trying.” |
| Usage limit (subscription or API), rate limit, and provider-rejected pause | “{provider} reached its usage or spending limit. Accomplice will try again in {time}.”; “{provider} is limiting requests. Accomplice will try again in {time}.”; “{provider} rejected requests. Accomplice will check again automatically.” `{time}` comes from the saved next check, such as “2 minutes” or “17 hours”. With no saved time or one that has passed, say “Accomplice will try again soon.” The sentence about trying again, here and in the row above, appears only when an enabled check uses the provider. Otherwise nothing is being tried. |
| Storage stop | “Accomplice can't save answers from {provider} right now. Checks will resume when it can.” The service doesn't save the lost answer again, so never say that it will. |
| Owner-action detail not covered by supplied examples | “{provider} needs attention.” followed by the safe reason. Account changed is the exception: use “{provider} needs you to sign in again.” in every place, with the banner's usual ending. Key rejected: “The provider rejected the API key or its permissions.” Missing key: “Add an API key for this provider.” Reuse existing account-unverified, unsupported version, isolation, and held-review copy. |
| Readiness: unchecked, unsupported operation, missing credential | “Check the connection before using this model.”; “This model can't run this check.”; “Add an API key for this provider.” |
| Failed model-choice save | “{provider} rejected {model}. Choose a different model or check the connection.” Use only for confirmed rejection; otherwise keep safe save feedback. |
| Incomplete-check reasons: `settings`, `input-too-long`, `truncated` | “The provider rejected this model or its settings.”; “This conversation is too long for the current model.”; “The answer is longer than this model allows.” |
| Incomplete-check next steps: key and settings | “Check the provider's key in Settings › AI.”; “Check the selected model in Settings › AI.” |
| Incomplete-check next steps: too long, truncated, other stopped input | “Choose a model that accepts longer content.”; “Choose a model that allows longer answers.”; “Accomplice will try again when the content or selected model changes.” Don't send the owner to a removed output-limit editor. |
| Similar text: first read pending or status unavailable | “Loading Similar text status…”; “Similar text status is unavailable.” |
| Similar text: download not started or verifying | “Waiting to set up the local model.”; “Verifying the local model…” |
| Similar text: retrying | For insufficient space: “Free up disk space. Accomplice will check again.” For checksum failure: “The model file failed verification and was not used. Accomplice will download it again.” For interrupted transport: “Model download interrupted. Accomplice will retry.” For other or unknown retry reasons: “Local model setup is waiting to retry.” |
| Similar text: failed | For transport: “Model download interrupted.” For checksum or dimension mismatch: “Model verification failed. The file was not used.” For runtime: “The local model runtime is unavailable.” For storage: “The local model could not be saved or read.” For insufficient space: “Not enough disk space to set up the local model.” Without a reason: “Local model setup failed.” Don't promise retry on a failed state. |
| Similar text: verified but first preparation pending; former serving model unavailable | “Preparing Similar text…”; “Similar text is unavailable.” Do not show “Previous space” or a prior model name as if it still serves. |
| Similar text: build or rebuild active | “Preparing Similar text…” until there are counts; then “Preparing Similar text · {covered} ready · {remaining} remaining”. Use “Preparing Similar text” as the progress indicator's accessible name. Retain the separate Ready line if similarity is still available. |
| Disconnect main while On | “AI turns off. To resume checks, choose another model to use for everything, then turn on AI.” |
| Disconnect main while Off | “AI stays off. Choose another model to use for everything before turning on AI.” |
| Disconnect the main provider when it also supplies an exception | “{areas} will use the next model you choose for everything.” |
| Dismiss accessible name | “Dismiss warning” |
| Banner fallback, sources only, mixed singular | “{provider} needs attention. Some things may be missing or out of date.”; “Slack needs attention. Some things may be missing or out of date.”; “Slack and 1 AI provider have stopped. Some things may be missing or out of date.” |
| Empty To do and short forms during Slack import | “AI isn't set up yet. Set it up in Settings › AI. Until then, your conversations are in All.” / “To do also needs AI, which isn't set up yet.”; “AI is off. Turn it on in Settings › AI. Until then, your conversations are in All.” / “To do also needs AI, which is off.” |

Replace obsolete literals in `labels.ts`, `connection-status.tsx`, `incomplete-checks.tsx`, and `embedding-status.tsx` that reach the new screens, including accessible names and help text. For Similar text, show download or failure details alongside preparation only when both describe current work. If nothing can serve and there is no more specific setup or failure status, show “Similar text is unavailable.” Remove the old “Similarity pending”, “Previous space”, and “Embedding status unavailable” copy rather than appending it. Remove unused form copy with the forms. Keep the Usage report's historical grouping/filter wording.

### Visual review

Compare with the owner-selected prototypes, not a new design. Capture Settings empty, connected with exceptions, with an inline provider form, and stopped with supporting-model progress; first run before and after connection; and a mixed warning in list, preview and triage. Compare wide and minimum-width windows in light and dark. Check wrapping, pane placement, focus visibility, both densities, reduced motion, and the shared 16px text and 8px fill alignment. Use invented data.

## Technical changes

### Affected files

- `apps/mac/src/ai/{settings,routing,editors,subscriptions,connection-status,embedding-status,incomplete-checks,usage}.tsx`, `labels.ts`, and `readiness.ts` — one page, shared setup controls, Similar text presentation, safe copy, and existing Usage and check detail.
- `apps/mac/src/app.tsx`, `shell/{mac-shell,content-state}.tsx`, `shell/{source-health,actions}.ts`, and `onboarding/first-run.tsx` — shell health and dismissals, shared placement, and first-run setup.
- `packages/ui/src/components/{display,overlays,settings,shell}.tsx`, shared styles, and `packages/ui/src/lab/` — component changes and specimens.
- `packages/contract/src/ai/index.ts`, `packages/contract/openapi/v1.json`, `packages/ai/src/{configuration,connections,sessions}.ts`, and `apps/service/src/ai-{http,writer,connection-health,session-health,endpoint-health,incomplete-checks}.ts` — small contract and health changes. A proven sign-out is already a definitive `sign-in-required` stop, so it needs no new evidence.
- Existing Mac settings/browser fixtures, colocated component and service tests, and `context-agent/wiki/{ai,code-map,design-system}.md` — coverage, current module map, health notes, and component rules.

### Changes

#### Saved choices and provider actions

Keep the authenticated local REST/SDK and single writer (ADR-003/004/005), send rules (ADR-006), pinned embedding (ADR-007), key handling (ADR-011), and UI boundaries (ADR-010/014/015). Reuse `SettingsPage`, `SettingsHeading`, fields, `Typeahead`, Radix menus/dialogs, and feedback. Shared UI takes data and callbacks, not the SDK.

```mermaid
flowchart LR
  Service[Existing AI and source REST reads] --> Data[Session-scoped Mac queries]
  Data --> Controls[Shared provider and model controls]
  Controls --> Settings[Settings AI]
  Controls --> First[First run]
  Data --> Problems[Problem projection]
  Problems --> Settings
  Problems --> Shell[Toolbar and banner]
  Store[WebView dismissal storage] --> Shell
```

Use `listAiConnections`, `listAiModels`, `listAiProfiles`, `getAiConfiguration`, relevant readiness, and the existing embedding progress read. Consume model pages to `next = null`, cache on entry, and invalidate after relevant writes. Join by connection ID, model type and exact model ID, not display names or semantic reuse identity. Exclude candidates, disconnected providers and historical profiles. Keep output-limit notices where they apply to a chosen model without showing advanced controls. Derive Similar text status from existing download, serving availability and rebuild fields in `embedding-status.tsx`. `serving.available` is the Ready condition. Rebuild phases use the same preparation copy; no new embedding field or change to downloading or rebuilding.

Reuse a suitable existing active profile or `createAiProfile` with the exact model ID and existing default language settings. Don't edit a profile shared by another choice. Serialize saves and reuse receipts for the same submitted operation. If profile creation succeeds but choice saving fails, keep the saved selection unchanged and reuse the created profile on retry. No automatic enable, fallback or profile creation for unused models. `PATCH /v1/ai/configuration` sends all affected steps and `expectedVersion` in one write. Use `followsMain`, not ID equality, to distinguish inheritance.

| Area | Recipes in `packages/ai/src/tasks.ts` |
| --- | --- |
| Grouping | `grouping-pair`, `grouping-split`, `grouping-cut-recheck` |
| Requests and attention | `ask-generation`, `ask-reply`, `unstructured-rules` |
| Summaries and outcomes | `properties`, `summary`, `outcome-evidence` |
| Topics | `topic-assignment` |

```mermaid
sequenceDiagram
  actor Owner
  participant Mac
  participant API as Existing AI API
  participant Writer
  Owner->>Mac: Choose model for an area
  Mac->>API: Reuse or create a validated profile
  API-->>Mac: Profile ID or refusal
  Mac->>API: PATCH all area steps and expected version
  API->>Writer: Validate and commit together
  Writer-->>Mac: Saved choices or conflict
  Mac-->>Owner: Show saved choice or safe retry feedback
```

Use `createAiConnection`. Claude is the only subscription at this baseline. Map Anthropic API to Anthropic Messages, and OpenAI and OpenRouter to their fixed HTTPS base addresses and OpenAI-compatible transport. Another address uses existing protocol choices and validation. Reuse connection actions for start, cancel, confirm, re-login, key replacement, typed models, recheck, review, and disconnect. Trim comma-separated names, omit empties and exact duplicates, retain spelling and order, and enforce current limits server-side (100 names, 256 bytes each). Use connection version and attempt or call fences. Keep drafts on refusal; don't replay stale promotion or acknowledgement. Refresh after committed edits and poll quickly only while an attempt or action is outstanding. Fetch Usage only when opened.

#### Small contract deltas only

No new endpoint, table or migration. Limit changes to the following reads/actions:

| Surface | Required delta |
| --- | --- |
| Settings warnings and Model status | Add opt-in Settings detail: `waitingChecks` per connection and `waitingConversations` on the configuration read. Count current blocked language jobs and live waiting retry obligations with current choices and authorization/carrier proofs. Count a logical check once even if in both. Provider waits include ownerless work held by that provider; conversation waits count distinct admitted conversation IDs, excluding ownerless work. Exclude local similarity and completed, superseded, terminally refused, hidden, or sending work from both. Reuse content-free incomplete-check predicates and job dependency evidence. Return only counts; no counting in toolbar or first run. |
| Provider key line | Add optional `keyEnding` from the active API binding. Derive the four-character hint on successful create/replace from the input already in the service. Store it with existing binding evidence. Omit for a keyless or too-short key; older bindings without a hint show just billing. No backfill, reuse of a prior hint after replacement, or Keychain-byte fetch on list or poll. |
| Settings, toolbar and banner | Project compact connection `health`: safe reason, disposition, and check-in-progress status from existing pause, availability, endpoint recovery and storage evidence. Preserve the health-table distinctions. Retry timestamp alone isn't enough; a queued check may have none. A setup candidate isn't a stop; a repair pending on an active connection doesn't clear one. |
| Banner's active-use filter | Include `usedByEnabledCheck` on the same compact connection read for stopped providers. In that read's committed snapshot, build the set of connection IDs selected by any language check via current saved choices, including inherited and explicit selections. Reuse `resolveCheck(...).selected`, not readiness or a wait count, so stopped or rejected choices still count. Gate the set on saved AI On. This one flag avoids fetching profiles or doing Settings count queries in the shell. Apply it only when rendering the banner, including held requests; keep reporting all health for Settings, toolbar and incident recovery. |
| Try now | Reuse `recheck` to check account or key and model list. If needed for existing recovery, request the earliest eligible turn through the provider's scheduler, coalescing with active work. Use subscription observation in `ai-session-health.ts` and API recovery in `ai-endpoint-health.ts`. Keep gates, and any delay that an API provider asked for. Try now on a subscription may go before the reset time that Claude gave; the owner approved that. It never brings the test of a rate-limited API provider forward. A catalog read doesn't clear runtime health; recheck cannot launch login, approve a review, or send a prompt while Off. If it cannot run sooner, keep the retry status. |

Keep server validation and typed failures: 400 malformed, 401/403 unauthorized, 404 gone, 409 conflict, 422 unsupported/invalid, 503 unavailable. Use safe messages, not provider response text. Clear secret inputs on success, cancellation or unmount. Write no keys, hints, account strings, addresses, conversation data or browser-auth output to logs or telemetry. Don't add telemetry or a credential fetch.

#### Shell health, incident identity, and persistence

Poll compact connection health in the visible, healthy shell on the existing 30-second source-health cadence; refresh on focus and committed repairs or configuration edits. Don't duplicate Settings reads or do fast sign-in polling in the shell. Fence stale responses by session and request order. On read failure retain the last good same-session snapshot; the first unknown read is not recovery. Service failure can hide the surfaces without closing incidents. Source disconnect, access denial and live `needs-attention` require action. Pending access checks, retry notices, `behind`, and rate-limit delay are retrying. Collapse duplicate source reports of one stop; import progress isn't a problem.

| Family | Key and membership | Episode boundary |
| --- | --- | --- |
| Provider interruption | Connection ID, all non-review provider stops in the health table | Starts when the connection stops; ends on confirmed healthy or removal. Sign-out → changed account → unverified, and action-required → retrying → action-required without recovery, are the same episode. Another connection ID is independent. |
| Held request | Connection ID plus opaque review call ID, independent of the provider interruption | A different held call is new; the old hold ends when a complete current read confirms its call is no longer held. Fresh evidence, sign-in, and ready-to-review status don't make a new hold. |
| Source interruption | Source ID, including disconnect, access failure, live attention and retrying trouble | Starts when the source stops; ends on confirmed healthy or removal. Access denial → disconnect or retry is the same episode. Another source ID is independent. |

Confirm recovery or removal from a complete current snapshot for the family, not from the presentation filter, a fetch error, partial list, expired retry delay, candidate login, or changed reason. In particular, `usedByEnabledCheck = false` never clears a dismissal. A review masking a provider interruption isn't proof it cleared; keep that interruption until it can be evaluated. Dismissing stores the keys represented by the banner, including incidents in an aggregate count, not retry-only, Off or unused incidents excluded from it. Deduplicate provider counts if both incident families qualify for a provider.

Keep the in-memory projection above individual views and dismissed keys in one versioned `localStorage` entry in the Mac app's persistent WebView origin. Read it before drawing the first banner. Scope by origin and stable service record IDs, not transient session, view, label or retry timestamp. Persist only validated opaque source, connection and call IDs with their family, bounded by active record and hold caps. Prune on confirmed recovery/removal. Do not reset on transport-session replacement. Ignore malformed storage; if writing fails, keep the current window's dismissal without blocking repair. Verify persistence in a normal installed launch. No service preference, new native plugin/file, or cross-device sync.

If repair happens with the app closed and the first good read reports healthy, retire the dismissal then. A later stop appears. A new held call or different subject appears even if it began while closed. If an interruption clears and recurs entirely between observations under the same ID, existing reads don't prove that boundary for all sources and providers. Keep it dismissed and available from the toolbar until a good read confirms recovery. Don't guess from a changed reason or timestamp or add durable service incident history for that case.

#### Shared placement and first-run readiness

Mount the banner at the top of `ShellContent`, before `TriageMode`, the list/preview split and future reading branch. Let the shared layout allocate its height. Add optional dismiss behavior to `Banner` and opt-out of open autofocus to the shared Radix `Popover`, retaining defaults. Use the theme-scoped portal, collision placement and tab exit. Only a pinned panel participates in the open-overlay shortcut gate. Update components, design lab and `design-system.md` together.

Reuse provider and main-model controls in `first-run.tsx` without mounting the whole Settings page. Use persisted configuration and relevant readiness to distinguish missing setup, configured Off, enabled but unavailable, and ready in the To do empty/import state. Missing main takes precedence over Off; a provider stop with a saved main and AI enabled isn't missing setup. Preserve Slack import precedence, saved items and All navigation.

#### Product documents

No concept or ADR changes. `ux.md` already describes the icon, the banner and its dismissal in every mode, and ADR-006 still governs the service's choices. Correct `context-agent/wiki/design-system.md`, which still puts the banner at the top of the list.

#### Verification, tradeoffs, and risks

Reuse the Settings fixture page and `?ai=` selector. Retain `connected`, `empty`, `waiting`, `timed-out`, `failed`, `already-connected`, `confirm`, `signed-out`, `review`, `unchecked`, `stopped`, and `off`. Add `catalog-paged`, `duplicate-accounts`, `typed-models`, `model-rejected`, `account-unverified`, `retrying`, `storage-paused`, `provider-rejected`, `multiple-stops`, `mixed-stop`, `unused-provider-stop`, `off-with-stop`, and `embedding-download`. Use fixture-controlled Similar text status transitions to exercise verifying, retrying, failed, unavailable and preparing without separate browser starts. Compose with existing `firstRun` and section-opening controls. Drive recovery, recurrence, save failure, catalog and health failures deterministically, not with sleeps. Preserve fixture service state for reload.

| Browser flow in the existing group | What it proves beyond unit/component tests |
| --- | --- |
| Settings: fresh connect, search past the first page, choose and enable; exercise exceptions, typed names, duplicate-account sign-in, cancel/refusal, review, unverified account, rejected model, key disconnect, Similar text status, and showing and hiding Usage. | The real App, SDK fixture, inline forms and portaled controls work together. Check keyboard navigation, focus during repair, safe copy and retention after failed save. Supporting models stays mounted through status transitions without shifting focus. |
| Warnings: one stop, retry-only, several beyond the cap, and Slack plus AI. Use Off and unused-provider cases to confirm the panel still reports AI while the banner doesn't. Dismiss, change view, enter triage and narrow preview, and reload without repair. Then recover and recur. Exercise hover, click, Return, Escape and Settings navigation. | Proves portaled hover travel, document focus, placement in real panes, legitimate AI banner filtering, and dismissal across app remount on the same origin. Check installed quit/reopen separately in visual review. |
| First run: connect, observe disabled Turn on AI, choose, enable and advance; skip a waiting sign-in and visit unset and configured-Off To do. | Proves setup navigation, Skip/cancellation and empty-state copy at the real destination. |

Unit-test each health row, review plus storage, and assignment scope: On with inherited use or an exception qualifies, On with no use or Off does not, and `waitingChecks = 0` is not an eligibility test. Verify toggle and reassignment without recovery preserve dismissals; Slack remains independent. Test incident transitions with sign-out → changed → unverified, source access denial → disconnect, retry, same and changed review call, changed counts/labels, failed reads, new subject, confirmed recovery/removal, and relaunch with unchanged, healthy and unobserved recurrence snapshots. Test disconnect copy for On, Off, exceptions, and no assigned checks. Component-test all Similar text states and reason variants, first preparation versus available serving plus rebuild, known/unknown progress, and failed status refresh. Assert approved visible and accessible copy and no retired vocabulary or links. Keep recipe mapping, same-main override, formatting and To do precedence in unit/component tests. Use focused service integration for current authorized counts, the active-use flag, hint rotation and recovery gates. Reuse the existing browser build/fixture group, not a new job or a theme-by-width CI matrix. No real provider, Slack data, Keychain login or model download.

**Rejected:** Parallel Settings screens and a separate AI icon duplicate controls. A service incident history is not needed to persist local dismissals. Counting a paged incomplete-check list is inaccurate, and using its count as a banner gate would miss an assigned provider that stopped before any checks queued. Keep account checks in the writer, and verify focus in the browser rather than from markup alone.

Run `pnpm verify` before reporting implementation done. Fix failures and list any group that cannot run and why. Do not increase shard time limits. No implementation checks ran during spec authoring.

## Task list

Each story ends in a reviewable state. Keep the existing first-run screen until story 3; no temporary Settings screen. This list doesn't authorize implementation.

- [x] **Story: Replace Settings › AI with one page**
  - [x] **Task: Project Settings health and repair data**
    - **Description**: Add opt-in counts, safe key hints, compact health for subscription and API providers, and the active-use flag. Reuse current checks and schedulers.
    - **Acceptance criteria**:
      - [x] Counts deduplicate logical checks, exclude inaccessible and superseded work, and distinguish waiting checks from waiting conversations. Compact reads don't query counts or fetch secrets.
      - [x] Each current reason and API pause class has tested disposition and repair behavior. Retry-only storage has no Try now. The active-use flag follows current saved assignments and On/Off, not readiness or count.
      - [x] Key replacement updates only the active binding hint; both kinds of provider disconnect through the same action. Try now cannot bypass Off, review, or a delay that an API provider asked for.
    - **Dependencies**: None.
  - [x] **Task: Build the reusable provider list**
    - **Description**: Implement inline company-first connection, model-name editing, disambiguation and shared repair actions.
    - **Acceptance criteria**:
      - [x] Fake providers connect only by supported methods. Waiting, cancel/refusal, changed-account confirmation, typed models, key replacement and held review work without silently changing account.
      - [x] Provider row and warning share status and pending action. Disconnect tests cover main On and Off, exceptions and unused providers without implying automatic restart.
      - [x] Reasons and actions use approved copy and no links point to removed screens.
    - **Dependencies**: Task: Project Settings health and repair data.
  - [x] **Task: Replace the AI tab strip and verify Settings**
    - **Description**: Compose the seven sections: shared model picker, exceptions, read-only Supporting models and Usage among them. Update the Settings fixtures with the replacement.
    - **Acceptance criteria**:
      - [x] All catalog pages are searchable, nothing is picked automatically, each area writes all its steps, and an explicit same-main override stays put. A failed save preserves the old choice.
      - [x] Similar text always shows the approved read-only status or progress, including verification, retry, failure, unavailable and preparation. A verified file alone isn't Ready, and no old space/profile wording reaches the row or its accessible names.
      - [x] The seven sections follow the specified order. Usage opens and closes in place, starts closed, and requests nothing while closed. Settings browser and prototype comparisons cover the result.
    - **Dependencies**: Task: Build the reusable provider list.
- [x] **Story: Show provider trouble outside Settings**
  - [x] **Task: Extend shared warning components**
    - **Description**: Add optional banner dismissal and non-autofocusing popover opening with lab specimens and design-system documentation.
    - **Acceptance criteria**:
      - [x] Existing callers keep their defaults. New variants have accessible names, visible focus, and working themed portal placement at minimum width.
    - **Dependencies**: Task: Replace the AI tab strip and verify Settings.
  - [x] **Task: Wire the toolbar and conversation banner**
    - **Description**: Combine health reads, mount warnings above the content split, and persist opaque dismissal keys in Mac WebView storage.
    - **Acceptance criteria**:
      - [x] Single, multiple and mixed stops have the right actions and counts. A retry, Off, or unused provider doesn't produce an AI banner; its icon entry stays available, and source warnings are unaffected.
      - [x] The same unresolved incident stays dismissed through navigation, qualification changes, failed reads and relaunch. A confirmed recurrence or different subject/review appears independently.
      - [x] Browser tests cover list, narrow preview, triage, hover without focus theft, pinning, dismissal and Settings entry.
    - **Dependencies**: Task: Extend shared warning components.
- [x] **Story: Shorten the first-run AI step**
  - [x] **Task: Reuse setup controls and distinguish To do states**
    - **Description**: Use the final provider and model controls in first run and distinguish setup from Off in To do.
    - **Acceptance criteria**:
      - [x] Turn on AI appears on connection, is disabled until saved selection and advances only on success. Skip cancels a pending candidate without enabling AI.
      - [x] Browser tests prove navigation and unset/Off copy; unit tests preserve existing items and Slack import precedence.
    - **Dependencies**: Task: Wire the toolbar and conversation banner.
- [x] **Story: Remove leftovers and verify the complete change**
  - [x] **Task: Remove retired UI and finish verification**
    - **Description**: Remove unused forms, labels, fixtures and tab code after the last caller is gone. Keep service and historical Usage paths in use. Update agent docs.
    - **Acceptance criteria**:
      - [x] No temporary screens or retired route, target, endpoint or profile wording appear in new setup, Settings, Similar text, check status or warnings; unchanged Usage works.
      - [x] Complete prototype comparisons and report `pnpm verify` results and any unrun groups without adding a CI job or expanding its time budget.
    - **Dependencies**: Task: Reuse setup controls and distinguish To do states.
