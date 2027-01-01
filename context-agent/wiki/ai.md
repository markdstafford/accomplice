# AI configuration and jobs

The rules behind ADR-006 and ADR-007, such as what makes a new embedding space, are in
[AI configuration rules](../decisions/ai-configuration-rules.md).

- `checkSteps` in `packages/ai/src/tasks.ts` lists every language step, keyed by recipe, and is
  mirrored in the contract. Ask which model a step uses only through `resolveCheck`; see
  [check choices](../decisions/ai-check-choices.md). `ai_routes` holds only the embedding choice.
- Migration 0049 starts AI over: Off, no connections, no language profiles, no choices. It keeps
  usage, vectors, bindings, held calls and saved waits with their due times. The default Qwen3 F16
  pin is unchanged; see [embeddings](embeddings.md).
- Endpoints without a connection are history and are hidden from the API. Saved credentials stay
  listed after the reset.
- Profile rows and immutable revisions cross-reference each other. Inserting a profile and its first
  revision uses deferred foreign keys within one writer transaction. A revision names a connection,
  never a key or a Keychain slot.
- A connection's model list is saved per binding. A provider that answers 404, 405 or 501 for its
  list has none, and the owner may type model names. `GET /ai/models` pages the saved lists. Reading
  one more than a day old asks the provider again in the background; a failure keeps the saved list
  and waits 15 minutes. `recheck` reads the account or key and its list at once, so there is no
  separate refresh action.
- `replace-key` changes one connection. A key that another provider shares stays as it is, and the
  connection gets a new saved key. When its list cannot be read afterwards its checks are `unchecked`
  until the owner tests the endpoint.
- An action that does not fit the connection is 422 `ai_action_unsupported`; an old copy is 409. A
  started sign-in answers 202, and the connections list shows how it goes.
- Writer actions inspect and normalize before probes, then fence the snapshot
  and commit the edit, readiness/unblocks, space changes and receipt together.
  The first background local-model poll can repeat startup recovery's result;
  it does not rewrite the check timestamp. Remote edits use committed local
  readiness at commit, not as a prepare-time fence.
  See [AI edit fencing](../decisions/ai-edit-fencing.md).
- AI credential names in the private binding namespace start with `ai:`, which
  public generic secret identifiers cannot address. Credential writes use the
  existing staged Keychain slots and receipt scopes. The staged slot stays
  protected during a probe without locking the secret-operation queue. The
  HTTP process reconciles missing bytes and is the only process that reads keys
  and connects to providers. Literal credential-free HTTP loopback uses direct
  HTTP with no proxy, cookies, auth or redirects.
- Job types call the service's `AiJobs.generateStructured` with their recipe, Zod schema, input,
  publication guards and reference-only payload. Return any block or deferral disposition to
  Jobs; a finished handoff must not be published. A validated value still needs the caller's
  conditional commit. Copy the returned provenance, including `identity`, into the saved result.
- Embeddings run only on this Mac. Their revision is pinned by (job ID, last trigger sequence)
  with the first usage reservation.
- The embedding worker checks exact active membership and uses space-scoped
  resolution and unblock reasons. Discarded and retired memberships stay
  permanent; reselecting a retired identity creates a fresh activation.
  `embedding-space.changed` wakes the worker; persisted checkpoints and registry
  rows are the recovery source.
