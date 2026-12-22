---
created: 2026-12-22
last_updated: 2026-12-22
status: complete
issue: 154
specced_by: autocatalyst
---
# Enhancement: Render safe read-only Markdown

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) defines the conversation preview. [Grouped views, pins, and triage](feature-grouped-views-pins-and-triage.md) reuses it in triage. This enhancement changes message bodies in that shared preview, not how either mode selects, lays out, or acts on a conversation. The [content](../concepts/content.md), [reading](../concepts/reading.md), and [UX](../concepts/ux.md) contracts govern what readers see.

## What

Render each message as its own read-only Markdown document in the current list and triage previews. Keep the existing author and time line, message order, and spacing between messages. Show formatting, safe links, and task state without loading media or offering edit controls. Provide the same renderer for later timeline, generated-text, and block-viewer work; only the current preview adopts it in #154.

## Why

Plain text flattens cues that make a conversation readable: what someone quoted, which steps are done, and whether a line is prose or code. A common renderer keeps those cues consistent as more surfaces adopt Markdown, without turning a pasted address or an inaccessible reference into an action.

## User stories

- A reader can follow quotes, breaks, lists, tables, and code in either preview without one message changing how the next is read.
- A reader can recognize completed tasks and copy a selection spanning messages without copying decorative strike or task controls.
- A reader can inspect and open a permitted external destination and tell a named mention from a link they can follow. If access is withdrawn, the old label and action disappear together.
- A reader can finish reading around a shortened, unavailable, or unrenderable message without losing the rest of the conversation.

## Design changes

### Reading flow

```mermaid
flowchart TD
    A[Select a conversation in list mode or reach it in triage] --> B{Current preview admitted?}
    B -->|No| C[Use existing preview waiting or error state]
    B -->|Yes| D[Read independent message bodies below unchanged metadata]
    D --> E{Activate a permitted external link?}
    E -->|Still current| F[Open in the system handler]
    E -->|No longer current| C
    D -->|Content invalidated| C
    C -->|Fresh preview admitted| D
```

### Message body states

| Input | What the reader sees |
| --- | --- |
| Nonempty `resolvedMarkdown` | Formatted content. Do not show `text` alongside it. |
| `resolvedMarkdown: ''` | No body content; keep the author and time line and the existing message slot. |
| `resolvedMarkdown: null` | The supplied plain placeholder, either “Message unavailable.” or “Message not shown in this preview.” If it is not one of those values, show “Message unavailable.” rather than expose other text. |
| `resolvedMarkdown` absent | The existing `text` as plain selectable text with line breaks and neutral wording for internal addresses; no Markdown parsing or linkification. |
| Render failure | “Message unavailable.” in that body only. Keep its metadata and the other messages. Do not fall back to the failed source string. |

A shortened body ends in a normal “Message shortened.” paragraph, outside any quote, table, or code block. The next message starts normally. Do not infer truncation by searching for those words: they may also appear in authored text.

### Shared treatment

- Use body-sized semibold text for Markdown headings, with modest spacing by level. Do not add heading elements or roles to the pane outline. Keep quote steps at `--spacing-ui-3` (12 px), use the shared code face and a `--color-bg-deep` fill for inline code, and preserve deliberate breaks and literal code. Use semantic lists, quotes, tables, and code blocks.
- Use `--color-accent-text` for resolved mentions. In this preview, mentions are selectable text with no tab stop or click target. The optional future mention action uses a text-labeled button and the shared focus treatment; it has no inert-button state.
- Always underline active external links. When the label differs from the destination, reveal the exact destination on hover and keyboard focus using the shared tooltip, and expose it to assistive technology along with the visible label. Never use an authored title as destination information. A refused link is ordinary text with no `href`, title, tooltip, link role, or tab stop. If the OS cannot open a current link, show “Could not open link.” without repeating the destination.
- Use labeled, keyboard-scrollable boxes when tables or fenced code overflow. Keep table headers and cell associations. Wrap ordinary prose, allow the message and its containers to shrink, and contain horizontal overflow inside the block. Cap tall table and code boxes with a shared measure so the next message stays reachable. The preview must not widen at the 360 px minimum window width. This adds no viewer or block controls.
- Show image alt text or “Image unavailable.” in place. Offer an external link to a permitted image destination, never the image itself. If an authored outer link also survives, render separate sibling targets when the destinations differ and one target when they match; never nest interactive elements. Show standard emoji at 16 px with `--text-ui-emoji`, independent of heading size. Show workspace `:shortcode:` fallbacks at the surrounding text size in the same inline slot; future artwork can use the 16 px token. A shortcode must not touch a letter, digit, underscore, or another colon on either side. Do not replace emoji or shortcodes inside literal code.
- Keep nested task state visible as a checked or unchecked disabled checkbox. It has a readable name and state but is not a tab stop and cannot toggle by mouse or keyboard. Strike only the completed item's own wording with CSS, not its checkbox or independent nested items; authored strikethrough remains semantic `<del>`. Completion remains clear without color. Normal selection and copy preserve the visible, reader-authorized wording, meaningful breaks, and code indentation, not raw Markdown syntax, tooltip text, or decorative strike.

