---
created: 2026-12-18
last_updated: 2026-12-18
status: complete
issue: 140
specced_by: autocatalyst
---
# Enhancement: Define the Markdown contract

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) gives readers a conversation preview. This enhancement defines a common text contract for that preview and for [generated conversation properties](feature-generated-conversation-properties.md). It adds a library without changing either feature's running behavior.

## What

Message bodies and generated text gain one Markdown contract. It preserves formatting, intentional references, and literal examples without mistaking one for another. Each body keeps its meaning when read alone or quoted beside another body. Generated titles can use inline formatting, and a body can supply plain text for a fallback title.

## Why

If connectors, model output validators, and readers interpret text differently, a pasted example can become a link or one message can change what another message means. One contract and a shared set of synthetic examples let those consumers agree before they connect to live content.

## User stories

- A connector author can preserve a selected account or place without turning a pasted address into a reference.
- A generated-text consumer can reject a title with block markup or a reference absent from the supplied evidence.
- A conversation consumer can quote adjacent messages without carrying formatting or link definitions across the message boundary.
- A list consumer can extract a useful fallback title without mounting a Markdown renderer or exposing unresolved internal destinations.

## Design changes

*(Added by design specs stage — delta on the parent feature's design spec)*

No UI change. The preview, list rows, and design system stay as they are. Read-only tasks and destination handling are contract inputs for the future renderer in #154, not new controls or views in #140.

## Technical changes

### Affected files

*(Populated during tech specs stage)*

- `packages/markdown/{package.json,project.json,tsconfig.json,tsconfig.build.json}` — register a private ESM library with `dist` exports and standard Nx targets.
- `packages/markdown/src/{index,dialect,write,references,destinations,validate,assembly,plain-text}.ts` — add the shared dialect and pure content operations.
- `packages/markdown/src/fixtures.ts` and colocated `*.test.ts` — export synthetic examples from `@accomplice/markdown/fixtures` and verify the contract in static-unit.
- `pnpm-lock.yaml` — add the workspace importer and locked dependency graph.
- `context-agent/wiki/code-map.md` and `context-agent/decisions/markdown-reference-and-destination-policy.md` — document package discovery, imports, fixtures, reference grammar, and destination policy.

### Changes

*(Added by tech specs stage — delta on the parent feature's tech spec)*

#### Scope and dependencies

[Content](../concepts/content.md), [ADR-017](../adrs/adr-017-normalized-markdown.md), [ADR-018](../adrs/adr-018-account-references.md), and [ADR-024](../adrs/adr-024-markdown-renderer.md) govern the contract. [ADR-022](../adrs/adr-022-conversation-assembly.md) governs subsequent export; this slice supplies isolated body fragments, not attribution or export. [ADR-023](../adrs/adr-023-inline-image-retention.md) governs later media handling, not fetching or serving in this library. There is no earlier issue prerequisite. #140 blocks #145 and #154 and supplies syntax for #141 and #149. It can run alongside #141–#144 once their own prerequisites are met.

Add a new surface only. Do not change source syntax or writers, Slack mapping, ingestion, the store, migrations, views, service read paths, HTTP, or the Mac client. There is no network lookup, media fetch, editing, consumer wiring, or backfill. Bodies remain Markdown strings. If the design requires an existing package change beyond required workspace registration, stop and ask before expanding scope.

#### Package and shared parser

Use `@accomplice/markdown` in `packages/markdown`, with the Nx `scope:contract` tag and no workspace package dependencies. The existing boundary policy permits both the Node service and the Mac browser app to import that scope. #154 can import from the browser app; this spec does not relax the `packages/ui` boundary. Export ESM JavaScript and declarations from `dist` for the main entry and the `./fixtures` subpath. Use no Node built-ins, DOM APIs, React, or mutable process-wide parser state. Both hosts provide the standard `URL` API.

Follow the [code map's workspace wiring](../../context-agent/wiki/code-map.md#workspace-wiring): the `packages/*` workspace glob discovers the manifest; `project.json` declares the name, `sourceRoot`, and `build`, `lint`, `typecheck`, and `test`; Nx named inputs and `tools/hash-boundary-inputs.mjs` discover metadata and sources. Use the composite `tsconfig.build.json` and separate no-emit `tsconfig.json` pattern. There is no root solution to edit or upstream workspace project to reference. Future consumers add their own exact workspace dependency and build-config reference. The existing Vitest unit glob finds `src/**/*.test.ts` from the package root. Check each registration against the real graph and verifier selection; do not change CI routing or native selection for the lockfile.

Pin direct dependencies exactly: `unified` `11.0.5`, `remark` `15.0.1`, `remark-gfm` `4.0.1`, `mdast-util-gfm-autolink-literal` `2.1.0`, `mdast-util-from-markdown` `2.1.0` for the escape-tracking extension's types, and `@types/mdast` `4.0.4` for exposed tree types. Check that the lockfile resolves the GFM stack to the same autolink utility instance used by the wrapper. Do not add build-script exceptions.

Export `contentRemarkPlugins()` as a fresh plugin list for both the package's `remark` processor and #154's `react-markdown` `remarkPlugins`. Configure remark-gfm once, with `singleTilde: false`. Keep CommonMark angle autolinks, GFM's literal-autolink tokenizer, and GFM's secondary text transform. The secondary pass finds some links that the tokenizer does not, but it sees decoded text and can create a link from an escaped example. Filter only its matches that overlap deliberately escaped characters:

1. Use from-Markdown token listeners to record decoded character spans for backslash escapes and character references in prose text nodes. Keep these spans per parse. This leaves the tokenizer, decoded text, and source positions intact.
2. Wrap the registered GFM secondary transform, identifying it by function identity from the pinned utility. Apply its existing matching rules to unescaped text unchanged. For each marked text node eligible for the stock transform, run the same transform on a scratch copy of that text. Use the lengths of the returned text and visible link labels to locate each match in the decoded text. If a match overlaps a recorded escape, restore that span as literal text; otherwise keep the link. Skip text under links and link references as the stock transform does. Do not run the unfiltered transform again over the restored text or expose the temporary markers in the result.
3. Guard the pinned extension contract with unit tests: exactly one transform must be wrapped, and the scratch result's flattened text must match the input used for span alignment. Keep all other GFM syntax and writer extensions. Configure the same parser behavior through the public plugin list; do not add React or a second Markdown parser in this slice.

Unescaped `https://example.org`, `www.example.org`, and `reader@example.org` retain their stock meaning, including secondary-pass cases such as `See:www.example.org` and `/reader@example.org`. A URL glued inside an alphanumeric word, such as `prefixhttps://example.org`, is not a bare-link form. A decoded escape within one match does not suppress a separate unescaped link in the same text run. Destination approval is separate from recognizing link syntax.

#### Library contract and trust

| Export | Behavior |
| --- | --- |
| `parseMarkdown(body)` | Parse one string into a fresh, transient syntax tree (mdast). Keep inert raw HTML and definition nodes for inspection. Parsing does not confer trust or access. |
| `createTrustedReference(target, evidence)` | Check the typed target against the grammar and a synchronous caller-supplied evidence check for that exact target. Return an opaque token or a validation failure. Do not offer a constructor from an arbitrary address string. |
| `referenceNode(token, { label } = {})` | Build a direct mdast link or image from a token. An optional link label is one literal text child, not Markdown. Without a label, use the canonical address as the link's text so the writer can emit an angle autolink. For emoji, derive the alt text from the shortcode and reject a supplied label. The caller inserts the node and passes the token to the draft writer. |
| `collectReferenceCandidates(tree)` | Return internal link and image occurrences in document order with target, context, and source position when available. Report malformed or misplaced internal destinations, including internal definitions. Do not interpret literal text, code, or raw HTML as references or return trust tokens. |
| `validateGeneratedMarkdown(body, { kind, allowedReferences })` | Parse and validate the whole `body` or `title`. Return the validated tree and admitted tokens, or structured errors and no successful result. The caller constructs a draft write input from the successful result. |
| `writeMarkdown(input)` | Serialize one draft tree or one already-normalized stored body using the trust rules below. Emit only safe Markdown. |
| `quoteMarkdownBodies(inputs)` | Accept an ordered array of the same write inputs. Return one independently prepared and quoted Markdown string per input, never one concatenated string. |
| `extractPlainText(body)` | Extract one line from one body without resolving or following links. The caller owns truncation and empty-title handling. |

`ReferenceTarget` is a discriminated union: `{ kind: 'account' | 'place' | 'conversation' | 'participant', id: string }` or `{ kind: 'workspace-emoji', workspace: string, shortcode: string }`. Labels and image alt text are not target fields. The evidence check receives the canonical typed target. Connectors use source evidence or deliberate selection. Generated callers provide the exact typed targets available to the generation request, not a set derived from its output. Correct syntax without that evidence is a validation failure. Tokens do not grant current reader access, establish existence, or authorize delivery or notification.

Use two explicit write input forms; never select one by examining the string:

- **Draft:** `{ kind: 'draft', tree, trustedReferences }`. The caller supplies the tokens. Preserve an internal destination only when the token matches and the occurrence is valid in context. A parser result put into this form does not magically acquire tokens. Default to this boundary for literal, imported, or generated input that has not already passed the appropriate normalization or validation.
- **Stored normalized:** `{ kind: 'stored-normalized', body }`. Only a caller reading from the canonical normalized-content path may assert this provenance. For an unchanged stored string, preserve syntactically valid direct internal links and emoji images without reconstructing source evidence. That path relies on the original normalization having separated references from escaped literal text. Do not use it for originals, legacy unnormalized strings, newly generated output, or caller-modified strings. It still rechecks destination grammar and context. It neither mints tokens from the string nor confers permission to resolve, disclose, or activate a target. #149 applies current reader access separately.

No tree or token is part of storage or the wire format. Errors carry a failure kind and source position when available. Do not log bodies, destinations, or evidence.

#### Reference grammar

Internal addresses are canonical and case-sensitive. `id` and `workspace` are nonempty `[A-Za-z0-9_-]+` segments. Treat them as opaque strings; decimal examples and UUID-shaped IDs both fit. `shortcode` is nonempty `[A-Za-z0-9_+-]+`, without surrounding colons. Preserve field case and insert the exact separators below. Reject percent escapes, ports, credentials, extra or empty segments, backslashes, queries, and fragments.

| Kind | Exact destination | Construction |
| --- | --- | --- |
| Account | `accomplice://accounts/{id}` | Use the stable local source account ID for the connection and selected account, never a participant ID. The unlabeled form is `<accomplice://accounts/42>`. |
| Place | `accomplice://places/{id}` | Use the stable local place ID for the selected place in its connection, not a display name or bare source ID. The unlabeled form is `<accomplice://places/87>`. |
| Conversation | `accomplice://conversations/{id}` | Use the stable Accomplice conversation address, not a source thread URL. Use a labeled direct link or an unlabeled angle autolink. |
| Participant | `accomplice://participants/{id}` | Use the authorized Accomplice participant item address for an explicit item link, not for a source mention. Use a labeled direct link or an unlabeled angle autolink. |
| Workspace emoji | `accomplice://emoji/{workspace}/{shortcode}` | Use the stable originating workspace key and original shortcode. Require exact `:{shortcode}:` alt text: `![:party-parrot:](accomplice://emoji/workspace-a/party-parrot)`. The same shortcode in another workspace is a distinct target. |

Only direct links and angle autolinks may carry the four internal link kinds; only direct images may carry workspace emoji. Never put internal addresses in reference definitions. Ordinary profile, message, issue, pull request, and attachment links keep their external destinations and labels subject to the destination policy; they do not become internal identities. Broadcasts and named groups stay literal. Unicode emoji stay text. This issue defines no retained-media locator or file-serving route.

#### Destinations and generated titles

Use one classifier for direct destinations and effective destinations from definitions. It receives the Markdown-decoded destination. Reject leading or trailing whitespace, ASCII controls, and backslashes before using `URL`; do not trim or repair input. Check internal addresses directly against the grammar, without URL normalization. For external URLs, match schemes case-insensitively and keep the accepted destination's spelling. HTTP(S) needs `://`, a nonempty authority and host, and no credentials. `mailto:` needs a nonempty recipient and no query or fragment.

- **Links:** allow `https:`, `http:`, and `mailto:` externally, plus the four internal link kinds when admitted for that operation.
- **Images:** allow `https:` externally and admitted workspace emoji internally. Classification does not fetch an image.
- **Deny by default:** reject `javascript:`, `data:`, `file:`, `blob:`, other schemes, relative or protocol-relative URLs, malformed destinations, and wrong-context destinations. Check escaped or case-variant spellings of denied schemes as well.

Parsed nodes are inert. The safe writer unwraps denied links to their visible children and replaces denied images with literal alt text. For a denied internal link whose only label is its address, use the neutral fallback below instead of emitting the destination as the label. Keep a genuinely empty external fallback empty. Convert raw HTML nodes to escaped text, never active HTML. Strict generated validation rejects raw HTML, denied destinations, malformed internal targets, and missing reference evidence as whole-result failures. Validate a definition in the context of each use; an unused definition must still pass the external link policy. An unresolved reference-style link is literal under CommonMark. #154 keeps raw HTML disabled, applies the same destination policy, and must not hand an `accomplice:` destination to browser navigation or media loading.

A generated title has exactly one nonempty paragraph. Allow text, inline code, emphasis, strong, strike, breaks, direct links, direct images, CommonMark angle autolinks, and GFM bare URL and email autolinks. Apply the same destination and evidence checks, including to descendants. For example, `<accomplice://places/87>` is valid only when place `87` is in the generation input's allowed set; an ordinary `https://example.org` is valid under the external policy. Reject headings, multiple paragraphs, quotes, lists or tasks, tables, block code, thematic breaks, definitions, footnotes, and raw HTML. Reject whitespace-only visible content after plain-text projection. This checks structure, not display width.

#### Writing and body independence

Preserve paragraphs, ordered list starts and nesting, task checked state, table cells and escaped pipes, quotes, autolinks, strike, and intentional breaks. Tasks are read-only, not actions. Write two spaces followed by a newline for an intentional prose break. For fenced code, use `max(3, longest matching delimiter run in the sample + 1)` and close with the same fence. Prefer backticks; if the info string contains backticks, use tildes and the same run rule. Preserve code values, including indentation, blank lines, mentions, and emoji codes. Inline code follows CommonMark delimiter, padding, and line-ending rules.

Escape literal text where Markdown would reinterpret it. Escape brackets or angle delimiters and break lexical autolink recognition in literal URL or email examples. For example, escape the brackets in `[notes](https://example.org` and encode the initial `h` of the URL as `&#104;`. The shared parser must recover the exact visible characters with no link node. A pasted `<accomplice://accounts/42>` supplied as a text node remains text; only a reference node admitted through the appropriate input mode preserves that destination. For normal standalone writing, preserve allowed external definitions and their use relationships. Compare round-trip meaning and structure, not punctuation or source positions. Footnotes are not part of this contract: if the upstream parser recognizes them, lower their markers to escaped literal text and keep the content as ordinary blocks. Do not emit active footnote definitions or calls; strict generation rejects them.

Use `quoteMarkdownBodies` for assembly. For each input, process it separately:

1. Parse stored input independently or use the supplied draft tree; apply its own trust context only. Treat an open fence in a stored string as ending at that string's boundary. Index that body's definitions using CommonMark's identifier normalization and first-definition-wins behavior.
2. In the assembly copy only, expand reference links and images to their effective inline forms, apply the destination policy by use, and remove all body definitions. Escape unresolved reference-shaped text so it cannot bind to a definition elsewhere, including a later attribution label. Standalone writing still preserves allowed definitions.
3. Serialize a safe fragment, closing fences and escaping raw HTML and literal text. Prefix every line with `>`, including blank lines and fence delimiters; use `>` for an empty body. Return the fragments as separate array elements, in input order.

To assemble a document, join fragments with an unquoted blank line (`\n\n`). An attributed assembler first pairs each fragment with its own safe, unquoted attribution, separated by a blank line, and then joins those pairs with the same separator. It may append its own definition section under ADR-022. When it needs reader-specific mentions, it parses or reads each body separately, resolves or removes the internal candidates under current access, and supplies a rewritten **draft** input before requesting fragments. Any internal link it retains in that new draft needs independent evidence from the caller; a modified string does not inherit stored provenance. The assembler owns reader labels, source link reuse, attribution labels, and document-wide definitions. #140 implements none of those policies and never asks an assembler to reparse a joined document to find the boundaries.

The invariant is that parsing the composed document yields one separate outer quote per input, in input order. Each quote has the same content as the corresponding isolated safe assembly copy. A fence, list, or quote cannot extend into a neighbor. An expanded reference keeps its local destination, and an unresolved reference stays literal even when another body or an attribution has the same label. Changing, adding, or reordering neighbors cannot change a body's returned fragment.

#### Plain-text extraction

Walk one parsed body in reading order. Keep visible text, ordinary link labels (including the visible URL or email of an external autolink), image alt text, and inline and fenced code values. Keep the words inside emphasis and strike, not their decoration. Drop Markdown markers, task checkboxes, bullets, definition destinations, destinations not already visible as ordinary labels, and raw HTML nodes. Escaped HTML in text and HTML-looking code remain text.

For an unresolved internal link, use a neutral label instead of the address or the link node's supplied label: `@someone` for an account, `#channel` for a place, `conversation` or `participant` for those kinds, and `reference` for malformed or unknown internal link destinations. This rule covers angle autolinks, empty and explicitly labeled direct links, and invalid internal definitions used as links. For a valid internal workspace emoji image, keep its shortcode alt text; use `:emoji:` for other internal images. Apply the rule to parsed destinations, not to deliberate literal text or code. This is not a general redactor for strings a person explicitly wrote. Supplying reader-authorized display labels is outside this helper; a later consumer can extract from content after resolution.

Separate block boundaries, breaks, table cells, and table rows with a space. Do not insert spaces between adjacent inline runs unless a separator was present. Collapse whitespace runs to one space, trim, and return `''` if nothing remains. This flattens whitespace inside code for a one-line fallback only; the Markdown writer does not flatten it.

#### Verification, alternatives, and risks

Use only colocated Vitest unit tests in `static-unit`. Export data, not a harness, from `@accomplice/markdown/fixtures`: synthetic Markdown, structured writer inputs, evidence, expected plain text, and expected tree outcomes. Use invented workspaces, IDs, and `example.org` destinations. Never read or commit real Slack data or anything under `data/`. Add no integration, browser, service, timing, or network tests. Run `pnpm verify` after implementation and report skipped or blocked groups. At authoring the pinned pnpm 12.23.0 executable could not start (`ENOEXEC`); `static-unit`, `browser`, `integration`, `native-mac`, and `packaging` did not run.

A second parser or consumer-local configuration would let interpretation drift. Removing the secondary autolink pass entirely would lose stock unescaped forms, so isolate the escape filter and test it against pinned inputs. A raw separator cannot isolate document-wide definitions; renaming definitions would still require tracking collisions with unresolved literal labels. Expand existing uses only in the assembly copy. The package performs no I/O and adds no telemetry.

## Task list

*(Added by task decomposition stage. This list is for planning and does not authorize implementation.)*

- [ ] **Story: Provide one workspace Markdown dialect**
  - [ ] **Task: Register the Markdown workspace package**
    - **Description**: Add the private `scope:contract` ESM library, package and fixture exports, TypeScript configs, standard Nx targets, and exact dependencies with the lockfile importer.
    - **Acceptance criteria**:
      - [ ] Nx discovers `@accomplice/markdown` with its declared source root and build, lint, typecheck, and unit targets. A clean build satisfies both export paths with emitted JS and declarations.
      - [ ] Existing workspace globs and boundary hashes include the package metadata and sources. No existing consumer is wired and no package-specific verifier route is added.
    - **Dependencies**: None
  - [ ] **Task: Expose the shared dialect and parser**
    - **Description**: Export one fresh remark plugin list and use it in the package. Keep both stock GFM autolink passes; filter only matches made from decoded escapes.
    - **Acceptance criteria**:
      - [ ] `shares the dialect with a fresh consumer processor` compares equivalent trees from both entry points and proves a new parse does not share tree mutations.
      - [ ] `parses GFM formatting and hard breaks` checks nested ordered and unordered lists, read-only checked and unchecked tasks, escaped table pipes, quotes, strike, two-space breaks, angle autolinks, and a preserved definition.
      - [ ] `preserves stock autolinks while keeping escaped matches literal` checks unescaped HTTP(S), `www`, and email, punctuation and slash cases that need the secondary pass, an alphanumeric non-match, backslash and character-reference escapes, and an escaped and unescaped address in the same text run. The tests guard transform identity, span alignment, and parser parity.
    - **Dependencies**: Task: Register the Markdown workspace package

- [ ] **Story: Preserve meaning and validate references**
  - [ ] **Task: Implement reference and destination validation**
    - **Description**: Add typed reference construction and node building, inert candidate traversal, one destination classifier, and strict generated-body and title validation.
    - **Acceptance criteria**:
      - [ ] `builds reference nodes from evidenced targets` checks every canonical form, default unlabeled link, literal custom label, derived emoji alt text, two workspaces with the same shortcode, missing evidence, invalid segments, invalid image label input, and no profile-link promotion.
      - [ ] `rejects invalid and unadmitted generated references` checks syntax, kind and context, internal definitions, and valid-looking targets absent from evidence. Failure returns no valid result; code and literal text are not candidate sources.
      - [ ] `enforces the link and image allowlists` checks direct and definition uses, one label used for both link and image, mixed-case allowed schemes, denied and disguised schemes, credentials, relative and protocol-relative URLs, and malformed destinations.
      - [ ] `accepts only inline generated titles` accepts an approved internal angle autolink and external angle and bare autolinks; it rejects an unapproved internal angle autolink, whitespace-only input, raw HTML, definitions, and all excluded block forms.
    - **Dependencies**: Task: Expose the shared dialect and parser
  - [ ] **Task: Write safe standalone Markdown**
    - **Description**: Serialize draft trees and canonical stored bodies with literal escaping, independently checked destinations, and closed fences.
    - **Acceptance criteria**:
      - [ ] `round trips GFM and trusted references without changing meaning` checks list order, task state, safe definitions and their uses, tables, quotes, strike, hard breaks, and each trusted reference kind after parse→write→parse.
      - [ ] `preserves stored references without minting draft trust` writes a valid stored account autolink and emoji without tokens, keeps an escaped address literal in that same body, and denies a malformed or wrong-context stored destination. The same active addresses parsed as a tokenless draft do not become trusted references.
      - [ ] `closes a longer fence and preserves code values` checks a triple-backtick sample gets a four-backtick fence; longer runs, mentions, and shortcode text stay inside code.
      - [ ] `writes unfinished links and pasted internal addresses as text` checks exact visible text and no link or reference node after reparsing.
      - [ ] `writes HTML and unsafe destinations without actionable markup` checks escaped raw HTML, denied links and image fallbacks, and literal footnote markers with no active footnote definitions or calls.
    - **Dependencies**: Task: Implement reference and destination validation

- [ ] **Story: Supply isolated assembly and fallback text**
  - [ ] **Task: Return isolated quoted body fragments**
    - **Description**: Expand body-local definitions, serialize each input independently, and return one quote string per body for later composition. Do not implement attribution, reader resolution, or export.
    - **Acceptance criteria**:
      - [ ] `isolates open fences lists and quotes from the next body` composes the returned array with documented separators and checks one outer quote per input, including an empty body, a lazy quote continuation, and an open fence.
      - [ ] `keeps definitions and evidence local during assembly` inserts unquoted attributions between array elements and appends an attribution definition. Check that local conflicting definitions, first-definition wins, case and whitespace normalization, image uses, unresolved brackets, and tokens supplied only to a different draft do not leak across fragments. A canonical stored reference survives without a token. Reversing input changes only element order.
      - [ ] `quotes a reader-prepared draft before document composition` replaces one body candidate with a synthetic permitted label and external destination in a draft. After interleaving attribution and joining, the right quote contains the replacement and not the original target; neighboring fragments are unchanged.
    - **Dependencies**: Task: Write safe standalone Markdown
  - [ ] **Task: Extract a single fallback text line**
    - **Description**: Project a body's visible text without resolving destinations or exposing unresolved internal link labels or IDs.
    - **Acceptance criteria**:
      - [ ] `extracts visible labels alt text and code` compares the exact line for external labels and autolinks, image alt text, workspace shortcodes, inline and fenced code, and table cells. It checks all four internal link placeholders, an unlabeled direct link, a supplied internal label, a malformed internal target, and deliberate literal text that stays text.
      - [ ] `drops formatting controls and unused definitions` checks task markers, strike decoration, raw HTML, and unused definitions do not appear; struck words remain, adjacent inline runs retain their words, and an invisible body yields `''`.
    - **Dependencies**: Task: Implement reference and destination validation
  - [ ] **Task: Publish fixtures and record the contract**
    - **Description**: Export the synthetic cases used by the unit suites, update the code map, and record the reference grammar and destination policy in the repository's agent decision format once approved.
    - **Acceptance criteria**:
      - [ ] `exports reusable synthetic Markdown fixtures` imports the fixture subpath and checks stable named inputs and expected results without importing a test harness or reading data files.
      - [ ] The code map records the package, Nx scope, shared parser export, and fixture import. The decision note records canonical forms, draft and stored trust boundaries, and the allowed destinations.
      - [ ] New tests are unit tests discovered in `static-unit`. No existing consumer, integration, browser, or native wiring changes are present. Verification reporting distinguishes passes from skips and blockers.
    - **Dependencies**: Task: Return isolated quoted body fragments; Task: Extract a single fallback text line