- The service subprocess fixture runs the emitted writer, HTTP routes and SDK
  using injected HTTP and provider fetch, with a synthetic grouping schema.
  It does not prove native transport (#30); regular tests never send requests
  to a real AI endpoint or managed-model publisher.
  Don't open a second SQLite writer after readiness: it invalidated the embedding worker's
  deferred transaction (`SQLITE_BUSY_SNAPSHOT`).
  See [commands](commands.md).
- The Settings modal and confirmations use Radix Dialog. Settings › AI is
  one page, and first run's AI step is made of its provider list and main model.
- The AI GET reconciliation path uses the private slot's presence check, not
  its bytes. A locked/failing Keychain marks only that credential and its
  routes (`credential-unavailable`) until presence can be checked again. In
  storage, `invalid` with `keyPresent = false` means unavailable, not a
  confirmed absence or a provider rejection. The temporary state preserves
  endpoint and revision checks; a successful presence probe can restore
  readiness but does not itself authenticate to a provider.
- See [provider evidence](../decisions/ai-provider-evidence.md) for the
  capability precedence, error classification, and strict-schema fallback.

## Runtime inference health and spending

- Migration 0047 adds the writer's `ai_check_retry` and
  `ai_timeout_diagnostics` records. Their clock and batch updates are not
  Properties writes. The API diagnostic is separate from endpoint recovery; a
  matched pending diagnostic may be resolved by a newer usable live result.
  At the deadline, the drain adopts a live successor or calls the recipe owner
  (Asks, Attention, Grouping, Embeddings, Topics, Generated Properties or Lifecycle)
  to enqueue from current records. The new carrier inherits the slot and its
  trigger fence, not the terminal Jobs payload.
  A wait is saved under a connection and follows its step to another one. A different input
  starts its own schedule. A stop for `settings` is about the model, not the question. The model's own
  check holds such work, so it asks again once that check passes. Every other stop needs a new model
  or a new question.
  Another input replaces the saved row, so a question that comes back has only its budget or its open
  send left. A spent budget stops it again, so the list says why, a new model wakes it, and it
  never keeps a released place. An open send leaves a `waiting` row, which the drain releases once
  the send ends. A second try after an unreadable answer is `inline` too, but it is owed: if its account
  pauses first, it is saved as `waiting` and asked once the account is back.
- A check that meets a rate or spending limit pauses its connection and waits for it, with no delay of
  its own. If the same question meets a limit again after the connection worked, it moves along the
  unanswered schedule: at once, then after 1, 2, 4, 8, 16 and 24 hours. For an API key, a passed test
  proves that the connection worked. For an account only another check's answer does, because a look
  sends nothing. A lone check that Claude always limits therefore still repeats every 5 minutes.
  The drain releases every check whose last send a limit refused after all others and never beside
  one of them. Among themselves the one due longest goes first, whatever its phase, so on an account
  with one trial at a time a bad check can't keep a good one waiting for good. Try now, another model or
  another key asks them again at once. So does the first of them to get an answer after an hour or
  more, since a small test can pass while every real check is limited. Each of these starts the
  schedule over, so a release never doubles the wait of a check that is refused again. A check that
  was only parked behind the pause was never refused. See
  [retry carriers](../decisions/ai-retry-carriers.md).
- A deferred destination wait never takes capacity. Model calls opt in to
  grant-started guards, with shorter pre-grant waits when the handler has less
  headroom. The reply coordinator releases the AI marker on block or defer,
  but preserves a Slack source hold. Covering generation can retire an exact
  authorized reply version without finishing the old check.
- `ai-incomplete-checks.ts` seeks on the writer's content-free status projection.
  Access filtering happens before lookahead and before computing ownerless dates.
  Its conversation label can use an admitted stored title, never a message
  excerpt. A cursor seals the viewer and read fence, and the HTTP handler submits
  the bounded reply inside the reader's publication turn. Settings opens the
  exact preview through its existing admission route without sending an action.
- Authorized execution captures a content-free basis before dispatch. Terminal
  Jobs evidence makes pre-send exhaustion visible without treating an admitted
  lease loss as exhaustion. Status excludes completed carriers; bounded AI
  retention retires their rows and materializes execution stops. Asks keeps a
  stopped reply's trigger fence for covering publication, supersession or
  withdrawal, not as a reason to check again or hold detection.
- Writer storage gates are read before the HTTP publication turn; status joins
  them to current authorized retry rows. After settlement can save, an API key
  recovers by a test request, and an account by a matching look plus one real check.
  Failures in later producer publication transactions still use those producers'
  existing Jobs recovery behavior.
- A send that met the wrong account or payment settles usage as indeterminate and holds its
  ledger row. Ending the hold needs a newer matching look and the owner's `review-hold`. Waiting status
  shows the current owner, provider or storage blocker even if the saved slot
  originally had a different reason.

- A stopped connection reports one `reason` and its `health`: whether the owner has to act or
  Accomplice keeps trying, whether a test is under way, and whether an enabled step is set to use it
  (`usedByEnabledCheck`, from `resolveCheck(...).selected`, so readiness and counts don't matter).
  `connectionStop` in `configuration.ts` picks the reason. A stop that needs the owner comes before
  a storage write or an outage. `connection-unchecked` is an address or key that was saved but could
  not be verified; nothing looks at it again until the owner does.
- `listAiConnections` takes `detail=settings` for `waitingChecks` on each connection and
  `waitingConversations` beside them, both from one count. `countWaiting` in `ai-incomplete-checks.ts` counts them with the same
  access rules as the list of incomplete checks. Without the detail nothing is counted. Work with
  neither a saved check nor a conversation, such as grouping while no model is chosen, proves no
  access and is left out. If the count fails, the read succeeds without it.
  The count holds the publication permit, so it has to stay quick: about 30 ms for 6,000 waiting
  checks over 5,000 conversations and 30,000 messages. Its `CROSS JOIN` fixes the join order. Without
  it SQLite took 930 ms.
- A check whose job waits for the daily limit is in the conversation count and the list, also after a new
  message gave that job a newer trigger: the day's wait, unlike a provider's, is not woken by it. The saved
  row then describes an earlier question, so its old failure is not shown. A question that was never asked
  is in no connection's `waitingChecks`.
- `AiHttp.mutate` checks a new key before it saves anything. For `replace-key` and a new API connection,
  a key the provider rejects is refused with `ai_key_rejected`, and one it can't check with
  `ai_provider_unanswered`. The old key, its status, binding and hint stay as they were, permits already
  given still send, and the staged slot is collected as unused. A refusal leaves no receipt, so the
  same request checks the key again. The separate credential and endpoint routes save what they are
  given. The app no longer calls them.
- An `https` address needs a key: without one the connection never becomes active. Only literal
  loopback over `http` works without a key.
- `recheck` is also Try now. For a paused API provider it asks for the test at once, unless the
  provider named a later time (`next_check_at_ms` past `last_failure_ms + delay_ms`). It never moves a
  `rate-limited` test: a short Retry-After is lost in the usual delay, so nothing saved shows that it
  still holds, and Settings offers no Try now for that reason. It retires the
  pending test first, because Jobs keeps a delay of its own after a failed one. A recheck that meets
  an outage leaves a verified endpoint `valid`; otherwise looking would stop every check on it.
- Connection `health` is a projection, not what decides a send. A `key-rejected` row whose test is due
  or under way (a new key was accepted) is not reported, though sends stay held until the test
  passes. The row takes the class, status and code of its latest failed test, so held sends always
  show why. Replacing a key clears a stop that wasn't about the key without a test first. `checking` means a test or trial call is in flight; the trial stage alone is not one.
- `keyEnding` is the last four characters of a key of at least 12, taken in the HTTP process when
  the key is saved and kept in the binding's evidence. It is never read from the Keychain.
- Discovery checks remain configuration evidence. Successful models-list reads never clear
  runtime pauses. Endpoint, route and readiness GETs project only the safe committed
  health fields; diagnostics stay in private usage and worker logs. Catalog GETs can
  start background Keychain presence reconciliation but do not await it.
- `ai_endpoint_runtime` records a binding and generation, the failed operation, a
  persisted due time, a carried delay, and small rejection streaks. The writer rechecks
  health before pacing and at admission. The same destination slot stays occupied through
  usage settlement and pause/probe scheduling. A dispatched sibling cannot clear a
  pause. Only a usable, current inference probe can wake the endpoint dependency.
- `ai_input_budgets` stores opaque basis digests and a two-reservation ceiling. The
  digest combines the canonical logical key, revision, request and recipe fingerprint;
  live and bulk attention use the same logical key. Lease loss preserves possible
  charges. Request stops and stop evidence are independent of the paid count. A
  successful probe may clear the current streak and authorize a limited rerun of its
  triggering ambiguous basis; generic endpoint recovery does not reset other stops.
- Usage records type, status, safe structured code, retry floor, invalid stop reason,
  effective output ceiling and reasoning tokens when known. Reasoning is part of output.
  Probes have their own usage kind. OpenAI-compatible grouping defaults to 4,096 total
  completion tokens and preserves explicit profile caps. Stop evidence takes precedence
  over JSON validation, and truncation and refusal never use the structured repair.
- The versioned dead-work audit classifies existing dead rows in batches of 100. It
  doesn't execute saved payloads. The same-key historical billing gate is intentionally
  conservative: an old charge cannot establish a fresh budget for that key/revision.
  Automatic re-drive of mixed legacy model cases with proven replay-safe inputs still
  needs direct producer integration.

## Daily limit

One number for all connections, `daily_check_limit` on `ai_language_settings`. See
[the decision](../decisions/ai-daily-limit.md). `ai-daily-limit.ts` has all of it.

- **Count.** `dailyCheckStatus` counts today's `ai_usage` rows that have a send which may have left. Local
  search and rows without a send don't count. The day is the owner's (`ui.timeZone`), from `localDay` in
  `packages/views/src/grouping.ts`. Nothing is stored, so a restart, a new zone or a clock that jumps
  needs no repair. The start is stamped once, so a send stays on the day it was admitted.
- **Refuse.** `AiDispatchWriter.begin` asks last, in the transaction that saves the send. Everything below
  that line spends the place, so put a new guard above it. `#run` and `inspect` ask too, only to save
  work: a held check takes no place in a queue and starts no Claude Code. The answer is `blocked` with
  `ai-daily-limit`, and no attempt is spent.
- **Wait.** A held check was not sent. `waitForDay` puts a released retry back with its reason, phase and
  due time, so it never looks refused by a provider. A drain releases nothing while the day is full. Both
  tests of a provider wait with their time and health unchanged.
- **Wake.** `DailyChecks.reconcile` is the only wake: at the start, after `AiRuntime.edit`, on a new time
  zone, when a send proves not to have left (always close sends through `AiRuntime.closeSend`) and when a
  day ends. It does nothing unless something was refused. One timer in the worker looks at the clock at
  least every 30 seconds while work waits and AI is on, and reads or writes nothing until the day changed.
- **A new caller of `begin`** has to pass the reason on. Grouping maintenance returns `held_daily_limit`.
- **Average.** `checksPerConversation` reads a week, so `AiHttp` does it at most hourly beside the reads.
- **Cost**, on an M-series Mac with made-up data. One count of the day takes 0.3 ms with
  1,000 sends today and 4 to 5 ms with 15,000 sends and 5,000 local searches. A check asks about four times, so
  it costs about 1 ms at the default limit and 15 to 30 ms on such a busy day. `begin` alone, one of the four, takes
  1.5 ms with nothing sent today, as before, and 7 to 9 ms on the busy day. 10,000 held checks and a raise by 100: one
  wake of 0.95 s in the writer, 10,001 claims, 100 preparations, 100 sends, and 57 s until the rest is
  parked again. Turning AI on with 10,000 waiting costs the same per check.

## Claude accounts

- A connection of kind `claude-subscription` holds the account. `claudeAdapter` in
  `ai-adapters.ts` prepares, measures and sends; everything else is
  [shared with API keys](../decisions/ai-one-sender.md). There can be 32 connections, and
  each account only once.
- `packages/ai/src/sessions.ts` owns an account's health. A lost send makes a suspect; a second one
  from another conversation within five minutes parks the account. A parked account is looked at after
  15 seconds, doubling to five minutes. A matching look allows one real check, and its answer opens
  the account. A used-up allowance parks the same way and is shown as such. If Claude's
  rejected `rate_limit_event` names a limit on the whole account (`five_hour`, `seven_day`), the next
  look waits for its `resetsAt`, which is in seconds. A limit on one model, extra usage, or a time that
  passed or is over 8 days ahead keeps the usual delay. Try now still asks at once.
- A changed account, an unsupported setup or missing evidence blocks sends until a look matches
  again. `recheck` looks at once.
- Input is limited to 65,536, counted as UTF-8 bytes plus 4,096 plus the answer allowance. An API key
  has no such limit. A question over the limit stops with `input-too-long` and asks for no permit.
- The answer cutoff is 90 seconds (`claude-deadline.ts`).
- Each account has [a private sign-in](../decisions/claude-private-sign-ins.md) and never uses the one
  this Mac already has. `claude-folders.ts` owns the folders, `claude-login.ts` the helper that runs
  `claude auth login --claudeai`, and `ai-sign-ins.ts` the attempts and the cleanup. `signIn` on a
  connection shows an attempt: `waiting` for up to five minutes, `confirm` for a different account,
  or how the last one ended. The rules are in `packages/ai/src/sign-ins.ts`.
- `installedClaude` is also what `runGroupingMaintenance` and `attention:evaluate` use. They read the
  folders of the same data directory and never sign in or out.
- Read from the installed program: `auth status --json` exits 1 when signed out and still prints JSON.
  It names a plan only as `pro`, `max`, `team` or `enterprise`, gives null for a free account, and
  adds `apiKeySource` when a key could be used. The SDK's label is `Claude` and a display name the
  server chooses, such as `Team Premium` or `Max 20x`; without one it is `Claude Pro`, `Claude Max`,
  `Claude Team`, `Claude Enterprise`, or `Claude API` for no subscription. Check these again on an
  upgrade.
- `auth status` proves the plan, and those four are accepted. The label is only for display: it is
  `account-unverified` when it is `Claude API`, a free plan, or the built-in name of a different plan.
- `claude-inspect.ts` owns the isolated child. It compares the first-party CLI sign-in against the
  SDK session's named account and organization, requires the exact selected model to be acknowledged,
  checks MCP status, and yields one prompt on that same session. It also verifies terminal session,
  model and completion evidence. A denied check yields nothing. SDK 0.3.346 is a pinned service
  dependency; the SDK's bundled executable and unused MCP peer are excluded. Resolve the native
  launcher at `~/.local/bin/claude`, then `/opt/homebrew/bin/claude` if absent or dangling. If both
  are absent, repeat once after 500 ms within the operation's deadline. Do not search PATH or
  version directories. `claude-installation.ts` retains the real path and file identity; it must
  remain a regular executable without group/other write access before each launch and prompt
  handoff. A launcher retarget does not change an open session. A selected file that disappears
  or changes before handoff yields no prompt; a new attempt resolves afresh.
- A missing, unsafe or below-minimum executable stops with `version-unsupported`;
  `requiredVersion` names the minimum (2.1.328) from `packages/ai/src/claude.ts`. A probe
  that fails, hangs, is cancelled or returns unrecognized output remains `unavailable`. Init
  must report exactly the version from that session's successful probe. A contradiction after
  possible handoff keeps the review hold. The pinned SDK declares CLI 2.1.346; no upper version
  is set, but a version meeting the minimum does not establish compatibility.
- Check connection resolves again and can release waiting work, but not a review hold. There is no
  version watcher or restart on an update. Updates don't change account identity, the binding,
  saved choices or results. The private folder is
  reused; real cross-version reuse remains unverified. Logout resolves afresh on each attempt
  and confirms with the same file. Failed cleanup retains the folder for backoff and restart.
  The models come from the account's own list, by resolved name.
- The [guard decision](../decisions/claude-builtin-guard.md) pins
  `cc-plugin-sec-default` at path `builtin`. Inspect and prepare require its exact
  `cc-plugin-sec-default@builtin` source, no other plugins, no reload errors or held
  result, and empty commands, skills and MCP lists before handing off. Other plans may
  show that guard or an empty list. Init repeats the name/path check, needs the same number
  of plugins, and rejects a conflicting source. Keep options invocation-local. Built-ins
  that known versions add are turned off by name in `knownExtras`. Others get one new session with
  the reported names turned off, within the same 10 seconds, and it has to pass every check. Never
  extend the allowlist. A built-in that can't be turned off blocks with `isolation-unverified`.
  Each session that meets an unknown built-in costs one more start (about half a second), so add
  new names to `knownExtras`. Checked with the real 2.1.328 and 2.1.358 without a prompt.
- A failed sign-in logs `claude_sign_in_failed` with the attempt and a fixed reason code.
- Sign-in detection (#122) adds only OS-derived `USER` to the shared allowlisted
  environment for every Claude command and the SDK-spawned process (`claudeLaunch`).
  Neither updater flag is passed. Checked version, auth status and SDK launches set
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`; standalone sign-in and sign-out do not.
  A failed or blank OS lookup stops before starting either. The private worker's launch
  environment adds only the folder. The session's label does not replace matching the first-party email and organization, or the no-key
  check. The binding still uses the CLI organization ID. See
  [the launch decision](../decisions/claude-launch-username.md).
- `ai_subscription_calls` links the reservation to usage and distinguishes confirmed, indeterminate
  and definite no-handoff. Measured tokens and observed continuation do not give a provider
  request count. Estimates require complete disjoint counters and exact list-price support; Haiku
  5.5 has no entry in the local rate table. What an account was charged stays unknown.
- Migration 0037 rebuilds the revision table and preserves parent references and immutability
  triggers. SQLite ignores `foreign_keys=OFF` inside a transaction; defer references, rebuild,
  verify `foreign_key_check`, then clear deferrals. The new snapshot extends main's 0036.
- Verification uses synthetic adapter and writer fixtures, never owner sign-in, live requests,
  real Slack data, or rollout. See `claude-inspect.test.ts`, `claude-runtime.test.ts`,
  `ai-process.int.test.ts`, the source walkthroughs, and the existing staged migration tests.
  Before enabling AI, use the [owner-approved prompt-free check](installed-mac.md#claude-code)
  outside automation.

### Private runtime rejection diagnostics (#123, #134)

- Only the seven `identity-or-billing` branches in `terminal()` annotate the existing
  private submit reply. The fixed code/stage pairs are `session-changed`/session,
  `invalid-init`/init, `invalid-stream-model` and `invalid-content-block`/stream,
  `assistant-error` and `invalid-assistant-payload`/assistant, and
  `invalid-terminal-model-usage`/result. They name the rejecting branch, not its cause.
- Only `invalid-init` adds `initCheckCodes`. The adapter maps exact single-field issue paths
  from the init parse that selected the rejection, without rechecking the event. The fixed
  order is session ID, version, model, API key source, tools, MCP servers, plugins, skills,
  duplicate init, then the unknown check. The changed-session guard still wins first.
  An unmapped issue adds `unknown-init-check` alongside mapped checks; failed extraction
  falls back to that code and any known duplicate, or drops the diagnostic.
- The worker validates and projects metadata before sending the original completion.
  Missing, malformed, or throwing diagnostic metadata never disconnects the worker or
  changes the completion's marker. The parent requires the exact reason-specific shape
  and copies a bounded, dense, unique list in canonical order; the appender rechecks and
  copies it before writing. An old four-field `invalid-init` keeps its rejection but
  produces no log entry. The allowlist describes checks; it does not prove they ran.
- `handoffObserved` is the local prompt-yield snapshot, not receipt or debit. The separate
  `observedStreamStarts` counter sees recognizable starts after the outer parse and before the
  session/model checks, even if later rejected. It becomes unknown on overflow. Explicit
  nulls stay unknown; accepted starts still own quota, success and continuation.
  Zero observed starts establishes neither zero consumption nor zero cost.
- `claudeAdapter` projects a validated record only after computing the outcome. The injected
  and installed runtimes share the same boot-owned appender; it writes only to the existing
  private `service.log` (`~/Library/Logs/Accomplice/service.log` when installed) and drops
  records on missing metadata, invalidation or sink failure without fallback. Boot clears
  the live descriptor before closing it. No runtime event, payload or identifier is logged.
- The writer never receives the record. It settles the unchanged classification and handoff:
  ambiguity and possible consumption keep the hold even on definite no-handoff. Diagnostic
  availability cannot authorize fallback, replay or publication. See
  [the decision](../decisions/claude-runtime-rejection-diagnostics.md).
- The private IPC test waits for child exit and both capture pipes separately. On Node 26.13.1,
  parent-initiated IPC disconnect can omit the child's aggregate `close` event.
- The boot test needs ordinary generated work: the prefix-rebuild trace fixture parks its
  seed and related jobs. Use the separate development-only conversation fixture and advance
  its worker clock only after the pending details job is recorded, past its recorded due time.
  This preserves the production debounce and leaves source access checks on wall time.

## What is left of the single Claude Team account

Nothing sends with these. They read old data, and new code must not add to them.

- `historicalSubscription` and `historicalRemote` in `packages/ai/src/config.ts` and the contract:
  saved profile revisions are immutable, and old results and usage still name them.
- `HistoricalEvidence` in `packages/ai/src/connections.ts`: the evidence in old bindings.
- `historicalIdentity` in `packages/ai/src/routing.ts`: lets an old result count for the same model.
- Migration 0049 and its test: move old bindings and calls to the disconnected connection
  `claude-team-history`, and rewrite the saved reasons `team-permission` and `team-review`.
  It also returns every parked language job to `pending` unless a saved retry will wake it.
  `ai-upgrade.test.ts` parks one job on each wait the earlier release could save and expects an answer
  to all of them. Search jobs keep their waits, which end with their own model.


### Check consolidation and Claude length transition

Migration 0051 closes the former summary carrier and deletes its active retry and route.
Usage and historical summary provenance retain the old task name. Details remains the
routing choice and publishes all six properties; only the cold daily estimate changes
(to six). A Claude subscription measures the rendered prompt (including schema and any
repair suffix) in UTF-8 plus 4,096 framing bytes and the actual answer allowance against
an inclusive 262,144-byte guard. That is not a token limit. A trusted terminal
`prompt_too_long` rejection stops the check, never the provider; assistant text is not a
length signal. The retry writer consumes a marker on pre-migration Claude length stops in
bounded pages. It wakes only a surviving, authorized carrier on the same saved route and
account; normal dispatch builds its current input afresh.

### Ordering and grouping waits (#88)

The service's `ai-order.ts` gives the worker a batched snapshot of effective grouping
holds, then orders eligible checks by accepted live arrival, latest readable source time,
address, and step. Grouping borrows rank from conversations it holds; asks/replies precede
unstructured rules, combined details, outcome evidence and topic assignment. Retry release
uses conversation rank (borrowed from effective holds for grouping judges). A due retry
that waits only for grouping can get front credit before release, without occupying
the provider's release batch. Deadlines and connection retry capacity are unchanged.

Only the front otherwise-ready cohort accrues front credit. Judge and vector clocks also
accrue while that front needs their respective work. Each releases at 15 active minutes;
front credit releases only its own cohort. Service ticks checkpoint at most one minute
apart while a check is at the front, with no restart catch-up. A committed reset can hold
unsent checks again. Candidate admission and the final send turn use the same hold calculation.

Each clock pauses, keeping its time, while newer ready checks go first on every connection
its work could use. One open connection keeps it counting:

- The front and vector clocks look at the connections of the front's own due checks.
- The judge clock looks at the connections of the front's judges. A judge already handed
  to its provider is not waiting for a turn, so the clock counts.

Released retries pause the clocks because they become pending. Parked retries, debounced or
held checks, and a conversation the front clock already released do not. Without the pause, a
backlog longer than 15 minutes drops grouping behind everything. The pause does not reset a
judge clock that has already expired: one saved judgment or a grouping model change does.

The existing Settings read merges addresses held by grouping into the existing waiting
count under the current viewer/source/visibility fence. `waitingForGrouping` is derived
from the same read. The Mac shows the explanatory sentence with the existing AI status
and count; it uses no added read or polling. Grouping waits aren't failures.

See [#88 synthetic verification](ai-order-verification.md) for the trace, measurements,
and which verification groups could not run.