Add an invented mixed-conversation specimen to the design lab using the shared presentation. Show the approved treatment in both themes and both densities. Keep all new style rules in `packages/ui`, and add missing shared rules and tokens to the library, its lab, and `context-agent/wiki/design-system.md` together. Document that the emoji slot is independent of heading typography. No app-local style exception.

## Technical changes

### Affected files

- `apps/mac/src/live/read-only-markdown.tsx` (new) — shared Mac renderer, explicit node and destination mapping, and a per-document error boundary. `apps/mac/src/live/item-actions.tsx` selects the body state and hosts the preview activation guard.
- `apps/mac/src/app.tsx`, `apps/mac/src/shell/mac-shell.tsx`, `apps/mac/src/live/scratch-list.tsx`, `apps/mac/src/live/triage-mode.tsx`, and `apps/mac/src/live/use-live-view.ts` — pass the opener and a synchronous read of the existing live access state to both preview callers. Do not change the stream contract, queue, or preview read lifecycle.
- `packages/ui/src/components/markdown-body.tsx` (new), `packages/ui/src/components/live-view.tsx`, `packages/ui/src/index.ts`, and `packages/ui/styles/{components,shell,fixed}.css` — presentation primitives, scoped styles, and the emoji size token. Move the metadata flex rule onto its own class and the old `pre-wrap` rule onto the plain-text body. Give `PreviewMessage` a block body slot instead of wrapping arbitrary children in a paragraph. Preserve outer spacing and metadata layout.
- `packages/ui/src/lab/design-lab.tsx` and `context-agent/wiki/design-system.md` — show and document the shared treatment, including emoji sizing. `context-agent/wiki/code-map.md` and `context-agent/decisions/read-only-markdown-renderer.md` — document renderer ownership, the native boundary, and the access and cache lifetime.
- `apps/mac/src/connection/native.ts`, `apps/mac/src-tauri/src/main.rs`, and `apps/mac/src-tauri/src/markdown_link.rs` (new) — bridge, register, validate, and dispatch the narrow external-link command.
- `apps/mac/src-tauri/build.rs` and `apps/mac/src-tauri/capabilities/main-window.json` — declare `open_markdown_link` in the Tauri app manifest and grant `allow-open-markdown-link` only to `main`, alongside the existing `allow-open-source` grant.
- `apps/mac/package.json` and `pnpm-lock.yaml` — add `react-markdown` and a direct workspace dependency on `@accomplice/markdown`. Test files are listed below.

### Changes

#### Baseline and scope

Verified at `ce0d482`: #140 provides `contentRemarkPlugins()`, destination classification, and reference parsing in `packages/markdown`. #149 adds `author` and optional, nullable `resolvedMarkdown` to preview messages. `read-projection.ts` drops raw HTML, makes denied and unknown mentions neutral, and retains only currently authorized canonical account and place links as internal links in the reader projection. The preview still renders `message.text` in a single paragraph; `react-markdown` is not installed. The webview refuses external navigation and new windows, and `img-src` is `'self'`. `open_source` accepts only canonical Slack message permalinks. The separate Slack setup command opens a fixed URL and is not a general opener.

