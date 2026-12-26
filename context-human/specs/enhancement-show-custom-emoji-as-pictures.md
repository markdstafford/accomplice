---
created: 2026-12-26
last_updated: 2026-12-26
status: draft
issue: 216
specced_by: autocatalyst
---
# Enhancement: Show custom emoji as pictures

**Owner review before approval:** Add a local, authenticated picture read that reuses existing message and conversation access checks. Picture publication neither restarts All nor refreshes an open conversation. Pictures appear on the next normal preview refresh or reopen. A recorded change to a channel's sharing status does withdraw its artwork, including in old messages; that access change can use the existing shared preview withdrawal path. There is no stored-message scan, reverse reference index, new message-save write, or change to list queries. An emoji once used by a stored message may keep its cached picture after its last use disappears. If implementation requires changing existing message access rules, body admission, or the list-read path, stop and bring that change back for approval.

**Content policy change:** Allow local object URLs for images made from bytes returned by Accomplice. Do not allow a remote image host, `data:` images, or a new connection destination. Exact new line in `apps/mac/src-tauri/tauri.conf.json`:

```json
"csp": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src ipc://localhost; frame-src 'none'; base-uri 'none'; form-action 'none'"
```

## Parent feature

[Open the Mac client and render a live view](feature-mac-client-live-view.md) supplies the preview and native transport. This extends [safe read-only Markdown (#154)](enhancement-render-safe-read-only-markdown.md) and [reader-scoped reference resolution (#149)](enhancement-resolve-visible-references-in-batches-for-each-reader.md) using [the emoji records from #191](enhancement-store-custom-emoji-as-references-to-emoji-records.md). [Slack setup and connector health](feature-slack-app-setup-and-connector-health.md) supplies setup and Recheck.

## What

Show a custom Slack emoji as a small picture in a message body when Accomplice has local artwork and can prove the emoji belongs to the connected workspace. This works for messages already stored with a #191 reference, without reimporting, rewriting or translating them again. Missing, blocked, deleted or unreadable artwork falls back to the exact shortcode, such as `:shipit:`. Text-only evidence, list rows, conversation headings, titles and snippets stay text.

**What still shows text:** Shared channels, places with unknown sharing status, and another workspace's references keep the shortcode. DMs without explicit non-shared evidence also stay text; whether Slack supplies that evidence in the owner's DMs is unknown. Once Accomplice learns that a channel became shared, its old pictures turn back to text. That is a display restriction, not a change to the ownership saved with the message.

## Why

A familiar picture is easier to recognize than its Slack name. The shortcode keeps a message readable and copyable without artwork, and it is safer than borrowing a picture that happens to have the same name in a different workspace.

## User stories

- A reader can see pictures in previously stored messages without importing them again.
- A reader can read and copy the original shortcode when a picture or its ownership cannot be proved.
- A reader who uses Reduce Motion can see custom emoji without animation.
- The operator can enable pictures or keep the existing Slack connection healthy without them.

## Design changes

### Reading flow

```mermaid
flowchart TD
    A[Open or normally refresh a conversation] --> B{Allowed local artwork decodes in time?}
    B -->|No| C[Keep the exact shortcode]
    B -->|Yes| D{Reduce Motion?}
    D -->|Yes| E[Show the still picture]
    D -->|No| F[Show the picture with motion if present]
```

- On open, show the text-first preview. On an ordinary conversation refresh, keep the last good preview while eligible artwork decodes offscreen. Apply ready artwork in **one** anchored update within one second of the new text preview being ready. If the reader has an active selection in an affected body at that cut, skip its artwork swap for this preview. Artwork that fails or misses the cutoff stays text until the next normal refresh or reopen. There is no artwork polling, ready event, or per-file swap.
- Preserve the first visible message and its offset from the reading edge; if it was removed, use the nearest surviving message. Wrapping can change at that deliberate update, not as files arrive. Preserve focus and selection. For a displayed picture that can no longer render, restore its exact shortcode using the same anchor. Never wait for decoding, selection or the artwork deadline to honor known access loss. Use the existing purge path if the body itself is no longer readable.
- Use the shared `--text-ui-emoji` 16 px token for a fixed, text-aligned box. Fit wide and tall artwork without stretching or cropping in both densities and themes. The exact shortcode is the alt text and the plain-text result of copying all or part of the body, including an emoji-only message. In a permitted link, preserve the link's action and accessible name without adding a focus stop. Include body headings, lists and tables. Inline and fenced code and generic Markdown images keep current behavior.
- Decode the animation and its still before displaying an animated emoji. On Reduce Motion changes, switch immediately to the decoded still in the same box; animation may restart when turned off. Use the shortcode if a required variant will not decode. Add still, animated, fallback, wide and tall examples to the existing design lab conversation using invented artwork.

### Set up pictures in Slack

Slack's [emoji.list documentation](https://docs.slack.dev/reference/methods/emoji.list/) describes a user token with `emoji:read`, Tier 2 (20+ calls per minute), and names mapped to URLs or `alias:<name>`. Its [installation guidance](https://docs.slack.dev/authentication/installing-with-oauth/) says changed scopes require another installation, which can add permission to an existing token. Rotation is off in Accomplice's manifest. **Expected, not guaranteed:** the saved user token still works after reinstalling from the app settings page. The app-level live-delivery token is separate. Slack's [approval guidance](https://slack.com/help/articles/222386767-Manage-app-approval-for-your-workspace) ties approval to permissions. A restricted workspace can use the method once the user token has the approved grant; whether this workspace requires approval, or adding a scope to the existing app requires fresh approval there, is unknown.

**Existing connection**

1. In [Slack apps](https://api.slack.com/apps), open the existing Accomplice app. Under **OAuth & Permissions → Scopes → User Token Scopes**, add `emoji:read`. Do not add a bot scope or create another app.
2. In **OAuth & Permissions**, reinstall to the same workspace. If Slack asks for approval, have an admin approve the permission, then finish reinstalling. If it is not approved, keep the existing connection; messages work without pictures.
3. Reuse both saved tokens. In **Settings → Sources → Slack**, choose **Recheck** (the existing connection check), or restart Accomplice. The new grant takes effect without reconnecting or reimporting once Accomplice observes it. If Slack issues a different user token and rejects the old one, use **Replace credentials** for the same identity. If the old token still works but lacks the grant, use **Disconnect → Reconnect** for that same identity to enter the new user token. Reuse the original app-level token and do not intentionally revoke the old tokens.
4. Follow the first-run check below.

**New connection**

1. Use **Copy manifest** in Accomplice's Slack setup and create the app from it. It includes `emoji:read` as a user permission. You may remove just that permission before installation if you want to connect without pictures.
2. Install in **OAuth & Permissions**. If Slack asks for approval, have an admin approve it before finishing. If only the picture permission is blocked, remove it and install with the required permissions. To add it later, follow the existing-connection steps, including reinstalling.
3. Finish setup with the user and app-level tokens. **Check and save** notices the grant. If you add it later, choose **Recheck** or restart; do not create another token just to enable pictures.
4. Follow the first-run check if you granted picture permission.

**First-run check:** After the initial picture pass, reopen a conversation containing a previously selected custom emoji in a known non-shared channel. If it stays text, follow `slack-setup.md` to find the local pass summary. No completed list means Accomplice has not obtained one. A completed list with no matching anchors means no known use qualifies for a download. A positive `refusedPictureHost` count means an address was on a host outside the approved list, not that the Slack connection is broken. Report only counts and outcomes, not URLs, tokens or messages. Do not add hosts from a response. Agents use only the invented Slack fixture; they do not touch the real Slack app or ask for tokens.

### Visible wording for review

| Where | Exact wording or rule |
| --- | --- |
| Setup → Manifest and permissions | `emoji:read`: “Show custom Slack emoji as pictures. Messages still work without it.” The copied manifest adds the `emoji:read` line. |
| Settings → Sources → Slack, connected without the grant, including after loss | “For custom emoji pictures, add the emoji permission in Slack, reinstall the app, then choose Recheck.” One quiet line; hide it when the permission is present. |
| Message body, alt text and copied text | Use the exact stored shortcode, for example `:shipit:`. Show it visibly when the picture is unavailable; never show a broken image or generic label for a valid shortcode. |

No other app wording, health labels, banners or controls change.

## Technical changes

### Affected files

- `packages/source-slack/manifest/`, `packages/source-slack/src/{manifest,validation,read,pacing,session}.ts`, a Slack emoji job module and service source lifecycle wiring — separate requested and required permissions and run the optional catalog and artwork pass. Follow the durable job pattern in `directory.ts`.
- `packages/store/migrations/`, schema exports and `apps/service/src/browse-preparation.ts` — add private state, catalog and artwork storage. Extend existing preview withdrawal inputs narrowly for sharing changes; do not track picture-table writes in `preview-content-changes.ts`.
- `apps/service/src/{reference-resolution,view-rest,view-cohort}.ts`, preview transport and route registration, `packages/markdown/src/read-projection.ts`, `packages/contract/` and `packages/sdk/` — approve preview-only descriptors and serve authenticated bytes. Leave `packages/markdown/src/excerpt.ts`, compact projection and list transport unchanged.
- `apps/mac/src/live/` preview controller, timeline and `read-only-markdown.tsx`; `apps/mac/src/sources/sources.tsx`; `apps/mac/src-tauri/tauri.conf.json`; `packages/ui/` and its lab — add the render slot, setup line and local object URL policy.
- `tools/reingestion/made-up-slack.mjs`, focused tests and fixtures, generated API contract — exercise the full slice without Slack, models or internet downloads.
- `context-agent/wiki/{slack-setup,installed-setup,code-map,design-system,clean-reingestion}.md` and `context-agent/decisions/` — record setup, first-run diagnostics, rollback, rendering, read isolation and retention. Correct statements that production has no artwork. Preserve the absence of a reverse reference index. Do not edit other `context-human/` files.

### Changes

#### Baseline and limits

The resolver matches emoji ID, alt and scope but production supplies no picture lookup. A place-scope match is not an artwork grant. The current picture hook accepts external HTTPS destinations; the Mac reader renders images as wording. The native HTTP adapter, not an image tag, sends the bearer. `grantedScopes` already reaches Sources and the button is labeled **Recheck**. `readBrowseFence` uses a shared revision and the log head for all built-in REST reads: changing either can discard a whole list attempt. Neither is a picture-readiness signal.

Follow [Content](../concepts/content.md), [Sources](../concepts/sources.md), [UX](../concepts/ux.md), [ADR-018](../adrs/adr-018-account-references.md) and the existing SQLite, REST, background job and Markdown decisions (ADR-004, ADR-005, ADR-009, ADR-024). Keep the 25 ms live-work and 2 s list-read limits. No compatibility layer, message rewrite, model calls or jobs, title or summary changes, grouping, or vector changes. Search, prompts, copy, generated asks and exports keep shortcode wording only. This slice does not block the full Slack import. Out of scope: #129, #150 and inline-image retention, #153 list-row changes, reactions, standard emoji, an emoji picker, finding owners in shared channels, and profile photos.

#### Work and read paths

```mermaid
sequenceDiagram
    participant J as Background emoji job
    participant S as Slack and allowed asset hosts
    participant D as Local SQLite
    participant R as Authenticated service
    participant M as Mac preview
    J->>S: Read list and fetch eligible anchored names
    J->>D: Commit catalog and checked picture versions
    Note over D,M: Artwork publication sends no live event
    M->>R: Open or normally refresh preview
    R->>D: Prove messages and read artwork metadata
    R-->>M: Wording and approved descriptors
    M->>R: Request local bytes with bearer header
    R->>D: Recheck access, scope and requested versions
    R-->>M: Bounded local bytes
    M->>M: Decode and apply one anchored update
```

No message read calls Slack, another remote host or the emoji job.

#### Permission, scheduling and incremental discovery

1. Add `emoji:read` to requested user scopes and an explicit optional set. Derive required scopes as requested minus optional. Setup explains all requested scopes. `grants()` still saves observed permissions and checks only required ones. Route `emoji.list` `missing_scope` to an optional unavailable outcome before generic `errorOutcome` retry or credential-fault handling. Test that `slackError` does not turn optional loss into a validation fault or retry. Required-scope handling on existing methods stays intact.
2. Use one durable background job per source. A successful setup, startup, reconnect or Recheck can enable the job on a newly verified grant. On optional loss, remove the projected grant for that binding, park work, invalidate in-flight results and withdraw stored and open artwork. An unrelated credential retry or ordinary job cannot unpark it. Disconnect, forget and workspace replacement clear catalog and artwork; do not remove anchors or alter the identity lock. Other optional errors leave connection health unchanged.
3. Fetch `emoji.list` on activation, reconnect and every 24 hours while enabled. No `emoji_changed` subscription. Bootstrap and the daily pass reconcile the workspace's anchors in indexed pages of at most 32. Between full passes, run a low-priority discovery check every 60 seconds using a saved `source_emoji.rowid` high-water mark, following the pattern used by `directory.ts`. `source_emoji` is a rowid table, and the existing in-place upsert leaves an existing anchor in place. Read at most 32 append rows per turn by `rowid > cursor`, then filter those rows by current workspace. Advance past other scopes too; do not scan from the start just to find that nothing changed. At full reconciliation, capture the rowid upper bound before paging, advance to that bound only when reconciliation is complete, then read any appended suffix. Persist candidate classification and cursor progress together. Reset and reconcile on a new binding or restored database; the daily full pass repairs rowid reuse or renumbering. Never treat a rowid as a durable identity or grant.
4. For a genuinely new anchor already in the catalog, schedule the first picture attempt on an eligible background turn, not the next day. For a genuinely new anchor absent from the current catalog, allow one early-list opportunity. Coalesce pending new misses into one fetch at most every 15 minutes per binding, and consume those opportunities when dispatching the fetch, even if it fails. Initial population against the first complete list and old names that disappear in a later list are known misses, not new opportunities. Carry known misses across generations, process restarts, and routine Recheck/reconnect for the same logical source and workspace. Only the ordinary daily or lifecycle catalog fetch checks them again; they can benefit if another name's early fetch happens to find them, but cannot trigger that fetch. Presence in a complete catalog ends the miss; a later removal does not earn another early fetch. A new workspace starts its own state. Never wake Slack work from a preview read.
5. Keep one list request or picture request in flight. Pace the list separately at no more than 15 requests per minute. For a 429, persist the `Retry-After` floor separately from history health; use 60 seconds if absent or invalid. Permit one continuation after that floor for that operation, then wait for the next regular pass if rate-limited again. Use a separate per-host floor for artwork. Daily work, changed targets, Recheck and restart cannot bypass a floor. Run only on background turns behind runnable import and live work, using existing job admission and wait/yield mechanisms. Hold no DB transaction during I/O. Yield between bounded units: at most 32 catalog writes per turn and one picture validation per turn. Check binding, permission, current target and job ownership again before commit.
6. **Restart:** discard incomplete list staging and refetch the list from the start when eligible, retaining the last complete list and honoring recorded floors. An unfinished picture unit starts again at byte zero if still eligible. A recorded failure, completed download, capacity deferral or consumed early-list opportunity does not become new work just because the process restarts.

#### Catalog and attempt rules

Accept only a fully received successful list with a valid map and no truncation or continuation. Cap it at 8 MiB, 20,000 names, 512 bytes per name and 1,024 bytes per value; reject duplicate keys. Stage under a fresh generation and switch only after the full map is checked. A partial list, malformed envelope or limit overflow leaves the last good list and pictures usable. A bad individual destination in a valid list makes only that entry unavailable.

Resolve aliases inside the same map by exact name. Memoize lookups and stop on a cycle, missing target, standard target with no custom picture address, or more than 32 hops. Keep the alias shortcode; never infer Unicode or borrow by name. A rename is removal plus addition. A removed, blocked, unresolvable or changed target stops serving the previous bytes at catalog publication. For unchanged targets, revalidate at the regular daily pass using HTTP validators when available. Replace changed bytes even at the same URL. A transient revalidation failure at an unchanged target leaves the verified copy available; a definitive absent or unsafe picture does not.

Keep the outcomes below in a private ledger keyed by source/workspace anchor and resolved target, **not** the catalog generation. Changing generation alone is not a new attempt. A material target change means the effective picture address or the result of eligibility checks changed, not a new alias path resolving to the same address. A routine Recheck or reconnect for the same grant does not reset the ledger. An actual new binding or a newly verified grant after loss starts a new enabled pass; still honor saved rate-limit floors for the same workspace or host.

| Outcome | Earliest next attempt for that name or target |
| --- | --- |
| Known list miss or removed name | No new early-list request. Check on the next daily list or ordinary lifecycle list; a complete list obtained for another reason may satisfy the miss. |
| Host, scheme, redirect or destination refused; invalid alias or no custom target | No repeated download for the same refused target, including on daily revalidation. Reconsider if a complete list supplies a materially different eligible target or a later approved downloader policy changes. Re-evaluate refusals locally for diagnostics without contacting the refused host. |
| Timeout, dropped transfer, HTTP failure other than a rate limit, including `404`/`410`, or invalid file bytes | At most one attempt per daily pass for the unchanged target. A materially changed eligible address can be attempted sooner. Do not wait for the daily pass to stop serving a confirmed missing or invalid file. |
| 429 | At most the persisted continuation after the floor; then the next daily pass for that unchanged target. New targets still honor the destination's floor. |
| No room under the byte cap | If there is no room for even one byte, do not start a new download. If a validated file does not fit, record its combined original/still size and discard the uncommitted bytes. For an unchanged target, wait until the measured free space plus any bytes being replaced can fit the recorded size. If size was unknown when deferred, try once after space increases above zero. Neither a minute check, a daily pass nor Recheck overrides the capacity hold. A changed target clears its old size estimate but must still pass the free-space check. |
| Verified, unchanged picture | Do not fetch it on discovery sweeps or because an unrelated early list succeeded. Revalidate once at the daily pass, or fetch a materially changed eligible target. A full cache still permits revalidation of an existing entry; publish only a replacement that fits. |

#### Demand and local storage

A workspace anchor records that an accepted message once selected that emoji, not that a readable message still needs it. Use this historical demand to avoid scanning stored bodies or adding writes to import. No demand from a list name alone, typed colon text, a place-scoped anchor, or an anchor from another workspace. Retain a valid picture after the last use is edited, deleted or made inaccessible. That frees no space, but the affected occurrence cannot serve bytes. Discard artwork on catalog removal or blocking, anchor deletion, permission loss, disconnect or workspace replacement. Waiting anchors compete in stable shortcode order when space actually opens; do not evict on read. Reclaiming artwork specifically on last use is outside this slice.

Use one additive migration, `0048` unless main has taken it, and add 47 to `priorBrowseSchemas`. Use deterministic migration defaults, no clock or random values, no message rewrites or seed data. Use injected job time. Proposed SQLite shape:

| Table | Keys and values |
| --- | --- |
| `slack_emoji_refresh` | Source ID primary key with source-delete cascade; workspace, binding and grant state; active/staging generations; durable phase, rowid cursor, deadlines and monotonic picture-version allocator. No tokens. |
| `slack_emoji_catalog` | Primary key `(source_id, generation, shortcode)`; exact name, URL/alias/unavailable kind, bounded location or target and resolved eligible target identity. Keep active plus at most one staged generation; prune obsolete rows in bounded chunks. |
| `slack_emoji_attempt` | Key `(source_id, workspace_id, emoji_id)` with source/anchor cascade; known-miss or pending early opportunity, effective target identity, last outcome, daily-pass identity, continuation state and required byte count when known. At most one row per historical workspace anchor. Not cascaded by catalog-generation deletion. Store no message IDs or tokens. |
| `slack_emoji_picture` | Primary key `(source_id, emoji_id)` with source/anchor cascade; workspace, effective target identity, never-reused version within a binding, media type, byte counts, original BLOB, optional still BLOB and bounded HTTP validators. Preview metadata selects named non-BLOB columns. |

Cap original plus still BLOB bytes at **16 MiB** per source, including obsolete blobs until physically removed from the tables. Enforce the cap inside the replacement or insert transaction. Identical bytes and target are a no-op for rendering. For size planning, 100 pictures at 16 KiB average are about 1.6 MiB, and 5,000 names and locations at 160 bytes each about 0.8 MB before indexes. The ledger grows with anchors, not messages. Staging, SQLite pages, WAL and backups add space; logical deletion is not an immediate file shrink.

Backup and restore carry committed data together; check the current binding before serving restored bytes. Installed `go-back` restores the saved development installation, not newer installed pictures. `undo-update` restores the saved full copy. Keep the instruction to reuse both Slack tokens. Rollback cannot restore a token Slack revoked; the restored app may need same-identity credential repair. ADR-023 concerns retained inline attachments. Proposed clarification only: “Workspace emoji artwork may be cached separately for rendering. It is not an inline image and does not extend any message's image retention.”

#### Safe downloads and stills

- Allow only HTTPS on port 443 to exact hosts `emoji.slack-edge.com` and `a.slack-edge.com`, without URL credentials or redirects, even same-host redirects. The hosts are an **inferred initial allowlist based on known Slack asset address patterns**, not a list published by `emoji.list` or a guarantee for this workspace. The public page could not be reached in the authoring environment; do not assert which host its example uses. If the example uses `my.slack.com/emoji/`, it is still outside this slice: a Slack app/workspace web origin is not one of the two selected asset origins, and this downloader neither signs in to a web origin nor follows a redirect from one. Verify coverage with the documented owner first-run check, not by growing the list automatically. Refuse private, loopback, link-local and other non-public destinations on the actual outbound connection. Do not bypass the checks with a proxy or redirect. Use a separate downloader with no Slack bearer, cookies or message URLs.
- Abort within five seconds including connection and body. Stream at most 128 KiB of file bytes and reject unexpected content encoding. Use signatures and structure, not filenames or headers, to accept only PNG, JPEG or GIF. Reject HTML, SVG, animated PNG, multi-image JPEG and malformed files. Cap dimensions at 512×512 and GIFs at 50 frames and 4,194,304 total frame pixels, counting full logical canvases. Check every GIF frame rectangle. Slack's [custom emoji guidance](https://slack.com/help/articles/206870177-Add-custom-emoji-and-aliases-to-your-Slack-workspace) describes JPG, PNG or GIF, under 128 KB, and up to 50 GIF frames; the local limits apply independently.
- Derive a still from the checked GIF logical screen, relevant color tables, first image block and its graphic control block for transparency. Omit animation extensions and later frames, and include the trailer. Validate the derived still. This uses the same bounded block walk, not a large image library or a guessed canvas capture. Publish bytes only as a complete checked original/still pair and require successful client decode before display.

#### Reader trust and local API

Use native bearer-authenticated requests, then a client-owned `blob:` URL passed as a property to the shared picture component. Direct loopback `<img>` cannot send that bearer without putting credentials in an address or adding another transport. A custom native scheme adds a second access surface; putting base64 in every preview makes text reads heavier. Use the separate bounded local byte read.

- Add preview-only descriptors `{ messageId, emojiId, shortcode, version, encodedBytes, animated }`. A canonical marker in projected Markdown cannot display a picture without its matching descriptor on that same message. Issue one only when a non-code canonical image position matches a saved selected occurrence, anchor ID and exact alt. Do not add a general destination to `classifyDestination`. Pasted addresses, authored HTML, generic Markdown images and generated content cannot supply descriptors or activate local object URLs. Preview plain text and all other readers keep shortcode wording.
- In both preview and byte reads, require a current readable pair for the bound source and viewer, exact selected occurrence, `emoji:read`, and a workspace anchor for the current workspace. Require accepted non-shared evidence on the stored pair and current recorded evidence explicitly saying the place is not externally shared. Missing evidence, a removed place, a place-scoped anchor or a record for another workspace fails closed. The mapper does not invent `is_ext_shared: false` for a DM. Newly observed sharing restricts display even for old home-workspace anchors; it does not re-key or reinterpret those anchors.
- Add `POST /v1/items/:id/preview/emoji` with the existing item grammar and `view` query. Strict JSON `{ entries: [{ messageId, emojiId, version }] }`, one to eight distinct entries, at most 8 KiB. Re-prove membership with the existing saved-view, bound reader and cohort rules and check the pair, occurrence and active picture. A descriptor is not a bearer capability. Respond `200` with `{ pictures: [{ messageId, emojiId, version, mediaType, originalBase64, stillBase64? }] }` for proved entries only, at most 512 KiB of file bytes before base64 per batch. Omit denied, stale or over-budget entries without an existence reason. Use shared errors `400` invalid or duplicate entries, `401` missing or invalid bearer, `404` unavailable view or item, `413` oversized request, `503` no safe read within the existing guard, and `500` unexpected failure. Send `Cache-Control: no-store`. Do not expose URLs, paths, credentials or internal errors.
- Admit at most 32 distinct picture versions and 1 MiB of original/still bytes before base64 per preview, newest messages first and in stable order within a body. Reserve against metadata and check actual byte sizes. Use one proved witness per distinct version to load it once. Other occurrences reuse the bytes only if each has its own approved descriptor. Keep a memory-only cache for the open preview, keyed by binding and version, and reuse only with freshly approved descriptors. Cancel late results and revoke object URLs on close, discard or withdrawal. No persistent or cross-conversation client cache.

#### Publication, isolated read checks and withdrawal

Picture transactions write only private emoji state and tables. Do not update `source_emoji`, the shared `view_read_fence`, model inputs or the change log on artwork publication. A validated complete picture becomes available at its commit if the active catalog permits it. A catalog becomes visible at its complete-generation switch. Neither announces anything to the open preview or list stream. There are **zero** artwork-publication-triggered preview refreshes; the next ordinary preview read sees the available versions.

Keep the existing global fence for message and membership proofs. Hold candidate descriptors separately from wording and, in the final fenced response turn, batch-check **only the at most 32 versions the preview would return**. Check binding, grant, current recorded sharing for the relevant places, and for each version whether the active catalog still permits its effective target and the exact checked picture version is present. Do not use a source-wide picture revision as a pass/fail condition or compare catalog generation numbers alone. A catalog switch with unchanged effective targets remains valid. Drop only the affected descriptors if a requested version or target changed; preserve other pictures and return text for dropped entries. Do not restart a preview for an artwork change. At byte release, use the same entry-specific proof with the exact version whose bytes were read, for at most eight entries. Omit only entries that can no longer be proved. If the existing message or access fence fails, honor its normal safety rules. All and other list reads never consult the picture tables or the version allocator.

Use existing withdrawal behavior for body, place or connection access loss. On a newly known transition away from explicitly non-shared evidence, withdraw affected artwork promptly and return readable bodies as text. Track only real sharing-value changes, not repeat observations. When the client observes grant loss or binding change, cancel reads and discard its affected cache. These access changes may use the existing shared log path; artwork publication never does. A catalog deletion or unsafe file stops serving bytes at commit; a previously decoded picture returns to text on the next ordinary preview refresh or reopen, with no new poll or notification.

#### Observability, verification and risks

Log a bounded pass summary with outcome, duration, list completion, matched anchors, checked and published pictures, and `refusedPictureHost`. Count demanded targets refused by host separately from other refusals. Do not log addresses, shortcodes, credentials, message wording or bytes. Keep Settings quiet. Document how to find the local summary and distinguish a list not yet fetched from a complete pass with all demanded addresses refused.

Use injected clocks, streamed fakes, work barriers and controlled decode gates, not sleeps or elapsed-time assertions. Force many append checks and early catalog refreshes around one known missing name, one unchanged failing picture and a full cache. Count list and picture requests: the missing name buys at most its first early opportunity, early generations do not retry the failing target, and a capacity hold does not retry until the size fits. Advance to the daily pass, replace a target, and free space in separate cases to prove each reset. Assert an idle append check over a large anchor set visits no old rows, and forced additions during a daily scan are not lost.

Pause All between its fenced turns and publish many pictures and a catalog generation. Assert unchanged global revision and log head, zero added attempts or artwork queries on All, and zero artwork-driven refresh requests for an open preview. In a separate preview and byte-read race, publish unrelated artwork and confirm all still-valid selected versions survive. Replace or withdraw one selected version and confirm only that descriptor or byte entry is omitted. Exercise access withdrawal separately. A subsequent normal refresh may apply one anchored artwork update.

Measure the same invented workload before and after: open an emoji-heavy conversation (text-ready and artwork-ready), open All with about 1,000 conversations, measure import processor time, and record SQLite and WAL sizes separately. Report work counts and retained artwork as well as elapsed times. No new list query, message-save write or material import CPU regression is expected. Do not raise budgets to hide regressions. Search all tests and fixtures for changed permission lists, manifest, shortcode wording, preview contracts and policy, including CI-only integration tests. Prefer unit and focused in-process coverage; keep shards and their 600-second limits unchanged. Run `pnpm verify` during implementation; name groups that could not run and confirm CI results before calling them passed. No implementation, live Slack check or tests were performed for this spec.

## Task list

This list is for human review and does not authorize implementation.

- [ ] **Story: Keep Slack healthy with or without pictures**
  - [ ] **Task: Separate requested and required Slack permissions**
    - **Description**: Add the optional manifest grant and isolate list authorization failures from validation, history and live intake.
    - **Acceptance criteria**:
      - [ ] A saved connection without the grant validates, imports and receives live messages. Missing required permissions still fail as before.
      - [ ] Forced grant, loss, stale completion and re-grant tests prove parking without repeated retries, no bytes after loss, and resumption after verification.
    - **Dependencies**: None
  - [ ] **Task: Add setup wording and first-run instructions**
    - **Description**: Use the existing Sources controls and document both operator flows, host diagnostics and token rollback in the two setup wiki pages.
    - **Acceptance criteria**:
      - [ ] Setup explains all requested scopes. The quiet line is the only new copy for a connected source without the permission; no warning appears.
      - [ ] Instructions distinguish available documentation from token/host inferences and admin/DM unknowns, explain repair after a changed token, and distinguish a refused host from a pending list without disclosing an address.
    - **Dependencies**: Task: Separate requested and required Slack permissions
- [ ] **Story: Keep local artwork bounded and off the intake path**
  - [ ] **Task: Add cache storage and incremental anchor discovery**
    - **Description**: Add the deterministic migration, schema 47 browse admission, private ledger and rowid cursor. Reconcile only anchors, not message bodies.
    - **Acceptance criteria**:
      - [ ] Migration leaves stored Markdown, revisions and anchors unchanged. Restore retains committed cache state and no partial images.
      - [ ] Idle minute checks do not revisit old anchors. An appended workspace anchor is found before the next daily pass, including when inserted during reconciliation. Daily reconciliation repairs a stale rowid cursor. No message-save write or reverse usage index is added.
    - **Dependencies**: None
  - [ ] **Task: Publish complete catalogs and persist attempt limits**
    - **Description**: Add lifecycle and daily refreshes, append-triggered demand on background turns, early-miss accounting, alias resolution, 429 floors and restart recovery.
    - **Acceptance criteria**:
      - [ ] Dropped, failed, malformed or over-limit lists keep prior pictures. A restart during staging refetches from the start without exposing staging.
      - [ ] Many incremental checks and early generations do not reset a known miss, including a formerly present name removed from Slack. Alias chains, cycles, missing and standard targets, rename and deletion behave as specified.
      - [ ] A forced 429 respects the persisted floor and the one continuation rule without changing history health or blocking the fixture's import or live work.
    - **Dependencies**: Task: Separate requested and required Slack permissions; Task: Add cache storage and incremental anchor discovery
  - [ ] **Task: Validate and publish picture files**
    - **Description**: Implement isolated downloads, structural validation, GIF stills, per-target attempt rules, cap accounting and cleanup.
    - **Acceptance criteria**:
      - [ ] Tests reject a wrong host, redirect, oversized or truncated file, HTML or SVG named `.png`, wrong type, huge dimensions and excessive frames. A restart mid-download starts from byte zero. No Slack credentials reach a picture host.
      - [ ] Forced sweeps and early generations do not repeat downloads for an unchanged failure or full cache. The daily or changed-target reset and capacity release each permit only the specified attempt. Host refusal is counted without contacting the refused host.
      - [ ] Edit, delete or withdrawal of the last message use still denies its route but frees no space. At the cap a waiting emoji stays text until actual catalog cleanup or a smaller replacement makes room. Same-name changed bytes display in old messages without a rewrite.
    - **Dependencies**: Task: Publish complete catalogs and persist attempt limits
- [ ] **Story: Render only artwork the reader may see**
  - [ ] **Task: Prove and serve local preview artwork**
    - **Description**: Add descriptor and byte contracts, selected-occurrence checks, and batched final checks of only the requested versions and their current targets.
    - **Acceptance criteria**:
      - [ ] Home, shared, unknown-sharing, different-workspace and DM-without-evidence cases allow only proved home artwork, including direct byte reads. A DM with explicit non-shared evidence can qualify. A later sharing change withdraws open artwork without rewriting the reference.
      - [ ] Wrong item/view, occurrence, alt, stale version and lost grant fail closed. Forced unrelated publication leaves eligible descriptors and bytes intact. Changing one selected version drops only that entry. Reader tests fail on any outbound call or model work and assert unchanged title, summary, grouping and vectors.
    - **Dependencies**: Task: Validate and publish picture files
  - [ ] **Task: Render decoded pictures in message bodies**
    - **Description**: Use bounded native requests, per-preview de-duplication, object URL lifetime, shared emoji slot, anchored updates and the approved policy change and lab samples.
    - **Acceptance criteria**:
      - [ ] Browser coverage includes both densities and themes, narrow width, emoji-only messages, links, body headings, lists, tables, unchanged code, fit, exact alt and copy. Pasted or generic Markdown addresses cannot activate a picture.
      - [ ] Forced decode failure and a missed cutoff leave text without a broken image or late swap. Normal refresh holds the reading position. Reduce Motion changes swap to a decoded still without resizing or fetching.
    - **Dependencies**: Task: Prove and serve local preview artwork
  - [ ] **Task: Verify artwork commits do not disturb All or an open preview**
    - **Description**: Test picture commits and a catalog switch against forced fenced list and preview interleavings.
    - **Acceptance criteria**:
      - [ ] Many commits between All's turns produce no new artwork query, shared revision or log-head change, or extra attempt. An open preview requests zero refreshes because of those commits.
      - [ ] The next normal preview refresh shows eligible ready versions in one anchored update. Known access loss purges promptly and is tested separately from picture publication.
    - **Dependencies**: Task: Prove and serve local preview artwork; Task: Render decoded pictures in message bodies
- [ ] **Story: Verify the slice with invented data**
  - [ ] **Task: Extend the made-up Slack and update fixtures**
    - **Description**: Add invented list responses and artwork plus grant-present and grant-absent modes to `tools/reingestion/made-up-slack.mjs`. Inject test transport rather than widening the production allowlist. Sweep affected fixtures and regenerate the typed contract.
    - **Acceptance criteria**:
      - [ ] Both operator trials need no real Slack or model call, token or internet download. Scope lists, manifest wording, preview fixtures, shortcode text and policy expectations agree, including CI-only fixtures.
    - **Dependencies**: Task: Add setup wording and first-run instructions; Task: Render decoded pictures in message bodies
  - [ ] **Task: Record contracts and verification evidence**
    - **Description**: Update the agent wiki, decisions and measurements; run established verification and check CI without changing budgets.
    - **Acceptance criteria**:
      - [ ] Code map, design system, lab, setup pages, clean-reingestion notes and decisions agree. No other human-owned documents change.
      - [ ] Report `pnpm verify` and unavailable groups accurately. Supply comparable before/after results for the emoji-heavy open, All at about 1,000 conversations, import processor time and database size.
    - **Dependencies**: Task: Extend the made-up Slack and update fixtures; Task: Verify artwork commits do not disturb All or an open preview
