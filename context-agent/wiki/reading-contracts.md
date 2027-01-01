# Reading and content contracts

The [content](../../context-human/concepts/content.md) and [reading](../../context-human/concepts/reading.md)
concepts, ADRs 017–025 and the conversation settings in `design-system.md` describe the approved
design. Check the code for implementation status. Not built as of December 31,
2026: saved inline images (ADR-023) and ask checkpoints (ADR-025).

- The existing Slack mapping in `packages/source-slack/src/map/index.ts` can keep filenames
  without file destinations. Historical rows alone cannot recover missing URLs.
- Check `packages/sources/src/records/writer.ts` for partial observations before replacing a body.
  A reaction-only event can omit text. Account identity and participant membership differ.
- The current generated properties recipe can pass actor ID and kind without a display name.
  The topic assignment path can still inject names into the embedding recipe. Test a label edit
  separately from correcting a GitHub account wrongly attributed to the user's manager.
- The final design review supersedes the early prototype. Check Reading for navigation,
  triage recovery and block controls. The labeled place divider needs reconciliation with
  design-system rule 5 in the design lab before implementation.

## What each consumer reads (ADR-021)

| Consumer | Inputs |
| --- | --- |
| Thread placement | Source structure and reply identities |
| Grouping | Structure, explicit references, semantic evidence and permitted participant relationships |
| Embeddings | Meaningful text stripped of formatting and opaque reference IDs |
| Search | Literal text and separately indexed references |
| Model tasks | Selected normalized excerpts, identities and the facts the task needs |
| Lists and human exports | Authorized labels, fallbacks and permitted destinations |

- If nothing meaningful remains for an embedding, skip that embedding alone.
- Search can suggest people by name and match the selected person's visible accounts. A literal search for
  the same words stays available on its own.
- Models get short aliases for references. See
  [generated reference aliases](../decisions/generated-reference-aliases.md).

## The assembled document's format (ADR-022)

Start each message with an unquoted line naming its author, place and time. Leave a blank line,
then quote the entire body. Prefix every line with `>`, including blank lines, existing quotes
and both ends of a code fence. Leave a blank line before the next attribution.

For example, the first message below contains a literal divider inside a code sample.

