---
created: 2026-12-31
last_updated: 2026-12-31
status: approved
issue: 264
specced_by: autocatalyst
---
# Enhancement: Show custom emoji that still appear as their names

**Database migration: none.** Keep existing emoji records, picture-cache rows, and stored Markdown. If a migration proves necessary, stop and return it to the owner for approval.

## Parent feature

[Show custom emoji as pictures (#216)](enhancement-show-custom-emoji-as-pictures.md) adds local Slack artwork to message bodies in the [Mac conversation preview](feature-mac-client-live-view.md). This change fixes two reasons eligible pictures still appear as text. It keeps #216’s reader and workspace checks, fixed picture slot, and daily refresh.

## What

Show eligible custom emoji as pictures when their GIFs fit the revised limits or their names begin or end with an underscore. This applies to new and already stored messages. Previously refused pictures that now qualify become available by the next normal daily pass, without reconnecting or importing again. When Accomplice refuses a picture, the log identifies the rule without identifying the emoji.

## Why

Some Slack animations fall well within Accomplice’s byte and pixel limits but fail its frame-count or frame-placement checks. Retrying the same file under the same checks cannot fix that. Separately, the Markdown writer can escape underscores in a name that the preview then fails to recognize.

## User stories

- A reader can see the newly accepted GIFs animate, or see their first frame with Reduce Motion on, without shifting the surrounding text.
- A reader can see pictures for names such as `:_x_:` in both new and already stored messages.
- A reader can see previously refused artwork after the next normal daily pass without reconnecting or reimporting.
- The operator can tell which rule refused a picture without exposing workspace data in the log.

## Design changes

### Reading flow

```mermaid
flowchart TD
  A[Open or normally refresh a conversation] --> B{Approved local artwork?}
  B -->|No| C[Show exact shortcode]
  B -->|Yes| D[Reserve existing 16 px square]
  D --> E{Required variants decode?}
  E -->|No| C
  E -->|Yes| F{Reduce Motion on?}
  F -->|Yes| G[Show first-frame still]
  F -->|No| H[Show animation if available]
```

Reuse `MarkdownEmojiPicture` and its `--text-ui-emoji` token. Pending, animated, and still states occupy the same 16 × 16 CSS px slot in compact and regular density. Keep the existing contain fit, alignment, accessible name, and copy wording. WebKit may clip a frame to the GIF canvas or report different natural dimensions; neither may resize the slot or move adjacent text. When a required variant fails to decode, keep the existing exact-shortcode fallback and reading anchor.

Daily publication does not refresh an open preview. The picture appears on the next ordinary refresh or reopen after publication. No new controls, wording, or visual treatment are needed. List rows, titles, reactions, the emoji picker, new file types, and other emoji changes are out of scope.

## Technical changes

### Affected files

- `packages/source-slack/src/{emoji-image,emoji-download,emoji-job,session}.ts` and `apps/service/src/sources/history-log.ts` — apply the GIF limits and carry one fixed refusal code to the existing diagnostic sink. Keep the value-or-undefined image helper for existing callers that do not need a diagnostic. Update the injected `history-transport.ts` rehearsal path as needed to use the same checker and outcome type.
- `packages/markdown/src/read-projection.ts` — recognize the writer’s exact escaped shortcode spelling only for local picture admission. `apps/service/src/preview-emoji.ts` and the Mac slot lookup keep their existing comparisons.
- `packages/source-slack/src/emoji.test.ts`, `packages/markdown/src/markdown.test.ts`, `apps/service/src/sources/emoji-job.test.ts`, and `apps/service/src/preview-emoji.test.ts` — cover the limits, diagnostics, daily recovery, and an already stored message. Use the existing Mac preview and shared UI test surfaces for rendering checks.
- `context-agent/decisions/slack-emoji-artwork.md` — record the limits and rationale. Update `context-agent/wiki/code-map.md` for changed module responsibilities. No concept or ADR changes.

### Changes

#### Bound GIF work before checking the raster

Keep the 131,072-byte file limit and logical canvas limits of 1–512 pixels on each axis. Accept up to **200 image frames** and at most **4,194,304 charged pixels** per GIF. Read each frame’s unsigned offset (`x`, `y`) and size (`fw`, `fh`) from its descriptor. Reject zero width or height. Charge `max(canvasWidth, x + fw) × max(canvasHeight, y + fh)` for each frame and add it to the running total. This counts the whole frame, including offset and overflow, not just its visible intersection with the canvas. Check the frame count and total before collecting that frame’s compressed blocks or calling `gifPixels`. Use ordinary number arithmetic, not 32-bit coercion. Exactly 200 frames or exactly 4,194,304 pixels is allowed if all other checks pass.

Remove only the requirement that a frame fit inside the canvas and the old 50-frame cap. Keep the structural, palette, and compressed-data checks; `gifPixels` still validates exactly `fw × fh` pixels. Preserve the original bytes. For an animation, keep extracting a single-frame GIF with the first frame and its control block, and validate that still with the same rules. Test overflow on the **first** frame so the still path exercises the change too.

The original pass still scans at most 128 KiB and accounts for at most 4,194,304 pixels; it can now validate up to 200 frames instead of 50. The still adds at most one frame and another bounded byte scan. Across both passes, the upper bound on pixel accounting rises from 4,456,448 (original budget plus a 512 × 512 still) to 8,388,608 (original budget plus a first frame that can cost up to that budget). These are checker bounds, not browser memory or animation playback limits. The checker validates compressed raster length without allocating a raster.

#### Log one rule per committed refusal

Return a fixed refusal code from the detailed checker and carry it on the downloader’s existing `unavailable` outcome. Use `file-size`, `unsupported-format`, `png-invalid`, `jpeg-invalid`, `gif-canvas`, `gif-frames`, `gif-pixels`, or `gif-invalid` for image checks. Use `gif-invalid` for structural or raster failures, including zero-sized frames. Apply the same codes to the derived still. Return the first failed check; for a valid frame descriptor that crosses both limits, check frame count before pixel budget. Use `address-policy`, `destination-policy`, `http-status`, `content-encoding`, `body-format`, or `incomplete-body` for the downloader’s other existing permanent refusal paths, and `file-size` for stream overflow. Do not reclassify transient failures, rate limits, or unchanged responses as refusals.

After an `unavailable` result commits through the existing current-attempt and access checks, emit one info line with `stage: slack-emoji`, `code: emoji-picture-refused`, and `rule` from that fixed list. Emit no line for a discarded result or a skipped candidate. Do not include addresses, shortcodes, IDs, bytes, hashes, headers, raw exception text, or other fetched data. Keep the existing pass summary and catalog host-refusal count. No new counters or stored diagnostic fields.

The saved per-asset due time suppresses repeat attempts for the same retained row until the next daily revalidation. Duplicate message anchors and minute discovery checks do not add lines. A continuing refusal can log once per normal daily pass for that asset; normal removal and later rediscovery of a cache entry is a new attempt. Do not add a second rate limiter or retain identifiers for log deduplication.

#### Recover on the existing daily pass

At `60a91ec`, an `unavailable` result clears the validators, version, and picture bytes and stores `tryAgainAfter = current.nextDue`. The daily list turn sets `revalidateAt` and starts an anchor sweep; a candidate is due when its saved time is at or before `revalidateAt`. Keep that path. On the next normal pass, fetch the same eligible asset unconditionally and publish the checked original and still through the normal versioned write. This assumes the source remains connected and authorized, the asset is still catalogued and demanded, and the existing rate and capacity guards allow the fetch. Do not bypass those guards, add retries, or wake the preview.

#### Recognize the stored spelling without broadening admission

The Slack writer stores a canonical image reference with a shortcode alt; the stored label can be `:\_x\_:` while the decoded alt is `:_x_:`. Keep the current exact unescaped form. For the escaped form, allow only backslashes immediately before underscores in the raw label. Remove those backslashes to obtain a candidate shortcode, validate the existing ASCII alphabet and 1–512 character name limit, and require a byte-for-byte match with the existing writer’s serialization of that canonical image. Use the writer as the spelling rule rather than accepting arbitrary underscore escapes or assuming every underscore is escaped. Keep the unescaped fast path. Require the same exact direct destination and closing syntax as today: no entities, escaped or percent-encoded destinations, titles, indirect references, or alternate escape spellings. Run this only for local emoji admission; keep the decoded-alt equality check in the projection.

Pass the canonical unescaped `:_x_:` to the preview descriptor and Mac slot lookup. The job joins catalog and anchor on `_x_`; stored occurrence evidence also uses `_x_`. `preview-emoji.ts` adds colons for candidate comparison and removes only those colons for catalog lookup at final admission and byte release. The contract and Mac comparisons already accept underscores. Leave all these comparisons exact, including case. Do not rewrite bodies or relax the message, occurrence, ownership, access, or version checks. Keep compact and model projections unchanged.

#### Verification and risks

This draft is based on source inspection at `60a91ec`. The daily retry and native rendering are not verified yet. Use invented GIFs generated in test code, with visibly different frames and valid raster data. Merely editing a frame descriptor whose compressed raster then has the wrong size does not prove overflow support. Use focused Node unit and in-process tests for the checker, retry, log, and service authorization. Mac component tests can prove wiring but not native decode. The existing lab browser suite uses **Chromium**; a pass there is not evidence for WebKit.

At the build gate, the operator checks **macOS WebKit (WKWebView)** with an isolated development/test preview and invented data, not the installed app. For both the 134-frame GIF and the animation whose first frame crosses the canvas edge, verify visible motion with Reduce Motion off and only the first-frame still with it on. In compact and regular density, check both variants decode, the box measures 16 × 16 CSS px, and neighboring text does not move between the pending box, animation, and still. Also open a fixture message stored before the change with the escaped shortcode and confirm it draws without reimport. Record observed WebKit behavior. A decode failure, invisible animation or still, or layout change fails the gate; do not waive it based on Chromium or expand scope without owner review.

Use only invented names, artwork, and data. No live Slack or model calls, installed app or service access, port 43127, Keychain, login items, `~/Library/Application Support/Accomplice*`, or `~/accomplice-installed`. No new host, permission, or content-policy change. At implementation verification, run `pnpm verify` within the 600 s required-check budget, with integration tests only in CI. Report blocked or unrun groups, including the owner’s WebKit gate if pending. Do not add sleeps, retries, or longer time limits to make checks pass.

## Task list

- [ ] **Story: Previously refused pictures can show safely**
  - [ ] **Task: Revise GIF validation and return refusal codes**
    - **Description**: Apply the 200-frame and charged-pixel limits ahead of raster validation for both the original and still. Preserve other checks and generate small, valid invented GIF fixtures.
    - **Acceptance criteria**:
      - [ ] Valid 134- and 200-frame GIFs pass; a 201-frame GIF reports `gif-frames`. A valid animation with an overflowing first frame passes and yields a valid single-frame still.
      - [ ] Exactly 4,194,304 charged pixels pass; one over fails with `gif-pixels`. Cover both cumulative canvas cost and an overflow that exceeds the budget before raster validation, including a nonzero offset.
      - [ ] Zero-sized frames, malformed compressed data, over-limit canvases and files, and unsupported formats remain refused. PNG and JPEG behavior is unchanged.
      - [ ] Search all tests and fixtures for the old 50-frame and in-canvas rules. Replace stale assertions, including the 51-frame and descriptor-only examples in `emoji.test.ts`.
    - **Dependencies**: None
  - [ ] **Task: Log refusals and prove daily recovery**
    - **Description**: Carry the fixed rule through the downloader and emit it only after the existing refusal write commits. Use the fake-clock worker and injected stream to exercise the daily path.
    - **Acceptance criteria**:
      - [ ] Start from the persisted state the old rules produced for a now-accepted invented GIF: `unavailable`, null validators and version, no artwork, and a saved daily due time. With a retained binding, catalog entry and demand, there is no pre-due fetch. At the daily pass, the real downloader sends no conditional headers and publishes versioned original and still bytes without reconnect or import.
      - [ ] A still-refused asset logs exactly one allowed rule for its committed refusal, with no private fields. Duplicate anchors and minute discovery do not repeat it before the next daily pass. Rate limits, transient retries, and discarded outcomes produce no refusal line.
    - **Dependencies**: Task: Revise GIF validation and return refusal codes
- [ ] **Story: Escaped names work in existing and new message bodies**
  - [ ] **Task: Admit only the writer’s exact escaped shortcode**
    - **Description**: Add the narrow raw-label exception in `parseDisplayBody`. Exercise both actual writer output and a literal pre-change stored message fixture through the authorized preview and byte route.
    - **Acceptance criteria**:
      - [ ] Leading-only, trailing-only, and both-edge underscore names written by the current writer are recognized; ordinary unescaped names still work. A pre-change fixture using `![:\_x\_:](accomplice://emoji/emoji-x)` with matching stored evidence returns a `:_x_:` descriptor and authorized bytes; its Markdown and evidence are unchanged after the read.
      - [ ] Entities, noncanonical and doubled escapes, altered destinations, plain and code shortcodes, mismatched evidence or ID, and unapproved ownership do not produce picture admission or byte release. Fallback and copy use the exact visible shortcode; list and model wording do not change.
    - **Dependencies**: None
- [ ] **Story: The Mac draws the accepted pictures without moving text**
  - [ ] **Task: Verify the picture slot and record the new limits**
    - **Description**: Use the existing preview renderer and synthetic fixtures. Run the checks described above and update the agent decision and code map.
    - **Acceptance criteria**:
      - [ ] The owner records the isolated WKWebView results for both GIFs, both densities, Reduce Motion on and off, and the pre-change stored message. Motion, stills, fixed geometry, and text position meet the build-gate checks.
      - [ ] Record the new limits and refusal behavior in the agent docs. Report the `pnpm verify` group results and identify any check not run; do not count Chromium or component tests as WebKit proof.
    - **Dependencies**: Task: Log refusals and prove daily recovery; Task: Admit only the writer’s exact escaped shortcode