Follow [ADR-024](../adrs/adr-024-markdown-renderer.md), [ADR-017](../adrs/adr-017-normalized-markdown.md), and [ADR-014](../adrs/adr-014-design-system-enforcement.md). No new service read, wire field, change to `view-rest.ts`, stored body, or migration. If the design requires one, stop for review. #154 blocks #159 and #160 and supplies a hook for #162. Leave generated title and ask adoption, header and properties (#159), grouping and author/time/place changes (#160), row titles and snippets (#153), viewer/Open/Copy/Wrap/pinned columns (#162), retained images (#150), participant screens (#155), emoji artwork, and editing out of scope.

#### Renderer boundary and caller API

`@accomplice/markdown` owns the dialect and destination/reference policy. The Mac renderer owns `react-markdown`, trust decisions for its input, and activation wiring. `@accomplice/ui` owns markup primitives, tokens, and interaction appearance such as the tooltip and focus treatment. It accepts props and children, imports no workspace package, and neither parses Markdown nor fetches. Do not relax the lint boundary. Pin `react-markdown` compatibly with the existing unified stack; verify exactly one resolved copy each of `remark-gfm` (currently 4.0.1) and `mdast-util-gfm-autolink-literal` (currently 2.1.0). The dialect locates the latter's transform by identity; exercise escaped autolinks through `react-markdown`, not just the package parser. Add no editor, highlighter, sanitizer stack, or Tauri plugin.

Expose one Mac component, `ReadOnlyMarkdown`, with this caller contract:

| Prop | Contract |
| --- | --- |
| `source` | `{ kind: 'reader-projection'; markdown: string }` only for the currently admitted reader projection, or `{ kind: 'display-text'; markdown: string }` for generated Markdown without internal grants. The latter never authorizes an internal label or target. Neither variant accepts legacy `message.text` as Markdown. |
| `layout` | Defaults to `block`. `inline` renders one paragraph as phrasing content without a paragraph wrapper, for #159 titles. Empty stays empty; block-only input in an inline slot falls back to safe, noninteractive text on one line. Generated asks and the #160 timeline may use `block`. |
| `openExternal?` | Receives an allowed destination on explicit activation only. The caller must check the current content scope immediately before dispatch. Without a handler, render text, not an active link. |
| `openMention?` | Receives `{ kind: 'account' \| 'place'; id: string }`, never a URI. Only a currently authorized occurrence can become a button. The supplying caller, such as #160 or #155, rechecks access at activation and again immediately before navigating if it waits. If it cannot prove current access, do not open. Preview supplies no handler. |
| `renderBlock?` | Optional wrapper for `{ kind: 'table' \| 'code' \| 'image'; ordinal: number }` and the already-safe rendered block. Ordinal is local to one document and not stable across edits. Do not pass raw nodes, raw destinations, or grants to the wrapper. #162 can use it later; default rendering adds no action. Inline mode does not call it. |

Use one keyed error boundary and one independent parse per new or changed Markdown body. Reset a failed boundary when that body's input changes. Map `current.messages` by message ID in existing order and keep the author and time renderer. Use the same `previewNode` in list and triage. Test byte-budget cases with the existing `parseDisplayBody`/`projectDisplayBody` pair: the service projects a bounded UTF-8 prefix (8,000 bytes) and serializes the display body with the shortening paragraph. Render the returned Markdown as-is. Do not append, strip, or hunt for a marker on the client, concatenate messages, or try to repair arbitrary partial Markdown.

#### Safe rendering and opening

