---
created: 2026-12-26
last_updated: 2026-12-26
status: complete
issue: 216
specced_by: autocatalyst
---
# Enhancement: Show custom emoji as pictures

**Owner review before approval:** Add an authenticated local picture read and a display-only ownership rule for one-to-one Slack DMs. Neither changes who may read a message or the emoji ownership already stored with it. Loss of artwork proof must withdraw pictures from an open preview, including when only a channel or group DM's sharing flag changes. Newly gained proof and picture publication do not refresh open previews or restart All. The design adds no stored-message scan, reverse reference index, message-save write, or list query. Artwork may stay cached after its last use disappears. If implementation requires changing existing message access rules, body admission, or the list-read path, stop and bring that change back for approval.

**Content policy change:** Allow local object URLs for image bytes returned by Accomplice. Do not allow a remote image host, `data:` images, or a new connection destination. Exact new line in `apps/mac/src-tauri/tauri.conf.json`:

```json
"csp": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src ipc://localhost; frame-src 'none'; base-uri 'none'; form-action 'none'"
```

## Parent feature

[Open the Mac client and render a live view](feature-mac-client-live-view.md) supplies the preview and native transport. Extend [safe read-only Markdown (#154)](enhancement-render-safe-read-only-markdown.md) and [reader-scoped reference resolution (#149)](enhancement-resolve-visible-references-in-batches-for-each-reader.md), using [the stored emoji records from #191](enhancement-store-custom-emoji-as-references-to-emoji-records.md). [Slack setup and connector health](feature-slack-app-setup-and-connector-health.md) supplies setup and Recheck.

## What

Show custom Slack emoji as small pictures in message bodies when Accomplice has local artwork and can prove it belongs to the connected workspace. This includes previously stored references and eligible one-to-one DMs, including messages to yourself, without reimporting or translating them again. An approved picture takes up its final space on the first layout, without flashing the shortcode. Unavailable artwork shows the exact shortcode, such as `:shipit:`. Text-only evidence, list rows, conversation headings, titles and snippets keep their existing wording.

Shared channels and another workspace's references never borrow the home workspace's artwork. Channels and group DMs still need explicit non-shared evidence. A one-to-one DM can show a picture when both accounts are proved to belong to the connected workspace and no recorded evidence says the place is shared. A missing peer or account, unknown or different home workspace, or explicit sharing leaves the shortcode. Loss of that proof turns an open picture back into text without rewriting the message.

## Why

A familiar picture is easier to recognize than its Slack name. The shortcode keeps a message readable and copyable when an image is missing or ownership is uncertain. Local artwork keeps reading independent of Slack and changes nothing sent to AI.

## User stories

- A reader can see pictures in previously stored eligible messages, including one-to-one DMs, without reimporting.
- A reader can open a conversation without line breaks changing as approved pictures load.
- A reader can copy the original shortcode and use Reduce Motion without losing the picture.
- The operator can enable pictures or leave Slack healthy without them.

## Design changes

### Reading flow

```mermaid
flowchart TD
    A[Open or normally refresh a conversation] --> B{Preview approves a local picture?}
    B -->|No| C[Show the exact shortcode]
    B -->|Yes| D[Lay out an empty fixed picture box]
    D --> E{Local bytes load and decode?}
    E -->|No| F[Restore the shortcode and hold reading position]
    E -->|Yes| G[Draw within the box without moving text]
```

- Commit the open or normally refreshed preview immediately. An approved descriptor renders an empty box of its final size on first layout. No shortcode flash, spinner, timer for swapping from text, or need to decode before committing the preview. Successful decode only fills the box. If there is no descriptor, keep the shortcode until the next ordinary refresh or reopen. There is no polling or open-preview refresh triggered by artwork arriving.
- If local bytes are refused, fail to load or fail to decode, replace the box with the exact shortcode, never a broken image. Hold the first visible message at its previous offset from the reading edge, using the nearest surviving message if needed. Use the same anchor when an ordinary refresh changes text to a picture box. Preserve focus and meaningful selection and copy. Do not delay withdrawal for a selection, image load or ordinary refresh. Use existing body purge behavior when the message itself is no longer readable.
- Use the shared `--text-ui-emoji` 16 px token for a fixed, text-aligned box. Fit wide and tall images without stretching or cropping in both densities and themes. Use the exact shortcode for alt text, the pending box's accessible text, and plain-text copying in all states, without duplicate announcement. Keep a permitted link's action and accessible name; do not add a focus stop. Cover emoji-only messages, body headings, lists and tables. Inline and fenced code and generic Markdown images retain current behavior.
- For animated emoji, draw after both animation and still can decode. A Reduce Motion change switches to the decoded still in the same box without fetching or resizing. Animation may restart when motion is turned back on. If a required variant fails, use the anchored text fallback. Add invented still, animated, pending, fallback, wide and tall examples to the lab using shared tokens and components.

### Set up pictures in Slack

Slack's [emoji.list documentation](https://docs.slack.dev/reference/methods/emoji.list/) describes a user token with `emoji:read`, Tier 2 (20+ calls per minute), and names mapped to URLs or `alias:<name>`. Slack's [installation guidance](https://docs.slack.dev/authentication/installing-with-oauth/) says changed scopes require another installation, which can add permission to an existing token. Rotation is off in Accomplice's manifest. **Expected, not guaranteed:** the saved user token keeps working after reinstalling from the app settings page. The app-level token for live delivery is separate. Slack's [approval guidance](https://slack.com/help/articles/222386767-Manage-app-approval-for-your-workspace) ties approval to permissions. A restricted workspace can use the method once its token has the grant. Whether the owner's workspace requires approval, or a scope added to an already approved app requires fresh approval there, is unknown. Do not assume Slack supplies `is_ext_shared: false` on one-to-one records.

**Existing connection**

1. In [Slack apps](https://api.slack.com/apps), open the existing Accomplice app. Under **OAuth & Permissions → Scopes → User Token Scopes**, add `emoji:read`. Do not add a bot scope or create another app.
2. In **OAuth & Permissions**, reinstall to the same workspace. If Slack asks for approval, have an admin approve the permission, then finish reinstalling. If the permission is not approved, keep the connection; messages work without pictures.
3. Reuse both saved tokens. In **Settings → Sources → Slack**, choose **Recheck**, the existing connection check, or restart Accomplice. A newly verified grant starts picture work without reconnecting or reimporting. If Slack issues a different user token and rejects the old one, use **Replace credentials** for the same identity. If the old one still works but lacks the grant, use **Disconnect → Reconnect** for that same identity to enter the replacement. Reuse the original app-level token and do not intentionally revoke the old tokens.
4. Follow the first-run check below.

**New connection**

1. Use **Copy manifest** in Slack setup and create the app from it. It includes `emoji:read` as a user permission. To connect without pictures, you can remove just that permission before installation.
2. Install in **OAuth & Permissions**. If Slack requires approval, have a workspace admin approve the app and permissions before finishing. If only picture permission is blocked, remove it and install with the required permissions. If you add it later, follow the existing-connection steps, including reinstalling.
3. Finish with the user and app-level tokens. **Check and save** notices the grant. If you add it later, choose **Recheck** or restart. Do not create another token just to enable pictures.
4. Follow the first-run check if you granted picture permission.

**First-run check:** After the initial picture pass, reopen a conversation containing a selected custom emoji in a known non-shared channel or a proved same-workspace one-to-one DM. If it stays text, use `slack-setup.md` to find the local pass summary. No successful list means Accomplice has not obtained one; a failed attempt does not fill that list. No matched anchors means no known use qualified against it. A positive `refusedPictureHost` count identifies a host outside the allowlist, not a broken connection. Share counts and outcomes, not addresses, tokens or messages. Agents use invented data only; they do not touch the real app or ask for tokens.

### Visible wording for review

| Where | Exact wording or rule |
| --- | --- |
| Setup → Manifest and permissions | `emoji:read`: “Show custom Slack emoji as pictures. Messages still work without it.” The manifest adds the `emoji:read` line. |
| Settings → Sources → Slack, connected without the grant, including after loss | “For custom emoji pictures, add the emoji permission in Slack, reinstall the app, then choose Recheck.” One quiet line; hide it when granted. |
| Message body, accessible text and copy | Use the exact shortcode, for example `:shipit:`. Pending boxes have no visible text but retain the shortcode for accessible text and copy. Unavailable pictures show the exact shortcode visibly. |

No other app wording, controls, banners or health labels change.

## Technical changes

### Affected files

- `packages/source-slack/manifest/`, `packages/source-slack/src/{manifest,validation,read,pacing,session}.ts`, a Slack emoji job module and source lifecycle wiring — split required and optional permissions and run background catalog and artwork work. Follow `directory.ts`'s durable job pattern.
- `packages/store/migrations/`, schema exports, `apps/service/src/browse-preparation.ts` and `packages/store/src/preview-content-changes.ts` — add private cache state, admit schema 47 and track ownership-proof losses for all affected place types. Do not add artwork-table writes to the shared fence.
- `apps/service/src/{reference-resolution,view-rest,view-cohort,display-names}.ts`, preview transport and route registration, `packages/markdown/src/read-projection.ts`, `packages/contract/` and `packages/sdk/` — approve bounded descriptors, prove DM ownership and serve authenticated bytes. Leave `packages/markdown/src/excerpt.ts`, compact projections and list transport unchanged.
- `apps/mac/src/live/`, `apps/mac/src/sources/sources.tsx`, `apps/mac/src-tauri/tauri.conf.json`, `packages/ui/` and its lab — add the fixed message slot, local transport, copy behavior and Setup/Settings wording.
- `tools/reingestion/made-up-slack.mjs`, focused tests and fixtures, generated API contract — exercise the slice with invented data.
- `context-agent/wiki/{slack-setup,installed-setup,code-map,design-system,clean-reingestion}.md` and `context-agent/decisions/` — document token reuse, diagnostics, artwork ownership, retention, fallback and read isolation. Correct claims that production never shows artwork. No other `context-human/` edit.

### Changes

#### Baseline, limits and AI isolation

The checked-in resolver matches emoji ID, alt and scope but has no production picture lookup. The existing Markdown reader renders image wording; the native HTTP adapter supplies the bearer. The manifest currently feeds all user scopes into required validation. Persisted `grantedScopes` reach Sources and the action is **Recheck**. `source_places` stores type, `dm_peer` and sharing evidence; `source_accounts` stores `home_workspace` under a source and native identifier. The place writer persists a sharing change but excludes it from its ordinary change test. The existing preview tracker and read-fence triggers do not track `externally_shared`. Artwork withdrawal therefore needs an explicit sharing-only signal, not reliance on an unrelated update to the place row.

Follow [Content](../concepts/content.md), [Sources](../concepts/sources.md), [UX](../concepts/ux.md), [ADR-018](../adrs/adr-018-account-references.md), and ADR-004, ADR-005, ADR-009 and ADR-024. Keep the 25 ms live-work and 2 s list-read limits. No compatibility layer, stored-body rewrite, title or summary change, grouping, vector change or model work. Out of scope: #129, #150 and all other image kinds, #153 list-row changes, reactions, standard emoji, an emoji picker, and resolving ownership inside externally shared places. This slice does not block the full Slack import.

Artwork bytes, addresses, descriptors and versions are **never AI inputs** and never count toward what is sent to AI. Search, prompts, copy, generated asks and exports retain shortcode wording. Artwork is not a freshness dependency or a reason to start a check. The **4 MiB preview** and **64 MiB stored-artwork** limits are display and local storage limits only; they do not change AI conversation limits, input size or cost estimates.

#### Work and read paths

```mermaid
sequenceDiagram
    participant J as Background emoji job
    participant S as Slack and allowed picture hosts
    participant D as Local SQLite
    participant R as Authenticated service
    participant M as Mac preview
    J->>S: Read list and fetch demanded assets
    J->>D: Commit complete list and checked pictures
    Note over D,M: Artwork publication sends no live event
    M->>R: Open or normally refresh
    R-->>M: Message wording and approved descriptors
    M->>M: Lay out text and fixed boxes immediately
    M->>R: Request local bytes with bearer header
    R->>D: Recheck access, ownership and version
    R-->>M: Bounded local bytes
    M->>M: Fill boxes without moving text
```

No preview or byte read calls Slack, a picture host, or the background job.

#### Permission, list scheduling and discovery

1. Add `emoji:read` to requested user scopes and explicitly mark it optional. Exclude it from required validation; setup explains all requested scopes and `grants()` still saves observed grants. Route `emoji.list` `missing_scope` to an optional unavailable outcome before `errorOutcome` or connection-fault handling. Test that `slackError` cannot turn the optional failure into a validation fault or repeated retry. Required permissions keep existing behavior.
2. Run one durable low-priority job per connected source. Ordinary list triggers are setup or a newly verified grant, startup if no list attempt has finished or at least 24 hours have passed since the last finished attempt, reconnect, a successful granted **Recheck**, and the daily pass. Merge simultaneous triggers. Initial socket startup after a process restart is part of startup, not an extra reconnect trigger. No `emoji_changed` subscription. Missing catalog names wait for an ordinary trigger; do not record misses or fetch a list from the 60-second discovery check.
3. Persist the last **finished attempt**, including success, dropped or malformed response, size/name overflow, and 429. Track an in-flight list separately, recording its start before making the request and clearing it when an outcome is committed. Keep one persisted emoji-job `not_before` for the workspace: a 429 extends it using `Retry-After`, or 60 seconds if absent or invalid. It gates all list and asset requests, including setup, reconnect, Recheck, startup and changed addresses. Keep an independently triggered ordinary refresh pending if it was blocked before it could run; the floor expiring does not itself create a trigger.

| List outcome | Next action |
| --- | --- |
| Complete and valid | Atomically replace the map and record the finished attempt. The next normal trigger may fetch again. |
| Dropped, malformed, over-limit, or other terminal fetch failure | Record the finished failure and retain the previous map and artwork. No automatic retry; wait for the next daily pass, startup when due, reconnect, or granted Recheck. This applies even if no list has ever succeeded. |
| 429, including the first list | Record the finished failure and set `not_before`. Do not automatically rerun at expiry. Wait for an ordinary trigger, honoring the floor. Without another ordinary trigger, first-time pictures may wait until the next daily pass; granted Recheck after the floor is an explicit way to run sooner. |
| Process stopped with an in-flight list and no finished outcome | On restart, recover that interrupted operation once from byte zero, after any saved floor. Do not recover a finished failure. Mark the recovery as consumed before dispatch; if the recovery is also interrupted, leave the prior map untouched and wait for an ordinary trigger, using the recovery start time to schedule the next daily check. |

4. On verified grant loss or `missing_scope`, remove the optional grant from the projected source, park artwork work, invalidate in-flight results and clear catalog and artwork. A later verification can enable it. Disconnect, forget or workspace replacement also invalidates and clears the old cache. Do not change identity-lock rules. Other list and picture failures do not change Slack health or affect live delivery or import.
5. Use `source_emoji` for historical demand, not a body scan. Scan existing anchors in bounded pages for initial population and daily reconciliation. Between passes, follow `directory.ts`'s rowid pattern: every 60 seconds on an eligible background turn, seek beyond the saved `source_emoji.rowid`, at most 32 rows per turn. Advance across other scopes too, after qualified work is durable or skipped. For a full sweep capture its starting upper rowid, then drain the appended suffix. Reconcile after a new binding or restore; the daily pass repairs cursor gaps from rowid reuse or renumbering. A new eligible name already in the saved list gets picture work without another list fetch. A name newly eligible due to account/place evidence can wake a coalesced background check of DM anchors; the daily pass also reconciles missed wakes. No message-save write.
6. Count bound-workspace anchors and place-scoped anchors in readable, proved one-to-one DMs as demand. Resolve place/account facts in batches. Plain-text shortcodes, missing catalog names, foreign or unproved anchors, and place-scoped channel/group DM anchors do not create demand. Historical demand is not message or artwork authorization. Keep one list or artwork request in flight and pace lists at no more than 15 per minute. Yield to runnable import/live work, hold no transaction across I/O, and use bounded preparation and write turns rather than sleeps. Before committing results, recheck binding, grant and current job ownership.

#### Catalog, asset attempts and storage

Read and validate a complete `emoji.list` map before replacement. Cap it at 8 MiB, 20,000 names, 512 bytes per name and 1,024 bytes per value. Reject duplicate names, malformed envelopes, truncation and continuation. Resolve aliases in that map by exact name; stop on cycles, missing or standard-emoji targets, or more than 32 hops. The alias keeps its own shortcode. Mark a bad individual target unavailable without dropping the rest of a valid map. Never invent a standard Unicode replacement.

Prepare and resolve the replacement outside the write transaction in bounded units, then apply one atomic set-based diff that skips unchanged rows. There is no persistent staging generation. Readers see the old map until the new map commits. Use the outcome table for interrupted and failed lists; neither publishes partial changes. Test the largest accepted replacement with runnable intake before shipping. If the atomic publication cannot coexist with current budgets, bring a smaller bound or staging proposal back to the owner; do not quietly add staged writes or raise limits.

A rename is removal plus addition. At catalog commit, removed, blocked, unresolvable or changed targets stop serving the old picture for that shortcode. Clean obsolete blobs in bounded background units, keeping assets still needed by another eligible catalog name. For unchanged demanded addresses, revalidate on the daily pass using HTTP validators when available. Replace changed bytes even at the same URL. Transient revalidation failure at an unchanged address may keep the prior verified copy; definitive `404`/`410`, an unsafe result or invalid file does not. Missing, blocked and failed pictures with no usable copy show text.

Use one outcome and `try_again_after` per asset. A failed asset check or transfer is tried again on the next daily pass, not after a minute, restart, Recheck or unchanged catalog refresh. A changed address can be tried sooner, subject to the shared floor and capacity. Locally reconsider refused destinations when due; never contact them. A 429 follows the same daily retry rule for that asset and sets the shared floor. An interrupted picture transfer may start again at byte zero; a committed outcome does not become new work after restart. At the cap, or when a candidate will not fit, stop downloads for that pass and log the limit. Keep the last verified copy if still eligible. Reconsider on the next daily pass after cleanup; no required-size hold or attempt ledger. A full cache may also defer same-address revalidation until space opens.

Store one asset per source and effective resolved address. Match exact names in the active catalog, so workspace and DM anchors with the same shortcode, or aliases to the same address, share a download, bytes and outcome. Keep occurrence authorization tied to the original anchor. An image may stay cached after the last message using it is edited, removed or made inaccessible. That does not grant a byte read or free space. No last-use scan or eviction on read. Reclaim when catalog names no longer reference an eligible asset, or on grant loss, disconnect or workspace replacement.

Use one additive migration, `0048` unless main has taken it. Add 47 to `priorBrowseSchemas` in `apps/service/src/browse-preparation.ts`. Use deterministic defaults, no clock or random values in migration, and no data rewrites or seeds. Inject job time.

| Table | Keys and values |
| --- | --- |
| `slack_emoji_refresh` | Source ID primary key with cascade; binding/workspace, grant state, last finished list attempt, interrupted attempt/recovery state, daily schedule, rowid cursor, one `not_before`, and monotonic picture-version allocator. No credentials. |
| `slack_emoji_catalog` | Primary key `(source_id, shortcode)`; bounded resolved address/asset key or unavailable. No previous or staged generations. |
| `slack_emoji_picture` | Primary key `(source_id, asset_key)` for one effective address in the bound workspace; monotonic version, media type, sizes, original and optional still BLOBs, bounded HTTP validators, outcome and `try_again_after`. Null bytes if none are verified. Source cascade. Preview selects metadata columns, not BLOBs. |

Cap originals plus stills at **64 MiB per source**, counting obsolete blobs until deleted; check in the replacement or insert transaction. Identical bytes at the same address do not change the published version. Estimate about 1.6 MiB for 100 static pictures at 16 KiB average, or 13.3 MiB for 100 large animations averaging 128 KiB plus an 8 KiB still. A 5,000-name catalog averaging 160 bytes per record adds about 0.8 MB before indexes. Pages, WAL and backups add overhead. Measure database and WAL sizes separately.

Backups carry committed cache bytes with messages. Check the current binding before serving restored bytes. Installed `go-back` restores the saved development installation; newer installed pictures do not move into it. `undo-update` restores the saved full copy. Preserve the instruction to reuse both Slack tokens; rollback does not restore a token Slack invalidated. Document same-identity repair. ADR-023 concerns retained inline attachments, not this cache. Proposed clarification only: “Workspace emoji artwork may be cached separately for rendering. It is not an inline image and does not extend any message's image retention.”

#### Safe downloads and stills

- Allow HTTPS on port 443 to exact hosts `emoji.slack-edge.com` and `a.slack-edge.com`, without URL credentials, and refuse all redirects. These are inferred static asset origins, not a documented exhaustive list or a promise for the owner's workspace. The public example's host was not verified during authoring; `my.slack.com` is not allowed even if used in an example. Do not sign in to web origins or follow their redirects. Use the first-run refused-host count, not automatic allowlist expansion. Refuse non-public destinations, including loopback, private and link-local addresses, on the actual connection. Do not bypass this with proxy fallback. Never send a bearer, cookies or message addresses to an artwork host.
- Abort within five seconds including connection and body. Stream at most 128 KiB per file and reject unexpected content encoding. Accept PNG, JPEG or GIF based on signatures and structure, not names or headers. Reject SVG, HTML, animated PNG, multi-image JPEG and malformed files. Limit dimensions to 512×512 and GIFs to 50 frames and 4,194,304 total frame pixels counting full logical canvases. Verify each GIF frame rectangle. [Slack's custom emoji guidance](https://slack.com/help/articles/206870177-Add-custom-emoji-and-aliases-to-your-Slack-workspace) describes JPG, PNG or GIF, under 128 KB, and up to 50 GIF frames; local limits apply independently.
- Derive a still from the checked GIF logical screen, relevant color tables, first image block, its transparency control block and the trailer. Omit animation extensions and later frames. Apply local limits to the still. Use a bounded block walk, not a large decoder dependency or a guessed canvas capture. Publish the checked pair atomically and require successful client decode before drawing.

#### Artwork ownership and local API

For both descriptors and byte release, require a current readable pair in the bound source and preview item under the existing view, account and cohort rules. Require `emoji:read` and an actual saved, selected, non-code emoji occurrence matching the canonical marker, exact shortcode/alt and anchor ID. An approved descriptor is not a bearer capability. Pasted URLs, raw HTML, authored lookalikes, arbitrary Markdown images and generated content cannot supply artwork proof.

| Anchor | When home-workspace artwork is allowed |
| --- | --- |
| Workspace-scoped | Anchor workspace equals the bound workspace. Both the stored pair and the current place prove explicit non-sharing. Applies to channels and group DMs as well as one-to-one DMs with workspace anchors. A foreign workspace never qualifies. |
| Place-scoped, one-to-one DM | The current place is a readable, non-removed `dm`, is the pair's containing place, and matches both source and place on the anchor. Its recorded `dm_peer` resolves to a current account in this source with `home_workspace` equal to the bound workspace. The viewer is the bound source account with that same home workspace. A self-DM may use the same account for both. Missing, conflicting or different evidence fails closed. Explicit sharing `true` in either the accepted pair evidence or current place wins; absent `is_ext_shared` is not treated as explicit `false` or written back. |
| Other place-scoped anchors | Text only, including channels and group DMs that lacked proof when stored. |

Resolve distinct places in existing bounded batches, then batch distinct `(source, dm_peer)` and bound viewer lookups. Use account workspace evidence, not names or participant aliases. Recheck facts at descriptor publication and byte release, not only when the picture was fetched. Do not add per-message lookups, re-key anchors, change message mapping or alter body revisions.

Use native bearer-authenticated requests and client-owned `blob:` URLs passed directly to the shared component. A loopback `<img>` address cannot send the bearer; a custom native scheme adds a separate authorization surface; embedding bytes makes every preview heavier. The separate byte route keeps artwork out of message addresses and ordinary text reads.

- Return optional descriptors `{ messageId, emojiId, shortcode, version, encodedBytes, animated }`. Only a matching, individually approved occurrence gets a box. A canonical marker with no descriptor remains text. Repeated approved occurrences may share bytes, not proof.
- Add `POST /v1/items/:id/preview/emoji` under the existing item grammar and `view` query. Strict body `{ entries: [{ messageId, emojiId, version }] }`, one to eight distinct entries, at most 8 KiB. Re-prove membership and ownership and require that the exact version is still active for its shortcode. Return `200` with `{ pictures: [{ messageId, emojiId, version, mediaType, originalBase64, stillBase64? }] }` for proved entries, up to 512 KiB of file bytes before base64 per batch. Omit stale, denied and over-budget entries without disclosing existence. Use shared errors `400` invalid input, `401` missing/invalid bearer, `404` unavailable item or view, `413` oversized input, `503` no safe read under the existing guard, and `500` unexpected failure. Use `Cache-Control: no-store`; expose no asset addresses, paths, credentials or internal errors.
- Admit at most **4 MiB** of original and still bytes before base64 and **32 distinct versions** per preview, in newest-message order with stable within-body order. Use one proved witness per version and serial batches packed by listed sizes. The 8 KiB request fits the existing Fastify 1 MiB request limit; the largest response batch is about 683 KiB of base64 plus bounded metadata, not 4 MiB. Verify the native Mac fixture without increasing any existing transport limit. Release transient buffers after creating local objects. Cache only approved versions for the open preview; cancel obsolete requests and revoke URLs on discard, closure or withdrawal.

#### Publication, read isolation and proof loss

Catalog and artwork commits write only private tables. Do not update `source_emoji`, the shared `view_read_fence`, the change log or model inputs. All never reads picture tables. A committed checked image becomes available at the next normal preview read; no publication-triggered refresh. At the final fenced turn, batch-check only requested versions, their active catalog targets, current binding/grant and relevant ownership facts. An unrelated commit leaves valid entries intact; drop only stale or denied entries. Existing message and membership fences still apply, with no global artwork version or catalog-generation test.

Extend the existing committed preview-withdrawal tracker with **loss-only artwork proof predicates**. Observe the actual `source_places.externally_shared` write for **all place types** that use either ownership rule, not just one-to-one DMs and not only when the place writer publishes its ordinary `changed` result. A channel or group DM moving from explicitly non-shared to `true` or unknown loses workspace-anchor proof. A one-to-one DM moving to explicit sharing loses its DM proof; a one-to-one DM with a workspace anchor also follows the workspace rule. Track loss of relevant DM type or peer identity, account presence or same-workspace membership, and reuse existing removal, access and binding withdrawal paths. Use bounded place/account facts to detect a formerly usable proof being lost; there is no scan to see whether a particular anchor is on screen. For example, an account leaving the bound workspace can invalidate prior DM proof; a first known home-workspace value cannot withdraw an earlier picture approved on that previously missing fact.

Coalesce new artwork withdrawals into the existing committed preview invalidation at most once per transaction. Do not send an artwork withdrawal or bump the shared fence for proof gains, repeated observations or changes that leave the relevant proof usable. Proof gains may only wake background demand; the next ordinary preview refresh may show the resulting picture. Existing notifications for unrelated material changes are unchanged. On observed loss, cancel affected reads, discard cached artwork and show exact shortcode text if the body remains readable. Re-prove pending responses so a late native completion cannot revive a withdrawn picture. Catalog deletion or invalid artwork stops byte release at commit; an already drawn asset returns to text at the next ordinary refresh or reopen, without an artwork-publication event.

#### Observability and verification

Log bounded pass summaries with list outcome and whether a usable list exists, matched anchors, checked and published assets, `refusedPictureHost` and capacity stop. Do not log names, URLs, credentials, message wording or artwork bytes. Use the counts in setup troubleshooting without adding a Settings warning.

Use injected clocks, streamed fakes, barriers and decode gates. For a permanently invalid initial list, count exactly one request on setup, none across several 60-second checks or a restart before the daily deadline, one on the daily deadline, and none on further minute checks. Test explicit Recheck and reconnect separately as one request per independent trigger. Force a stopped in-flight list and one restart recovery, an interruption of that recovery, and a first-list 429. Verify a blocked ordinary trigger honors the floor and that expiry alone produces no request. Keep verified rows through failed refreshes.

Force only `externally_shared` to change in an open channel with workspace artwork, then repeat for a group DM. Assert the displayed asset is withdrawn, a pending or subsequent byte request yields no artwork, and the same body bytes, revision and anchor remain. Force a one-to-one peer home-workspace loss separately. Apply first-time matching account facts and sharing proof gains: no new artwork withdrawal or shared-fence bump for gains alone, and background demand can proceed. Interleave private publication with All and count no extra attempts, artwork queries, shared revision or log-head changes. Count zero artwork-publish refreshes for an open preview; unrelated publishes do not discard other approved versions.

Compare actual AI request assembly at an injected provider boundary before artwork, after publication and after replacement. Require byte-for-byte identical inputs including `:shipit:`, no picture bytes, addresses or versions, unchanged size and cost estimate, no freshness change or queued check, and no model call. Assert unchanged title, summary, grouping and vectors. Measure the same invented workload before and after: emoji-heavy open/first paint, All at around 1,000 conversations, import processor time, and SQLite and WAL sizes. Report counts as well as times. Search tests and fixtures for changed permission lists, manifest, wording, preview schema and content policy, including CI-only suites. Prefer unit and focused in-process coverage, leave integration shards and their 600-second limits unchanged, and report `pnpm verify` and unavailable groups accurately during implementation. No implementation, live Slack check, or test run was performed for this spec.

## Task list

This list is for review and does not authorize implementation.

- [ ] **Story: Keep Slack healthy with or without pictures**
  - [ ] **Task: Add optional permission and setup guidance**
    - **Description**: Split requested and required scopes, isolate optional authorization failure, use the approved wording, and document both setup flows and token rollback.
    - **Acceptance criteria**:
      - [ ] Without the grant Slack stays healthy, imports and receives messages. Forced grant, loss and re-grant park and resume only artwork work, and reject stale completions without repeated retries. Required-scope failures are unchanged.
      - [ ] Setup explains both types of scope. Settings shows only the quiet line for the missing grant. Documentation separates Slack claims, inferences and unknowns, and explains changed token repair, rollback and first-run diagnostics.
    - **Dependencies**: None
- [ ] **Story: Refresh a bounded local artwork cache**
  - [ ] **Task: Store and atomically replace the complete list**
    - **Description**: Add the single migration and prior schema entry, a durable list schedule with distinct finished and interrupted states, one shared 429 floor, and a checked atomic replacement.
    - **Acceptance criteria**:
      - [ ] A permanently invalid list makes one setup request, zero requests through several minute checks and a not-due restart, and one next-daily request. Granted Recheck, genuine reconnect and due startup obey the stated trigger rules. No missing-name-triggered list requests.
      - [ ] Crash recovery refetches one interrupted list from the start, does not recover a finished failure, and cannot loop when recovery itself is interrupted. A first-list 429 counts as finished; expiry alone makes no request and all triggers honor the persisted floor.
      - [ ] Dropped, malformed, oversized and interrupted lists preserve the prior map and bytes. Alias chains, cycles, missing and standard targets, additions, renames and removals follow the rules. Largest accepted atomic replacement coexists with runnable import and live work without relaxed budgets.
    - **Dependencies**: Task: Add optional permission and setup guidance
  - [ ] **Task: Discover workspace and DM demand**
    - **Description**: Use bounded anchor reconciliation and append discovery, including eligible place-scoped DMs. Batch facts and coalesce background reconsideration after proof gains.
    - **Acceptance criteria**:
      - [ ] A new eligible name already in the list, including one used only in DMs, gets work before the next daily pass. A formerly unproved DM can gain background demand. Idle append checks do not reread old anchors; arrivals during reconciliation are not lost.
      - [ ] Same-name records and aliases to the same address share one download. Plain text and unproved or foreign anchors do not create demand. No stored-body scan, save-time write or reverse reference index is added.
    - **Dependencies**: Task: Store and atomically replace the complete list
  - [ ] **Task: Validate and cap picture downloads**
    - **Description**: Add the isolated downloader, timed and bounded byte checks, still extraction, per-asset outcome and 64 MiB accounting.
    - **Acceptance criteria**:
      - [ ] Reject wrong hosts and redirects, oversized/truncated files, wrong type, HTML or SVG named `.png`, huge dimensions and excessive frames. No Slack credentials reach a host. Restart mid-download exposes no partial bytes.
      - [ ] An unchanged failure is retried only on the daily pass. Changed addresses honor the shared floor. Capacity stops the pass and is reconsidered daily, without a size-hold ledger. Loss of last message use denies reads but does not free space; catalog cleanup can free it.
      - [ ] A removed or changed name stops serving old bytes at list commit, and an eligible same-name replacement shows in old messages without a rewrite.
    - **Dependencies**: Task: Discover workspace and DM demand
- [ ] **Story: Show proved pictures without moving text as they load**
  - [ ] **Task: Prove artwork and serve authenticated bytes**
    - **Description**: Add canonical occurrence descriptors, batched ownership facts and the bounded local byte route with final entry-specific checks.
    - **Acceptance criteria**:
      - [ ] Home, shared, unknown-sharing and other-workspace anchors show only permitted home art, including on direct byte reads. Cover same-workspace DM without the sharing flag, foreign/missing-home peer, missing account/peer, explicit sharing, self-DM and a group DM without evidence.
      - [ ] Wrong item/view, alt, occurrence, stale version and lost grant fail closed. Unrelated publication leaves still-approved entries intact. Reader paths contact no remote host.
    - **Dependencies**: Task: Validate and cap picture downloads
  - [ ] **Task: Withdraw pictures on proof loss only**
    - **Description**: Track committed sharing-only writes for all dependent place types and loss of DM peer/account proof. Coalesce actual losses into existing preview withdrawal; send gains only to background demand.
    - **Acceptance criteria**:
      - [ ] Open a non-shared channel with artwork and change only its sharing flag; repeat with a group DM. Pictures become exact shortcodes, pending or later byte reads are refused, and stored Markdown, body revision and anchors remain unchanged.
      - [ ] A peer's home-workspace loss withdraws an open DM picture. First-time matching facts, gains in sharing proof and identical observations produce no new artwork withdrawal, log entry or fence bump; eligible gain can wake demand and appear on the next normal refresh.
    - **Dependencies**: Task: Prove artwork and serve authenticated bytes
  - [ ] **Task: Lay out boxes immediately and decode local artwork**
    - **Description**: Render fixed shared slots on first layout, load deduplicated bytes in bounded batches, use anchored fallback, and add the policy line and lab samples.
    - **Acceptance criteria**:
      - [ ] A gated decode starts with an empty 16 px box, never visible shortcode text. Normal refresh does not wait, and success does not move text. Refusal or failure shows the exact shortcode and holds reading position without a broken image.
      - [ ] With no descriptor, late publication does not change the open preview. Test both themes and densities, narrow width, emoji-only messages, links, headings, lists, tables, code, exact alt and copy, and live Reduce Motion changes. Repeats load once; the 4 MiB budget remains split into bounded batches.
    - **Dependencies**: Task: Prove artwork and serve authenticated bytes
  - [ ] **Task: Verify publication leaves list and AI inputs unchanged**
    - **Description**: Force publication into fenced reads and compare assembled AI requests before and after artwork.
    - **Acceptance criteria**:
      - [ ] Many commits between All's turns cause zero extra attempts, artwork queries, shared revision or log-head changes. An open preview gets zero artwork-publish refreshes.
      - [ ] AI input is byte-for-byte equal before, after and after replacement, includes `:shipit:` and excludes artwork bytes, address and version. Input size and cost estimate are unchanged. No AI result becomes stale, no check is queued, and titles, summaries, grouping and vectors do not change.
    - **Dependencies**: Task: Withdraw pictures on proof loss only; Task: Lay out boxes immediately and decode local artwork
- [ ] **Story: Verify and document the slice with invented data**
  - [ ] **Task: Extend the made-up Slack and update fixtures**
    - **Description**: Add invented catalogs and pictures with and without the grant in `tools/reingestion/made-up-slack.mjs`, inject test transport and regenerate the typed contract.
    - **Acceptance criteria**:
      - [ ] Both trial modes use no real Slack, token, model or internet download. Changed manifest, scope, shortcode, preview and policy expectations are updated, including CI-only fixtures. No shard moves or budget increases.
    - **Dependencies**: Task: Add optional permission and setup guidance; Task: Lay out boxes immediately and decode local artwork
  - [ ] **Task: Record decisions and comparable operator measurements**
    - **Description**: Update agent-owned wiki pages and decisions, run established checks, and prepare the four operator measurements.
    - **Acceptance criteria**:
      - [ ] Code map, design system, lab, setup and clean-reingestion notes and decisions agree on picture loading, ownership, loss-only withdrawal and AI exclusion. Other human-owned documents remain unchanged.
      - [ ] Report `pnpm verify` and unavailable checks accurately. Provide comparable before/after measures for the emoji-heavy open, All at about 1,000 conversations, import processor time and database size.
    - **Dependencies**: Task: Extend the made-up Slack and update fixtures; Task: Verify publication leaves list and AI inputs unchanged
