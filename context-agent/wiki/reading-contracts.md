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