Skip raw HTML; do not enable `rehype-raw` or inject HTML. Explicitly map links, images, headings, block containers, and task inputs. Do not spread parser node properties onto DOM elements. Use `classifyDestination` on decoded destinations with the right link or image context, and preserve the shared dialect's treatment of escaped literals. In reader-projection mode only, map admitted canonical account/place destinations to typed references and safe display labels. Render other internal link forms inert with neutral wording. Apply the shared safe wording rule to internal address spellings in text, including literal code, labels, and plain fallbacks; preserve other code literally. Never serialize an internal URI in the DOM, including text, `href`, `src`, `title`, data attributes, or accessible names and descriptions. Do not render media elements or resource-fetch attributes, even for same-origin URLs. For an image placeholder's link, require both the image policy (external HTTPS) and the link policy; do not make a refused image URL active by changing its context. The client can only render an image node or fallback text that the existing service projection supplies.

For a permitted external link, use a link with the safe `href` and intercept explicit click or keyboard activation to dispatch through the guard. Prevent webview navigation and auxiliary or new-window behavior. Do not open on hover, focus, or render. Register `open_markdown_link(window, url)` in the native invoke handler and `AppManifest::new().commands(...)`; grant only `allow-open-markdown-link` in `main-window.json`, scoped to `main`. Add no other capability, shell permission, plugin, or Rust crate.

Before any OS handoff, Rust also checks the window label is `main` and mirrors the shared decoded-destination classifier. Reject surrounding whitespace, ASCII controls/DEL, and backslashes. HTTP(S) needs explicit `://`, a nonempty authority, and a parseable host, with no userinfo or `@` in the authority. Parse HTTP(S) with `tauri::Url::parse`, using Tauri's existing re-export. Simple case-insensitive `mailto:` needs a nonempty recipient and no query or fragment. Do not trim, repair, decode again, or widen the policy. Run the absolute `/usr/bin/open` executable with the validated URL as one argument on a blocking worker, not through a shell. Return fixed codes for wrong window, invalid URL (`invalid-markdown-url`), or launch failure. Keep `open_source`, its Slack validator, the webview navigation policy, and CSP unchanged. Do not show raw native errors or log destinations.

#### Withdrawal and render lifetime

The existing `preview-content-invalidated` path synchronously advances the live content barrier and holds the preview, then refetches after a matching caught-up marker. On hold or invalidation, remove the old message subtree, including boundary state, memoized render output, descriptions, and any portaled destination tooltip. Do not animate it out or retain it behind loading UI. Reject late replies through the existing read fence. On re-admission, mount only the fresh projection; a denied mention is neutral wording. Do not keep Markdown or rendered bodies in a cross-preview cache.

Bind each click to the admitted preview scope (session, view generation, selected item, preview stamp, and read marker). Check the currently displayed scope and the live engine's synchronous getters for presentation, hold, content barrier, item invalidation, and withdrawal. A notice already applied to the engine wins even if the user activates the old DOM before React removes it. Prevent default first, reject stale handlers, and invoke native immediately after the check with no awaited step or pending retry. Ignore a late opener failure if the scope changed. The guard cannot recall an OS open already dispatched before the client received a notice and does not add a service round trip.

Memoize parsing only inside the mounted, admitted message body. Use stable parser setup and compare the source string and rendering mode by value, not preview or message object identity. Keep live activation checks outside parse inputs. An ordinary live update that leaves the admitted messages unchanged does not reparse them; changing one body under the same scope reparses that body only. Invalidating the scope intentionally discards all output even if the fresh response has identical strings. Measure initial parse count, commit cost, and update cost on a 240-message synthetic preview. Assert one initial parse per nonempty Markdown body, zero for an unrelated update, and one for a same-scope one-body change. Report representative timings without using them as a CI speed limit.

#### Observability, alternatives, and risks

Use existing client feedback and content-free diagnostics: at most a fixed render/open failure code and aggregate measurements. Do not log body text, labels, URLs, opaque target IDs, or raw error objects. No new telemetry or alerting. A shared parser in `packages/ui` would violate its dependency boundary; a renderer per surface would duplicate policy. Direct webview navigation would leave underlined links that do not work. A global parse cache would retain withdrawn labels. Use the Mac adapter, main-window-only native opener, and mounted memo instead. Test the actual invoke permission separately from URL validation; a mocked web bridge alone cannot prove the command is granted in the app.

#### Testing plan