````markdown
[Alex][a1] · [#rollout][p1] · [Dec 16, 09:20 UTC][m1]

> Try this delimiter.
>
> ```text
> ---
> ```

Priya · Release review · Dec 16, 09:21 UTC

> Confirmed.

[a1]: https://example.org/accounts/42
[p1]: https://example.org/places/7
[m1]: https://example.org/messages/1
````

Use the reader's permitted display name as the link text. Link it to the author's account in
the tool that carried the message. Apply the same rule to mentions inside the body. Two accounts
belonging to Alex may share a label but need separate destinations.

Reuse one reference definition per source identity across the document. Use distinct labels
for accounts, places and messages, such as `a1`, `p1` and `m1`. Avoid names already used by the
author. Keep ordinary URLs intact. If the reader cannot open a source destination, leave the
authorized text unlinked, as in Priya's attribution above. Never substitute another account.
An item that exists only in Accomplice can keep its internal link.

## Ordered conversation opening (#159)

- `previewFold` counts stored entries, including Title, and is bounded by the **merged**
  order in the strict definition schema. Absence means the full order is above the line.
  Only new built-ins get explicit defaults. A preview settings edit publishes settings,
  not a placement rebuild. No read or startup repairs saved omissions.
- The exact preview stages only ordered fields, Title, fixed Details defaults and the checked
  ask ledger. Current-route, supported attention supplies Why; admitted ask snapshots
  distinguish pending, empty and withheld, with withheld projected to null. Asks match by
  ID. For asks, only the stored `normalized-v1` format runs the shared display projection.
  Stored validated-Markdown facts such as State use the projection's plain text, not
  its serialized Markdown. Literal title/legacy mentions require a readable cohort
  account witness and current name permission.
  Lookup batches are capped at 32, using attempt-local names, with no row-path changes.
- The app splits the confirmed definition rather than pin response order. Preview field
  coverage includes successfully checked omissions, so divider/reorder-only changes reuse
  the admitted pins. New fields use the normal fenced request; retained text alone cannot
  authorize actions and a hard notice unmounts the full opening. Triage also clears
  affected cached rail wording without changing the queue.
- `OpenConversation` is the admitted list/triage wrapper; the design lab uses the
  same shared `ConversationHeader` in a reading specimen. `ScrollAnchor` owns preview
  compensation across the opening and timeline. Deliberate disclosure uses the real
  toggle; passive layout uses the first visible message below the dock's actual bottom,
  or a visible header row. Anchoring, disclosure reveal and focus use the same measured
  edge. The list and reading preview put the opening inset in the content so the dock
  can meet the scrollport edge. Only opaque geometry can survive ordinary snapshot
  recovery. A changed database, withdrawal or hard preview barrier prevents restoration.
  Emoji fallback can change line wrapping without a new preview reply. Its render
  state must sit above the snapshot boundary: a timeline-only update does not run
  an ancestor's React snapshot, and a port resize is not required for a line to wrap.

### Local verification (build round 2)

- Service, Mac web app and design lab build, lint and type checks passed. Five focused
  files ran separately: service preview, Mac scroll anchor, Mac header, shared live
  view and Mac app (143 tests total).
- The focused Chromium run built the synthetic fixture but macOS denied Chromium's
  Mach port registration. Real-browser assertions for dock alignment, Details,
  focus, notices, missing anchors, pointer editing and withdrawal remain outstanding.
- Ran `pnpm verify --list`. The complete static-unit, browser and integration groups
  exceed this slice's one-file limit; native-mac and packaging were not run under
  the slice's installed-app safety rules. No installed service or data was used.

### Emoji reflow repair

- Both host attempts and a focused run of `5c597dc` failed the three shortcode
  fallback cases (refused, request failed, decode rejected) in
  `conversation-timeline.test.tsx`: the text returned, but scroll stayed at 90
  instead of 110. The unchanged file passed all nine cases on verification base
  `405cb02` using the pinned Node version.
- The repaired cases use the admitted opening and a docked title, and still
  require the exact shortcode and the original message offset. The five focused
  files passed 126 tests. Mac typecheck and web build passed. Full static-unit,
  browser, integration, native-mac and packaging groups were left to the host
  under the one-file and installed-app limits.

### Browser verification repair

- Both browser attempts at `c53eee9` failed the ordered-preview focus assertion
  in both themes. The case is new since base `405cb02`. The settings directory
  can confirm a move while the PATCH receipt is still outstanding. A natively
  disabled fieldset drops focus before then and the old focus effect waited for
  the receipt. The order panel now blocks edits without disabling the focused
  move button, and the fixture holds the receipt to verify that interval.
- The same attempts failed six lab cases. The corresponding lab checks passed
  before the ordered header (for example, the retained browser run at
  `cd8fc762`). The new specimens reused landmark names across themes and
  interrupted the heading outline. Two layout checks still addressed the old
  pin grid and title markup. The lab keeps the axe rules, preview-edge and
  narrow-action checks and now measures the ordered facts and the real title.
- Local formatting, lint of edited code, UI stylesheet policy, Mac and UI
  typechecks and builds passed. The shared component contracts and Mac app
  unit files passed. Local focused browser runs could not reach assertions:
  macOS denied the fixture's Chromium Mach port registration and the lab's
  loopback listener. `pnpm verify --list` ran; full static-unit, browser and
  integration groups were not run under the one-file restriction, and native-mac
  and packaging were not run under the installed-app limits.

Topic names in an open conversation come from `topicAssignmentSteps`, because Topics has no stored
value to read. Its cost grows with every topic in the catalog, so it pauses after each one. Don't
call the one-pass `viewTopicAssignments` from a read that has a time limit.