| File | CI group | Evidence |
| --- | --- | --- |
| `apps/mac/src/live/read-only-markdown.test.tsx` (new) | `static-unit` | Cover the mixed dialect, escaped autolinks, deliberate breaks, independent definitions and fences, literal code, inline slot, block hooks, read-only tasks, no raw HTML or media elements, and no internal URI in text or attributes. Exercise permitted and refused links and images, neutral internal fallbacks, passive mentions, and a handler-backed mention that stops on denied access. Use the shared projection helpers on synthetic 8,000-byte UTF-8 cuts inside a top-level fence, fences in a quote and a list, and a table. Assert a separate final marker paragraph and a normal next message, even when only the marker survives. Force one body render to throw and verify fallback, neighbor survival, and recovery on changed input. Count parse calls for the 240-message case and one-body update. |
| `apps/mac/src/app.test.tsx` | `static-unit` | Cover list and triage, resolved/empty/null/absent states, unchanged metadata and order, and zero reparses on an ordinary unrelated live update. Extend the invalidation test with a distinctly named active external link and a passive private mention. Show the destination tooltip before the notice. Afterward, assert the link by role/name, the old name and destination, the tooltip, and the private mention are absent. Exercise a captured activation after the engine applies the notice but before React commits; assert zero native calls. Prove a current click and Enter hand off once each, a late reply does not restore the old content, and the caught-up refetch shows only newly admitted wording. |
| `apps/mac/src-tauri/src/markdown_link.rs` (new, inline tests) | `native-mac` | Use a stub launcher to test accepted HTTP(S) and simple `mailto:` and refusals for non-main callers, unsupported schemes, malformed/no-host forms, credentialed or empty-userinfo authorities, relative/protocol-relative URLs, whitespace/controls/backslashes, and empty, query-bearing, or fragment-bearing mail addresses. Check the same synthetic destination cases in TypeScript and Rust. Verify one argument on success and no launch on refusal. |
| `apps/mac/src-tauri/src/startup/tests.rs` | `native-mac` | Reuse the Tauri mock IPC harness and generated `app_context()` with the actual command registered. Invoke a deliberately invalid URL from `main` and require `invalid-markdown-url`, proving the capability admitted the request and the validator ran without an OS launch. Invoke the same request from a secondary window and require an IPC access denial, not the validator or window-guard error. This test must fail if the command registration or main-window permission is removed. Keep existing Slack permalink tests intact. |
| `apps/mac/src/live/markdown-preview.int.test.ts`, `apps/mac/src/live/markdown-preview.test-support.html`, and `apps/mac/src/live/markdown-preview.test-support.tsx` (new) | `browser` | One compact Chromium case, “copies authored selection across messages, lists, code and quotes,” using the production renderer and invented data in both themes and both densities. Run axe in each combination. At 360 px check pane width, independent code and table scrolling, heading outline, checked task and independent nested task, underline, quote indent, code treatment, emoji size, and readable alt. Focus a differently labeled safe link to verify destination disclosure; activate through a stub. Use an actual selection and keyboard copy, and check clipboard text for ordered wording, breaks, and code indentation with no checkbox decoration, tooltip, or added strike syntax. Assert no image or media requests. |

Use the existing `browser` group's Mac integration target; the common integration shards exclude the Mac project. Add no cases to service integration shards. Do not change shard assignments, timeouts, the existing tooltip or Settings Escape tests, or their quarantine status. Use no live Slack or model calls. Implementation verification runs `pnpm verify` and reports checks that could not run and why. Implementation tests were not run in this read-only authoring step.

## Task list

Planning only. These tasks do not authorize implementation.

- [ ] **Story: Read each message as a separate document**
  - [ ] **Task: Add shared Markdown presentation**
    - **Description**: Add the shared body, element treatments, preview body slot, and independent 16 px emoji token. Add the mixed lab specimen and document the shared rules.
    - **Acceptance criteria**:
      - [ ] The shared lab shows the approved mention, link, code, quote, emoji, task, and media-placeholder treatments in both themes and densities without a Markdown parser dependency in `packages/ui`.
      - [ ] Standard emoji use `--text-ui-emoji` rather than a heading token. Workspace shortcode fallbacks inherit the surrounding size. The design-system doc records the distinction.
      - [ ] Heading-like text does not enter the pane outline, and code and table overflow stay in their own accessible boxes at 360 px.
    - **Dependencies**: None.
  - [ ] **Task: Render the shared dialect and contain failures**
    - **Description**: Build `ReadOnlyMarkdown` in the Mac app with the shared parser configuration, explicit node mappings, optional caller hooks, and a boundary per document.
    - **Acceptance criteria**:
      - [ ] Renderer tests prove independent message boundaries, correct mixed formatting, read-only tasks, safe placeholders, and unchanged literal code except for private-address redaction.
      - [ ] Service-projected fence, nested fence, and table cuts each leave a normal shortening paragraph and next message; an injected throw shows the body fallback and does not take down the pane.
      - [ ] The lockfile resolves one copy of each identity-sensitive dependency, and an escaped-autolink test exercises the actual renderer.
    - **Dependencies**: Task: Add shared Markdown presentation; merged #140.
  - [ ] **Task: Adopt the renderer in both previews**
    - **Description**: Switch the shared node in `useItemActions` to the four wire states and keep metadata, order, and spacing. Keep parse reuse local to each mounted message.
    - **Acceptance criteria**:
      - [ ] List and triage show resolved Markdown now, distinguish empty from the two null placeholders, and keep absent-field text literal without a parser call.
      - [ ] Synthetic 240-message renders and live updates meet the parse-count expectations and report costs without a wall-clock gate.
    - **Dependencies**: Task: Render the shared dialect and contain failures; merged #149.
- [ ] **Story: Open allowed links without retaining withdrawn content**
  - [ ] **Task: Add the narrow native opener**
    - **Description**: Add the bridge and command, declare it in `build.rs`, and grant it only in the main-window capability. Validate independently in Rust with `tauri::Url` for web URLs before direct OS dispatch.
    - **Acceptance criteria**:
      - [ ] Native mock IPC reaches validation from `main` and rejects the same request at the capability boundary from another window.
      - [ ] The native acceptance and refusal matrix matches the client policy and records no launcher call on refusal.
      - [ ] No new Rust crate, plugin, or shell permission is added. Slack source opening, navigation, and CSP are unchanged.
    - **Dependencies**: Merged #140 destination policy.
  - [ ] **Task: Bind link activation to the current preview**
    - **Description**: Connect the opener through both preview callers and guard it with the current live barrier. Remove content and overlays on hold; keep mention actions opt-in and absent in preview.
    - **Acceptance criteria**:
      - [ ] Current permitted external links disclose their true destinations and work by click and keyboard; denied destinations and preview mentions cannot open anything.
      - [ ] Invalidation removes the active link and its accessible name and description, private mention label, and any open destination tooltip. A racing stale handler cannot open the link, and a late preview reply cannot restore it.
    - **Dependencies**: Task: Adopt the renderer in both previews; Task: Add the narrow native opener.
- [ ] **Story: Verify the reading experience and document the boundary**
  - [ ] **Task: Verify appearance, selection, and accessibility**
    - **Description**: Run the single synthetic Chromium case in both themes and densities through the existing browser group.
    - **Acceptance criteria**:
      - [ ] Axe, 360 px containment, destination disclosure, and no-media-request assertions pass in all four combinations.
      - [ ] “copies authored selection across messages, lists, code and quotes” proves normal copy has no task decoration and preserves the selected authorized wording and code indentation.
    - **Dependencies**: Task: Bind link activation to the current preview.
  - [ ] **Task: Record ownership and verify the change**
    - **Description**: Update the code map, record the renderer decision in the repo's decision format, and run existing verification.
    - **Acceptance criteria**:
      - [ ] Agent docs locate the parser and presentation split, opener permission and invalidation guard, and tests. The design-system doc and lab match the shipped rules.
      - [ ] Report `pnpm verify` results and any groups that could not run, without changing service shards, timeouts, or unrelated flaky tests.
    - **Dependencies**: Task: Verify appearance, selection, and accessibility.
